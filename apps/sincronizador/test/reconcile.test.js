'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { reconcile, pendingVentasItems } = require('../lib/reconcile');
const { resolveComponents, splitVariantValues } = require('../lib/mapping');

const prendas = [
  { id: 'c1', sku: 'CAMP-SST-AD', modelo: 'SST', talle: 'L', color: 'Negro', stock: 5 },
  { id: 'p1', sku: 'PAN-SST-AD', modelo: 'Pantalón SST', talle: 'L', color: 'Negro', stock: 3 },
  { id: 'b1', sku: 'BER-CLAS-DTF', modelo: 'Bermuda', talle: 'L', color: 'Negro', stock: 1 },
  { id: 'r1', sku: 'REM-CLAS-DTF', modelo: 'Clásica', talle: 'L', color: 'Negro', stock: 40 },
  { id: 'g1', sku: 'GORR-CHAP-JOR', modelo: 'Chapita', talle: 'Único', color: 'Rojo', stock: 2 }
];

function variant(sku, talle, color, stock, extra = {}) {
  return { productId: 'p', productName: sku, variantId: `${sku}-${talle}-${color}`, sku, talle, color, stock, ...extra };
}

function lineFor(result, sku) {
  return result.lines.find((line) => line.sku === sku);
}

test('mapea conjuntos, estampados y excluidos', () => {
  const conjunto = resolveComponents(prendas, 'Con-Sst-Ad', 'L', 'Negro');
  assert.deepStrictEqual(conjunto.components.map((c) => c.prenda.id), ['c1', 'p1']);
  const bermuda = resolveComponents(prendas, 'Ber-CZ-13-01-Dtf', 'L', 'Negro');
  assert.deepStrictEqual(bermuda.components.map((c) => c.prenda.id), ['b1']);
  assert.strictEqual(bermuda.components[0].matchType, 'family');
  assert.ok(resolveComponents(prendas, 'Rem-JD-05-04+JD-05-01-Dtf', 'L', 'Negro').excluded);
  assert.ok(resolveComponents(prendas, 'Gorr-Chap-Jor', 'unico', 'rojo').components);
  assert.ok(resolveComponents(prendas, 'XYZ-123', 'L', 'Negro').error);
});

test('las baggys 3D van a la baggy lisa, sin confundirse con microfibra', () => {
  const conBaggy = [
    ...prendas,
    { id: 'pb', sku: 'PAN-BAG-DTF', modelo: 'Baggy', talle: 'L', color: 'Negro', stock: 4 },
    { id: 'pm', sku: 'PAN-MICR-3D', modelo: 'Microfibra', talle: 'L', color: 'Negro', stock: 9 },
    { id: 'pl', sku: 'PAN-LIN-3D', modelo: 'Pantalón Linea', talle: 'L', color: 'Negro', stock: 1 }
  ];
  for (const sku of ['Pan-Bag-3D', 'Pan-BagNk-3D', 'Pan-BagJ-3D']) {
    const resolved = resolveComponents(conBaggy, sku, 'L', 'Negro');
    assert.deepStrictEqual(resolved.components.map((c) => c.prenda.id), ['pb'], sku);
  }
  assert.deepStrictEqual(resolveComponents(conBaggy, 'Pan-Micr-3D', 'L', 'Negro').components.map((c) => c.prenda.id), ['pm']);
});

test('suma las prendas ya estampadas disponibles solo a su propio diseño', () => {
  const result = reconcile({
    prendas,
    tnVariants: [
      variant('Ber-CZ-13-01-Dtf', 'L', 'Negro', 2),
      variant('Ber-HB-01-Dtf', 'L', 'Negro', 2),
      variant('Pan-XX-Viejo', 'L', 'Negro', 0)
    ],
    printedGarments: [
      { sku: 'Ber-CZ-13-01-Dtf', size: 'L', color: 'Negro', usedAt: '' },
      { sku: 'BER-CZ-13-01-DTF', size: 'l', color: 'negro', usedAt: '2026-09-01' }, // ya usada
      { sku: 'Pan-XX-Viejo', size: 'L', color: 'Negro', usedAt: '' } // sin lisa en Stock
    ]
  });
  // Lisa = 1, + 1 devolucion de ese diseño = 2 -> ok.
  const conDevolucion = lineFor(result, 'Ber-CZ-13-01-Dtf');
  assert.strictEqual(conDevolucion.printed, 1);
  assert.strictEqual(conDevolucion.target, 2);
  assert.strictEqual(conDevolucion.action, 'ok');
  // El otro diseño sobre la misma lisa no suma la devolucion ajena.
  assert.strictEqual(lineFor(result, 'Ber-HB-01-Dtf').target, 1);
  // Sin prenda lisa pero con una devolucion: correcto = 1, no alerta.
  const soloDevolucion = lineFor(result, 'Pan-XX-Viejo');
  assert.strictEqual(soloDevolucion.alert, '');
  assert.strictEqual(soloDevolucion.target, 1);
  assert.strictEqual(soloDevolucion.action, 'subir');
});

