import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, Loader2, Receipt, RefreshCw, X } from 'lucide-react';
import PrintTicket, { saleTicket } from './PrintTicket.jsx';

// Ventas en el mostrador: sales registered in Modo venta (shop_purchases), newest first.
// The list is one page of summaries filtered by date on the server; a sale's items are fetched only
// when it is opened, and kept in memory so opening it again costs nothing. No automatic polling.

const money = value => `$${new Intl.NumberFormat('es-AR', { minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(Number(value) || 0)}`;
const dateTime = value => {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : new Intl.DateTimeFormat('es-AR', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'America/Argentina/Buenos_Aires' }).format(date);
};
const shortId = id => String(id || '').replace(/-/g, '').slice(0, 8).toUpperCase();
const itemName = item => {
  const name = String(item.name || 'Producto');
  const size = String(item.quantity || '').trim();
  return size && !name.toLowerCase().includes(size.toLowerCase()) ? `${name} ${size}` : name;
};

const RANGES = [['today', 'Hoy'], ['7d', 'Últimos 7 días'], ['all', 'Todo']];
const EMPTY = { today: 'Todavía no hay ventas registradas hoy.', '7d': 'No hay ventas en los últimos 7 días.', all: 'Todavía no hay ventas registradas.' };
const saleCache = new Map();

