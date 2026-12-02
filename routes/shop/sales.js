import { shopAccessResponse } from '../../lib/shop-auth.js';
import { getShopSale, listShopSales } from '../../lib/shop-sales.js';

// GET /api/shop/sales?range=today|7d|all[&before=<occurred_at>&beforeId=<id>]  -> one page of sale summaries
// GET /api/shop/sales?id=<id>                                                   -> one sale with its items
export async function GET(request) {
  const denied = shopAccessResponse(request);
  if (denied) return denied;
  const params = new URL(request.url).searchParams;
  try {
    const id = params.get('id');
    const body = id
      ? { sale: await getShopSale(id) }
      : await listShopSales({ range: params.get('range') || 'today', before: params.get('before') || '', beforeId: params.get('beforeId') || '', totals: params.get('totals') === '1' });
    return Response.json(body, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return Response.json({ error: error.message || 'No se pudieron cargar las ventas.' }, { status: error.status || 502, headers: { 'Cache-Control': 'no-store' } });
  }
}
