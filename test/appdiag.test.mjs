// Diagnostic du branchement de l'app Claude (src/appdiag.js) : fonctions pures, aucun accès au système.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const D = await import('../src/appdiag.js');

const NOW = Date.parse('2026-12-01T20:00:00.000Z');
const MODELS = [{ name: 'claude-opus-5-5', labelOverride: 'Claude Opus 5.5' }, { name: 'claude-fs-6-2-sol', labelOverride: 'GPT-6.2 Sol' }];
/** tout va bien : chaque test abîme une partie */
const facts = (over = {}) => ({
  version: '3.63.0', platform: 'win32', port: 8787,
  settings: { url: 'http://127.0.0.1:8787', mode: '3p', version: '3.63.0', models: MODELS },
  expected: MODELS, session: 'ok',
  startup: { kind: 'raccourci du dossier Démarrage', node: 'C:\\Program Files\\nodejs\\node.exe', cliJs: 'C:\\outils\\fs-cli\\cli.js', nodeExists: true, cliExists: true, supervised: false },
  gateway: { answers: true, kept: true, pids: [10, 11] }, stops: [], crashes: [], app: { installed: true, running: false },
  ...over,
});
const levels = d => Object.fromEntries(d.lines.map(l => [l.label, l.level]));

test('splitArgs : guillemets doubles et simples', () => {
  assert.deepEqual(D.splitArgs('--headless "C:\\Program Files\\nodejs\\node.exe" C:\\x\\cli.js gateway --fs-port 8787'),
    ['--headless', 'C:\\Program Files\\nodejs\\node.exe', 'C:\\x\\cli.js', 'gateway', '--fs-port', '8787']);
  assert.deepEqual(D.splitArgs("'/opt/node dir/bin/node' /srv/fs-cli/cli.js gateway"), ['/opt/node dir/bin/node', '/srv/fs-cli/cli.js', 'gateway']);
  assert.deepEqual(D.splitArgs(''), []);
});

test('startupTargets : Node et cli.js de la commande de démarrage (raccourci Windows, service Linux)', () => {
  assert.deepEqual(D.startupTargets('C:\\WINDOWS\\system32\\conhost.exe', '--headless "C:\\Program Files\\nodejs\\node.exe" C:\\x\\cli.js gateway --fs-port 8787'),
    { node: 'C:\\Program Files\\nodejs\\node.exe', cliJs: 'C:\\x\\cli.js' });
  assert.deepEqual(D.startupTargets('', "'/usr/bin/node' '/opt/fs-cli/cli.js' gateway --fs-port 8787"), { node: '/usr/bin/node', cliJs: '/opt/fs-cli/cli.js' });
  assert.equal(D.startupTargets('notepad.exe', 'fichier.txt'), null);
  assert.equal(D.startupTargets('node.exe', 'C:\\x\\cli.js app-refresh'), null, 'pas la passerelle');
});

test('missingModels : modèles du compte absents du sélecteur, par leur nom affiché', () => {
  assert.deepEqual(D.missingModels(MODELS, [{ name: 'claude-opus-5-5' }]), ['GPT-6.2 Sol']);
  assert.deepEqual(D.missingModels(MODELS, [{ name: 'CLAUDE-OPUS-5-5' }, { name: 'claude-fs-6-2-sol' }]), []);
  assert.deepEqual(D.missingModels(MODELS, null), ['Claude Opus 5.5', 'GPT-6.2 Sol']);
  assert.deepEqual(D.missingModels(null, MODELS), []);
});

test('diagnose : tout va bien → que des OK, rien à réparer', () => {
  const d = D.diagnose(facts(), { now: NOW });
  assert.ok(d.lines.every(l => l.level === 'ok'), JSON.stringify(d.lines));
  assert.deepEqual(d.repairs, []);
  assert.match(D.renderDiag(facts(), d), /Tout va bien\.$/);
});

