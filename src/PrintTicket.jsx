import React, { useEffect, useRef, useState } from 'react';
import { Printer } from 'lucide-react';

// Purchase ticket for a thermal printer (Xprinter XP-58 / XP-80 and similar), adapted from the tienda.
// The ticket is a small HTML page rendered in an iframe at real paper width. The same iframe is
// what gets printed through the Windows printer driver, so the preview is exactly what comes out.
// A thermal printer prints a raster image of the page: fonts, lines and the logo all print, in black only.

const money = value => `$${new Intl.NumberFormat('es-AR', { minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(Number(value) || 0)}`;
const PICKUP_LABELS = { 'Maxi Carrefour': 'Maxi Carrefour (Camino Negro y Rodríguez)' };
const pickupLabel = point => PICKUP_LABELS[point] || point || '';
const formatPickupDate = iso => {
  const date = new Date(`${iso}T12:00:00Z`);
  return Number.isNaN(date.getTime()) ? String(iso) : new Intl.DateTimeFormat('es-AR', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).format(date);
};

export const PAPERS = {
  58: { paper: 58, printable: 48, font: 11 },
  80: { paper: 80, printable: 72, font: 12.5 },
};
const PREFS_KEY = 'cr-gestion-ticket-prefs-v1';
const MM_PER_PX = 25.4 / 96;

export function readTicketPrefs() {
  try {
    const saved = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
    return { width: PAPERS[saved.width] ? Number(saved.width) : 58, logo: saved.logo !== false };
  } catch { return { width: 58, logo: true }; }
}
function saveTicketPrefs(prefs) {
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch { /* storage unavailable */ }
}

const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

// The brand logo is gold on a black disc; printed as-is it would come out as a solid black circle.
// Turn it into a 1-bit image: the bright gold strokes become black, the dark background becomes white paper.
let logoCache = null;
export function thermalLogo(src = '/brand/logo-384.png') {
  if (!logoCache) {
    logoCache = new Promise(resolve => {
      const img = new Image();
      img.onload = () => {
        try {
          const size = 256;
          const canvas = document.createElement('canvas');
          canvas.width = size; canvas.height = size;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, size, size);
          const data = ctx.getImageData(0, 0, size, size);
          const px = data.data;
          for (let i = 0; i < px.length; i += 4) {
            const lum = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
            const ink = px[i + 3] > 128 && lum > 105;
            const v = ink ? 0 : 255;
            px[i] = v; px[i + 1] = v; px[i + 2] = v; px[i + 3] = 255;
          }
          ctx.putImageData(data, 0, 0);
          resolve(canvas.toDataURL('image/png'));
        } catch { resolve(''); }
      };
      img.onerror = () => resolve('');
      img.src = src;
    });
  }
  return logoCache;
}

const PAYMENT_STATUS = { paid: 'PAGADO', failed: 'RECHAZADO', pending: 'PENDIENTE', pending_verification: 'EN REVISIÓN', refunded: 'DEVUELTO' };
const METHOD_LABEL = { efectivo: 'Efectivo al retirar', mercado_pago: 'Mercado Pago', transferencia: 'Transferencia' };

// Ticket data shared by every kind of ticket. Each source (online order, sale at the counter) builds one of these,
// and renderTicketHtml turns it into the printable page.
//   { title, number, numberLabel, origin, createdAt, info: [[label, value]], items: [{ name, qty, unit, line }],
//     total, payment: [[label, value]], badge: { text, solid }, note, legal }
export function orderTicket(order) {
  const cash = order.payment_method === 'efectivo';
  const paid = order.payment_status === 'paid';
  const payState = paid ? 'PAGADO' : cash && order.payment_status === 'pending' ? 'A COBRAR' : (PAYMENT_STATUS[order.payment_status] || 'PENDIENTE');
  const pickupDates = (Array.isArray(order.pickup_dates) ? order.pickup_dates : []).filter(Boolean);
  const dates = [...pickupDates].sort().map(formatPickupDate).join(' / ');
  const info = [['Cliente', order.customer_name || '-']];
  if (order.customer_phone) info.push(['Tel.', order.customer_phone]);
  info.push(['Retiro', pickupLabel(order.pickup_point) || '-']);
  if (dates) info.push([pickupDates.length === 1 ? 'Fecha de entrega' : 'Fechas', dates]);
  return {
    title: `Ticket ${order.order_number}`,
    origin: 'Tienda online',
    numberLabel: 'PEDIDO',
    number: order.order_number,
    createdAt: order.created_at,
    info,
    items: (order.web_order_items || []).map(item => {
      const qty = Number(item.quantity) || 0;
      const unit = Number(item.unit_price) || 0;
      return { name: item.product_name, qty, unit, line: item.line_total != null ? Number(item.line_total) : unit * qty };
    }),
    total: order.total_amount,
    payment: [['Pago', METHOD_LABEL[order.payment_method] || 'Mercado Pago']],
    badge: { text: payState, solid: paid },
    note: order.customer_note || '',
    legal: 'Comprobante de pedido. No válido como factura.',
  };
}

