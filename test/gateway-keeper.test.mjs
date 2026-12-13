// Gardien de la passerelle (src/gateway/keeper.js) et garde-fou (src/gateway/guard.js) : logique avec de faux processus et
// de fausses horloges, puis de vrais processus Node (une fausse passerelle qui plante une fois).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const K = await import('../src/gateway/keeper.js');
const G = await import('../src/gateway/guard.js');

// ── choix du gardien ──────────────────────────────────────────────────────────

test('keeperChoice : gardien par défaut, options retirées des arguments', () => {
  assert.deepEqual(K.keeperChoice(['--fs-port', '8787'], { env: {} }), { keep: true, argv: ['--fs-port', '8787'] });
  assert.deepEqual(K.keeperChoice(['--fs-garde', '--fs-port', '8787'], { env: {} }), { keep: true, argv: ['--fs-port', '8787'] });
  assert.deepEqual(K.keeperChoice(['--fs-port', '8787', '--fs-sans-garde'], { env: {} }), { keep: false, argv: ['--fs-port', '8787'] });
});

test('keeperChoice : pas de gardien pour la passerelle lancée par le gardien, ni sous systemd ou launchd, ni pour l\'aide', () => {
  assert.equal(K.keeperChoice(['--fs-port', '8787'], { env: { FS_CLI_GARDE: '1' } }).keep, false);
  assert.equal(K.keeperChoice(['--fs-garde'], { env: { FS_CLI_GARDE: '1' } }).keep, false, 'jamais de gardien dans le gardien');
  assert.equal(K.keeperChoice(['--fs-port', '8787'], { env: { INVOCATION_ID: 'abc' } }).keep, false);
  assert.equal(K.keeperChoice(['--fs-port', '8787'], { env: { XPC_SERVICE_NAME: K.AGENT_LABEL } }).keep, false);
  assert.equal(K.keeperChoice(['--fs-port', '8787'], { env: { XPC_SERVICE_NAME: 'application.com.apple.Terminal' } }).keep, true, 'terminal macOS : gardien');
  assert.equal(K.keeperChoice(['--help'], { env: {} }).keep, false);
  assert.equal(K.keeperChoice(['--fs-garde'], { env: { INVOCATION_ID: 'abc' } }).keep, true, 'demandé explicitement');
});

test('delayFor : 1 s, puis de moins en moins vite, 60 s au plus', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 50].map(n => K.delayFor(n)), [1000, 3000, 10_000, 30_000, 60_000, 60_000, 60_000]);
  assert.equal(K.delayFor(-3), 1000);
});

// ── logique du gardien (faux processus, fausse horloge) ───────────────────────────────

function rig(extra = {}) {
  const children = [], logs = [], timers = [], exits = [];
  let now = 0;
  const d = {
    spawnChild() {
      const c = new EventEmitter();
      c.killed = [];
      c.kill = sig => { c.killed.push(sig ?? 'défaut'); };
      c.tail = '';
      c.stderrTail = () => c.tail;
      c.clearStderrTail = () => { c.tail = ''; };
      children.push(c);
      return c;
    },
    log: o => logs.push(o),
    exit: code => exits.push(code),
    now: () => now,
    setTimer: (fn, ms) => { const t = { fn, ms, at: now + ms, off: false }; timers.push(t); return t; },
    clearTimer: t => { t.off = true; },
    ...extra,
  };
  const keeper = K.createKeeper(d);
  const advance = ms => {
    now += ms;
    for (const t of timers.filter(x => !x.off && !x.ran && x.at <= now)) { t.ran = true; t.fn(); }
  };
  return { keeper, children, logs, timers, exits, advance, last: () => children.at(-1) };
}

test('gardien : passerelle tuée → relancée après 1 s, et l\'erreur écrite avant sa chute est notée', () => {
  const r = rig();
  r.keeper.start();
  assert.equal(r.children.length, 1);
  r.last().tail = 'avertissement du démarrage';
  r.last().emit('message', { event: 'prête', port: 8799 });
  r.last().tail += '\navertissement arrivé juste après « prête »';
  r.advance(1500);
  assert.equal(r.last().tail, '', 'les avertissements du démarrage ne sont pas la cause d\'un arrêt');
  r.advance(120_000);
  r.last().tail = 'Error: panne\n    at truc (fichier.js:1:1)';
  r.last().emit('exit', 1, null);
  assert.equal(r.children.length, 1, 'pas relancée tout de suite');
  assert.deepEqual(r.exits, []);
  const stop = r.logs.at(-1);
  assert.equal(stop.event, 'garde');
  assert.equal(stop['arrêt'], 'code 1');
  assert.equal(stop.dans_s, 1);
  assert.equal(stop.vie_s, 122);
  assert.match(stop.erreur, /Error: panne/);
  r.advance(999);
  assert.equal(r.children.length, 1);
  r.advance(1);
  assert.equal(r.children.length, 2, 'relancée après 1 s');
  r.last().emit('message', { event: 'prête', port: 8799 });
  assert.equal(r.logs.at(-1).repartie, true);
  assert.equal(r.keeper.state.restarts, 1);
});