test('pantalones 3D no se matchean por familia (igual que Ventas)', () => {
  const conLinea = [...prendas, { id: 'pl', sku: 'PAN-LIN-3D', modelo: 'Pantalón Linea', talle: 'L', color: 'Gris', stock: 1 }];
  assert.ok(resolveComponents(conLinea, 'Pan-Micr-3d', 'L', 'Gris').error);
});

test('lista los infinitos y marca los que no son remera clasica/oversize', () => {
  const result = reconcile({
    prendas,
    tnVariants: [
      variant('Rem-AD-01-01-Dtf', 'L', 'Negro', null),
      variant('Rem-AD-01-01-Dtf', 'M', 'Negro', null),
      variant('Ber-CZ-13-01-Dtf', 'L', 'Negro', null),
      variant('Gorr-Chap-Jor', 'Único', 'Rojo', null),
      variant('Gorr-Chap-Jor', 'Único', 'Rojo', 3)
    ]
  });
  const bySku = Object.fromEntries(result.infinite.map((g) => [g.sku, g]));
  assert.strictEqual(bySku['Rem-AD-01-01-Dtf'].expected, true);
  assert.strictEqual(bySku['Rem-AD-01-01-Dtf'].variants, 2);
  assert.strictEqual(bySku['Ber-CZ-13-01-Dtf'].expected, false);
  assert.strictEqual(bySku['Ber-CZ-13-01-Dtf'].base, 'BER-CLAS-DTF');
  assert.strictEqual(bySku['Gorr-Chap-Jor'].expected, false);
  // Los no esperados van primero.
  assert.strictEqual(result.infinite[result.infinite.length - 1].sku, 'Rem-AD-01-01-Dtf');
});

test('avisa de pedidos de Tiendanube con el pago anulado que retienen stock', () => {
  const result = reconcile({
    prendas,
    tnVariants: [variant('Camp-Sst-Ad', 'L', 'Negro', 3)],
    tnOpenOrders: [
      { id: 1, number: 10100, paymentStatus: 'voided', items: [{ sku: 'Camp-Sst-Ad', talle: 'L', color: 'Negro', quantity: 2 }] },
      { id: 2, number: 10101, paymentStatus: 'pending', items: [{ sku: 'Gorr-Chap-Jor', talle: 'Único', color: 'Rojo', quantity: 1 }] }
    ]
  });
  const dead = result.alerts.filter((a) => a.type === 'pedido_pago_caido');
  assert.strictEqual(dead.length, 1);
  assert.match(dead[0].message, /10100.*anulado.*no se cuenta.*retiene 2 unidad/);
  // No se cuenta como vendido: el correcto es el stock completo (5).
  assert.strictEqual(lineFor(result, 'Camp-Sst-Ad').target, 5);
});

test('un cambio descartado no aparece mientras los numeros sean los mismos', () => {
  const { dismissKey } = require('../lib/reconcile');
  const gorra = variant('Gorr-Chap-Jor', 'Único', 'Rojo', 0); // stock 2 en la app -> subir 0→2
  const sinMapeo = variant('XYZ-123', 'L', 'Negro', 2);
  const base = reconcile({ prendas, tnVariants: [gorra, sinMapeo] });
  const keys = new Set(base.lines.map(dismissKey));

  const descartado = reconcile({ prendas, tnVariants: [gorra, sinMapeo], dismissedKeys: keys });
  assert.strictEqual(descartado.lines.length, 0);
  assert.strictEqual(descartado.summary.descartadas, 2);

  // Si cambia el stock de Tiendanube, vuelve a aparecer.
  const otroDia = reconcile({ prendas, tnVariants: [{ ...gorra, stock: 1 }, sinMapeo], dismissedKeys: keys });
  assert.deepStrictEqual(otroDia.lines.map((l) => l.sku), ['Gorr-Chap-Jor']);
  // Y si cambia el correcto (otro stock en la app), tambien.
  const otraApp = reconcile({ prendas: prendas.map((p) => (p.id === 'g1' ? { ...p, stock: 3 } : p)), tnVariants: [gorra], dismissedKeys: keys });
  assert.strictEqual(otraApp.lines[0].target, 3);
});

