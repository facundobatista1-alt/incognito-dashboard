'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const appServer = require('./server');
const { findStockPrendaDirect, patchStockQuantityAtomically } = appServer.__ventasRowStorageTestHelpers;

test('IGNT reads order variant values and falls back to the exact catalog variant', () => {
  const tn = require('./tiendanube');
  const product = { id: 30, product_id: 99, variant_id: 12, sku: 'Jog-Sastrero', name: 'Jogger', price: 5000 };
  const details = { 99: {
    attributes: [{ es: 'Color' }, { es: 'Talle' }],
    variants: [{ id: 11, values: [{ es: 'Azul' }, { es: '46' }] }, { id: 12, values: [{ es: 'Negro' }, { es: '42' }] }]
  } };
  const item = (extra, catalog = details) => tn.normalizeOrder({ id: 123, products: [{ ...product, ...extra }] }, undefined, catalog).items[0];
  assert.equal(item({ variant_values: ['Negro', '40'] }).size, '40');
  assert.equal(item({ variant_values: [{ es: 'Negro' }, { es: 'S/M' }] }).size, 'S/M');
  assert.equal(item({}).size, '42');
  assert.equal(item({ variant_id: 555 }).size, '');
  assert.equal(item({ name: 'Jogger (Negro, 38)' }, {}).size, '38');
  assert.equal(item({ option1: 'Negro', option2: 'XL' }, {}).size, 'XL');
});

test('Reimport fills only unambiguous missing sizes without replacing order items', () => {
  const source = fs.readFileSync(path.join(__dirname, 'public/app.js'), 'utf8');
  const context = vm.createContext({
    normalize: v => String(v || '').toLowerCase(),
    touchOrder: o => ({ ...o, updatedAt: 'updated' }),
    orderItems: o => o.items
  });
  vm.runInContext(source.slice(source.indexOf('function recoverImportedSizes('), source.indexOf('async function importStoreOrders(')), context);
  const order = { status: 'preparacion', items: [
    { sourceItemId: '1', sku: 'Jog', size: '', color: 'Negro', picked: true },
    { sourceItemId: '2', sku: 'Jog', size: 'L', color: 'Negro' }
  ] };
  const imported = { items: [{ ...order.items[1], size: 'XL' }, { ...order.items[0], size: '42' }] };
  const updated = context.recoverImportedSizes(order, imported);
  assert.equal(updated.status, 'preparacion');
  assert.equal(updated.items[0].size, '42');
  assert.equal(updated.items[0].picked, true);
  assert.equal(updated.items[1].size, 'L');
  assert.equal(context.recoverImportedSizes(order, { items: [...imported.items, { ...order.items[0], size: '44' }] }), order);
});

test('Despachar en IGNT actualiza solo pedidos Flux seleccionados y deja los rechazados en Rotulado', async () => {
  const source = fs.readFileSync(path.join(__dirname, 'public/app.js'), 'utf8');
  const makeOrder = (id, shippingCompany) => ({ id, shippingCompany, storeOrderId: id, status: 'rotulado' });
  const requests = [];
  const alerts = [];
  let saved;
  const context = vm.createContext({
    orders: [makeOrder('1', 'Flux'), makeOrder('2', 'Flux'), makeOrder('3', 'Andreani'), makeOrder('4', 'Flux')],
    exchanges: [],
    bulkLabelList: { querySelectorAll: selector => selector.includes('checked') ? ['1', '2', '3'].map(value => ({ value })) : [] },
    bulkLabelDialog: { close() {} },
    window: { alert: message => alerts.push(message) },
    normalize: value => String(value || '').toLowerCase(),
    orderLabel: order => order.id,
    trackingLinkForOrder: () => '',
    touchOrder: order => order, saveLocalOnly() {}, render() {},
    refreshRemoteState: async () => {},
    saveAppStatePatchNow: async patch => { saved = patch; },
    fetch: async (url, request) => {
      requests.push([url, JSON.parse(request.body)]);
      return { json: async () => ({ results: [{ orderId: '1', success: true }, { orderId: '2', success: false, error: 'Rechazado' }] }) };
    }
  });
  vm.runInContext(source.slice(source.indexOf('async function dispatchSelectedOrdersInTiendanube('), source.indexOf('function splitStreetAndNumber(')), context);
  await context.confirmBulkLabelMove();
  assert.deepEqual(requests.map(([url, body]) => [url, body.orders.map(o => o.orderId)]), [['api/tiendanube/orders/dispatch', ['1', '2']]]);
  assert.deepEqual(Array.from(context.orders, o => o.status), ['despachado', 'rotulado', 'despachado', 'rotulado']);
  assert.deepEqual(Array.from(saved.orders, o => o.id), ['1', '3']);
  assert.match(alerts[0], /2: Rechazado/);
});