test('gardien : chutes rapprochées → attente qui s\'allonge, remise à 1 s après une marche normale', () => {
  const r = rig();
  r.keeper.start();
  r.last().emit('message', { event: 'prête', port: 1 });
  const waits = [];
  for (let i = 0; i < 6; i++) {
    r.advance(2000);                                                    // retombe au bout de 2 s
    r.last().emit('exit', null, 'SIGKILL');
    waits.push(r.logs.at(-1).dans_s);
    r.advance(r.logs.at(-1).dans_s * 1000);
    r.last().emit('message', { event: 'prête', port: 1 });
  }
  assert.deepEqual(waits, [1, 3, 10, 30, 60, 60]);
  assert.equal(r.logs.filter(l => l['arrêt'] === 'signal SIGKILL').length, 6);
  r.advance(61_000);                                                    // tient plus d'une minute : repartie pour de bon
  r.last().emit('exit', 1, null);
  assert.equal(r.logs.at(-1).dans_s, 1);
  assert.deepEqual(r.exits, [], 'le gardien n\'abandonne jamais une passerelle qui a déjà marché');
});

test('gardien : code de sortie Windows d\'un processus tué (4294967295) noté -1', () => {
  const r = rig();
  r.keeper.start();
  r.last().emit('message', { event: 'prête', port: 1 });
  r.last().emit('exit', 4294967295, null);
  assert.equal(r.logs.at(-1)['arrêt'], 'code -1');
});

test('gardien : échec dès le premier démarrage (mauvaise option) → il rend le code, sans insister', () => {
  const r = rig();
  r.keeper.start();
  r.last().tail = 'Valeur invalide pour --fs-retour : « x » (auto, note, chat).';
  r.last().emit('exit', 2, null);
  assert.deepEqual(r.exits, [2]);
  assert.equal(r.children.length, 1);
  assert.equal(r.logs.at(-1)['arrêt'], 'échec au démarrage');
  assert.match(r.logs.at(-1).erreur, /Valeur invalide/);
  assert.equal(r.timers.filter(t => !t.off).length, 0, 'aucune relance prévue');
});

test('gardien : (vu le 03/12) fichiers de deux versions → « installation incomplète », pas de relance, la commande pour réparer', () => {
  const r = rig();
  r.keeper.start();
  r.last().tail = "SyntaxError: The requested module '../native.js' does not provide an export named 'normQuotes'";
  r.last().emit('exit', 1, null);
  assert.deepEqual(r.exits, [1]);
  assert.equal(r.children.length, 1);
  assert.equal(r.logs.at(-1)['arrêt'], 'installation incomplète au démarrage');
  assert.match(r.logs.at(-1).réparer, /fs-cli update/);
  assert.match(r.logs.at(-1).erreur, /normQuotes/);
});

