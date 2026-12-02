'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { findStockPrendaDirect, patchStockQuantityAtomically } = require('./server').__ventasRowStorageTestHelpers;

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
