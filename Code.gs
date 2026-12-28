/**
 * Electronics Inventory: the bridge between the web page and the Google Sheet.
 * Runs as a Google Apps Script web app, and unchanged on a computer through server.js.
 * Run setup() once from the Apps Script editor to get the access key.
 */
const TABS = {
  'Inventory': {key:'id', num:['qty','unitCost','minQty'],
    cols:['id','name','category','qty','unitCost','source','sku','location','notes','updatedAt','minQty']},
  'Purchases': {key:'lineId', num:['qty','lineTotal','unitCost'],
    cols:['orderId','store','orderDate','deliveredDate','product','qty','lineTotal','unitCost','sku','notes','lineId','itemId','status']},
  'Orders': {key:'orderId', num:['receiptTotal','shipping','refund'],
    cols:['orderId','store','orderDate','expectedDate','receiptTotal','shipping','refund','notes']},
  'Prices': {key:'priceId', num:['price','packQty','shipping'],
    cols:['priceId','itemId','store','price','packQty','shipping','url','checkedAt']},
  'Stock Movements': {key:'timestamp', num:['change','qtyAfter'],
    cols:['timestamp','itemId','itemName','change','qtyAfter','reason']}
};

/* ---------- web entry points ---------- */

// Run this once from the editor. It prints the access key the web page asks for.
function setup() {
  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty('API_TOKEN')) props.setProperty('API_TOKEN', (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, ''));
  ensureSheets_();
  console.log('Access key: ' + props.getProperty('API_TOKEN'));
}

function doGet() { return json_({ok:true, data:'The inventory connection is working. Use the web page to open the app.'}); }

function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    const p = JSON.parse(e.postData.contents);
    requireToken_(p.token);
    lock.waitLock(30000);
    ensureSheets_();
    if (!Object.prototype.hasOwnProperty.call(ACTIONS, p.action)) throw new Error('Unsupported action');
    ACTIONS[p.action](p);
    return json_({ok:true, data:getAll_()});
  } catch (err) {
    return json_({ok:false, error:String(err.message || err)});
  } finally { lock.releaseLock(); }
}

function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

function requireToken_(given) {
  const want = PropertiesService.getScriptProperties().getProperty('API_TOKEN');
  if (!want) throw new Error('Run setup() in Apps Script first');
  if (String(given || '') !== want) throw new Error('The access key is wrong');
}

/* ---------- actions ---------- */

// Line status: To buy > Ordered > Received, or Cancelled.
const isOpen_ = l => l.status === 'Ordered' || l.status === 'To buy';