function SaleDetail({ id, request, onClose }) {
  const [sale, setSale] = useState(() => saleCache.get(id) || null);
  const [error, setError] = useState('');

  useEffect(() => {
    const cached = saleCache.get(id);
    setSale(cached || null);
    setError('');
    if (cached) return undefined;
    let alive = true;
    request(`/api/shop/sales?id=${encodeURIComponent(id)}`)
      .then(({ sale: loaded }) => { saleCache.set(id, loaded); if (alive) setSale(loaded); })
      .catch(err => { if (alive) setError(err.message || 'No se pudo abrir la venta.'); });
    return () => { alive = false; };
  }, [id, request]);

  if (error) return <div className="mg-empty mg-detail-empty"><AlertTriangle size={24} /><p>{error}</p></div>;
  if (!sale) return <div className="mg-empty mg-detail-empty"><Loader2 size={22} className="mg-spin" /><p>Abriendo la venta…</p></div>;

  const items = sale.items || [];
  const units = items.reduce((sum, item) => sum + (Number(item.qty) || 0), 0);
  return (
    <article className="mg-ticket" aria-labelledby="mg-sale-title">
      <header className="mg-ticket-head">
        <div>
          <h2 id="mg-sale-title">Venta {shortId(sale.id)}</h2>
          <p>Registrada el {dateTime(sale.at)} en Modo venta</p>
        </div>
        <div className="mg-ticket-head-side">
          <button type="button" className="mg-icon-btn mg-ticket-close" onClick={onClose} aria-label="Cerrar detalle"><X size={18} /></button>
        </div>
      </header>

      <section className="mg-ticket-block">
        <h3>Productos <span>{units} {units === 1 ? 'unidad' : 'unidades'}</span></h3>
        <table className="mg-ticket-items">
          <thead><tr><th scope="col">Cant.</th><th scope="col">Producto</th><th scope="col">Precio</th><th scope="col">Subtotal</th></tr></thead>
          <tbody>
            {items.map((item, index) => (
              <tr key={`${item.barcode}-${index}`}>
                <td className="mg-qty">{item.qty}</td>
                <td><span className="mg-item-name">{itemName(item)}</span>{item.barcode && <small>{item.barcode}</small>}</td>
                <td className="mg-num">{money(item.price)}</td>
                <td className="mg-num">{money(item.price * item.qty)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot><tr><th scope="row" colSpan="3">Total</th><td className="mg-num">{money(sale.total)}</td></tr></tfoot>
        </table>
      </section>

      <section className="mg-ticket-block">
        <h3>Ticket de la venta</h3>
        <PrintTicket ticket={saleTicket(sale)} />
      </section>
    </article>
  );
}

export default function SalesPage({ request }) {
  const [range, setRange] = useState('today');
  const [sales, setSales] = useState([]);
  const [next, setNext] = useState(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const requestId = useRef(0);

  const load = useCallback(async (which, cursor = null) => {
    const ticket = ++requestId.current;
    const more = Boolean(cursor);
    if (more) setLoadingMore(true); else setLoading(true);
    try {
      const query = new URLSearchParams({ range: which });
      if (cursor) { query.set('before', cursor.before); query.set('beforeId', cursor.beforeId); }
      const data = await request(`/api/shop/sales?${query}`);
      if (ticket !== requestId.current) return;
      setSales(previous => (more ? [...previous, ...data.sales.filter(sale => !previous.some(item => item.id === sale.id))] : data.sales));
      setNext(data.next);
      setError('');
      setLoaded(true);
    } catch (err) {
      if (ticket === requestId.current) setError(err.message || 'No se pudieron cargar las ventas.');
    } finally {
      if (ticket === requestId.current) { setLoading(false); setLoadingMore(false); }
    }
  }, [request]);

  useEffect(() => { void load(range); }, [load, range]);

  const total = sales.reduce((sum, sale) => sum + (Number(sale.total) || 0), 0);
  return (
    <div className="mg-page mg-orders-page">
      <div className="mg-page-head">
        <div>
          <h1>Ventas en el mostrador</h1>
          <p>Ventas registradas en Modo venta, de la más nueva a la más vieja. Tocá una para ver el detalle e imprimir el ticket.</p>
        </div>
        <div className="mg-page-actions">
          <button type="button" className="mg-btn ghost" onClick={() => load(range)} disabled={loading}>{loading ? <Loader2 size={16} className="mg-spin" /> : <RefreshCw size={16} />} Actualizar</button>
        </div>
      </div>

      {error && <div className="mg-notice tone-danger"><AlertTriangle size={17} />{error}</div>}

      <div className="mg-toolbar">
        <div className="mg-tabs" role="tablist" aria-label="Filtrar ventas por fecha">
          {RANGES.map(([id, label]) => <button key={id} type="button" role="tab" aria-selected={range === id} className={range === id ? 'is-active' : ''} onClick={() => { setRange(id); setSelectedId(''); }}>{label}</button>)}
        </div>
        {loaded && sales.length > 0 && <span className="mg-muted">{sales.length}{next ? '+' : ''} {sales.length === 1 ? 'venta' : 'ventas'} · {money(total)}{next ? ' (cargadas)' : ''}</span>}
      </div>

      <div className={`mg-orders-split ${selectedId ? 'has-selection' : ''}`}>
        <div className="mg-order-list">
          {loading && !loaded && <div className="mg-empty"><Loader2 size={22} className="mg-spin" /><p>Cargando ventas…</p></div>}
          {loaded && !loading && sales.length === 0 && <div className="mg-empty"><Receipt size={24} /><p>{EMPTY[range]}</p></div>}
          {sales.map(sale => {
            const selected = sale.id === selectedId;
            return (
              <button type="button" key={sale.id} className={`mg-order-row ${selected ? 'is-selected' : ''}`} onClick={() => setSelectedId(sale.id)} aria-current={selected ? 'true' : undefined}>
                <span className="mg-order-row-top"><span className="mg-chip tone-done"><i />Mostrador</span><time dateTime={sale.at}>{dateTime(sale.at)}</time></span>
                <span className="mg-order-row-meta">
                  <span>{sale.units} {sale.units === 1 ? 'artículo' : 'artículos'}</span>
                  <b>{money(sale.total)}</b>
                </span>
                <span className="mg-order-row-code">Venta {shortId(sale.id)}</span>
              </button>
            );
          })}
          {next && <button type="button" className="mg-btn ghost wide" onClick={() => load(range, next)} disabled={loadingMore}>{loadingMore && <Loader2 size={16} className="mg-spin" />} Cargar más</button>}
        </div>
        <div className="mg-order-detail">
          {selectedId
            ? <SaleDetail id={selectedId} request={request} onClose={() => setSelectedId('')} />
            : <div className="mg-empty mg-detail-empty"><Receipt size={26} /><p>Elegí una venta de la lista para ver los productos e imprimir el ticket.</p></div>}
        </div>
      </div>
    </div>
  );
}