// A sale registered in Modo venta (a shop_purchases row as the API returns it: { id, at, total, items }).
// Only what the sale actually recorded is printed: no customer, pickup or payment lines when there is no data.
export function saleTicket(purchase, { place = '' } = {}) {
  const items = (Array.isArray(purchase.items) ? purchase.items : []).map(item => {
    const qty = Number(item.qty) || 0;
    const unit = Number(item.price) || 0;
    const size = String(item.quantity || '').trim();
    const name = `${String(item.name || 'Producto')}${item.offer ? ' (OFERTA)' : ''}`;
    return { name: size && !name.toLowerCase().includes(size.toLowerCase()) ? `${name} ${size}` : name, qty, unit, line: unit * qty };
  });
  const number = purchase.id ? String(purchase.id).replace(/-/g, '').slice(0, 8).toUpperCase() : '';
  const payment = [];
  if (purchase.payment_method) payment.push(['Pago', purchase.payment_method]);
  if (purchase.paid_with != null) payment.push(['Abonó', money(purchase.paid_with)]);
  if (purchase.change != null) payment.push(['Vuelto', money(purchase.change)]);
  return {
    title: `Venta ${number}`.trim(),
    origin: place ? `Venta en local · ${place}` : 'Venta en local',
    numberLabel: 'VENTA',
    number,
    createdAt: purchase.at || purchase.occurred_at,
    info: [],
    items,
    total: purchase.total != null ? purchase.total : items.reduce((sum, item) => sum + item.line, 0),
    payment,
    badge: null,
    note: '',
    legal: 'Comprobante de venta. No válido como factura.',
  };
}

export function renderTicketHtml(ticket, { width = 58, logo = '' } = {}) {
  const paper = PAPERS[width] || PAPERS[58];
  const side = (paper.paper - paper.printable) / 2;
  const created = ticket.createdAt ? new Date(ticket.createdAt) : new Date();
  const date = created.toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'America/Argentina/Buenos_Aires' });
  const time = created.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Argentina/Buenos_Aires' });
  const items = ticket.items || [];
  const units = items.reduce((sum, item) => sum + (Number(item.qty) || 0), 0);
  const infoRows = (ticket.info || []).map(([label, value]) => `<div class="row"><span class="label">${esc(label)}</span><span>${esc(value)}</span></div>`).join('\n  ');
  const payRows = (ticket.payment || []).map(([label, value]) => `<div class="row"><span class="label">${esc(label)}</span><span>${esc(value)}</span></div>`).join('\n  ');
  const badge = ticket.badge ? `<div class="center"><span class="badge ${ticket.badge.solid ? 'badge--solid' : ''}">${esc(ticket.badge.text)}</span></div>` : '';

  const rows = items.map(item => `<div class="item"><div class="item__name">${esc(item.name)}</div>
      <div class="row row--money"><span>${Number(item.qty) || 0} x ${esc(money(item.unit))}</span><span>${esc(money(item.line))}</span></div></div>`).join('');

  return `<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><title>${esc(ticket.title)}</title>
<style id="page-size">@page { size: ${paper.paper}mm 200mm; margin: 0; }</style>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { background: #fff; color: #000; overflow: hidden; }
  body { width: ${paper.paper}mm; padding: 3mm ${side}mm 6mm; font: 600 ${paper.font}px/1.35 Arial, Helvetica, sans-serif;
    -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .center { text-align: center; }
  .logo { display: block; width: ${width === 80 ? 30 : 24}mm; height: auto; margin: 0 auto 2mm; image-rendering: pixelated; }
  .shop { font-size: 1.25em; font-weight: 800; letter-spacing: .02em; }
  .muted { font-weight: 500; }
  .big { font-size: 1.55em; font-weight: 800; letter-spacing: .03em; }
  hr { border: 0; border-top: 1.5px dashed #000; margin: 2mm 0; }
  hr.solid { border-top: 2px solid #000; }
  .row { display: flex; justify-content: space-between; gap: 2mm; }
  .row span:first-child { flex: none; }
  .row span:last-child { min-width: 0; text-align: right; overflow-wrap: anywhere; }
  .row--money span:last-child { flex: none; white-space: nowrap; }
  .label { font-weight: 500; }
  .item { margin: 1.2mm 0; }
  .item__name { font-weight: 700; word-break: break-word; }
  .total { font-size: 1.45em; font-weight: 800; }
  .badge { display: inline-block; margin-top: 1.5mm; padding: .6mm 2mm; border: 2px solid #000; font-weight: 800; letter-spacing: .06em; }
  .badge--solid { background: #000; color: #fff; }
  .note { margin-top: 1.5mm; word-break: break-word; }
  .legal { margin-top: 2mm; font-size: .85em; font-weight: 500; }
</style></head><body>
  <div class="center">
    ${logo ? `<img class="logo" src="${logo}" alt="">` : ''}
    <div class="shop">CR PERFUMERÍA &amp; LIMPIEZA</div>
    <div class="muted">${esc(ticket.origin)}</div>
  </div>
  <hr class="solid">
  ${ticket.number ? `<div class="center"><div class="label">${esc(ticket.numberLabel)}</div><div class="big">${esc(ticket.number)}</div></div>` : ''}
  <div class="row"><span class="label">Fecha</span><span>${esc(date)} ${esc(time)}</span></div>
  <hr>
  ${infoRows ? `${infoRows}
  <hr>` : ''}
  ${rows || '<div class="center muted">Sin productos</div>'}
  <hr class="solid">
  <div class="row"><span class="label">Artículos</span><span>${units}</span></div>
  <div class="row row--money total"><span>TOTAL</span><span>${esc(money(ticket.total))}</span></div>
  ${payRows || badge ? `<hr>
  ${payRows}
  ${badge}` : ''}
  ${ticket.note ? `<hr><div class="note"><span class="label">Nota:</span> ${esc(ticket.note)}</div>` : ''}
  <hr>
  <div class="center">¡Gracias por tu compra!</div>
  <div class="center legal">${esc(ticket.legal)}</div>
</body></html>`;
}

