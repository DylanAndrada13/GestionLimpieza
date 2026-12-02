import { sharedCatalogConfigured, supabaseRequest } from './shared-catalog.js';

// Sales registered in Modo venta (shop_purchases) and stock movements, read in small pages.
// Lists ask only for summary columns, one page at a time, filtered by date in the query. The items of
// a sale come only when that sale is opened; they are already stored in the row, so no product lookup
// is needed. Used by Ventas en el mostrador, Movimientos (gestión) and the Compras history (Modo venta).
// Indexes these queries rely on (already in supabase/schema.sql; nothing is created from here):
//   create index if not exists shop_purchases_occurred_at_idx on public.shop_purchases(occurred_at desc);
//   create index if not exists shop_stock_movements_occurred_at_idx on public.shop_stock_movements(occurred_at desc);

const LIST_FIELDS = 'id,occurred_at,total,units';
const DETAIL_FIELDS = 'id,occurred_at,total,units,items';
const STOCK_FIELDS = 'id,barcode,product_name,previous_stock,new_stock,quantity_added,occurred_at';
export const PAGE_SIZE = 25;
const TOTALS_CAP = 2000;
const RANGES = ['today', '7d', 'all'];
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:?\d{2})$/;

export const badRequest = message => Object.assign(new Error(message), { status: 400 });
const requireDatabase = () => {
  if (!sharedCatalogConfigured()) throw Object.assign(new Error('El servicio del local no está configurado. Avisá al responsable.'), { status: 503 });
};

// Start of the day in Argentina (UTC-3, no daylight saving), `daysBack` days ago.
export function argentinaDayStart(daysBack = 0) {
  const today = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString().slice(0, 10);
  return new Date(Date.parse(`${today}T00:00:00-03:00`) - daysBack * 24 * 60 * 60 * 1000).toISOString();
}

// Keyset cursor (newest first): rows strictly older than the last one already shown.
// With an id, rows with the same timestamp are split by id so nothing is skipped or repeated.
export function cursorFilter(before, beforeId, column = 'occurred_at') {
  if (!before) return '';
  if (!TIMESTAMP.test(before) || (beforeId && !UUID.test(beforeId))) throw badRequest('Cursor inválido.');
  const at = `"${before}"`;
  return beforeId
    ? `or=${encodeURIComponent(`(${column}.lt.${at},and(${column}.eq.${at},id.lt.${beforeId}))`)}`
    : `${column}=lt.${encodeURIComponent(before)}`;
}

const rangeStart = range => (range === 'today' ? argentinaDayStart(0) : range === '7d' ? argentinaDayStart(6) : '');
const summaryFromRow = row => ({ id: row.id, at: row.occurred_at, total: Number(row.total) || 0, units: Number(row.units) || 0 });

export async function listShopSales({ range = 'today', before = '', beforeId = '', totals = false } = {}) {
  requireDatabase();
  if (!RANGES.includes(range)) throw badRequest('Filtro de fecha inválido.');
  const start = rangeStart(range);
  const params = [`select=${LIST_FIELDS}`, 'order=occurred_at.desc,id.desc', `limit=${PAGE_SIZE + 1}`];
  if (start) params.push(`occurred_at=gte.${encodeURIComponent(start)}`);
  const cursor = cursorFilter(before, beforeId);
  if (cursor) params.push(cursor);
  const [rows, today] = await Promise.all([
    supabaseRequest(`shop_purchases?${params.join('&')}`),
    // Today's count and amount for the Compras header: only the total column of today's sales.
    totals ? supabaseRequest(`shop_purchases?select=total&occurred_at=gte.${encodeURIComponent(argentinaDayStart(0))}&limit=${TOTALS_CAP}`) : null,
  ]);
  const list = rows || [];
  const last = list[PAGE_SIZE - 1];
  return {
    sales: list.slice(0, PAGE_SIZE).map(summaryFromRow),
    next: list.length > PAGE_SIZE && last ? { before: last.occurred_at, beforeId: last.id } : null,
    ...(today ? { today: { count: today.length, total: today.reduce((sum, row) => sum + (Number(row.total) || 0), 0) } } : {}),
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

// Movimientos: counter sales (summary only) and stock arrivals, merged newest first, one page at a time.
// Both tables are asked for one page older than the cursor; the merged page keeps the newest 25 and the
// next cursor is the timestamp of the last one shown.
export async function getShopMovements({ before = '' } = {}) {
  requireDatabase();
  const cursor = cursorFilter(before, '');
  const page = `order=occurred_at.desc&limit=${PAGE_SIZE + 1}${cursor ? `&${cursor}` : ''}`;
  const [purchases, stockResult] = await Promise.all([
    supabaseRequest(`shop_purchases?select=${LIST_FIELDS}&${page}`),
    supabaseRequest(`shop_stock_movements?select=${STOCK_FIELDS}&${page}`)
      .then(rows => ({ rows: rows || [], available: true }))
      .catch(error => {
        if (error.status === 404 && /shop_stock_movements|PGRST205/i.test(error.message)) return { rows: [], available: false };
        throw error;
      }),
  ]);
  const merged = [
    ...(purchases || []).map(row => ({ ...summaryFromRow(row), kind: 'purchase', rawAt: row.occurred_at })),
    ...stockResult.rows.map(row => ({
      id: `stock-${row.id}`,
      kind: 'stock',
      at: row.occurred_at,
      rawAt: row.occurred_at,
      barcode: row.barcode,
      name: row.product_name,
      previousStock: Number(row.previous_stock) || 0,
      newStock: Number(row.new_stock) || 0,
      quantityAdded: Number(row.quantity_added) || 0,
    })),
  ].sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());
  const shown = merged.slice(0, PAGE_SIZE);
  const more = merged.length > PAGE_SIZE || (purchases || []).length > PAGE_SIZE || stockResult.rows.length > PAGE_SIZE;
  return {
    movements: shown.map(({ rawAt, ...movement }) => movement),
    next: more && shown.length ? { before: shown[shown.length - 1].rawAt } : null,
    stockTrackingAvailable: stockResult.available,
  };
}
