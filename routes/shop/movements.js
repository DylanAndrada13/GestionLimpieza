import { shopAccessResponse } from '../../lib/shop-auth.js';
import { getShopMovements } from '../../lib/shop-sales.js';

export async function GET(request) {
  const denied = shopAccessResponse(request);
  if (denied) return denied;
  try {
    return Response.json(await getShopMovements({ before: new URL(request.url).searchParams.get('before') || '' }), { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return Response.json({ error: error.message || 'No se pudieron cargar los movimientos del local.' }, { status: error.status || 502, headers: { 'Cache-Control': 'no-store' } });
  }
}