test('diagnose : (vu le 03/12) fichiers de deux versions → installation en tête, réinstaller, pas de --reparer de la passerelle', () => {
  const f = facts({ install: { ok: false, mismatch: true, error: "The requested module '../native.js' does not provide an export named 'normQuotes'" },
    installCmd: 'npm.cmd install -g https://github.com/0xBlxck/fs-cli/archive/refs/heads/main.tar.gz', gateway: { answers: false, portOpen: false } });
  const d = D.diagnose(f, { now: NOW });
  assert.equal(d.lines[0].label, 'Installation de FS-CLI');
  assert.equal(d.lines[0].level, 'bad');
  assert.match(d.lines[0].detail, /deux versions.*normQuotes/);
  assert.match(d.lines[0].fix, /ferme l'app Claude, puis npm\.cmd install -g/);
  assert.match(d.lines.find(l => l.label === 'Passerelle').fix, /installation/);
  assert.ok(!d.repairs.includes('gateway'), 'relancer la passerelle ne servirait à rien');
  const ok = D.diagnose(facts({ install: { ok: true } }), { now: NOW });
  assert.equal(levels(ok)['Installation de FS-CLI'], 'ok');
});

test('diagnose : app pas branchée → problème, avec la commande à lancer', () => {
  const d = D.diagnose(facts({ settings: null }), { now: NOW });
  const l = d.lines.find(x => x.label === 'Réglages de l\'app');
  assert.equal(l.level, 'bad');
  assert.equal(l.fix, 'fs-cli app-install');
  assert.ok(!d.lines.some(x => x.label === 'Modèles du sélecteur'), 'pas de comparaison sans réglages');
});

test('diagnose : app ouverte depuis avant l\'écriture des réglages → problème réparable (elle ne les lit qu\'à son démarrage)', () => {
  const written = '2026-12-01T19:00:00.000Z';
  const stale = facts({ settings: { ...facts().settings, t: written }, app: { installed: true, running: true, started: '2026-12-01T18:00:00.000Z' } });
  const d = D.diagnose(stale, { now: NOW });
  const l = d.lines.find(x => x.label === 'Réglages chargés par l\'app');
  assert.equal(l.level, 'bad');
  assert.match(l.detail, /tourne depuis avant l'écriture des réglages/);
  assert.match(l.fix, /app-diagnostic --reparer/);
  assert.deepEqual(d.repairs, ['app']);
  assert.equal(D.staleApp(stale), true);
  const fresh = facts({ settings: { ...facts().settings, t: written }, app: { installed: true, running: true, started: '2026-12-01T19:05:00.000Z' } });
  assert.equal(D.staleApp(fresh), false);
  assert.ok(!D.diagnose(fresh, { now: NOW }).lines.some(x => x.label === 'Réglages chargés par l\'app'));
  assert.equal(D.staleApp(facts()), false, 'pas d\'horodatage : pas de fausse alerte');
  assert.equal(D.staleApp(facts({ app: { installed: true, running: false, started: null } })), false, 'app fermée : rien à dire');
  // macOS / Linux : départ connu à la seconde près → lancée dans la même seconde que l'écriture = à jour (vu sous Linux le 13/12)
  const sameSecond = facts({ settings: { t: '2026-12-13T21:27:49.314Z' }, app: { installed: true, running: true, started: '2026-12-13T21:27:49.000Z', precisionS: true } });
  assert.equal(D.staleApp(sameSecond), false);
  assert.equal(D.staleApp({ ...sameSecond, app: { ...sameSecond.app, started: '2026-12-13T21:27:48.000Z' } }), true, 'une seconde avant : vraiment ouverte avant');
});

test('diagnose : GPT du compte absents du sélecteur (fs-cli update seul) → avertissement qui les nomme', () => {
  const d = D.diagnose(facts({ settings: { url: 'http://127.0.0.1:8787', version: '3.61.0', models: [MODELS[0]] } }), { now: NOW });
  const l = d.lines.find(x => x.label === 'Modèles du sélecteur');
  assert.equal(l.level, 'warn');
  assert.match(l.detail, /1 modèle\(s\) de ton compte absents du sélecteur : GPT-6\.2 Sol/);
  assert.match(l.fix, /fs-cli app-install/);
  const unknown = D.diagnose(facts({ expected: null }), { now: NOW }).lines.find(x => x.label === 'Modèles du sélecteur');
  assert.equal(unknown.level, 'ok', 'liste du compte illisible : pas de fausse alerte');
});

test('diagnose : passerelle arrêtée → problème réparable ; port pris par un autre programme → pas réparable seul', () => {
  const down = D.diagnose(facts({ gateway: { answers: false, portOpen: false, pids: [] } }), { now: NOW });
  assert.equal(levels(down).Passerelle, 'bad');
  assert.deepEqual(down.repairs, ['gateway']);
  assert.match(down.lines.find(l => l.label === 'Passerelle').detail, /Impossible de joindre 127\.0\.0\.1/);
  const taken = D.diagnose(facts({ gateway: { answers: false, portOpen: true, pids: [] } }), { now: NOW });
  assert.equal(levels(taken).Passerelle, 'bad');
  assert.match(taken.lines.find(l => l.label === 'Passerelle').detail, /occupé par un autre programme/);
  assert.deepEqual(taken.repairs, []);
});

test('diagnose : passerelle d\'avant la 3.63 encore en mémoire (sans gardien) → avertissement, réparable', () => {
  const d = D.diagnose(facts({ gateway: { answers: true, kept: false, pids: [10] } }), { now: NOW });
  assert.equal(levels(d).Passerelle, 'warn');
  assert.deepEqual(d.repairs, ['gateway']);
  const sup = D.diagnose(facts({ platform: 'darwin', gateway: { answers: true, kept: false, supervised: true, pids: [10] } }), { now: NOW });
  assert.equal(levels(sup).Passerelle, 'ok', 'launchd / systemd la relancent');
  assert.deepEqual(sup.repairs, []);
});

test('diagnose : démarrage automatique qui pointe vers un Node disparu (fnm, nvm…) → problème réparable, le fichier est nommé', () => {
  const f = facts({ startup: { kind: 'raccourci du dossier Démarrage', node: 'C:\\tmp\\fnm_multishells\\123\\node.exe', cliJs: 'C:\\x\\cli.js', nodeExists: false, cliExists: true } });
  const d = D.diagnose(f, { now: NOW });
  const l = d.lines.find(x => x.label === 'Démarrage automatique');
  assert.equal(l.level, 'bad');
  assert.match(l.detail, /fnm_multishells/);
  assert.ok(d.repairs.includes('startup'));
  assert.equal(levels(D.diagnose(facts({ startup: null }), { now: NOW }))['Démarrage automatique'], 'bad');
});

test('diagnose : session expirée ou absente → fs-cli --login ; France Student injoignable → simple avertissement', () => {
  for (const s of ['absente', 'expirée']) {
    const l = D.diagnose(facts({ session: s }), { now: NOW }).lines.find(x => x.label === 'Session France Student');
    assert.equal(l.level, 'bad');
    assert.equal(l.fix, 'fs-cli --login');
  }
  assert.equal(levels(D.diagnose(facts({ session: 'inconnue' }), { now: NOW }))['Session France Student'], 'warn');
});

test('diagnose : derniers arrêts et erreurs listés avec leur âge et leur cause (les arrêts demandés ne comptent pas)', () => {
  const f = facts({
    stops: [
      { t: '2026-12-01T19:58:00.000Z', event: 'garde', 'arrêt': 'demandé' },
      { t: '2026-12-01T19:30:00.000Z', event: 'garde', 'arrêt': 'code 1', dans_s: 1, erreur: 'TypeError: x is not a function\n    at truc (a.js:1:1)' },
    ],
    crashes: [{ t: '2026-12-01T17:00:00.000Z', event: 'plantage', type: 'promesse', message: 'synchro en panne', pile: 'Error: synchro en panne\n    at sync (appsync.js:10:3)' }],
  });
  const d = D.diagnose(f, { now: NOW });
  const stop = d.lines.find(l => l.label === 'Arrêt de la passerelle');
  assert.equal(stop.level, 'warn');
  assert.match(stop.detail, /il y a 30 min : code 1, relancée 1 s après — TypeError: x is not a function/);
  const crash = d.lines.find(l => l.label === 'Erreur dans la passerelle');
  assert.match(crash.detail, /il y a 3 h : promesse — synchro en panne \(at sync \(appsync\.js:10:3\)\)/);
  assert.equal(d.lines.filter(l => l.label === 'Arrêt de la passerelle').length, 1);
  assert.ok(!d.lines.some(l => l.label === 'Arrêts et erreurs'));
  // processus tué de l'extérieur (code -1 sous Windows), sans message d'erreur : dit en clair ; arrêt de plus d'une semaine : oublié
  const k = D.diagnose(facts({ stops: [
    { t: '2026-11-20T10:00:00.000Z', event: 'garde', 'arrêt': 'code 1', dans_s: 1 },
    { t: '2026-12-01T19:59:50.000Z', event: 'garde', 'arrêt': 'code -1', dans_s: 1 },
  ] }), { now: NOW });
  const ks = k.lines.filter(l => l.label === 'Arrêt de la passerelle');
  assert.equal(ks.length, 1, 'celui d\'il y a 11 jours n\'est plus affiché');
  assert.match(ks[0].detail, /à l'instant : code -1 \(processus arrêté de l'extérieur : gestionnaire des tâches, antivirus, mise à jour…\), relancée 1 s après/);
});

test('renderDiag : texte simple (collable dans Discord), compte des problèmes, jamais de jeton', () => {
  const f = facts({ gateway: { answers: false, portOpen: false, pids: [] }, session: 'expirée' });
  const text = D.renderDiag(f, D.diagnose(f, { now: NOW }));
  assert.match(text, /^Diagnostic FS-CLI 3\.63\.0 · app Claude · win32/);
  assert.match(text, /XX  Passerelle : arrêtée/);
  assert.match(text, /→ fs-cli app-diagnostic --reparer/);
  assert.match(text, /2 problème\(s\), 0 avertissement\(s\)\.$/);
  assert.ok(!/\x1b\[/.test(text), 'aucune couleur');
});

test('tailJson : dernières lignes qui passent le filtre ; fichier absent ou lignes cassées → pas d\'erreur', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fscli-diag-'));
  const file = path.join(dir, 'garde.log');
  fs.writeFileSync(file, [
    JSON.stringify({ t: '1', event: 'garde', 'arrêt': 'code 1' }), 'ligne cassée {', JSON.stringify({ t: '2', event: 'garde', repartie: true }),
    JSON.stringify({ t: '3', event: 'garde', 'arrêt': 'signal SIGKILL' }), '',
  ].join('\n'));
  assert.deepEqual(D.tailJson(file, o => !!o['arrêt']).map(o => o.t), ['1', '3']);
  assert.deepEqual(D.tailJson(file, o => !!o['arrêt'], 1).map(o => o.t), ['3']);
  assert.deepEqual(D.tailJson(path.join(dir, 'absent.log'), () => true), []);
});

test('diagnose : réseau du bac à sable absent (installation d\'avant la 3.63.1) → problème, avec fs-cli app-install', () => {
  const base = facts();
  const none = D.diagnose(facts({ settings: { ...base.settings, egress: null } }), { now: NOW }).lines.find(l => l.label === 'Réseau du bac à sable');
  assert.equal(none.level, 'bad');
  assert.match(none.detail, /bloqués par le bac à sable/);
  assert.equal(none.fix, 'fs-cli app-install');
  assert.equal(D.diagnose(facts({ settings: { ...base.settings, egress: ['*'] } }), { now: NOW }).lines.find(l => l.label === 'Réseau du bac à sable').level, 'ok');
  assert.equal(D.diagnose(facts({ settings: { ...base.settings, egress: [] } }), { now: NOW }).lines.find(l => l.label === 'Réseau du bac à sable').level, 'warn');
  assert.ok(!D.diagnose(facts(), { now: NOW }).lines.some(l => l.label === 'Réseau du bac à sable'), 'réglage non relevé : rien affiché');
});

test('diagnose : France Student injoignable, pare-feu, panne du serveur → chacun dit quoi faire (vu sur Discord : « occupé » en boucle)', () => {
  const l = f => D.diagnose(facts(f), { now: NOW }).lines.find(x => x.label === 'Connexion à France Student');
  const net = l({ session: 'injoignable', netError: 'adresse introuvable : ENOTFOUND, pas d\'internet ou DNS bloqué' });
  assert.equal(net.level, 'bad');
  assert.match(net.detail, /impossible depuis ce PC \(adresse introuvable/);
  assert.match(net.fix, /VPN/);
  const fw = l({ session: 'pare-feu' });
  assert.equal(fw.level, 'bad');
  assert.match(fw.detail, /pare-feu de France Student/);
  const srv = l({ session: 'serveur', netError: 'erreur 502' });
  assert.equal(srv.level, 'warn');
  assert.match(srv.detail, /erreur 502/);
});

test('netReason : nom introuvable → message DNS, sans exception', async () => {
  assert.match(await D.netReason('nexiste-pas.invalid'), /adresse introuvable/);
});

// ── qui tient le port : passerelle de l'app, lancée à la main, bloquée, autre programme ──

const NODE = 'C:\\Program Files\\nodejs\\node.exe', CLI = 'C:\\npm\\node_modules\\fs-cli\\cli.js';
const appChain = [
  { pid: 11, ppid: 10, name: 'node.exe', cmd: `"${NODE}" ${CLI} gateway --fs-port 8787` },
  { pid: 10, ppid: 9, name: 'node.exe', cmd: `"${NODE}" ${CLI} gateway --fs-port 8787` },
  { pid: 9, ppid: 4, name: 'conhost.exe', cmd: `conhost.exe --headless "${NODE}" ${CLI} gateway --fs-port 8787` },
];
const manualChain = [
  { pid: 21, ppid: 20, name: 'node.exe', cmd: `"${NODE}" ${CLI} gateway` },
  { pid: 20, ppid: 19, name: 'node.exe', cmd: `"${NODE}" ${CLI} gateway` },
  { pid: 19, ppid: 18, name: 'cmd.exe', cmd: 'C:\\WINDOWS\\system32\\cmd.exe /d /s /c "fs-cli gateway"' },
];

test('parseExcludedRanges : plages réservées de netsh (avec ou sans « * ») ; le port dedans est trouvé', () => {
  const text = '\r\nPlage d\'exclusion de ports du protocole tcp\r\n\r\nPort de début    Port de fin\r\n----------    --------\r\n      5357        5357\r\n      8750        8849\r\n     50000       50059     *\r\n\r\n* - Exclusions de ports administrés.\r\n';
  const r = D.parseExcludedRanges(text);
  assert.deepEqual(r, [{ start: 5357, end: 5357 }, { start: 8750, end: 8849 }, { start: 50000, end: 50059 }]);
  assert.deepEqual(D.excludedRange(8787, r), { start: 8750, end: 8849 });
  assert.equal(D.excludedRange(18787, r), null);
  assert.equal(D.suggestPort(r), 18787);
  assert.deepEqual(D.parseExcludedRanges(''), []);
});

test('ownerKind : passerelle de l\'app (conhost --headless), lancée à la main (terminal, ou sans --fs-port), autre programme', () => {
  assert.equal(D.ownerKind(appChain, { port: 8787 }), 'app');
  assert.equal(D.ownerKind(manualChain, { port: 8787 }), 'manuel', 'fs-cli gateway sans --fs-port, dans un terminal');
  const byHand = [{ ...appChain[0] }, { ...appChain[1] }, { pid: 9, ppid: 1, name: 'powershell.exe', cmd: 'powershell.exe' }];
  assert.equal(D.ownerKind(byHand, { port: 8787 }), 'manuel', '« fs-cli gateway --fs-port 8787 » tapé dans PowerShell');
  // relancée cachée (conhost --headless) depuis un PowerShell encore ouvert : c'est bien la passerelle de l'app (vu le 13/12)
  assert.equal(D.ownerKind([...appChain, { pid: 4, ppid: 1, name: 'powershell.exe', cmd: 'powershell.exe -NoProfile' }], { port: 8787 }), 'app');
  assert.equal(D.ownerKind([{ pid: 5, name: 'docker-proxy', cmd: '/usr/bin/docker-proxy -host-port 8787' }], { port: 8787 }), 'autre');
  assert.equal(D.ownerKind([{ pid: 5, name: 'node', cmd: 'node /srv/autre/serveur.js' }], { port: 8787 }), 'autre');
  assert.equal(D.ownerKind([{ pid: 7, name: 'node', cmd: '/usr/bin/node /opt/fs-cli/cli.js gateway --fs-port 8787' }, { pid: 1, name: 'launchd', cmd: '/sbin/launchd' }], { port: 8787 }), 'app', 'service launchd');
  assert.equal(D.ownerKind([{ pid: 7, name: 'node', cmd: 'node /opt/fs-cli/cli.js gateway --fs-port 87870' }], { port: 8787 }), 'manuel', '87870 n\'est pas 8787');
  assert.equal(D.ownerKind([{ pid: 7, name: 'node.exe', cmd: '' }, { pid: 6, name: 'conhost.exe', cmd: 'conhost.exe --headless' }], { port: 8787, fsCli: true }), 'app', 'ligne de commande illisible, mais signature FS-CLI');
  assert.equal(D.ownerKind([], { port: 8787 }), null);
});

test('diagnose : passerelle lancée à la main → dit en clair qu\'elle s\'arrêtera avec son terminal (plus « version d\'avant la 3.63 »)', () => {
  const d = D.diagnose(facts({ gateway: { answers: true, fsCli: true, portOpen: true, kept: false, owner: { pid: 21, name: 'node.exe', cmd: manualChain[0].cmd, kind: 'manuel' } } }), { now: NOW });
  const l = d.lines.find(x => x.label === 'Passerelle');
  assert.equal(l.level, 'warn');
  assert.match(l.detail, /lancée à la main/);
  assert.match(l.detail, /PID 21/);
  assert.doesNotMatch(l.detail, /3\.63/);
  assert.match(l.fix, /ferme le terminal/);
  assert.deepEqual(d.repairs, [], 'jamais arrêtée d\'office : c\'est l\'utilisateur qui l\'a lancée');
});

test('diagnose : passerelle bloquée (son processus tient le port sans répondre) → réparable ; autre programme → nommé, avec --port', () => {
  const stuck = D.diagnose(facts({ gateway: { answers: false, portOpen: true, owner: { pid: 11, name: 'node.exe', cmd: appChain[0].cmd, kind: 'app' } } }), { now: NOW });
  const l = stuck.lines.find(x => x.label === 'Passerelle');
  assert.equal(l.level, 'bad');
  assert.match(l.detail, /bloquée : son processus \(node\.exe, PID 11\) tient le port 8787 mais ne répond plus/);
  assert.deepEqual(stuck.repairs, ['gateway']);
  const other = D.diagnose(facts({ gateway: { answers: false, portOpen: true, owner: { pid: 5, name: 'docker-proxy', cmd: 'x', kind: 'autre' } } }), { now: NOW });
  const o = other.lines.find(x => x.label === 'Passerelle');
  assert.match(o.detail, /occupé par un autre programme \(docker-proxy, PID 5\)/);
  assert.match(o.fix, /fs-cli app-install --port 18787/);
  assert.deepEqual(other.repairs, []);
  const answering = D.diagnose(facts({ gateway: { answers: true, fsCli: false, portOpen: true, owner: { pid: 5, name: 'python.exe', cmd: 'python -m http.server 8787', kind: 'autre' } } }), { now: NOW });
  assert.equal(levels(answering).Passerelle, 'bad', 'un autre programme qui répond n\'est pas la passerelle');
});

test('diagnose : port dans une plage réservée par Windows → cause dite (EACCES), --port proposé hors des plages ; échec noté par le gardien cité', () => {
  const d = D.diagnose(facts({ gateway: { answers: false, portOpen: false, excluded: { start: 8750, end: 8849 }, ranges: [{ start: 8750, end: 8849 }] } }), { now: NOW });
  const l = d.lines.find(x => x.label === 'Passerelle');
  assert.match(l.detail, /plage réservée par Windows \(8750-8849 : Hyper-V, WSL2 ou Docker\)/);
  assert.match(l.fix, /--port 18787.*netsh int ipv4 show excludedportrange protocol=tcp/);
  const f = facts({ gateway: { answers: false, portOpen: false }, stops: [{ t: '2026-12-01T19:00:00.000Z', event: 'garde', 'arrêt': 'échec au démarrage', erreur: 'Windows refuse le port 8787 (listen EACCES)' }] });
  assert.match(D.diagnose(f, { now: NOW }).lines.find(x => x.label === 'Passerelle').detail, /au dernier démarrage : Windows refuse le port 8787/);
});

test('diagnose : raccourci désactivé dans Gestionnaire des tâches › Démarrage → problème, réactivé seulement par --reparer', () => {
  const base = facts();
  const d = D.diagnose(facts({ startup: { ...base.startup, disabled: true } }), { now: NOW });
  const l = d.lines.find(x => x.label === 'Démarrage automatique');
  assert.equal(l.level, 'bad');
  assert.match(l.detail, /désactivé dans Gestionnaire des tâches › Démarrage/);
  assert.deepEqual(d.repairs, ['startup-enable']);
});

test('gatewayFacts : relevé Windows (processus du port, parents, plages réservées) avec des commandes simulées, lecture seule', async () => {
  const calls = [];
  const run = async (cmd, args) => {
    calls.push([cmd, ...args]);
    const script = Buffer.from(args.at(-1), 'base64').toString('utf16le');
    assert.doesNotMatch(script, /Stop-Process|Set-ItemProperty|netsh int ipv4 add|Remove-Item/, 'aucune commande qui modifie le système');
    return { ok: true, stdout: JSON.stringify({ procs: [{ pid: 11, ppid: 10 }, { pid: 10, ppid: 9 }], chain: manualChain, excluded: '  8750   8849\r\n' }) + '\r\n' };
  };
  const g = await D.gatewayFacts(8787, { platform: 'win32', run, probe: async () => ({ answers: true, fsCli: true, pid: 21 }), portOpen: async () => true });
  assert.equal(calls.length, 1);
  assert.equal(g.owner.kind, 'manuel');
  assert.equal(g.owner.pid, 21);
  assert.deepEqual(g.excluded, { start: 8750, end: 8849 });
  assert.equal(D.gatewayStatus(g, { port: 8787, platform: 'win32' }).ok, false, 'la passerelle qui répond n\'est pas celle de l\'app');
});

test('gatewayFacts : relevé macOS / Linux (lsof, ps) simulé ; passerelle de l\'app sous launchd', async () => {
  const run = async (cmd, args) => {
    if (cmd === 'pgrep') return { ok: true, stdout: '701\n' };
    if (cmd === 'lsof') return { ok: true, stdout: 'p701\n' };
    if (cmd === 'ps' && args.at(-1) === '701') return { ok: true, stdout: '    1 /opt/homebrew/bin/node /opt/fs-cli/cli.js gateway --fs-port 8787\n' };
    if (cmd === 'ps' && args.at(-1) === '1') return { ok: true, stdout: '    0 /sbin/launchd\n' };
    return { ok: false, stdout: '' };
  };
  const g = await D.gatewayFacts(8787, { platform: 'darwin', run, probe: async () => ({ answers: true, fsCli: true, pid: 701 }), portOpen: async () => true });
  assert.equal(g.owner.kind, 'app');
  assert.equal(g.owner.name, 'node');
  assert.equal(D.gatewayStatus({ ...g, supervised: true }, { port: 8787, platform: 'darwin' }).ok, true);
});

test('diagnose : réglages posés sans le mode France Student forcé → problème (l\'app reste sur le compte claude.ai, vu chez un utilisateur)', () => {
  const d = D.diagnose(facts({ settings: { ...facts().settings, mode: null } }), { now: NOW });
  const l = d.lines.find(x => x.label === 'Mode de l\'app');
  assert.equal(l?.level, 'bad');
  assert.match(l.detail, /claude\.ai/);
  assert.match(l.fix, /fs-cli app-install/);
  assert.ok(!D.diagnose(facts(), { now: NOW }).lines.some(x => x.label === 'Mode de l\'app'), 'mode forcé : rien à signaler');
});

test('journal de l\'app : dernier démarrage en mode France Student et son état ; plus ancien que « since » ignoré', () => {
  const log = [
    '2026-12-10 20:36:50 [info] [custom-3p] 3P mode active { provider: \'gateway\' }',
    '2026-12-10 20:36:53 [info] [custom-3p] ConfigHealth recomputed { state: \'unreachable\', provider: \'gateway\' }',
    '2026-12-12 16:06:55 [info] [custom-3p] 3P mode active { provider: \'gateway\' }',
    'ligne sans date',
    '2026-12-12 16:06:56 [info] [custom-3p] ConfigHealth recomputed { state: \'healthy\', provider: \'gateway\' }',
  ].join('\n');
  const l = D.lastAppLaunch(log);
  assert.equal(new Date(l.at).toISOString(), new Date('2026-12-12T16:06:55').toISOString());
  assert.equal(l.health, 'healthy');
  assert.equal(D.lastAppLaunch(log, new Date('2026-12-12T17:00:00').getTime()), null);
  assert.equal(D.lastAppLaunch(''), null);
  assert.match(D.appLogFile('win32', { LOCALAPPDATA: 'C:\\L' }), /Claude-3p[\\/]logs[\\/]main\.log$/);
});

test('diagnose : app ouverte sans démarrage en mode France Student dans son journal → problème (compte claude.ai) ; démarrage vu → rien', () => {
  const started = new Date(NOW - 10 * 60_000).toISOString();
  const bad = D.diagnose(facts({ app: { installed: true, running: true, started }, appLog: null }), { now: NOW });
  assert.equal(bad.lines.find(x => x.label === 'App lancée')?.level, 'bad');
  const ok = D.diagnose(facts({ app: { installed: true, running: true, started }, appLog: { at: NOW - 9 * 60_000, health: 'healthy' } }), { now: NOW });
  assert.ok(!ok.lines.some(x => x.label === 'App lancée'));
  const down = D.diagnose(facts({ app: { installed: true, running: true, started }, appLog: { at: NOW - 9 * 60_000, health: 'unreachable' } }), { now: NOW });
  assert.equal(down.lines.find(x => x.label === 'App lancée')?.level, 'warn');
});

test('(13/12) dernière demande = sonde ou titre de l\'app (réponse locale, sans durée) : jamais « NaN s »', () => {
  const t = new Date(NOW - 5000).toISOString();
  const d = D.diagnose(facts({ requests: [{ t, event: 'local', kind: 'probe', outcome: 'ok' }] }), { now: NOW });
  const line = d.lines.find(l => l.label === 'Dernières demandes');
  assert.ok(line, 'ligne présente');
  assert.doesNotMatch(line.text || line.detail || JSON.stringify(line), /NaN/);
  assert.match(JSON.stringify(line), /réponse locale, immédiate/);
  const d2 = D.diagnose(facts({ requests: [{ t, event: 'request', kind: 'main', outcome: 'ok', ms: 4200 }] }), { now: NOW });
  assert.match(JSON.stringify(d2.lines.find(l => l.label === 'Dernières demandes')), /ok en 4 s/);
});
