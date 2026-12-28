// Publishes everything: Code.gs to Google Apps Script (same web app link) and the page to GitHub Pages.
//   node deploy.js setup   one-time Google sign-in (connect-google.bat runs this)
//   node deploy.js         test, publish, check the live connection
// The Google sign-in is kept by clasp in the Windows user folder, never in this repository.
const fs = require('fs'), path = require('path'), {spawnSync} = require('child_process'), readline = require('readline/promises');
const CLASP = path.join(__dirname, '.tools/node_modules/@google/clasp/build/src/index.js');
const DIR = path.join(__dirname, '.deploy'), CONFIG = path.join(DIR, 'config.json');

const node = (args, cwd, show) => {
  const r = spawnSync(process.execPath, args, {cwd, encoding: 'utf8', stdio: show ? 'inherit' : ['ignore', 'pipe', 'pipe'], timeout: show ? 0 : 90000});
  if (r.status !== 0) throw new Error(show ? 'That step did not finish' : ((r.stderr || '') + (r.stdout || '')).trim() || 'That step did not finish');
  return r.stdout || '';
};
const inScript = (dir, id) => { fs.rmSync(dir, {recursive: true, force: true}); fs.mkdirSync(dir, {recursive: true}); fs.writeFileSync(path.join(dir, '.clasp.json'), JSON.stringify({scriptId: id, rootDir: '.'})); return dir; };

function manifest(text) {
  return JSON.stringify({...JSON.parse(text), webapp: {access: 'ANYONE_ANONYMOUS', executeAs: 'USER_DEPLOYING'}}, null, 2);
}

async function publish() {
  if (!fs.existsSync(CONFIG)) throw new Error('Not connected to Google yet. Run connect-google.bat once.');
  const {scriptId, deploymentId} = JSON.parse(fs.readFileSync(CONFIG, 'utf8'));
  console.log('Checking the code...'); node(['test.js'], __dirname);

  // Look before overwriting: right script, right deployment, and keep a copy of what is there now
  console.log('Reading the current Google script...');
  const remote = inScript(path.join(DIR, 'remote'), scriptId);
  node([CLASP, 'pull'], remote);
  if (!node([CLASP, 'list-deployments'], remote).includes(deploymentId)) throw new Error('This Apps Script project is not the one behind your website link. Run connect-google.bat again with the right script.');
  fs.cpSync(remote, path.join(DIR, 'backups', new Date().toISOString().replace(/[:.]/g, '-')), {recursive: true});

  const out = inScript(path.join(DIR, 'push'), scriptId);
  fs.copyFileSync(path.join(__dirname, 'Code.gs'), path.join(out, 'Code.gs'));
  fs.writeFileSync(path.join(out, 'appsscript.json'), manifest(fs.readFileSync(path.join(remote, 'appsscript.json'), 'utf8')));
  console.log('Publishing to Google...');
  node([CLASP, 'push', '--force'], out);
  node([CLASP, 'update-deployment', deploymentId, '--description', 'Published ' + new Date().toISOString().slice(0, 16)], out);

  for (let i = 0; ; i++) {
    const reply = await fetch(`https://script.google.com/macros/s/${deploymentId}/exec`, {method: 'POST', body: '{"token":"check","action":"list"}'}).then(r => r.text()).catch(e => e.message);
    if (reply.includes('The access key is wrong')) break; // reachable, and still locked
    if (i === 5) throw new Error('Published, but the live link does not answer as expected: ' + reply.replace(/<[^>]*>/g, ' ').slice(0, 200));
    await new Promise(r => setTimeout(r, 3000));
  }
  const git = spawnSync('git', ['push', '-q', 'origin', 'main'], {cwd: __dirname, stdio: 'inherit'});
  if (git.status !== 0) throw new Error('Google is updated, but the push to GitHub failed');
  console.log('Done. Google and the website are up to date.');
}

async function setup() {
  const ask = readline.createInterface({input: process.stdin, output: process.stdout});
  const get = async (question, re, hint) => { for (;;) { const m = re.exec((await ask.question(question)).trim()); if (m) return m[1]; console.log('  ' + hint); } };
  const openPage = url => spawnSync('cmd', ['/c', 'start', '', url]);
  console.log('\nThis connects this computer to your Google script, once.\n');
  console.log('STEP 1 of 3: a Google page opens. Turn ON "Google Apps Script API".');
  openPage('https://script.google.com/home/usersettings');
  await ask.question('  Press Enter when it says On. ');
  console.log('\nSTEP 2 of 3: go to your Apps Script window and copy the address from the top of the browser.');
  const scriptId = await get('  Paste it here (right-click pastes) and press Enter: ', /^(?!.*spreadsheets)(?:.*projects\/|.*\/d\/)?([\w-]{40,})(?:\/|\?|$)/, 'It should look like https://script.google.com/u/0/home/projects/.../edit');
  const deploymentId = await get('  Now paste your website link ending in /exec: ', /\/s\/([\w-]{40,})\/exec/, 'It should start with https://script.google.com/macros/s/ and end in /exec');
  ask.close();
  fs.mkdirSync(DIR, {recursive: true}); fs.writeFileSync(CONFIG, JSON.stringify({scriptId, deploymentId}));
  console.log('\nSTEP 3 of 3: sign in with the Google account that owns the sheet, tick all the boxes, and allow.\n');
  node([CLASP, 'login'], DIR, true);
  console.log('\nSigned in. Publishing the latest version now...\n');
  await publish();
}

if (require.main === module) (process.argv[2] === 'setup' ? setup() : publish()).catch(e => { console.error('\nStopped: ' + e.message); process.exitCode = 1; });
module.exports = {manifest};
