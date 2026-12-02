import { shopAccessResponse } from '../../lib/shop-auth.js';
import { recordShopPurchase } from '../../lib/shop-data.js';
import { listShopSales } from '../../lib/shop-sales.js';

export async function GET(request) {
  const denied = shopAccessResponse(request);
  if (denied) return denied;
  try {
    // Compras history in Modo venta: one page of sale summaries (no items) plus today's count and total.
    const params = new URL(request.url).searchParams;
    const { sales, next, today } = await listShopSales({ range: 'all', before: params.get('before') || '', beforeId: params.get('beforeId') || '', totals: !params.get('before') });
    return Response.json({ purchases: sales, next, today }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return Response.json({ error: error.message || 'No se pudieron cargar las compras.' }, { status: error.status || 502, headers: { 'Cache-Control': 'no-store' } });
  }
}

export async function POST(request) {
  const denied = shopAccessResponse(request);
  if (denied) return denied;
  let input;
  try { input = await request.json(); } catch { return Response.json({ error: 'El cuerpo debe ser JSON.' }, { status: 400 }); }
  try {
    return Response.json(await recordShopPurchase(input.items), { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return Response.json({ error: error.message || 'No se pudo registrar la compra. Probá de nuevo.' }, { status: error.status || 502, headers: { 'Cache-Control': 'no-store' } });
  }
}
