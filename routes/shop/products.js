import { shopAccessResponse } from '../../lib/shop-auth.js';
import { deleteShopProduct, resetShopInventory, saveShopProduct, setShopProductImage } from '../../lib/shop-data.js';
import { requestOffersNotice } from '../../lib/web-orders.js';

export async function POST(request) {
  const denied = shopAccessResponse(request);
  if (denied) return denied;
  let input;
  try { input = await request.json(); } catch { return Response.json({ error: 'El cuerpo debe ser JSON.' }, { status: 400 }); }
  try {
    // "Poner foto" changes only image_url, so a stale screen can never overwrite stock or price.
    if (input?.action === 'image') {
      const product = await setShopProductImage(input);
      return Response.json({ product }, { headers: { 'Cache-Control': 'no-store' } });
    }
    const { product, newOffer } = await saveShopProduct(input);
    // New or lower offer: the shop sends "Hay nuevas ofertas" (max. once a day). Never fails the save.
    const offersNotice = newOffer ? await requestOffersNotice() : undefined;
    return Response.json({ product, ...(offersNotice ? { offersNotice } : {}) }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return Response.json({ error: error.message || 'No se pudo guardar el producto. Probá de nuevo.' }, { status: error.status || 502, headers: { 'Cache-Control': 'no-store' } });
  }
}

export async function DELETE(request) {
  const denied = shopAccessResponse(request);
  if (denied) return denied;
  try {
    const barcode = new URL(request.url).searchParams.get('barcode');
    if (barcode !== null) {
      const deleted = await deleteShopProduct(barcode);
      return Response.json({ ok: true, ...deleted }, { headers: { 'Cache-Control': 'no-store' } });
    }
    await resetShopInventory();
    return Response.json({ ok: true }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return Response.json({ error: error.message || 'No se pudieron reiniciar los precios.' }, { status: error.status || 502, headers: { 'Cache-Control': 'no-store' } });
  }
}