test('las bermudas 3D usan la misma bermuda lisa que las DTF', () => {
  for (const sku of ['Ber_Clas_3D', 'Ber-Clas-3D', 'BER_CZ_01_3D']) {
    const resolved = resolveComponents(prendas, sku, 'L', 'Negro');
    assert.deepStrictEqual(resolved.components.map((c) => c.prenda.id), ['b1'], sku);
  }
});

test('Con-Tech-Nk: campera + bermuda Tech (no el pantalon)', () => {
  const stock = [
    { id: 'ct', sku: 'CAMP-TECH-NK', modelo: 'Campera Tech', talle: 'M', color: 'Negro', stock: 4 },
    { id: 'pt', sku: 'PAN-TECH-NK', modelo: 'Pantalon Tech', talle: 'M', color: 'Negro', stock: 9 },
    { id: 'bt', sku: 'BERM-TECH-NK', modelo: 'Bermuda Tech', talle: 'M', color: 'Negro', stock: 2 }
  ];
  const conjunto = resolveComponents(stock, 'Con-Tech-Nk', 'M', 'Negro');
  assert.deepStrictEqual(conjunto.components.map((c) => c.prenda.id), ['ct', 'bt']);
  const result = reconcile({ prendas: stock, tnVariants: [variant('Con-Tech-Nk', 'M', 'Negro', 5)] });
  assert.strictEqual(lineFor(result, 'Con-Tech-Nk').target, 2);
});

test('Con-Dry-Aca usa la bermuda Academy y la remera Dry exactas', () => {
  const stock = [
    { id: 'ba', sku: 'BERM-ACAD-NK', talle: 'M', color: 'Negro', stock: 4 },
    { id: 'rd', sku: 'REM-NK-DRY', talle: 'M', color: 'Negro', stock: 2 },
    { id: 'bt', sku: 'BERM-TECH-NK', talle: 'M', color: 'Negro', stock: 8 },
    { id: 'ad', sku: 'REM-AD-DRY', talle: 'M', color: 'Negro', stock: 9 }
  ];
  const match = resolveComponents(stock, 'Con-Dry-Aca', 'M', 'Negro');
  assert.deepStrictEqual(match.components.map(c => c.prenda.id), ['ba', 'rd']);
  const result = reconcile({ prendas: stock, tnVariants: [variant('Con-Dry-Aca', 'M', 'Negro', 5)] });
  assert.strictEqual(lineFor(result, 'Con-Dry-Aca').target, 2);
  assert.ok(resolveComponents(stock.slice(1), 'Con-Dry-Aca', 'M', 'Negro').error);
  assert.ok(resolveComponents(stock.filter(p => p.id !== 'rd'), 'Con-Dry-Aca', 'M', 'Negro').error);
});

test('Con-BerR-3d: remera clasica + bermuda, color A/B, manda la bermuda', () => {
  const stock = [
    { id: 'rn', sku: 'REM-CLAS-DTF', modelo: 'Clásica', talle: 'L', color: 'Negro', stock: 0 },
    { id: 'bn', sku: 'BER-CLAS-DTF', modelo: 'Bermuda', talle: 'L', color: 'Negro', stock: 3 },
    { id: 'bg', sku: 'BER-CLAS-DTF', modelo: 'Bermuda', talle: 'L', color: 'Gris', stock: 5 }
  ];
  const negro = resolveComponents(stock, 'Con-BerR-3d', 'L', 'Negro');
  assert.deepStrictEqual(negro.components.map((c) => [c.prenda.id, c.unlimited]), [['rn', true], ['bn', false]]);
  const mixto = resolveComponents(stock, 'Con-BerR-3d', 'L', 'Negro/Gris');
  assert.deepStrictEqual(mixto.components.map((c) => c.prenda.id), ['rn', 'bg']);

  const result = reconcile({
    prendas: stock,
    tnVariants: [variant('Con-BerR-3d', 'L', 'Negro', 1), variant('Con-BerR-3d', 'L', 'Negro/Gris', 1)],
    // Un pedido sin empaquetar del conjunto Negro/Gris descuenta 1 bermuda gris.
    ventasOrders: [{ internalOrderNumber: '7001', items: [{ sku: 'Con-BerR-3d', size: 'L', color: 'Negro/Gris', quantity: 1 }] }]
  });
  const lines = result.lines.filter((l) => l.sku === 'Con-BerR-3d');
  // La remera clasica en 0 no limita: manda la bermuda.
  assert.deepStrictEqual(lines.map((l) => [l.color, l.target]), [['Negro', 3], ['Negro/Gris', 4]]);
  // Remera clasica 3D suelta: se trata como clasica (va en infinito, no se revisa).
  assert.ok(resolveComponents(stock, 'Rem-Clas-3d', 'L', 'Negro').excluded);
});