const ACTIONS = {
  list: () => {},

  saveItem: p => {
    const i = p.item || {}, old = i.id ? find_('Inventory', i.id) : null;
    const name = text_(i.name, 'Component name');
    if (rows_('Inventory').some(x => x.id !== i.id && same_(x.name, name))) throw new Error('A component with this name already exists');
    const qty = num_(i.qty, 'Quantity');
    const item = {id: old ? old.id : Utilities.getUuid(), name: name, category: i.category, qty: qty,
      unitCost: num_(i.unitCost, 'Unit cost'), minQty: num_(i.minQty, 'Reorder level'), source: i.source,
      sku: i.sku, location: i.location, notes: i.notes, updatedAt: now_()};
    put_('Inventory', item, old);
    const change = qty - (old ? old.qty : 0);
    if (change) move_(item, change, qty, old ? 'Edited' : 'Added');
  },

  deleteItem: p => {
    const item = find_('Inventory', p.id);
    if (rows_('Purchases').some(l => l.itemId === item.id && isOpen_(l))) throw new Error('This component is on an open order. Receive or cancel that order first.');
    rows_('Prices').filter(q => q.itemId === item.id).reverse().forEach(q => del_('Prices', q));
    del_('Inventory', item);
    if (item.qty) move_(item, -item.qty, 0, 'Deleted');
  },

  adjust: p => {
    const item = find_('Inventory', p.id), d = Number(p.delta);
    if (!Number.isFinite(d) || !d) throw new Error('Enter how many to add or remove');
    if (item.qty + d < 0) throw new Error('Only ' + item.qty + ' in stock');
    stock_(item, d, item.unitCost, p.reason || 'Manual adjustment');
  },

  // Creates or edits an order. Lines already received are never changed here.
  saveOrder: p => {
    const o = p.order || {}, orders = rows_('Orders');
    const id = String(o.orderId || '').trim() || nextOrderId_(orders);
    const old = orders.find(x => x.orderId === id);
    if (p.isNew && old) throw new Error('Order ' + id + ' already exists');
    if (!p.isNew && !old) throw new Error('Order not found');
    const head = {orderId: id, store: text_(o.store, 'Supplier'), orderDate: o.orderDate, expectedDate: o.expectedDate,
      receiptTotal: num_(o.receiptTotal, 'Receipt total'), shipping: num_(o.shipping, 'Shipping'), refund: num_(o.refund, 'Refund'), notes: o.notes};
    const existing = rows_('Purchases').filter(l => l.orderId === id);
    const planned = p.isNew ? !!o.toBuy : existing.some(l => l.status === 'To buy');
    const items = rows_('Inventory');
    const lines = (o.lines || []).map(l => {
      const product = text_(l.product, 'Component on every line'), qty = num_(l.qty, 'Quantity'), total = num_(l.lineTotal, 'Line total');
      if (!qty) throw new Error('Quantity must be more than 0 for ' + product);
      const item = items.find(i => same_(i.name, product));
      return {orderId: id, store: head.store, orderDate: head.orderDate, deliveredDate: '', product: product, qty: qty,
        lineTotal: total, unitCost: total / qty, sku: item ? item.sku : '', notes: '', lineId: Utilities.getUuid(),
        itemId: item ? item.id : '', status: planned ? 'To buy' : 'Ordered'};
    });
    if (!lines.length && !existing.some(l => !isOpen_(l))) throw new Error('Add at least one component to the order');
    put_('Orders', head, old);
    existing.filter(isOpen_).reverse().forEach(l => del_('Purchases', l));
    lines.forEach(l => put_('Purchases', l));
  },

  // Turns a to-buy list into a placed order.
  placeOrder: p => {
    const lines = rows_('Purchases').filter(l => l.orderId === p.orderId && l.status === 'To buy');
    if (!lines.length) throw new Error('Nothing left to order on this list');
    const date = p.date || now_().slice(0, 10), head = find_('Orders', p.orderId);
    head.orderDate = date; put_('Orders', head, head);
    lines.forEach(l => { l.status = 'Ordered'; l.orderDate = date; put_('Purchases', l, l); });
  },

  // Books one line (lineId) or every open line of an order into stock.
  receive: p => {
    const lines = rows_('Purchases').filter(l => l.orderId === p.orderId && l.status === 'Ordered' && (!p.lineId || l.lineId === p.lineId));
    if (!lines.length) throw new Error('Nothing left to receive on this order');
    let items = rows_('Inventory');
    lines.forEach(l => {
      let item = items.find(i => i.id === l.itemId) || items.find(i => same_(i.name, l.product));
      if (!item) {
        put_('Inventory', {id: Utilities.getUuid(), name: l.product, category: '', qty: 0, unitCost: 0, minQty: 0,
          source: l.store + ' · ' + l.orderId, sku: l.sku, location: '', notes: '', updatedAt: now_()});
        items = rows_('Inventory');
        item = items[items.length - 1];
      }
      l.itemId = item.id; l.status = 'Received'; l.deliveredDate = p.date || now_().slice(0, 10);
      put_('Purchases', l, l);
      const qty = item.qty + l.qty;
      stock_(item, l.qty, (item.qty * item.unitCost + l.lineTotal) / qty, 'Received order ' + l.orderId);
    });
  },

  cancelOrder: p => {
    const open = rows_('Purchases').filter(l => l.orderId === p.orderId && isOpen_(l));
    if (!open.length) throw new Error('Nothing left to cancel on this order');
    open.forEach(l => { l.status = 'Cancelled'; put_('Purchases', l, l); });
  },

  // Removes a wrong line from the records. Stock is left alone on purpose: count it and adjust.
  deleteLine: p => del_('Purchases', find_('Purchases', p.lineId)),

  savePrice: p => {
    const q = p.price || {}, item = find_('Inventory', q.itemId);
    const url = String(q.url || '').trim();
    if (url && !/^https?:\/\//i.test(url)) throw new Error('Product link must start with http:// or https://');
    const price = num_(q.price, 'Price'), pack = num_(q.packQty || 1, 'Pack size');
    if (!price || !pack) throw new Error('Price and pack size must be more than 0');
    put_('Prices', {priceId: Utilities.getUuid(), itemId: item.id, store: text_(q.store, 'Store'), price: price,
      packQty: pack, shipping: num_(q.shipping, 'Shipping'), url: url, checkedAt: q.checkedAt || now_().slice(0, 10)});
  },

  deletePrice: p => {
    const q = find_('Prices', p.priceId);
    rows_('Prices').filter(x => x.itemId === q.itemId && same_(x.store, q.store)).reverse().forEach(x => del_('Prices', x));
  },

  // Replaces every tab with the contents of a backup file.
  restore: p => {
    const names = Object.keys(TABS);
    if (!p.data || names.some(n => !Array.isArray(p.data[n]))) throw new Error('This is not a backup file from this app');
    names.forEach(n => {
      const sh = sheet_(n), rows = p.data[n].map(o => toRow_(n, o)), need = rows.length + 1;
      if (sh.getMaxRows() < need) sh.insertRowsAfter(sh.getMaxRows(), need - sh.getMaxRows());
      if (sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, TABS[n].cols.length).clearContent();
      if (rows.length) sh.getRange(2, 1, rows.length, TABS[n].cols.length).setValues(rows);
    });
  }
};

/* ---------- helpers ---------- */

function now_() { return new Date().toISOString(); }
function same_(a, b) { return String(a).trim().toLowerCase() === String(b).trim().toLowerCase(); }
function text_(v, label) {
  const s = String(v === undefined || v === null ? '' : v).trim();
  if (!s) throw new Error(label + ' is required');
  return s;
}
function num_(v, label) {
  const n = Number(v || 0);
  if (!Number.isFinite(n) || n < 0) throw new Error(label + ' must be 0 or more');
  return n;
}
function nextOrderId_(orders) {
  const used = orders.map(o => Number((/^PO-(\d+)$/.exec(o.orderId) || [])[1]) || 0);
  return 'PO-' + (Math.max.apply(null, [0].concat(used)) + 1);
}
function stock_(item, delta, unitCost, reason) {
  item.qty += delta; item.unitCost = unitCost; item.updatedAt = now_();
  put_('Inventory', item, item);
  move_(item, delta, item.qty, reason);
}
function move_(item, change, qtyAfter, reason) {
  put_('Stock Movements', {timestamp: now_(), itemId: item.id, itemName: item.name, change: change, qtyAfter: qtyAfter, reason: reason});
}

/* ---------- sheet storage ---------- */

function sheet_(tab) { return SpreadsheetApp.getActiveSpreadsheet().getSheetByName(tab); }

function rows_(tab) {
  const sh = sheet_(tab), t = TABS[tab], last = sh.getLastRow();
  if (last < 2) return [];
  return sh.getRange(2, 1, last - 1, t.cols.length).getValues().map((r, i) => {
    const o = {_row: i + 2};
    t.cols.forEach((c, k) => {
      let v = r[k];
      if (t.num.indexOf(c) >= 0) v = Number(v) || 0;
      else if (v instanceof Date) v = Utilities.formatDate(v, Session.getScriptTimeZone(), 'yyyy-MM-dd');
      else v = String(v).replace(/^'/, '');
      o[c] = v;
    });
    return o;
  }).filter(o => t.cols.some(c => o[c] !== '' && o[c] !== 0));
}

function toRow_(tab, o) {
  const t = TABS[tab];
  return t.cols.map(c => {
    if (t.num.indexOf(c) >= 0) return Number(o[c]) || 0;
    const s = String(o[c] === undefined || o[c] === null ? '' : o[c]).trim();
    return /^[=+']/.test(s) ? "'" + s : s; // keep typed text from running as a sheet formula
  });
}

function put_(tab, o, old) {
  const row = toRow_(tab, o);
  if (old) sheet_(tab).getRange(old._row, 1, 1, row.length).setValues([row]);
  else sheet_(tab).appendRow(row);
}
function del_(tab, o) { sheet_(tab).deleteRow(o._row); }
function find_(tab, id) {
  const o = id && rows_(tab).find(x => x[TABS[tab].key] === String(id));
  if (!o) throw new Error('Record not found. Refresh and try again.');
  return o;
}

function getAll_() {
  const out = {};
  Object.keys(TABS).forEach(n => out[n] = rows_(n).map(o => { delete o._row; return o; }));
  return out;
}

// Creates any missing tab.
function ensureSheets_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) throw new Error('Open Apps Script from the Google Sheet you want to use');
  Object.keys(TABS).forEach(n => {
    const cols = TABS[n].cols;
    let sh = ss.getSheetByName(n);
    if (sh && sh.getLastRow() > 0) {
      if (sh.getLastColumn() < cols.length) throw new Error('The "' + n + '" tab is from an older version. Use a new, empty Google Sheet.');
      return;
    }
    if (!sh) sh = ss.insertSheet(n);
    cols.forEach((c, k) => { if (TABS[n].num.indexOf(c) < 0) sh.getRange(1, k + 1, sh.getMaxRows(), 1).setNumberFormat('@'); });
    sh.getRange(1, 1, 1, cols.length).setValues([cols]).setFontWeight('bold');
    sh.setFrozenRows(1);
  });
}
