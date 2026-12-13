// Installation entière (src/update.js verifyInstall) : vu le 03/12, une mise à jour coupée en route avait laissé
// recover.js de la 3.63.3 avec un native.js plus ancien → la passerelle de l'app ne démarrait plus.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const U = await import('../src/update.js');
const S = await import('../src/selfheal.js');
const A = await import('../src/autoupdate.js');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('verifyInstall : ce dépôt se charge entier', () => {
  const v = U.verifyInstall(ROOT);
  assert.equal(v.ok, true, v.error);
});

test('verifyInstall : native.js d\'avant la 3.63.3 avec le reste à jour → mismatch, export manquant nommé', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fs-cli-install-'));
  try {
    fs.cpSync(path.join(ROOT, 'src'), path.join(dir, 'src'), { recursive: true });
    fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(dir, 'package.json'));
    const nat = path.join(dir, 'src', 'native.js');
    fs.writeFileSync(nat, fs.readFileSync(nat, 'utf8').replace('export const normQuotes', 'const normQuotes'));
    const v = U.verifyInstall(dir);
    assert.equal(v.ok, false);
    assert.equal(v.mismatch, true);
    assert.match(v.error, /normQuotes/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('updateAll : fichiers de deux versions après npm → un second npm, puis échec clair sans relancer le panneau', async () => {
  const calls = [], out = [];
  let checks = 0;
  const code = await U.updateAll({
    root: '/x/fs-cli', platform: 'linux', exists: () => false, writable: () => true, log: t => out.push(t),
    check: async () => ({ current: '3.63.2', latest: '3.64.0', newer: true }),
    run: (cmd, args) => { calls.push([cmd, ...args].join(' ')); return { status: 0 }; },
    verify: () => { checks++; return { ok: false, mismatch: true, error: "does not provide an export named 'normQuotes'" }; },
    app: null,
  });
  assert.equal(code, 1);
  assert.equal(checks, 3);
  assert.equal(calls.filter(c => /^npm install -g .*main\.tar\.gz/.test(c)).length, 2, 'un second passage de npm');
  assert.ok(calls.some(c => /refs\/tags\/v3\.63\.2\.tar\.gz/.test(c)), 'puis retour à la version d\'avant');
  assert.ok(!calls.some(c => /--vscode/.test(c)), 'pas d\'étape 2 sur une installation cassée');
  assert.ok(out.some(l => /deux versions différentes/.test(l)));
});

test('updateAll : la nouvelle version ne se charge pas → retour à la version d\'avant, passerelle relancée dessus', async () => {
  const seq = [];
  let n = 0;
  const code = await U.updateAll({
    root: 'C:\\x\\fs-cli', platform: 'win32', exists: () => false, log: t => seq.push(t),
    check: async () => ({ current: '3.63.4', latest: '3.64.0', newer: true }),
    run: (cmd, args) => { seq.push(`run ${args.join(' ')}`); return { status: 0 }; },
    verify: () => (++n <= 2 ? { ok: false, mismatch: true, error: 'x' } : { ok: true }),
    app: { stop: async () => true, restart: async () => { seq.push('restart'); return true; } },
  });
  assert.equal(code, 1);
  assert.ok(seq.some(l => /run install -g .*v3\.63\.4\.tar\.gz/.test(l)));
  assert.ok(seq.includes('restart'));
  assert.ok(seq.some(l => /resté en v3\.63\.4/.test(l)));
});

test('updateAll : --auto et déjà à jour → rien n\'est réinstallé', async () => {
  const calls = [];
  const code = await U.updateAll({ root: '/x', platform: 'linux', exists: () => false, log: () => {}, onlyIfNewer: true,
    check: async () => ({ current: '3.64.0', latest: '3.64.0', newer: false }), run: (c, a) => { calls.push(a); return { status: 0 }; } });
  assert.equal(code, 0);
  assert.deepEqual(calls, []);
});

test('autoUpdateRun : reportée si FS-CLI sert ailleurs (terminal, panneau), une seule à la fois', async () => {
  const logs = [];
  let ran = 0;
  assert.equal(await U.autoUpdateRun({ log: t => logs.push(t), others: () => true, update: async () => { ran++; return 0; } }), 0);
  assert.equal(ran, 0);
  assert.match(logs.at(-1), /reportée/);
  assert.equal(await U.autoUpdateRun({ log: t => logs.push(t), others: () => false, update: async o => { ran++; assert.equal(o.onlyIfNewer, true); return 0; } }), 0);
  assert.equal(ran, 1);
});

test('autoUpdateAllowed : installation npm seulement, désactivable, pas sous systemd', () => {
  const root = path.join(os.tmpdir(), 'pas-de-git', 'node_modules', 'fs-cli');
  assert.equal(U.autoUpdateAllowed({ root, platform: 'win32', env: {} }), true);
  assert.equal(U.autoUpdateAllowed({ root, platform: 'win32', env: { FS_CLI_AUTO_UPDATE: '0' } }), false);
  assert.equal(U.autoUpdateAllowed({ root, platform: 'win32', env: {}, cfgValue: false }), false);
  assert.equal(U.autoUpdateAllowed({ root, platform: 'linux', env: {}, unitExists: true }), false);
  assert.equal(U.autoUpdateAllowed({ root, platform: 'darwin', env: {}, writable: () => true }), true);
  assert.equal(U.autoUpdateAllowed({ root, platform: 'darwin', env: {}, writable: () => false }), false, 'Node du .pkg : dossier npm à root');
  assert.equal(U.autoUpdateAllowed({ root: ROOT, platform: 'win32', env: {} }), false, 'clone git : jamais');
});

test('otherFsCliRunning : panneau VS Code ou terminal → oui ; passerelle, mise à jour, soi-même → non', () => {
  const out = ['10\tnode C:\\npm\\node_modules\\fs-cli\\cli.js gateway --fs-port 8787', '11\tnode "C:\\npm\\node_modules\\fs-cli\\cli.js" update --auto', '12\tnode C:\\x\\autre.js'].join('\r\n');
  const run = extra => () => ({ stdout: out + extra });
  assert.equal(U.otherFsCliRunning({ platform: 'win32', run: run(''), selfPid: 11 }), false);
  assert.equal(U.otherFsCliRunning({ platform: 'win32', run: run('\r\n13\tnode C:\\npm\\node_modules\\fs-cli\\cli.js --stdio'), selfPid: 11 }), true);
  assert.equal(U.otherFsCliRunning({ platform: 'linux', run: () => ({ stdout: '  99 node /usr/lib/node_modules/fs-cli/cli.js --mcp\n' }), selfPid: 1 }), true);
  // Mac/Linux : fs-cli lancé dans un terminal = le lien …/bin/fs-cli
  assert.equal(U.otherFsCliRunning({ platform: 'darwin', run: () => ({ stdout: '  42 node /Users/a/.local/bin/fs-cli\n  43 node /Users/a/.local/bin/fs-cli gateway --fs-port 8787\n' }), selfPid: 1 }), true);
  assert.equal(U.otherFsCliRunning({ platform: 'darwin', run: () => ({ stdout: '  43 node /Users/a/.local/bin/fs-cli gateway --fs-port 8787\n' }), selfPid: 1 }), false);
});

test('repairInstall : réinstalle, vérifie ; pas deux fois en 10 min après un échec ; jamais un clone git', () => {
  const H = (o = {}) => ({ root: '/x/node_modules/fs-cli', say: () => {}, writeStamp: () => {}, stamp: null, ...o });
  const specs = [];
  let r = S.repairInstall(H({ npm: s => { specs.push(s); return true; }, verify: () => ({ ok: true }) }));
  assert.equal(r.ok, true);
  assert.deepEqual(specs, [S.TARBALL]);
  r = S.repairInstall(H({ npm: () => true, verify: () => ({ ok: false }), stamp: { at: Date.now() - 60_000, ok: false } }));
  assert.equal(r.tried, false, 'échec il y a 1 min : on ne réessaie pas en boucle');
  specs.length = 0;
  r = S.repairInstall(H({ npm: s => { specs.push(s); return true; }, verify: () => ({ ok: false }), previous: '3.63.4' }));
  assert.equal(r.ok, false);
  assert.deepEqual(specs, [S.TARBALL, S.TARBALL, S.tagTarball('3.63.4')]);
  assert.equal(S.repairInstall({ root: ROOT, say: () => {} }).tried, false, 'clone git');
});

test('startAutoUpdate : nouvelle version + passerelle au repos → lancée une fois ; occupée → plus tard', async () => {
  const timers = [];
  const mk = (busy, newer) => {
    const launched = [];
    A.startAutoUpdate({ allowed: () => true, activity: { busy: () => busy }, check: async () => ({ newer, latest: '9.9.9', current: '1.0.0' }),
      launch: () => launched.push(1), log: () => {}, setTimer: fn => (timers.push(fn), 0), every: fn => (timers.push(fn), 0), clear: () => {}, clearEvery: () => {} });
    return launched;
  };
  let l = mk(true, true); await timers.at(-2)(); assert.equal(l.length, 0, 'occupée');
  l = mk(false, false); await timers.at(-2)(); assert.equal(l.length, 0, 'déjà à jour');
  l = mk(false, true); await timers.at(-2)(); await timers.at(-1)(); assert.equal(l.length, 1, 'une seule fois');
  let none = 0;
  A.startAutoUpdate({ allowed: () => false, setTimer: () => none++, every: () => none++ });
  assert.equal(none, 0);
});

test('startAutoUpdate : app en service + nouvelle version → fenêtre « maintenant ? » une fois par version ; Oui → lancée ; Non → plus tard', async () => {
  const mk = answer => {
    const timers = [], launched = [], asked = [];
    A.startAutoUpdate({ allowed: () => true, activity: { busy: () => true }, check: async () => ({ newer: true, latest: '9.9.9', current: '1.0.0' }),
      ask: async v => (asked.push(v), answer), launch: () => launched.push(1), log: () => {},
      setTimer: fn => (timers.push(fn), 0), every: fn => (timers.push(fn), 0), clear: () => {}, clearEvery: () => {} });
    return { timers, launched, asked };
  };
  const no = mk(false);
  await no.timers[0](); await no.timers[1]();
  assert.deepEqual(no.asked, ['9.9.9'], 'demandé une seule fois pour cette version');
  assert.equal(no.launched.length, 0, 'Non : rien tout de suite');
  const yes = mk(true);
  await yes.timers[0]();
  assert.equal(yes.launched.length, 1, 'Oui : lancée tout de suite');
});

test('askUpdate : fenêtre Windows Oui/Non (texte par l\'environnement), une fois par version, rien hors Windows', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fscli-popup-'));
  try {
    const { EventEmitter } = await import('node:events');
    const calls = [];
    const run = (cmd, args, opts) => { calls.push({ cmd, args, opts }); const c = new EventEmitter(); setImmediate(() => c.emit('exit', 6)); return c; };
    assert.equal(await A.askUpdate({ version: '9.9.9', home, platform: 'darwin', run }), false);
    assert.equal(calls.length, 0, 'pas de fenêtre hors Windows');
    assert.equal(await A.askUpdate({ version: '9.9.9', home, platform: 'win32', run }), true, '6 = Oui');
    assert.equal(calls[0].cmd, 'powershell.exe');
    assert.match(calls[0].args.at(-1), /WScript\.Shell\)\.Popup\(\$env:FSCLI_TEXTE, 600, \$env:FSCLI_TITRE/);
    assert.match(calls[0].opts.env.FSCLI_TEXTE, /nouvelle version de FS-CLI est disponible \(9\.9\.9\)/);
    assert.equal(await A.askUpdate({ version: '9.9.9', home, platform: 'win32', run }), false, 'déjà demandé pour cette version');
    assert.equal(calls.length, 1);
    const no = (cmd, args, opts) => { const c = new EventEmitter(); setImmediate(() => c.emit('exit', 7)); return c; };
    assert.equal(await A.askUpdate({ version: '9.9.10', home, platform: 'win32', run: no }), false, '7 = Non');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('startModelsWatch : modèles absents de l’app → proposés (jamais pendant une réponse) ; Oui → app-install lancé une fois ; rien sans modèle manquant', async () => {
  const mk = ({ missing = ['GPT-7 Sol'], busy = false, answer = true, allowed = true } = {}) => {
    const timers = [], launched = [], asked = [], logs = [];
    A.startModelsWatch({ allowed: () => allowed, activity: { busy: () => busy }, missing: async () => missing,
      ask: async n => (asked.push(n), answer), launch: () => launched.push(1), log: o => logs.push(o),
      setTimer: fn => (timers.push(fn), 0), every: fn => (timers.push(fn), 0), clear: () => {}, clearEvery: () => {} });
    return { timers, launched, asked, logs };
  };
  let m = mk({ busy: true }); await m.timers[0](); assert.equal(m.asked.length, 0, 'l’app répond : pas de fenêtre');
  m = mk({ missing: [] }); await m.timers[0](); assert.equal(m.asked.length, 0, 'rien ne manque');
  m = mk({ answer: false }); await m.timers[0](); assert.deepEqual(m.asked, [['GPT-7 Sol']]); assert.equal(m.launched.length, 0, 'Non');
  assert.equal(m.logs[0].réponse, 'non');
  m = mk(); await m.timers[0](); await m.timers[1](); assert.equal(m.launched.length, 1, 'Oui : app-install une seule fois');
  m = mk({ allowed: false }); assert.equal(m.timers.length, 0, 'désactivé : aucune vérification');
  m = mk({ missing: null }); await m.timers[0](); assert.equal(m.asked.length, 0);
});

test('askModels : fenêtre Windows une fois par liste de modèles (« Non » respecté), de nouveau si un autre modèle arrive ; rien hors Windows', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fscli-models-'));
  try {
    const { EventEmitter } = await import('node:events');
    const calls = [];
    const run = code => (cmd, args, opts) => { calls.push({ cmd, args, opts }); const c = new EventEmitter(); setImmediate(() => c.emit('exit', code)); return c; };
    assert.equal(await A.askModels({ names: ['B', 'A'], home, platform: 'linux', run: run(6) }), false);
    assert.equal(calls.length, 0, 'pas de fenêtre hors Windows');
    assert.equal(await A.askModels({ names: ['B', 'A'], home, platform: 'win32', run: run(7) }), false, '7 = Non');
    assert.match(calls[0].opts.env.FSCLI_TEXTE, /Nouveaux modèles France Student : B, A\./);
    assert.match(calls[0].opts.env.FSCLI_TEXTE, /accord administrateur/);
    assert.equal(await A.askModels({ names: ['A', 'B'], home, platform: 'win32', run: run(6) }), false, 'même liste (ordre égal) : plus redemandé');
    assert.equal(calls.length, 1);
    assert.equal(await A.askModels({ names: ['A', 'B', 'C'], home, platform: 'win32', run: run(6) }), true, 'nouveau modèle : redemandé, 6 = Oui');
    assert.match(calls[1].opts.env.FSCLI_TEXTE, /A, B, C/);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('launchAppInstall : app-install détaché, sortie dans ~/.fs-cli/app-install-auto.log', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fscli-ai-'));
  try {
    const calls = [];
    A.launchAppInstall({ cliJs: '/fs/cli.js', home, run: (cmd, args, opts) => (calls.push({ cmd, args, opts }), { on() {}, unref() {} }) });
    assert.deepEqual(calls[0].args, ['/fs/cli.js', 'app-install']);
    assert.equal(calls[0].opts.detached, true);
    assert.ok(fs.existsSync(path.join(home, 'app-install-auto.log')));
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('updateAll : Windows, app installée → passerelle arrêtée avant npm, relancée après', async () => {
  const seq = [];
  const app = { stop: async () => { seq.push('stop'); return true; }, restart: async () => { seq.push('restart'); return true; } };
  const code = await U.updateAll({
    root: 'C:\\x\\fs-cli', platform: 'win32', exists: () => false, log: () => {},
    check: async () => ({ current: '3.63.2', latest: '3.64.0', newer: true }),
    run: (cmd, args) => { seq.push(/npm/.test(cmd) ? 'npm' : 'panneau'); return { status: 0 }; },
    verify: () => ({ ok: true }), app, missingModels: async () => [], egressMissing: async () => false,
  });
  assert.equal(code, 0);
  assert.deepEqual(seq, ['stop', 'npm', 'panneau', 'restart']);
});

test('publication : notes tirées des nouveautés de la version du package, refus sans nouveautés', async () => {
  const { spawnSync } = await import('node:child_process');
  const v = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
  const ok = spawnSync(process.execPath, [path.join(ROOT, 'scripts/release-notes.mjs'), `v${v}`], { encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /^- /);
  assert.match(ok.stdout, /installer-fs-cli\.cmd/);
  const none = spawnSync(process.execPath, [path.join(ROOT, 'scripts/release-notes.mjs'), '0.0.1'], { encoding: 'utf8' });
  assert.equal(none.status, 1);
});