test('SKUs 3D por marca: Ber-XX-3d, Rem-XX-3d y Con-XX-3d', () => {
  const stock = [
    { id: 'rc', sku: 'REM-CLAS-DTF', modelo: 'Clásica', talle: 'L', color: 'Negro', stock: 5 },
    { id: 'df', sku: 'REM-DF-3D', modelo: 'Dry Fit 3D', talle: 'L', color: 'Negro', stock: 3 },
    { id: 'bn', sku: 'BER-CLAS-DTF', modelo: 'Bermuda', talle: 'L', color: 'Negro', stock: 2 },
    { id: 'bg', sku: 'BER-CLAS-DTF', modelo: 'Bermuda', talle: 'L', color: 'Gris', stock: 4 },
    { id: 'cc', sku: 'CAMP-CLAS-3D', modelo: 'Campera', talle: 'L', color: 'Negro', stock: 1 },
    { id: 'pb', sku: 'PAN-BAG-DTF', modelo: 'Baggy', talle: 'L', color: 'Negro', stock: 1 }
  ];
  const ids = (sku, color) => resolveComponents(stock, sku, 'L', color).components.map((c) => c.prenda.id);
  assert.deepStrictEqual(ids('Ber-AD-3d', 'Negro'), ['bn']);
  assert.ok(resolveComponents(stock, 'Rem-PM-3d', 'L', 'Negro').excluded); // remera clasica: infinito
  assert.deepStrictEqual(ids('Rem-Dfnk-3d', 'Negro'), ['df']); // Dri-FIT sigue en Dry Fit
  assert.deepStrictEqual(ids('Con-PM-3d', 'Negro/Gris'), ['rc', 'bg']);
  assert.deepStrictEqual(ids('Con-PM-3d', 'Negro'), ['rc', 'bn']);
  assert.deepStrictEqual(ids('Con-Camp-3D', 'Negro'), ['cc', 'pb']); // sin cambios
});

test('separa talle y color de la variante', () => {
  assert.deepStrictEqual(splitVariantValues(['Negro', 'XXL'], ['Color', 'Talle']), { talle: 'XXL', color: 'Negro' });
  assert.deepStrictEqual(splitVariantValues(['S', 'Violeta'], ['Talle', 'Color']), { talle: 'S', color: 'Violeta' });
  assert.deepStrictEqual(splitVariantValues(['Azul', 'M']), { talle: 'M', color: 'Azul' });
});

test('solo cuenta como pendiente lo no descontado', () => {
  assert.strictEqual(pendingVentasItems({ stockDeductedAt: '2026-09-01', items: [{ sku: 'x', size: 'L' }] }).length, 0);
  assert.strictEqual(pendingVentasItems({ stockBypassedAt: '2026-09-01', items: [{ sku: 'x', size: 'L' }] }).length, 0);
  assert.strictEqual(pendingVentasItems({ cancelled: true, items: [{ sku: 'x', size: 'L' }] }).length, 0);
  // Los cambios cuentan como un pedido mientras no se despachen.
  assert.strictEqual(pendingVentasItems({ recordType: 'exchange', status: 'preparacion', items: [{ sku: 'x', size: 'L' }] }).length, 1);
  assert.strictEqual(pendingVentasItems({ recordType: 'exchange', status: 'despachado', items: [{ sku: 'x', size: 'L' }] }).length, 0);
  assert.strictEqual(pendingVentasItems({ status: 'despachado', items: [{ sku: 'x', size: 'L' }] }).length, 0);
  const items = pendingVentasItems({
    items: [
      { sku: 'a', size: 'L', quantity: 2 },
      { sku: 'b', size: 'L', stockDeductedAt: '2026-09-01' },
      { sku: 'c', size: 'L', printedGarmentId: 'x' }
    ]
  });
  assert.deepStrictEqual(items.map((item) => [item.sku, item.quantity]), [['a', 2]]);
});