for (const [appName, brand] of [['ventas', 'Bless Store'], ['ventas-ignt', 'IGNT']]) {
test(`A definir y Preparacion en ${appName} abren WhatsApp manual con la marca correcta`, () => {
  const source = fs.readFileSync(path.join(__dirname, '..', appName, 'public/app.js'), 'utf8');
  const context = vm.createContext({ escapeHtml: value => value });
  for (const [start, end] of [
    ['function renderOrderContactWhatsapp(', 'function isPayOnDeliveryAndreani('],
    ['function orderContactWhatsappUrl(', 'function confirmationOrderNumber('],
    ['function whatsappPhoneNumber(', 'function trackingCodeForUrl(']
  ]) vm.runInContext(source.slice(source.indexOf(start), source.indexOf(end)), context);
  const order = { id: 'test', status: 'definir', customer: 'Leonel Alvarez Tolosa',
    storeOrderNumber: '11023', internalOrderNumber: '9', customerPhone: '11 5555-0100' };
  const url = new URL(context.orderContactWhatsappUrl(order));
  assert.equal(url.origin + url.pathname, 'https://wa.me/5491155550100');
  assert.equal(url.searchParams.get('text'), `Hola Leonel Alvarez Tolosa, te escribo en relaci\u00f3n a tu pedido n\u00ba11023 en ${brand}`);
  const html = context.renderOrderContactWhatsapp(order);
  assert.match(html, /href="https:\/\/wa\.me\//);
  assert.doesNotMatch(html, /data-send-confirmation-whatsapp/);
  assert.equal(context.renderOrderContactWhatsapp({ ...order, storeOrderNumber: '' }), '');
  assert.equal(context.renderOrderContactWhatsapp({ ...order, status: 'preparacion' }), html);
  assert.equal(context.renderOrderContactWhatsapp({ ...order, status: 'despachado' }), '');
  assert.doesNotMatch(source, /sendConfirmationWhatsapp|data-send-confirmation-whatsapp/);
});
}

test('IGNT records Mercado Pago in MP FB pending release with a consultable payment ID', () => {
  const { buildEnv } = require('./ignt-env');
  const env = buildEnv({ CONTABLE_SUPABASE_URL: 'https://contable.test', CONTABLE_SUPABASE_SERVICE_ROLE_KEY: 'test' });
  assert.equal(env.CONTABLE_SUPABASE_URL, 'https://contable.test');
  assert.equal(env.CONTABLE_SUPABASE_SERVICE_ROLE_KEY, 'test');
  const input = {
    orderId: 'ignt-test', internalNumber: '1', customer: 'Cliente de prueba',
    paymentMethod: 'Mercado Pago', grossAmount: 54099, date: '2026-12-02', paymentId: '123456789'
  };
  const [row] = appServer.locals.buildContableMpSalesTransactions([input]);
  assert.equal(row.cuenta, 'MP FB');
  assert.equal(row.nro_interno, '1');
  assert.equal(row.ingreso, 0);
  assert.equal(row.pendiente, true);
  assert.equal(row.descripcion, 'Cliente de prueba IGNT | 123456789');
  assert.match(row.id, /^ventas_ignt_mp_/);
  assert.equal(appServer.locals.buildContableMpSalesTransactions([input])[0].id, row.id);
  assert.throws(() => appServer.locals.buildContableMpSalesTransactions([{ ...input, paymentId: '' }]), /Falta el ID de pago/);
  const contable = fs.readFileSync(path.join(__dirname, '../contable/public/index.html'), 'utf8');
  const context = vm.createContext({ stripCashMeta: value => value });
  vm.runInContext(contable.slice(contable.indexOf('function parseTxIdMP('), contable.indexOf('function getMpReleaseApiUrl(')), context);
  assert.equal(context.parseTxIdMP(row.descripcion).txId, '123456789');
});

test('A convenir routes to pending Flux only when the payment is cash on delivery', () => {
  const tn = require('./tiendanube');
  const raw = { id: 99, number: 11, shipping_option: 'Envio a convenir', payment_method: 'cash_on_delivery' };
  assert.equal(tn.normalizeOrder(raw).shippingCompany, 'Flux');
  assert.equal(tn.normalizeOrder({ ...raw, payment_method: 'bank_transfer' }).shippingCompany, 'Envio a convenir');
  const row = appServer.locals.buildContableSalesTransaction({
    orderId: 'flux-test', internalNumber: '1', paymentMethod: 'Abonar al recibir', date: '2026-12-02'
  });
  assert.equal(row.cuenta, 'Flux');
  assert.equal(row.pendiente, true);
  assert.equal(row.ingreso, 0);
  assert.equal(row.nro_interno, 'IGNT-1');
  assert.match(row.id, /^ventas_ignt_/);
});

test('IGNT shares Flux configuration without sharing the Incognito store or WhatsApp', () => {
  const { buildEnv } = require('./ignt-env');
  const env = buildEnv({
    FLUX_API_TOKEN: 'shared', FLUX_EMPRESA_TOKEN: 'company', FLUX_ID_EMPRESA: '7',
    IGNT_VENTAS_FLUX_API_TOKEN: 'ignored', IGNT_VENTAS_FLUX_COMPANY_ID: 'ignored',
    TIENDANUBE_STORE_ID: '88', IGNT_TIENDANUBE_STORE_ID: '77',
    WHATSAPP_ACCESS_TOKEN: 'private'
  });
  assert.equal(env.FLUX_API_TOKEN, 'shared');
  assert.equal(env.FLUX_EMPRESA_TOKEN, 'company');
  assert.equal(env.FLUX_ID_EMPRESA, '7');
  assert.equal(env.FLUX_COMPANY_ID, undefined);
  assert.equal(env.TIENDANUBE_STORE_ID, '77');
  assert.equal(env.WHATSAPP_ACCESS_TOKEN, undefined);
});

test('Flux receives a distinct IGNT reference, local phone and the original destination and collection', () => {
  const app = fs.readFileSync(path.join(__dirname, 'public/app.js'), 'utf8');
  const server = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
  const context = vm.createContext({
    normalize: input => String(input || '').toLowerCase(),
    splitStreetAndNumber: order => order.shippingAddress,
    correctedFluxLocality: order => order.shippingAddress.city,
    orderItems: order => order.items,
    moneyValue: value => Number(value || 0),
    fluxIsReverseLogistics: () => false,
    logisticsOrderNotes: () => 'Nota del pedido',
    fluxPostalCode: () => '1614', fluxProvince: () => 'Buenos Aires',
    formatFluxDate: () => '02/12/2026',
    firstNonEmpty: (...values) => values.find(value => value !== '' && value != null) ?? '',
    fluxDateForExternalApi: value => value,
    FLUX_API_TOKEN: 'mock', FLUX_COMPANY_ID: '7'
  });
  vm.runInContext(
    app.slice(app.indexOf('function fluxShipmentFromOrder('), app.indexOf('async function sendFluxShipments(')) +
    server.slice(server.indexOf('function igntFluxShipment('), server.indexOf('async function callFluxExternalApi(')),
    context
  );
  const order = {
    id: 'local', internalOrderNumber: '12', storeOrderId: '345', paymentMethod: 'Abonar al recibir',
    items: [{ salePrice: 13000, quantity: 2 }], shippingValue: 4000,
    customer: 'Cliente IGNT', customerPhone: '+54 9 11 5555-0100',
    shippingAddress: { street: 'Calle', number: '15', city: 'Villa de Mayo' }
  };
  const shipment = context.igntFluxShipment(context.fluxShipmentFromOrder(order));
  const payload = context.fluxExternalShipmentPayload(shipment);
  assert.equal(shipment.localOrderId, undefined);
  assert.equal(shipment.idenvio, 'IGNT-12');
  assert.equal(context.igntFluxShipment(shipment).id_venta, 'IGNT-12');
  assert.equal(payload.tracking_number, 'IGNT-12');
  assert.equal(payload.id_venta, 'IGNT-12');
  assert.equal(payload.destination_receiver_name, 'Cliente IGNT');
  assert.equal(payload.destination_receiver_phone, '1155550100');
  assert.equal(payload.enviosDireccionesDestino.localidad, 'Villa de Mayo');
  assert.equal(payload.envioscobranza.valor, 30000);
  const paid = context.igntFluxShipment(context.fluxShipmentFromOrder({ ...order, paymentMethod: 'Mercado Pago' }));
  assert.equal(context.fluxExternalShipmentPayload(paid).envioscobranza, undefined);
});

test('A mixed order uses Incognito for each DTF shirt and IGNT for the jogger', async () => {
  for (const [sku, table, base] of [
    ['Rem-JD-01-Dtf', 'prendas', 'REM-CLAS-DTF'],
    ['Clas-JD-01-Dtf', 'prendas', 'REM-CLAS-DTF'],
    ['Over-IG-01-DTF', 'prendas', 'OVER-CLAS-DTF'],
    ['Jog-Sastrero', 'prendas_ignt', 'Jog-Sastrero']
  ]) {
    const row = { id: 'variant', sku: base, talle: 'M', color: 'Negro', stock: 5 };
    const calls = [];
    const request = async (url, options) => {
      calls.push(options.method);
      assert.equal(url.split('?')[0], table);
      const params = new URLSearchParams(url.split('?')[1]);
      if (options.method === 'GET') {
        assert.equal(params.get('sku'), `ilike.${base}`);
        assert.equal(params.get('talle'), 'ilike.M');
        return { ok: true, data: [row] };
      }
      assert.equal(params.get('stock'), 'eq.5');
      assert.deepEqual(JSON.parse(options.body), { stock: 3 });
      return { ok: true, data: [{ ...row, stock: 3 }] };
    };
    const match = await findStockPrendaDirect({ sku, size: 'M', color: 'Negro' }, request);
    const result = await patchStockQuantityAtomically(match.prenda, 2, { table: match.table, callSupabase: request });
    assert.equal(result.stockNuevo, 3);
    assert.deepEqual(calls, ['GET', 'PATCH']);
  }
});

test('A missing shared shirt never falls back to IGNT or a different SKU', async () => {
  let calls = 0;
  const result = await findStockPrendaDirect({ sku: 'Over-IG-01-DTF', size: 'M', color: 'Gris' }, async (url) => {
    calls += 1;
    assert.match(url, /^prendas\?/);
    return { ok: true, data: [{ sku: 'OVER-CLAS-DTF', talle: 'M', color: 'Negro' }] };
  });
  assert.match(result.error, /Stock Incognito/);
  assert.equal(calls, 1);
});

test('IGNT groups CLAS DTF as classic shirts in the pending list', () => {
  const source = fs.readFileSync(path.join(__dirname, 'public/app.js'), 'utf8');
  const context = vm.createContext({ normalize: value => String(value || '').trim().toLowerCase() });
  vm.runInContext(source.slice(source.indexOf('function pendingProductKey('), source.indexOf('function canonicalPendingText(')), context);
  assert.equal(context.pendingProductLabel({ sku: 'Clas-JD-01-Dtf' }), 'Remeras DTF');
  assert.equal(context.pendingProductKey({ sku: 'Clas-JD-01-3D' }), 'clas-jd-01-3d');
});

test('FB/MV assignment, switch and undo persist the item and its counter movement together', async () => {
  const source = fs.readFileSync(path.join(__dirname, 'public/app.js'), 'utf8');
  let order = { id: 'joana-test', items: [{ sku: 'Clas-IG-01-DTF', quantity: 2 }, { sku: 'Jog-Sastrero', quantity: 1 }] };
  const context = vm.createContext({
    stampCounterEvents: [],
    findOperationalOrder: () => order,
    orderItems: order => order.items,
    updateOperationalOrder: (_id, update) => { order = update(order); },
    touchOrder: order => order,
    syncBackupPrintOwnerForOrder() {},
    saveLocalOnly() {},
    render() {},
    openOrderDetail() {},
    backupRowsForOrder: () => [],
    saveOperationalOrderNow: async (saved, patch) => {
      assert.equal(saved, order);
      assert.equal(patch.stampCounterEvents.length, 1);
      assert.equal(patch.stampCounterEvents[0].resultingOwner, saved.items[0].printOwner);
    }
  });
  for (const [start, end] of [
    ['const STAMP_COUNTER_BASE', 'function backupRowMonth('],
    ['async function setDetailItemPrintOwner(', 'function toggleDetailItemPicked('],
    ['function detailItemPrintOwner(', 'function printedGarmentTextKey('],
    ['function isDtfSku(', 'function orderHasDtfSku(']
  ]) vm.runInContext(source.slice(source.indexOf(start), source.indexOf(end)), context);
  for (const [owner, expected, counts] of [
    ['FB', 'FB', { FB: 2, MV: 0 }],
    ['MV', 'MV', { FB: 0, MV: 2 }],
    ['MV', '', { FB: 0, MV: 0 }]
  ]) {
    assert.equal(await context.setDetailItemPrintOwner(order.id, 0, owner), true);
    assert.equal(order.items[0].printOwner, expected);
    assert.equal(order.items[0].sku, 'Clas-IG-01-DTF');
    assert.deepEqual({ ...context.printStampCounts() }, counts);
  }
  assert.equal(await context.setDetailItemPrintOwner(order.id, 1, 'FB'), false);
});