test('gardien : port pris ou refusé au premier démarrage (EADDRINUSE, EACCES de Hyper-V/WSL2) → 4 nouveaux essais espacés, puis abandon', () => {
  const r = rig();
  r.keeper.start();
  const waits = [];
  for (let i = 0; i < 4; i++) {
    r.last().tail = i % 2 ? 'Le port 8787 est déjà utilisé (une autre passerelle ?).' : 'Windows refuse le port 8787 (listen EACCES) : plage réservée';
    r.last().emit('exit', 1, null);
    assert.deepEqual(r.exits, [], 'pas d\'abandon tant qu\'il reste des essais');
    assert.equal(r.logs.at(-1)['arrêt'], 'port indisponible au démarrage');
    waits.push(r.logs.at(-1).dans_s);
    r.advance(r.logs.at(-1).dans_s * 1000);
    assert.equal(r.children.length, i + 2, 'relancée après l\'attente');
  }
  assert.deepEqual(waits, [2, 5, 10, 20]);
  r.last().tail = 'listen EACCES: permission denied 127.0.0.1:8787';
  r.last().emit('exit', 1, null);
  assert.deepEqual(r.exits, [1], 'toujours indisponible : abandon, avec le code');
  assert.equal(r.logs.at(-1)['arrêt'], 'échec au démarrage');
  assert.match(r.logs.at(-1).erreur, /EACCES/);
  // le port se libère au 2e essai : la passerelle démarre, le gardien la garde comme d'habitude
  const ok = rig();
  ok.keeper.start();
  ok.last().tail = 'listen EADDRINUSE';
  ok.last().emit('exit', 1, null);
  ok.advance(2000);
  ok.last().emit('message', { event: 'prête', port: 8787 });
  ok.advance(120_000);
  ok.last().emit('exit', 1, null);
  assert.deepEqual(ok.exits, []);
  assert.equal(ok.logs.at(-1).dans_s, 1, 'ensuite : relance normale');
});

test('gardien : programme introuvable (erreur de lancement) → code 1, compté une seule fois', () => {
  const r = rig();
  r.keeper.start();
  const c = r.last();
  c.emit('error', new Error('spawn node ENOENT'));
  c.emit('exit', -2, null);
  assert.deepEqual(r.exits, [1]);
  assert.match(r.logs.at(-1).erreur, /ENOENT/);
  const r2 = rig({ spawnChild() { throw new Error('refusé'); } });
  r2.keeper.start();
  assert.deepEqual(r2.exits, [1]);
});

test('gardien : arrêt demandé (code 0, ou signal reçu par le gardien) → pas de relance', () => {
  const a = rig();
  a.keeper.start();
  a.last().emit('message', { event: 'prête', port: 1 });
  a.last().emit('exit', 0, null);                                       // Ctrl+C reçu par la passerelle : elle se ferme proprement
  assert.deepEqual(a.exits, [0]);
  assert.equal(a.children.length, 1);

  const b = rig({ forwardSignals: true, graceMs: 5000 });
  b.keeper.start();
  b.last().emit('message', { event: 'prête', port: 1 });
  b.keeper.stop('SIGTERM');
  assert.deepEqual(b.last().killed, ['SIGTERM'], 'signal transmis (macOS, Linux)');
  b.last().emit('exit', null, 'SIGTERM');
  assert.deepEqual(b.exits, [0]);
  assert.equal(b.children.length, 1);

  const c = rig({ forwardSignals: false, graceMs: 5000 });              // Windows : la passerelle a reçu Ctrl+C elle aussi
  c.keeper.start();
  c.last().emit('message', { event: 'prête', port: 1 });
  c.keeper.stop('SIGINT');
  assert.deepEqual(c.last().killed, [], 'elle se ferme seule');
  c.advance(5000);
  assert.deepEqual(c.last().killed, ['défaut'], 'toujours là après le délai de grâce : arrêtée');
  c.last().emit('exit', 1, null);
  assert.deepEqual(c.exits, [0]);
});

test('gardien : arrêt demandé pendant l\'attente d\'une relance → rien n\'est relancé', () => {
  const r = rig();
  r.keeper.start();
  r.last().emit('message', { event: 'prête', port: 1 });
  r.last().emit('exit', 1, null);
  r.keeper.stop('SIGINT');
  assert.deepEqual(r.exits, [0]);
  r.advance(60_000);
  assert.equal(r.children.length, 1);
});

test('gardien : passerelle vivante mais muette 4 fois de suite → arrêtée puis relancée', async () => {
  let answers = [true, false, false, false, false];
  const r = rig({ probe: async () => answers.shift() ?? true, probeFails: 4 });
  r.keeper.start();
  await r.keeper.probeTick();                                           // pas encore prête : aucun essai
  assert.equal(answers.length, 5);
  r.last().emit('message', { event: 'prête', port: 8799 });
  for (let i = 0; i < 4; i++) await r.keeper.probeTick();
  assert.deepEqual(r.last().killed, [], 'trois silences : on attend encore');
  await r.keeper.probeTick();
  assert.deepEqual(r.last().killed, ['défaut']);
  assert.equal(r.logs.at(-1)['arrêt'], 'ne répond plus');
  r.advance(90_000);
  r.last().emit('exit', 1, null);
  r.advance(1000);
  assert.equal(r.children.length, 2);
  answers = [false, true, false];                                       // un silence isolé ne compte pas
  r.last().emit('message', { event: 'prête', port: 8799 });
  for (let i = 0; i < 3; i++) await r.keeper.probeTick();
  assert.deepEqual(r.last().killed, []);
});

