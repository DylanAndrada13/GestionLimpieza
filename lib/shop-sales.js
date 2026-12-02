import { sharedCatalogConfigured, supabaseRequest } from './shared-catalog.js';

// Ventas en el mostrador: read-only queries over shop_purchases (the sales registered in Modo venta).
// The list asks only for the summary columns, one page at a time and filtered by date in the query.
// The items of a sale come only when that sale is opened; they are already stored in the row, so no
// product lookup is needed.
// Suggested index (already in supabase/schema.sql as shop_purchases_occurred_at_idx):
//   create index if not exists shop_purchases_occurred_at_idx on public.shop_purchases(occurred_at desc);

const LIST_FIELDS = 'id,occurred_at,total,units';
const DETAIL_FIELDS = 'id,occurred_at,total,units,items';
const PAGE_SIZE = 25;
const RANGES = ['today', '7d', 'all'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:?\d{2})$/;

const badRequest = message => Object.assign(new Error(message), { status: 400 });
const requireDatabase = () => {
  if (!sharedCatalogConfigured()) throw Object.assign(new Error('El servicio del local no está configurado. Avisá al responsable.'), { status: 503 });
};

// Start of the day in Argentina (UTC-3, no daylight saving), `daysBack` days ago.
function argentinaDayStart(daysBack = 0) {
  const today = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const start = new Date(Date.parse(`${today}T00:00:00-03:00`) - daysBack * 24 * 60 * 60 * 1000);
  return start.toISOString();
}

const summaryFromRow = row => ({ id: row.id, at: row.occurred_at, total: Number(row.total) || 0, units: Number(row.units) || 0 });

export async function listShopSales({ range = 'today', before = '', beforeId = '' } = {}) {
  requireDatabase();
  if (!RANGES.includes(range)) throw badRequest('Filtro de fecha inválido.');
  const params = [`select=${LIST_FIELDS}`, 'order=occurred_at.desc,id.desc', `limit=${PAGE_SIZE + 1}`];
  if (range === 'today') params.push(`occurred_at=gte.${encodeURIComponent(argentinaDayStart(0))}`);
  if (range === '7d') params.push(`occurred_at=gte.${encodeURIComponent(argentinaDayStart(6))}`);
  if (before) {
    // Keyset cursor: the next page starts right after the last sale already shown.
    if (!TIMESTAMP.test(before) || (beforeId && !UUID.test(beforeId))) throw badRequest('Cursor inválido.');
    const at = `"${before}"`;
    params.push(beforeId
      ? `or=${encodeURIComponent(`(occurred_at.lt.${at},and(occurred_at.eq.${at},id.lt.${beforeId}))`)}`
      : `occurred_at=lt.${encodeURIComponent(before)}`);
  }
  const rows = await supabaseRequest(`shop_purchases?${params.join('&')}`) || [];
  const page = rows.slice(0, PAGE_SIZE);
  const last = rows[PAGE_SIZE - 1];
  return {
    sales: page.map(summaryFromRow),
    next: rows.length > PAGE_SIZE && last ? { before: last.occurred_at, beforeId: last.id } : null,
  };
}

export async function getShopSale(id) {
  requireDatabase();
  if (!UUID.test(String(id || ''))) throw badRequest('Venta inválida.');
  const rows = await supabaseRequest(`shop_purchases?select=${DETAIL_FIELDS}&id=eq.${id}&limit=1`);
  const row = rows?.[0];
  if (!row) throw Object.assign(new Error('No se encontró la venta.'), { status: 404 });
  return {
    ...summaryFromRow(row),
    items: (Array.isArray(row.items) ? row.items : []).map(item => ({
      barcode: item.barcode || '',
      name: item.name || '',
      quantity: item.quantity || '',
      price: Number(item.price) || 0,
      qty: Number(item.qty) || 0,
    })),
  };
}