// Online order ticket, kept under its original name for existing callers.
export function ticketHtml(order, options) {
  return renderTicketHtml(orderTicket(order), options);
}

// Size the printed page to the ticket's real length so the PDF / printer cut lands right after the text.
function fitPage(frame, width) {
  const doc = frame?.contentDocument;
  if (!doc?.body) return 0;
  const heightPx = Math.ceil(doc.documentElement.scrollHeight);
  const heightMm = Math.ceil(heightPx * MM_PER_PX) + 2;
  const style = doc.getElementById('page-size');
  if (style) style.textContent = `@page { size: ${PAPERS[width].paper}mm ${heightMm}mm; margin: 0; }`;
  return heightPx;
}

export default function PrintTicket({ order, ticket }) {
  const data = ticket || orderTicket(order);
  const [prefs, setPrefs] = useState(readTicketPrefs);
  const [logo, setLogo] = useState('');
  const [height, setHeight] = useState(400);
  const frame = useRef(null);

  useEffect(() => { saveTicketPrefs(prefs); }, [prefs]);
  useEffect(() => {
    let alive = true;
    if (prefs.logo) thermalLogo().then(url => { if (alive) setLogo(url); });
    return () => { alive = false; };
  }, [prefs.logo]);

  const html = renderTicketHtml(data, { width: prefs.width, logo: prefs.logo ? logo : '' });
  const onLoad = () => {
    const doc = frame.current?.contentDocument;
    const measure = () => setHeight(fitPage(frame.current, prefs.width) || 400);
    measure();
    doc?.querySelectorAll('img').forEach(img => { if (!img.complete) img.addEventListener('load', measure, { once: true }); });
  };
  const print = () => {
    fitPage(frame.current, prefs.width);
    frame.current?.contentWindow?.focus();
    frame.current?.contentWindow?.print();
  };

  return (
    <div className="mg-print-ticket">
      <div className="mg-print-ticket-bar">
        <div className="mg-print-ticket-papers" role="radiogroup" aria-label="Ancho del papel">
          {Object.keys(PAPERS).map(w => (
            <button key={w} type="button" role="radio" aria-checked={prefs.width === Number(w)} className={prefs.width === Number(w) ? 'is-active' : ''} onClick={() => setPrefs(p => ({ ...p, width: Number(w) }))}>{w} mm</button>
          ))}
        </div>
        <label className="mg-print-ticket-check"><input type="checkbox" checked={prefs.logo} onChange={e => setPrefs(p => ({ ...p, logo: e.target.checked }))} /> Logo</label>
        <button className="mg-btn primary" type="button" onClick={print}><Printer size={16} /> Imprimir</button>
      </div>
      <div className="mg-print-ticket-paper">
        <iframe ref={frame} title={data.title} srcDoc={html} onLoad={onLoad} scrolling="no"
          style={{ width: `${PAPERS[prefs.width].paper}mm`, height: `${height}px` }} />
      </div>
      <p className="mg-print-ticket-help">Vista a tamaño real. Con la Xprinter: elegila como impresora, papel {prefs.width} mm y márgenes “Ninguno”.</p>
    </div>
  );
}
