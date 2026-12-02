'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { findStockPrendaDirect, patchStockQuantityAtomically } = require('./server').__ventasRowStorageTestHelpers;

test('Andreani only sends selected, linked orders in Armado to packing; no Excel action', async () => {
  const source = fs.readFileSync(path.join(__dirname, 'public/app.js'), 'utf8');
  const html = fs.readFileSync(path.join(__dirname, 'public/index.html'), 'utf8');
  const selected = { id: 'selected', storeOrderId: '11', shippingCompany: 'Andreani', status: 'armado' };
  const unselected = { ...selected, id: 'unselected', storeOrderId: '12' };
  const other = [
    { ...selected, id: 'flux', storeOrderId: '13', shippingCompany: 'Flux' },
    { ...selected, id: 'preparing', storeOrderId: '14', status: 'preparacion' },
    { ...selected, id: 'manual', storeOrderId: '' }
  ];
  const requests = [];
  const context = vm.createContext({
    orders: [selected, unselected, ...other], exchanges: [],
    normalize: value => String(value || '').toLowerCase(),
    packSelectedAndreani: { disabled: false, textContent: 'Pack' },
    setButtonSaving() {}, touchOrder: order => order, save() {}, flushRemoteSaveNow() {},
    andreaniSelectList: { querySelector: () => null },
    CSS: { escape: value => value }, window: { alert() {} },
    fetch: async (url, request) => {
      requests.push([url, request.method, JSON.parse(request.body)]);
      return { json: async () => ({ results: [{ orderId: '11', success: true }] }) };
    }
  });
  vm.runInContext(
    source.slice(source.indexOf('function canPackAndreaniOrder('), source.indexOf('function openAndreaniLabelsDialog(')) +
    source.slice(source.indexOf('async function packAndreaniOrders('), source.indexOf('function fluxCandidateOrders(')),
    context
  );
  assert.deepEqual(Array.from(context.andreaniCandidateOrders(), order => order.id), ['selected', 'unselected']);
  await context.packAndreaniOrders([selected, ...other]);
  assert.deepEqual(requests, [['api/tiendanube/orders/pack', 'POST', { orderIds: ['11'] }]]);
  assert.ok(context.orders[0].tiendanubePackedAt);
  assert.equal(context.orders[0].status, 'armado');
  assert.doesNotMatch(html, /id="downloadSelectedAndreani"/);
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
