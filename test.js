// Run with: node test.js
const assert = require('assert'), {createApi} = require('./server.js');
const api = createApi(null);
const raw = (action, p = {}) => JSON.parse(api(JSON.stringify({token: 'local', action, ...p})));
const ok = (...a) => { const r = raw(...a); assert(r.ok, r.error); return r.data; };
const fails = (re, ...a) => { const r = raw(...a); assert(!r.ok && re.test(r.error), JSON.stringify(r.error)); };
const item = (d, name) => d.Inventory.find(i => i.name.startsWith(name));

// Starts empty, and refuses a wrong key
let d = ok('list');
assert.deepEqual([d.Inventory.length, d.Orders.length], [0, 0]);
assert(!JSON.parse(api('{"token":"wrong","action":"list"}')).ok);
d = ok('saveItem', {item: {name: 'TP4056 charger', qty: 5, unitCost: 19}});

// Order, part receive, weighted cost, new component created on receipt
const tp = item(d, 'TP4056');
d = ok('saveOrder', {isNew: true, order: {store: 'Robu.in', lines: [{product: tp.name, qty: 5, lineTotal: 145}, {product: 'ESP32 DevKit', qty: 2, lineTotal: 700}]}});
assert.equal(d.Orders.at(-1).orderId, 'PO-1');
fails(/open order/, 'deleteItem', {id: tp.id});
d = ok('receive', {orderId: 'PO-1', lineId: d.Purchases.at(-2).lineId});
assert.equal(item(d, 'TP4056').qty, 10);
assert.equal(item(d, 'TP4056').unitCost, 24); // (5*19 + 145) / 10
d = ok('receive', {orderId: 'PO-1'});
assert.equal(item(d, 'ESP32').qty, 2);
assert.equal(item(d, 'ESP32').unitCost, 350);
fails(/Nothing left/, 'receive', {orderId: 'PO-1'}); // cannot be booked in twice
assert.equal(d['Stock Movements'].length, 3); // added, then two receipts

// Editing keeps received lines; cancel leaves stock alone
d = ok('saveOrder', {isNew: false, order: {orderId: 'PO-1', store: 'Robu.in', lines: [{product: 'ESP32 DevKit', qty: 1, lineTotal: 1}]}});
assert.equal(d.Purchases.filter(l => l.orderId === 'PO-1').length, 3);
d = ok('cancelOrder', {orderId: 'PO-1'});
assert.equal(item(d, 'ESP32').qty, 2);
fails(/already exists/, 'saveOrder', {isNew: true, order: {orderId: 'PO-1', store: 'x', lines: []}});

// To-buy list: not receivable until placed, and editing keeps it a to-buy list
ok('saveOrder', {isNew: true, order: {orderId: 'L', store: 'x', toBuy: '1', lines: [{product: 'ESP32 DevKit', qty: 1, lineTotal: 5}]}});
fails(/Nothing left/, 'receive', {orderId: 'L'});
d = ok('saveOrder', {isNew: false, order: {orderId: 'L', store: 'x', lines: [{product: 'ESP32 DevKit', qty: 3, lineTotal: 9}]}});
assert.deepEqual(d.Purchases.filter(l => l.orderId === 'L').map(l => [l.status, l.qty]), [['To buy', 3]]);
d = ok('placeOrder', {orderId: 'L', date: '2026-12-28'});
assert.equal(d.Purchases.at(-1).status, 'Ordered');
d = ok('receive', {orderId: 'L'});
assert.equal(item(d, 'ESP32').qty, 5);

// Stock guards, formula text, prices, rollback
fails(/Only 10/, 'adjust', {id: tp.id, delta: -11});
d = ok('saveItem', {item: {name: '=1+1', qty: 1}});
assert.equal(d.Inventory.at(-1).name, '=1+1');
fails(/http/, 'savePrice', {price: {itemId: tp.id, store: 'x', price: 1, url: 'javascript:alert(1)'}});
d = ok('savePrice', {price: {itemId: tp.id, store: 'Robocraze', price: 100, packQty: 5}});
assert.equal(d.Prices.length, 1);
const n = d.Purchases.length;
fails(/Quantity/, 'saveOrder', {isNew: true, order: {store: 'x', lines: [{product: 'a', qty: 0}]}});
assert.equal(ok('list').Purchases.length, n);

// Backup round trip
const backup = ok('list');
ok('deleteItem', {id: tp.id});
assert.deepEqual(ok('restore', {data: backup}), backup);
fails(/not a backup/, 'restore', {data: {}});

// Styling: runs against a stand-in that knows only real Sheets methods, and must match every column the app stores
{
  const vm = require('vm'), log = {}, methods = {
    range: 'setValues setBackground setFontColor setFontWeight setVerticalAlignment setFontFamily setFontSize setWrap setNumberFormat setHorizontalAlignment setFormula applyRowBanding',
    rule: 'whenFormulaSatisfied setBackground setFontColor setRanges'};
  const chain = (kind, note) => { const o = {}; methods[kind].split(' ').forEach(m => o[m] = (...a) => { note(m, a); return o; }); return o; };
  const sheet = n => ({getMaxRows: () => 1000, getBandings: () => [{remove() {}}], getRange: (r, c, h = 1, w = 1) => { assert([r, c, h, w].every(Number.isInteger)); return chain('range', (m, a) => {
      if (m === 'setValues') { assert.equal(a[0].length, h); assert.equal(a[0][0].length, w); assert.equal(r, 1); }
      log[n].push([m, r, c, a[0]]); }); },
    ...Object.fromEntries('setRowHeight setFrozenRows setTabColor setHiddenGridlines setColumnWidth hideColumns setConditionalFormatRules'.split(' ').map(m => [m, (...a) => log[n].push([m, ...a])]))});
  const ctx = vm.createContext({SpreadsheetApp: {BandingTheme: {LIGHT_GREY: 1}, newConditionalFormatRule: () => Object.assign(chain('rule', () => {}), {build: () => 1}),
    getActiveSpreadsheet: () => ({getSheetByName: n => { log[n] ||= []; return sheet(n); }, insertSheet() { throw Error('unexpected'); }})}});
  vm.runInContext(require('fs').readFileSync(__dirname + '/Code.gs', 'utf8') + ';this.T = TABS; this.L = LOOK;', ctx);
  ctx.formatSheets();
  for (const n in ctx.T) {
    assert.equal(ctx.L[n].cols.length, ctx.T[n].cols.length, n);
    ctx.T[n].cols.forEach((c, k) => assert.equal(!!ctx.L[n].cols[k][2], ctx.T[n].num.includes(c), n + ' ' + c)); // text columns stay plain text
    assert(log[n].every(([m, r]) => m !== 'setFormula' && (m !== 'setValues' || r === 1)), 'styling must not touch data');
  }
}
console.log('All checks passed');