test('calcula esperado con pendientes de Ventas y de Tiendanube', () => {
  const result = reconcile({
    prendas,
    tnVariants: [
      variant('Camp-Sst-Ad', 'L', 'Negro', 4),
      variant('Con-Sst-Ad', 'L', 'Negro', 4),
      variant('Ber-CZ-13-01-Dtf', 'L', 'Negro', 1),
      variant('Ber-HB-01-Dtf', 'L', 'Negro', 3),
      variant('Rem-AD-01-01-Dtf', 'L', 'Negro', 10),
      variant('Rem-AD-01-02-Dtf', 'L', 'Negro', null),
      variant('Gorr-Chap-Jor', 'Único', 'Rojo', 0),
      variant('XYZ-123', 'L', 'Negro', 2)
    ],
    ventasOrders: [
      // Mayorista sin empaquetar: consume 1 pantalon.
      { internalOrderNumber: '6001', salesChannel: 'WhatsApp', status: 'preparacion', items: [{ sku: 'Pan-Sst-Ad', size: 'L', color: 'Negro', quantity: 1 }] },
      // Ya empaquetado: no cuenta.
      { internalOrderNumber: '6002', stockDeductedAt: '2026-09-20', items: [{ sku: 'Camp-Sst-Ad', size: 'L', color: 'Negro' }] }
    ],
    tnOpenOrders: [
      // No esta en Ventas: consume 1 campera.
      { id: 11, number: 900, paymentStatus: 'pending', items: [{ sku: 'Camp-Sst-Ad', talle: 'L', color: 'Negro', quantity: 1 }] },
      // Ya esta en Ventas: se ignora.
      { id: 12, number: 901, items: [{ sku: 'Camp-Sst-Ad', talle: 'L', color: 'Negro', quantity: 1 }] }
    ],
    knownStoreOrders: new Set(['901'])
  });

  // Campera: 5 - 1 (pedido TN sin cargar) = 4 -> ok.
  assert.strictEqual(lineFor(result, 'Camp-Sst-Ad').action, 'ok');
  // Conjunto: min(campera 4, pantalon 3-1=2) = 2 -> bajar de 4 a 2.
  const conjunto = lineFor(result, 'Con-Sst-Ad');
  assert.strictEqual(conjunto.target, 2);
  assert.strictEqual(conjunto.action, 'bajar');
  // Bermudas estampadas comparten la lisa (1): una ok, otra bajar de 3 a 1.
  assert.strictEqual(lineFor(result, 'Ber-CZ-13-01-Dtf').action, 'ok');
  assert.strictEqual(lineFor(result, 'Ber-HB-01-Dtf').target, 1);
  // Gorra: TN 0, app 2 -> subir.
  assert.strictEqual(lineFor(result, 'Gorr-Chap-Jor').action, 'subir');
  // Sin mapeo -> alerta.
  assert.strictEqual(lineFor(result, 'XYZ-123').alert, 'sin_mapeo');
  // Remeras clasicas (finitas o infinitas) quedan fuera.
  assert.strictEqual(lineFor(result, 'Rem-AD-01-01-Dtf'), undefined);
  assert.strictEqual(result.summary.infinitas, 1);
  assert.strictEqual(result.summary.excluidas, 1);
});

test('marca vendido de mas y propone 0', () => {
  const result = reconcile({
    prendas,
    tnVariants: [variant('Gorr-Chap-Jor', 'Único', 'Rojo', 1)],
    ventasOrders: [{ internalOrderNumber: '6003', items: [{ sku: 'Gorr-Chap-Jor', size: 'Único', color: 'Rojo', quantity: 3 }] }]
  });
  const line = result.lines[0];
  assert.strictEqual(line.expected, -1);
  assert.strictEqual(line.target, 0);
  assert.strictEqual(line.action, 'bajar');
  assert.strictEqual(line.alert, 'vendido_de_mas');
});

test('saltea productos eliminados del reporte', () => {
  const result = reconcile({
    prendas,
    tnVariants: [
      variant('XYZ-123', 'L', 'Negro', 2, { productId: 'liquidacion' }),
      variant('Gorr-Chap-Jor', 'Único', 'Rojo', 2, { productId: 'gorra' })
    ],
    ignoredProductIds: new Set(['liquidacion'])
  });
  assert.deepStrictEqual(result.lines.map((line) => line.productId), ['gorra']);
  assert.strictEqual(result.summary.ignoradas, 1);
});
