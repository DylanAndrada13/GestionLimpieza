import { sharedCatalogConfigured, supabaseCount, supabaseRequest } from './shared-catalog.js';

const BASE_FIELDS = 'barcode,barcodes,name,brand,category,quantity,image_url,price,stock,updated_at';
// offer_price comes from the offers migration (tienda: 202612020001_product_offers.sql). Until it runs,
// gestión keeps working without offers and checks again every 10 minutes.
let offersMissingUntil = 0;
const offersReady = () => Date.now() >= offersMissingUntil;
const productFields = () => (offersReady() ? `${BASE_FIELDS},offer_price` : BASE_FIELDS);
const isMissingOfferColumn = error => /offer_price/i.test(error?.message || '') && [400, 404].includes(error?.status);
async function withOffers(run) {
  try { return await run(productFields()); }
  catch (error) {
    if (!offersReady() || !isMissingOfferColumn(error)) throw error;
    offersMissingUntil = Date.now() + 10 * 60 * 1000;
    return run(BASE_FIELDS);
  }
}
const offerMissingError = () => Object.assign(new Error('Para cargar ofertas falta ejecutar el SQL de ofertas en Supabase (202612020001_product_offers.sql).'), { status: 503 });

const requireDatabase = () => {
  if (!sharedCatalogConfigured()) throw Object.assign(new Error('El servicio del local no está configurado. Avisá al responsable.'), { status: 503 });
};

// Counter sale price: the offer when it is above 0 and below the base price (same rule as the shop
// and as record_shop_purchase in supabase/migrations/20261202_purchase_offers.sql).
const salePriceOf = row => {
  const base = Number(row.price) || 0;
  const offer = Number(row.offer_price) || 0;
  return offer > 0 && offer < base ? offer : base;
};

export const productFromRow = row => ({
  barcode: row.barcode,
  barcodes: Array.isArray(row.barcodes) && row.barcodes.length ? row.barcodes : [row.barcode],
  name: row.name,
  brand: row.brand || '',
  category: row.category || '',
  quantity: row.quantity || '',
  image: row.image_url || '',
  price: Number(row.price) || 0,
  offerPrice: Number(row.offer_price) > 0 ? Number(row.offer_price) : null,
  stock: Number(row.stock) || 0,
  source: 'Mi inventario',
  updatedAt: row.updated_at,
});

async function fetchShopProducts() {
  // PostgREST recorta cada respuesta a la cantidad máxima configurada en el
  // proyecto. Se pide por páginas para no perder productos en inventarios grandes.
  const pageSize = 1000;
  const products = [];
  for (let offset = 0; ; offset += pageSize) {
    const page = await withOffers(fields => supabaseRequest(`shop_products?select=${fields}&order=name.asc,barcode.asc&limit=${pageSize}&offset=${offset}`));
    if (!Array.isArray(page) || page.length === 0) break;
    products.push(...page);
    if (page.length < pageSize) break;
  }
  return products;
}

const purchaseFromRow = row => ({
  id: row.id,
  at: row.occurred_at,
  total: Number(row.total) || 0,
  units: Number(row.units) || 0,
  items: Array.isArray(row.items) ? row.items : [],
});

const scanFromRow = row => ({ barcode: row.barcode, at: row.scanned_at, found: row.found, name: row.name || '' });

export async function getShopState() {
  requireDatabase();
  const [products, cart] = await Promise.all([
    fetchShopProducts(),
    supabaseRequest('shop_cart?select=items&id=eq.current&limit=1'),
  ]);
  return {
    catalog: products.map(productFromRow),
    cart: Array.isArray(cart?.[0]?.items) ? cart[0].items : [],
  };
}

// Small fingerprint of the inventory: product count, last product edit and last online-order change
// (online orders move stock without touching shop_products.updated_at). Three tiny queries instead
// of downloading the whole catalog, so the apps only reload products when something changed.
export async function getShopVersion() {
  requireDatabase();
  const [count, lastProduct, lastOrder, lastPurchase] = await Promise.all([
    supabaseCount('shop_products'),
    supabaseRequest('shop_products?select=updated_at&order=updated_at.desc.nullslast&limit=1'),
    supabaseRequest('web_orders?select=updated_at&order=updated_at.desc&limit=1').catch(() => []),
    supabaseRequest('shop_purchases?select=occurred_at&order=occurred_at.desc&limit=1').catch(() => []),
  ]);
  return { version: [count, lastProduct?.[0]?.updated_at || '', lastOrder?.[0]?.updated_at || '', lastPurchase?.[0]?.occurred_at || ''].join('|') };
}

