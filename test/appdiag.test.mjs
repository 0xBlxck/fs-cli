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
  settings: { url: 'http://127.0.0.1:8787', version: '3.63.0', models: MODELS },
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

test('diagnose : app pas branchée → problème, avec la commande à lancer', () => {
  const d = D.diagnose(facts({ settings: null }), { now: NOW });
  const l = d.lines.find(x => x.label === 'Réglages de l\'app');
  assert.equal(l.level, 'bad');
  assert.equal(l.fix, 'fs-cli app-install');
  assert.ok(!d.lines.some(x => x.label === 'Modèles du sélecteur'), 'pas de comparaison sans réglages');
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