// ── garde-fou ─────────────────────────────────────────────────────────────────

test('garde-fou : promesse rejetée → notée, la passerelle continue ; exception → notée puis code 1', () => {
  const logs = [], exits = [], errs = [];
  const g = G.createCrashGuard({ log: o => logs.push(o), exit: c => exits.push(c), err: t => errs.push(t) });
  g.rejection(new Error('synchro en panne'));
  assert.deepEqual(exits, []);
  assert.equal(logs[0].event, 'plantage');
  assert.equal(logs[0].type, 'promesse');
  assert.equal(logs[0].message, 'synchro en panne');
  assert.match(logs[0].pile, /synchro en panne/);
  g.rejection('texte seul');
  assert.equal(logs[1].message, 'texte seul');
  assert.equal(logs[1].pile, undefined);
  g.exception(new TypeError('x is not a function'));
  assert.deepEqual(exits, [1]);
  assert.equal(logs[2].type, 'exception');
  assert.match(errs[2], /exception non rattrapée : TypeError: x is not a function/);
  assert.equal(g.count, 3);
});

test('garde-fou : un journal qui casse ne casse pas le garde-fou', () => {
  const exits = [];
  const g = G.createCrashGuard({ log() { throw new Error('disque plein'); }, exit: c => exits.push(c), err() { throw new Error('sortie fermée'); } });
  g.rejection(new Error('a'));
  g.exception(new Error('b'));
  assert.deepEqual(exits, [1]);
});

// ── vrais processus ───────────────────────────────────────────────────────────

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'fscli-garde-'));
const waitFor = async (cond, ms = 15_000) => { const end = Date.now() + ms; while (!(await cond())) { if (Date.now() > end) throw new Error('condition jamais atteinte'); await new Promise(r => setTimeout(r, 25)); } };