export async function getShopHistory() {
  requireDatabase();
  const rows = await supabaseRequest('shop_scan_history?select=barcode,scanned_at,found,name&order=scanned_at.desc&limit=24');
  return (rows || []).map(scanFromRow);
}

export async function saveShopProduct(input) {
  requireDatabase();
  const barcode = String(input?.barcode || '').replace(/\s/g, '');
  const name = String(input?.name || '').trim();
  const price = Number(input?.price);
  const stock = Math.floor(Number(input?.stock));
  if (!/^\d{8,14}$/.test(barcode)) throw Object.assign(new Error('Ingresá un código de barras válido.'), { status: 400 });
  if (name.length < 2) throw Object.assign(new Error('Ingresá el nombre del producto.'), { status: 400 });
  if (!Number.isFinite(price) || price < 0 || price > 99_999_999.99 || !Number.isFinite(stock) || stock < 0 || stock > 1_000_000) {
    throw Object.assign(new Error('El precio y el stock deben ser valores válidos.'), { status: 400 });
  }
  // Offer price is optional. Only sent when the form includes it, so an older screen never clears an offer.
  const offerGiven = input && Object.prototype.hasOwnProperty.call(input, 'offerPrice');
  const offerRaw = offerGiven && input.offerPrice !== null && input.offerPrice !== '' ? Number(input.offerPrice) : null;
  const offerPrice = offerRaw === null ? null : Math.round(offerRaw * 100) / 100;
  if (offerPrice !== null && (!Number.isFinite(offerPrice) || offerPrice <= 0)) {
    throw Object.assign(new Error('El precio de oferta no es válido. Dejalo vacío si no hay oferta.'), { status: 400 });
  }
  if (offerPrice !== null && !(offerPrice < Math.round(price * 100) / 100)) {
    throw Object.assign(new Error('El precio de oferta tiene que ser menor al precio base.'), { status: 400 });
  }
  const barcodes = [...new Set([barcode, ...(Array.isArray(input.barcodes) ? input.barcodes : [])].map(String).filter(code => /^\d{8,14}$/.test(code)))].slice(0, 50);
  if (barcodes.length > 1) {
    const codeList = barcodes.join(',');
    const [primaryConflicts, aliasConflicts] = await Promise.all([
      supabaseRequest(`shop_products?select=barcode&barcode=in.(${codeList})&barcode=neq.${barcode}`),
      supabaseRequest(`shop_products?select=barcode&barcodes=ov.${encodeURIComponent(`{${codeList}}`)}&barcode=neq.${barcode}`),
    ]);
    if ((primaryConflicts || []).length || (aliasConflicts || []).length) {
      throw Object.assign(new Error('Ese código ya está asociado a otro producto del inventario.'), { status: 409 });
    }
  }
  // Previous offer, read only when an offer is being saved, to know whether it is new (for the daily notice).
  let previousOffer = null;
  if (offerPrice !== null) {
    try {
      const before = await supabaseRequest(`shop_products?select=offer_price&barcode=eq.${barcode}&limit=1`);
      previousOffer = Number(before?.[0]?.offer_price) > 0 ? Number(before[0].offer_price) : null;
    } catch (error) {
      if (isMissingOfferColumn(error)) throw offerMissingError();
      throw error;
    }
  }
  const row = {
      barcode,
      barcodes,
      name: name.slice(0, 180),
      brand: String(input.brand || '').trim().slice(0, 100),
      category: String(input.category || '').trim().slice(0, 100),
      quantity: String(input.quantity || '').trim().slice(0, 80),
      image_url: String(input.image || '').trim().slice(0, 1500) || null,
      price: Math.round(price * 100) / 100,
      stock,
      updated_at: new Date().toISOString(),
      ...(offerGiven ? { offer_price: offerPrice } : {}),
  };
  const upsert = body => supabaseRequest('shop_products?on_conflict=barcode', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
    body: JSON.stringify(body),
  });
  let rows;
  try { rows = await upsert(row); }
  catch (error) {
    if (!offerGiven || !isMissingOfferColumn(error)) throw error;
    if (offerPrice !== null) throw offerMissingError();
    // No offer typed and the column does not exist yet: save the product as before.
    const { offer_price: _skip, ...withoutOffer } = row;
    rows = await upsert(withoutOffer);
  }
  const product = productFromRow(rows[0]);
  // A new offer, or a lower one, asks the shop for the "Hay nuevas ofertas" notice (max. once a day).
  const newOffer = offerPrice !== null && (previousOffer === null || offerPrice < previousOffer);
  return { product, newOffer };
}

