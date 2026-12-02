// One sale with its items, asked for only when it is opened and kept in memory afterwards:
// a registered sale never changes, so opening it again costs no request.
const saleCache = new Map();

export function rememberSale(sale) {
  if (sale?.id && Array.isArray(sale.items)) saleCache.set(sale.id, sale);
}

export function cachedSale(id) {
  return saleCache.get(id) || null;
}

export async function loadSale(request, id) {
  const cached = saleCache.get(id);
  if (cached) return cached;
  const { sale } = await request(`/api/shop/sales?id=${encodeURIComponent(id)}`);
  rememberSale(sale);
  return sale;
}
