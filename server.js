// Runs Code.gs on this computer: a small stand-in for Google Sheets that saves to data/inventory.json.
const fs = require('fs'), path = require('path'), vm = require('vm'), http = require('http'), crypto = require('crypto');

function createApi(file) {
  let book = {};
  const load = () => { book = file && fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {}; };
  const save = () => {
    if (!file) return;
    fs.mkdirSync(path.dirname(file), {recursive: true});
    const daily = path.join(path.dirname(file), `backup-${new Date().toISOString().slice(0, 10)}.json`);
    if (fs.existsSync(file) && !fs.existsSync(daily)) fs.copyFileSync(file, daily);
    fs.writeFileSync(file + '.tmp', JSON.stringify(book, null, 1));
    fs.renameSync(file + '.tmp', file);
  };
  const cell = v => typeof v === 'string' ? v.replace(/^'/, '') : v;
  const sheet = name => {
    const rows = book[name];
    const range = (r, c, nr, nc) => {
      const self = {
        getValues: () => Array.from({length: nr}, (_, i) => Array.from({length: nc}, (_, k) => rows[r - 1 + i]?.[c - 1 + k] ?? '')),
        setValues: v => { v.forEach((row, i) => { const t = rows[r - 1 + i] ??= []; row.forEach((x, k) => t[c - 1 + k] = cell(x)); }); return self; },
        clearContent: () => { rows.splice(r - 1, nr); return self; }, // only ever used on whole trailing rows
        setNumberFormat: () => self, setFontWeight: () => self
      };
      return self;
    };
    return {
      getRange: range, getLastRow: () => rows.length, getLastColumn: () => Math.max(0, ...rows.map(r => r.length)),
      getMaxRows: () => 1e6, getMaxColumns: () => 1e3, setFrozenRows() {},
      appendRow: r => { rows.push(r.map(cell)); }, deleteRow: n => { rows.splice(n - 1, 1); }
    };
  };
  const ss = {getSheetByName: n => book[n] ? sheet(n) : null, insertSheet: n => { book[n] = []; return sheet(n); }};
  const ctx = vm.createContext({
    SpreadsheetApp: {getActiveSpreadsheet: () => ss},
    LockService: {getScriptLock: () => ({waitLock() {}, releaseLock() {}})},
    PropertiesService: {getScriptProperties: () => ({getProperty: () => 'local', setProperty() {}})},
    Utilities: {getUuid: () => crypto.randomUUID()},
    ContentService: {MimeType: {}, createTextOutput: text => ({text, setMimeType() { return this; }})}
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, 'Code.gs'), 'utf8'), ctx);
  ctx.formatSheets = () => {}; // looks only matter in the real Google Sheet
  load();
  // All or nothing: a failed action goes back to the last saved state.
  return body => {
    const before = JSON.stringify(book);
    const text = ctx.doPost({postData: {contents: body}}).text;
    if (!JSON.parse(text).ok) book = JSON.parse(before);
    else if (JSON.stringify(book) !== before) {
      try { save(); } catch (e) { book = JSON.parse(before); return JSON.stringify({ok: false, error: 'Could not save: ' + e.message}); }
    }
    return text;
  };
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 4317;
  const api = createApi(process.env.INVENTORY_FILE || path.join(__dirname, 'data', 'inventory.json'));
  const hosts = [`localhost:${port}`, `127.0.0.1:${port}`];
  http.createServer((req, res) => {
    const send = (code, type, body) => { res.writeHead(code, {'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store'}); res.end(body); };
    // Only this page may talk to the server, not other websites open in the same browser.
    if (!hosts.includes(req.headers.host) || (req.headers.origin && !hosts.includes(req.headers.origin.replace('http://', '')))) return send(403, 'text/plain', 'Forbidden');
    if (req.method === 'GET' && req.url === '/') return send(200, 'text/html', fs.readFileSync(path.join(__dirname, 'index.html')));
    if (req.method !== 'POST' || req.url !== '/api') return send(404, 'text/plain', 'Not found');
    const chunks = []; let size = 0;
    req.on('data', c => { size += c.length; if (size > 2e7) req.destroy(); else chunks.push(c); });
    req.on('end', () => send(200, 'application/json', api(Buffer.concat(chunks).toString('utf8'))));
  }).listen(port, '127.0.0.1', () => console.log(`Inventory is running at http://localhost:${port}  (close this window to stop it)`))
    .on('error', e => { console.error(e.code === 'EADDRINUSE' ? `Already running at http://localhost:${port}` : e.message); process.exit(1); });
}

module.exports = {createApi};