// Sets or clears only the photo of one product. Stock, price and the other columns are not sent.
export async function setShopProductImage(input) {
  requireDatabase();
  const barcode = String(input?.barcode || '').replace(/\s/g, '');
  const image = String(input?.image || '').trim().slice(0, 1500);
  if (!/^\d{8,14}$/.test(barcode)) throw Object.assign(new Error('Código de barras no válido.'), { status: 400 });
  if (image && !/^https:\/\/[^\s]+$/i.test(image)) throw Object.assign(new Error('La foto tiene que ser una dirección que empiece con https://'), { status: 400 });
  const rows = await withOffers(fields => supabaseRequest(`shop_products?barcode=eq.${encodeURIComponent(barcode)}&select=${fields}`, {
    method: 'PATCH',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify({ image_url: image || null, updated_at: new Date().toISOString() }),
  }));
  if (!Array.isArray(rows) || !rows[0]) throw Object.assign(new Error('No encontramos ese producto. Actualizá la lista.'), { status: 404 });
  return productFromRow(rows[0]);
}

export async function deleteShopProduct(barcodeInput) {
  requireDatabase();
  const barcode = String(barcodeInput || '').trim();
  if (!/^\d{8,14}$/.test(barcode)) throw Object.assign(new Error('El código de barras del producto no es válido.'), { status: 400 });
  const query = new URLSearchParams({ barcode: `eq.${barcode}`, select: 'barcode' });
  const deleted = await supabaseRequest(`shop_products?${query}`, {
    method: 'DELETE',
    headers: { Prefer: 'return=representation' },
  });
  if (!Array.isArray(deleted) || deleted.length === 0) {
    throw Object.assign(new Error('No se encontró un producto del inventario con ese código de barras.'), { status: 404 });
  }
  return { barcode: deleted[0].barcode };
}

export async function resetShopInventory() {
  requireDatabase();
  await supabaseRequest('shop_products?barcode=not.is.null', {
    method: 'PATCH',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({ price: 0, updated_at: new Date().toISOString() }),
  });
}

export async function saveShopCart(inputItems) {
  requireDatabase();
  if (!Array.isArray(inputItems) || inputItems.length > 200) throw Object.assign(new Error('El carrito tiene demasiados productos.'), { status: 400 });
  const items = inputItems.map(item => ({
    barcode: String(item?.barcode || ''),
    name: String(item?.name || 'Producto').slice(0, 180),
    brand: String(item?.brand || '').slice(0, 100),
    quantity: String(item?.quantity || '').slice(0, 80),
    image: String(item?.image || '').slice(0, 1500),
    price: Math.max(0, Number(item?.price) || 0),
    ...(Number(item?.regularPrice) > Number(item?.price) ? { regularPrice: Number(item.regularPrice), onSale: true } : {}),
    stock: Math.max(0, Math.floor(Number(item?.stock) || 0)),
    qty: Math.max(1, Math.floor(Number(item?.qty) || 1)),
  }));
  if (items.some(item => !/^\d{8,14}$/.test(item.barcode))) throw Object.assign(new Error('La compra contiene un código de barras inválido.'), { status: 400 });
  await supabaseRequest('shop_cart?on_conflict=id', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify({ id: 'current', items, updated_at: new Date().toISOString() }),
  });
  return items;
}

export async function recordShopScan(input) {
  requireDatabase();
  const barcode = String(input?.barcode || '').replace(/\s/g, '');
  if (!/^\d{8,14}$/.test(barcode)) throw Object.assign(new Error('Código de barras inválido.'), { status: 400 });
  const rows = await supabaseRequest('shop_scan_history?on_conflict=barcode', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
    body: JSON.stringify({ barcode, scanned_at: new Date().toISOString(), found: input.found ?? null, name: String(input.name || '').slice(0, 180) }),
  });
  return scanFromRow(rows[0]);
}

export async function clearShopHistory() {
  requireDatabase();
  await supabaseRequest('shop_scan_history?barcode=not.is.null', { method: 'DELETE' });
}