test('vrais processus : la fausse passerelle plante une fois → relancée, pile d\'erreur notée, port de nouveau joignable', async () => {
  const dir = tmp();
  const count = path.join(dir, 'lancements.txt');
  const script = path.join(dir, 'fausse-passerelle.mjs');
  fs.writeFileSync(script, [
    'import fs from "node:fs"; import http from "node:http";',
    'const file = process.argv[2];',
    'const n = (Number(fs.existsSync(file) ? fs.readFileSync(file, "utf8") : 0) || 0) + 1;',
    'fs.writeFileSync(file, String(n));',
    'const srv = http.createServer((q, r) => { r.writeHead(200, { "content-length": 0 }); r.end(); });',
    'srv.listen(0, "127.0.0.1", () => {',
    '  process.send({ event: "prête", port: srv.address().port });',
    '  if (n === 1) setTimeout(() => { throw new Error("panne de test"); }, 60);',
    '});',
    'process.on("message", m => { if (m === "stop") process.exit(0); });',
  ].join('\n'));
  const logs = [];
  const code = await new Promise((resolve, reject) => {
    const keeper = K.createKeeper({
      spawnChild() {
        const c = spawn(process.execPath, [script, count], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
        let tail = '';
        c.stderr.on('data', b => { tail = (tail + b).slice(-4000); });
        c.stderrTail = () => tail;
        c.clearStderrTail = () => { tail = ''; };
        return c;
      },
      log: o => logs.push(o), exit: resolve, now: () => Date.now(),
      setTimer: (fn, ms) => setTimeout(fn, ms), clearTimer: id => clearTimeout(id),
      delays: [40], stableMs: 60_000,
    });
    keeper.start();
    (async () => {
      await waitFor(() => keeper.state.restarts === 1 && keeper.state.ready);
      assert.equal(await K.probePort(keeper.state.port, { timeoutMs: 3000 }), true, 'la passerelle relancée répond');
      keeper.state.child.send('stop');
    })().catch(e => { keeper.stop('SIGTERM'); try { keeper.state.child?.kill(); } catch {} reject(e); });
  });
  assert.equal(code, 0);
  assert.equal(fs.readFileSync(count, 'utf8'), '2', 'lancée deux fois');
  const stop = logs.find(l => String(l['arrêt'] || '').startsWith('code'));
  assert.ok(stop, 'arrêt noté');
  assert.match(stop.erreur, /panne de test/);
  assert.ok(logs.some(l => l.repartie === true));
  assert.equal(logs.at(-1)['arrêt'], 'demandé');
});

test('vrai processus : le garde-fou note une promesse rejetée (et continue), puis une exception (code 1)', async () => {
  const dir = tmp();
  const journal = path.join(dir, 'journal.jsonl');
  const guard = fileURLToPath(new URL('../src/gateway/guard.js', import.meta.url)).replace(/\\/g, '/');
  const script = path.join(dir, 'plante.mjs');
  fs.writeFileSync(script, [
    'import fs from "node:fs";',
    `import { installCrashGuard } from ${JSON.stringify('file:///' + guard.replace(/^\//, ''))};`,
    'installCrashGuard({ log: o => fs.appendFileSync(process.argv[2], JSON.stringify(o) + "\\n") });',
    'Promise.reject(new Error("tâche de fond en panne"));',
    'setTimeout(() => { fs.appendFileSync(process.argv[2], JSON.stringify({ event: "encore là" }) + "\\n"); throw new Error("exception de test"); }, 80);',
    'setTimeout(() => {}, 10000);',
  ].join('\n'));
  const r = await new Promise(resolve => {
    const c = spawn(process.execPath, [script, journal], { stdio: ['ignore', 'ignore', 'pipe'] });
    let errText = '';
    c.stderr.on('data', b => { errText += b; });
    c.on('exit', code => resolve({ code, errText }));
  });
  assert.equal(r.code, 1);
  const lines = fs.readFileSync(journal, 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.deepEqual(lines.map(l => l.type || l.event), ['promesse', 'encore là', 'exception']);
  assert.equal(lines[0].message, 'tâche de fond en panne');
  assert.match(lines[2].pile, /exception de test/);
  assert.match(r.errText, /exception non rattrapée/);
});

test('probePort : port fermé → false, sans exception', async () => {
  assert.equal(await K.probePort(1, { timeoutMs: 1500 }), false);
});

test('gardien : port pris par une passerelle FS-CLI qui répond déjà → sortie calme (code 0), sans essais ni échec noté ; sinon essais comme avant', async () => {
  const flush = () => new Promise(r => setImmediate(r));
  const yes = rig({ otherGateway: async () => true });
  yes.keeper.start();
  yes.last().tail = 'Le port 8787 est déjà utilisé (une autre passerelle ?).';
  yes.last().emit('exit', 1, null);
  yes.last().emit('exit', 1, null);                                      // 2e signal du même enfant pendant l'examen : ignoré
  await flush(); await flush();
  assert.deepEqual(yes.exits, [0]);
  assert.match(yes.logs.at(-1)['arrêt'], /répond déjà/);
  assert.equal(yes.children.length, 1, 'aucune relance');
  const no = rig({ otherGateway: async () => false });
  no.keeper.start();
  no.last().tail = 'listen EADDRINUSE';
  no.last().emit('exit', 1, null);
  await flush(); await flush();
  assert.deepEqual(no.exits, []);
  assert.equal(no.logs.at(-1)['arrêt'], 'port indisponible au démarrage', 'pas une passerelle FS-CLI : essais habituels');
});

test('runKeeper : la session venue de l\'environnement est transmise à la passerelle (vraie, sous Linux : « pas de session ») ; sinon rien', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fscli-keeper-session-'));
  const fake = path.join(dir, 'cli.js');
  // fausse passerelle : note si elle a reçu une session, puis s'arrête sans démarrer (le gardien n'insiste pas)
  fs.writeFileSync(fake, "require('fs').writeFileSync(process.argv[3] || require('path').join(__dirname, 'vu.txt'), String(!!process.env.FS_SESSION_TOKEN)); process.exit(3);\n");
  fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"commonjs"}');
  const out = path.join(dir, 'vu.txt');
  const env = { ...process.env }; delete env.FS_SESSION_TOKEN;
  assert.equal(await K.runKeeper([], { cliJs: fake, env, session: 'jeton-de-test' }), 3);
  assert.equal(fs.readFileSync(out, 'utf8'), 'true', 'session transmise');
  assert.equal(await K.runKeeper([], { cliJs: fake, env, session: null }), 3);
  assert.equal(fs.readFileSync(out, 'utf8'), 'false', 'rien sans session d\'environnement (le .env est relu par la passerelle)');
  fs.rmSync(dir, { recursive: true, force: true });
});