async function findShopProductsByBarcodes(codes) {
  const unique = [...new Set(codes)];
  const [primary, aliases] = await withOffers(fields => {
    const select = fields.replace(',updated_at', '');
    return Promise.all([
      supabaseRequest(`shop_products?select=${select}&barcode=in.(${unique.join(',')})`),
      supabaseRequest(`shop_products?select=${select}&barcodes=ov.${encodeURIComponent(`{${unique.join(',')}}`)}`),
    ]);
  });
  const products = new Map();
  for (const row of [...(primary || []), ...(aliases || [])]) products.set(row.barcode, row);
  return [...products.values()];
}

function purchaseError(message, status = 409) {
  return Object.assign(new Error(message), { status });
}

export async function recordShopPurchase(inputItems) {
  requireDatabase();
  if (!Array.isArray(inputItems) || inputItems.length === 0 || inputItems.length > 200) {
    throw purchaseError('La compra no tiene productos válidos.', 400);
  }

  const requested = new Map();
  for (const raw of inputItems) {
    const barcode = String(raw?.barcode || '').replace(/\s/g, '');
    const qty = Number(raw?.qty);
    if (!/^\d{8,14}$/.test(barcode)) throw purchaseError('Hay un código de barras inválido en la compra.', 400);
    if (!Number.isInteger(qty) || qty < 1 || qty > 100_000) throw purchaseError('Hay una cantidad inválida en la compra.', 400);
    requested.set(barcode, (requested.get(barcode) || 0) + qty);
  }
  if ([...requested.values()].some(qty => qty > 100_000)) throw purchaseError('Hay una cantidad inválida en la compra.', 400);

  const products = await findShopProductsByBarcodes([...requested.keys()]);
  const byBarcode = new Map(products.map(product => [product.barcode, product]));
  const aliasOwners = new Map();
  for (const product of products) {
    for (const code of (Array.isArray(product.barcodes) ? product.barcodes : [])) {
      const owners = aliasOwners.get(code) || new Set();
      owners.add(product.barcode);
      aliasOwners.set(code, owners);
    }
  }
  const resolveProduct = code => {
    if (byBarcode.has(code)) return byBarcode.get(code);
    const owners = aliasOwners.get(code);
    return owners?.size === 1 ? byBarcode.get([...owners][0]) : null;
  };

  const lines = new Map();
  for (const [barcode, qty] of requested) {
    const product = resolveProduct(barcode);
    if (!product) {
      throw purchaseError(`El producto con código ${barcode} no está en el inventario. Agregalo antes de venderlo.`, 409);
    }
    const line = lines.get(product.barcode) || { product, qty: 0 };
    line.qty += qty;
    lines.set(product.barcode, line);
  }

  for (const { product, qty } of lines.values()) {
    const stock = Math.max(0, Number(product.stock) || 0);
    if (stock < qty) {
      throw purchaseError(`No hay stock suficiente de “${product.name}”. Quedan ${stock} unidad${stock === 1 ? '' : 'es'}.`, 409);
    }
  }

  const items = [...lines.values()].map(({ product, qty }) => ({
    barcode: product.barcode,
    name: String(product.name || 'Producto').slice(0, 180),
    brand: String(product.brand || '').slice(0, 100),
    quantity: String(product.quantity || '').slice(0, 80),
    image: String(product.image_url || '').slice(0, 1500),
    price: Math.round(salePriceOf(product) * 100) / 100,
    qty,
  }));

  let purchase;
  try {
    purchase = await supabaseRequest('rpc/record_shop_purchase', { method: 'POST', body: JSON.stringify({ p_items: items }) });
  } catch (error) {
    if (/insufficient stock/i.test(error.message || '')) {
      throw purchaseError('El stock cambió mientras se registraba la compra. Revisá la compra y volvé a intentar.', 409);
    }
    if (/product not found/i.test(error.message || '')) {
      throw purchaseError('Uno de los productos ya no está en el inventario. Actualizá la compra y volvé a intentar.', 409);
    }
    if (/ambiguous barcode/i.test(error.message || '')) {
      throw purchaseError('Hay un código de barras repetido en el inventario. Revisalo antes de vender.', 409);
    }
    if (/invalid purchase|purchase total/i.test(error.message || '')) {
      throw purchaseError('Los datos de la compra no son válidos. Revisá las cantidades y volvé a intentar.', 400);
    }
    throw error;
  }
  if (!purchase) throw purchaseError('No se pudo confirmar la compra. Probá de nuevo.', 502);
  return { purchase: purchaseFromRow(purchase) };
}
