// Moteur natif (outils client officiels de FS) avec un FAUX serveur : traduction des appels, exécution, garde-fous, résultats renvoyés
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fscli-native-'));
process.env.FS_CLI_HOME = path.join(tmp, 'home');
const { runNative, mapCall, documentFileName } = await import('../src/native.js');
const { detectEnv } = await import('../src/tools.js');
const { cfg } = await import('../src/config.js');
await detectEnv();

/** faux serveur FS : joue un scénario (liste de tours) ; chaque tour renvoie du texte et/ou des appels d'outils */
function fakeFs(turns) {
  const st = { reqs: [], i: 0 };
  const stream = async (o) => {
    st.reqs.push({ chatId: o.chatId, content: o.content, toolResults: o.toolResults, clientTools: o.clientTools });
    if (!o.chatId) o.onChat?.('chat-1');
    const t = turns[st.i++] || { text: 'fin' };
    if (t.text) o.onText?.(t.text);
    return { text: t.text || '', usage: null, toolCalls: t.calls || [], documents: t.documents || [] };
  };
  return { st, stream };
}
const mk = (over = {}) => {
  const dir = fs.mkdtempSync(path.join(tmp, 'ws-'));
  const S = { chatId: null, sid: 'abcd', agentId: -2003, cwd: dir, targetDir: null, undo: [], allow: {}, pendingResults: [], notes: [], tokens: { in: 0, out: 0 }, slots: {}, ...over };
  return { dir, S };
};
const io = (ask = async () => 'o') => ({ signal: new AbortController().signal, ask, ctxPct: async () => null });

test('mapCall : noms et arguments traduits', () => {
  assert.deepEqual(mapCall('list_directory', { path: '.', depth: 2 }), { name: 'list_dir', args: { path: '.', depth: 2 } });
  assert.deepEqual(mapCall('read_file', { path: 'a.js', start_line: 10, end_line: 19 }).args, { path: 'a.js', offset: 10, limit: 10 });
  assert.equal(mapCall('search_files', { query: 'foo', glob: '*.js' }).name, 'grep');
  assert.deepEqual(mapCall('edit_file', { path: 'a', old_text: 'x', new_text: 'y', replace_all: true }).args, { path: 'a', old_string: 'x', new_string: 'y', replace_all: true });
  assert.equal(mapCall('run_command', { command: 'dir', timeout_seconds: 5 }).args.timeout, 5);
  assert.equal(mapCall('inconnu', {}), null);
});

test('boucle complète : écrire, lire, chercher, lancer une commande — résultats renvoyés avec les bons callId', async () => {
  const { dir, S } = mk();
  const f = fakeFs([
    { text: 'Je crée le fichier.', calls: [{ callId: 'c1', name: 'write_file', arguments: { path: 'hello.txt', content: 'Bonjour natif\n' } }] },
    { calls: [{ callId: 'c2', name: 'read_file', arguments: { path: 'hello.txt' } }, { callId: 'c3', name: 'search_files', arguments: { query: 'natif' } }, { callId: 'c4', name: 'list_directory', arguments: { path: '.' } }] },
    { calls: [{ callId: 'c5', name: 'run_command', arguments: { command: 'cat hello.txt' } }] },
    { text: 'Terminé : hello.txt contient « Bonjour natif ».' },
  ]);
  await runNative(S, 'crée hello.txt puis vérifie', { ...io(), stream: f.stream });
  assert.equal(fs.readFileSync(path.join(dir, 'hello.txt'), 'utf8'), 'Bonjour natif\n');
  assert.equal(f.st.reqs.length, 4);
  assert.ok(f.st.reqs[0].content.startsWith('[abcd] '), 'étiquette sur le 1er message');
  assert.deepEqual(f.st.reqs[0].clientTools, ['list_directory', 'read_file', 'search_files', 'edit_file', 'write_file', 'run_command']);
  assert.equal(S.chatId, 'chat-1'); assert.ok(f.st.reqs.slice(1).every(r => r.chatId === 'chat-1' && !r.content), 'les suites ne renvoient que des toolResults');
  const r2 = f.st.reqs[2].toolResults;
  assert.deepEqual(r2.map(r => r.callId), ['c2', 'c3', 'c4']);                       // un résultat par appel, même ordre
  assert.match(r2[0].output, /Bonjour natif/); assert.match(r2[1].output, /hello\.txt:1:/); assert.match(r2[2].output, /hello\.txt/);
  assert.ok(r2.every(r => r.isError === false));
  assert.match(f.st.reqs[3].toolResults[0].output, /Bonjour natif/);
});

test('erreurs : outil inconnu, fichier absent, texte à éditer introuvable → isError', async () => {
  const { S } = mk();
  const f = fakeFs([
    { calls: [{ callId: 'a', name: 'delete_everything', arguments: {} }, { callId: 'b', name: 'read_file', arguments: { path: 'nope.txt' } }, { callId: 'c', name: 'edit_file', arguments: { path: 'nope.txt', old_text: 'x', new_text: 'y' } }] },
    { text: 'ok' },
  ]);
  await runNative(S, 'test', { ...io(), stream: f.stream });
  const r = f.st.reqs[1].toolResults;
  assert.deepEqual(r.map(x => x.callId), ['a', 'b', 'c']); assert.ok(r.every(x => x.isError === true));
  assert.match(r[0].output, /inconnu/i);
});

test('garde-fous : commande interdite refusée, suppression → menu (refus = isError), secret → confirmation', { skip: process.platform !== 'win32' && 'commandes PowerShell (Windows)' }, async () => {
  const { dir, S } = mk();
  fs.writeFileSync(path.join(dir, 'x.txt'), 'garde-moi');
  const asked = [];
  const ask = async q => { asked.push(q); return 'n'; };                          // l'utilisateur refuse tout
  const secret = 'const K = "sk-' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8s9T0";'; // scan-ignore
  const f = fakeFs([
    { calls: [
      { callId: '1', name: 'run_command', arguments: { command: 'Format-Volume -DriveLetter D' } },
      { callId: '2', name: 'run_command', arguments: { command: 'Remove-Item .\\x.txt' } },
      { callId: '3', name: 'write_file', arguments: { path: 'k.js', content: secret } },
    ] },
    { text: 'ok' },
  ]);
  await runNative(S, 'test', { ...io(ask), stream: f.stream });
  const r = f.st.reqs[1].toolResults;
  assert.ok(r.every(x => x.isError), 'les trois sont des erreurs');
  assert.match(r[0].output, /politique de sécurité/);
  assert.match(r[1].output, /refus/i);
  assert.ok(fs.existsSync(path.join(dir, 'x.txt')), 'x.txt conservé'); assert.ok(!fs.existsSync(path.join(dir, 'k.js')), 'secret non écrit');
});

test('workspace : un chemin hors du dossier de travail demande confirmation', async () => {
  const { dir, S } = mk();
  const outside = path.join(tmp, 'dehors.txt'); fs.writeFileSync(outside, 'secret perso');
  let asks = 0;
  const f = fakeFs([{ calls: [{ callId: 'z', name: 'read_file', arguments: { path: outside } }] }, { text: 'ok' }]);
  await runNative(S, 'test', { ...io(async () => { asks++; return 'n'; }), stream: f.stream });
  assert.ok(f.st.reqs[1].toolResults[0].isError, 'refusé');
  const g = fakeFs([{ calls: [{ callId: 'y', name: 'read_file', arguments: { path: 'ok.txt' } }] }, { text: 'ok' }]);
  fs.writeFileSync(path.join(dir, 'ok.txt'), 'dedans');
  await runNative(S, 'test', { ...io(async () => { asks++; return 'n'; }), stream: g.stream });
  assert.equal(g.st.reqs[1].toolResults[0].isError, false);
});

test('dossier cible : les chemins relatifs sont résolus dans le workspace cité', async () => {
  const target = fs.mkdtempSync(path.join(tmp, 'cible-'));
  const { dir, S } = mk({ targetDir: target });
  const f = fakeFs([{ calls: [{ callId: 'w', name: 'write_file', arguments: { path: 'sous/a.txt', content: 'x' } }] }, { text: 'ok' }]);
  await runNative(S, 'test', { ...io(), stream: f.stream });
  assert.ok(fs.existsSync(path.join(target, 'sous', 'a.txt'))); assert.deepEqual(fs.readdirSync(dir), []);
});

test('limites FS : résultat tronqué à 40 000 caractères', async () => {
  const { dir, S } = mk();
  fs.writeFileSync(path.join(dir, 'gros.txt'), Array.from({ length: 6000 }, (_, i) => 'ligne numéro ' + i + ' ' + 'x'.repeat(30)).join('\n'));
  const f = fakeFs([{ calls: [{ callId: 'g', name: 'read_file', arguments: { path: 'gros.txt', start_line: 1, end_line: 6000 } }] }, { text: 'ok' }]);
  await runNative(S, 'test', { ...io(), stream: f.stream });
  assert.ok(f.st.reqs[1].toolResults[0].output.length <= 40500);
});

test('interruption : le signal annule la boucle sans renvoyer de résultats', async () => {
  const { S } = mk();
  const ac = new AbortController();
  const f = fakeFs([{ calls: [{ callId: 'q', name: 'list_directory', arguments: { path: '.' } }] }, { text: 'ok' }]);
  const stream = async o => { const r = await f.stream(o); ac.abort(); return r; };
  await assert.rejects(runNative(S, 'test', { signal: ac.signal, ask: async () => 'o', stream, ctxPct: async () => null }), e => e.name === 'AbortError');
  assert.equal(f.st.reqs.length, 1);
});

test('refus d\'outils avec la récupération coupée (refusalRecover=false) : aucune relance, modèle retenu', async () => {
  cfg.refusalRecover = false;
  const { S } = mk({ chatId: 'conv-x', agentId: -1004 });
  const f = fakeFs([{ text: 'Le chat France Student ne peut pas servir de moteur à FS-CLI. Colle ici le contenu de index.html.' }, { text: 'ne doit jamais être demandé' }]);
  await runNative(S, 'améliore mon site', { ...io(), stream: f.stream });
  assert.equal(f.st.reqs.length, 1);                                             // pas d'insistance après un refus de principe
  assert.ok(cfg.toolRefusals['-1004']);                                          // signalé ensuite dans /models et au choix du modèle
  cfg.refusalRecover = true;
});

test('refus d\'outils : 1 précision factuelle, et si le modèle comprend, il travaille', async () => {
  const { dir, S } = mk({ chatId: 'conv-r', agentId: -2002 });
  fs.writeFileSync(path.join(dir, 'a.txt'), 'x');
  const f = fakeFs([
    { text: 'Je ne peux pas servir de moteur à un outil externe.' },
    { calls: [{ callId: 'c1', name: 'read_file', arguments: { path: 'a.txt' } }] },
    { text: 'Lu.' },
  ]);
  await runNative(S, 'lis a.txt', { ...io(), stream: f.stream });
  assert.equal(f.st.reqs.length, 3);
  assert.match(f.st.reqs[1].content, /outils client officiels de France Student/);
  assert.equal(S.agentId, -2002, 'même modèle');
});

test('refus d\'outils persistant : JAMAIS de changement de modèle tout seul ; le menu propose, l\'utilisateur choisit (puis on s\'arrête)', async () => {
  const refuse = { text: 'Je ne peux pas servir de moteur à un outil externe.' };
  // sans menu (fs-cli -p) : précision avec le même modèle, puis on s'arrête et on prévient
  let { S } = mk({ chatId: 'conv-s', agentId: -2002 });
  let seen = [];
  let f = fakeFs([refuse, refuse, refuse]);
  let r = await runNative(S, 'crée b.txt', { ...io(), stream: async o => { seen.push(o.agentId); return f.stream(o); } });
  assert.deepEqual(seen, [-2002, -2002], 'Haiku, puis Haiku après la précision — aucun autre modèle');
  assert.equal(S.agentId, -2002);
  assert.equal(r.switchedTo, undefined);
  // avec menu : l'utilisateur choisit Opus (2e choix) → la demande d'origine repart avec Opus, une seule fois
  ({ S } = mk({ chatId: 'conv-s2', agentId: -2002 }));
  seen = []; const menus = [];
  f = fakeFs([refuse, refuse, refuse, refuse]);
  r = await runNative(S, 'crée b.txt', { ...io(), choose: async o => { menus.push(o.options); return 1; }, stream: async o => { seen.push(o.agentId); return f.stream(o); } });
  assert.deepEqual(menus, [['Relancer avec Claude Sonnet 5.5', 'Relancer avec Claude Opus 5.5', 'Ne rien relancer (je change avec /model)']]);
  assert.deepEqual(seen, [-2002, -2002, -2001]);
  assert.equal(f.st.reqs[2].content, 'crée b.txt', 'la demande d\'origine, pas la précision');
  assert.deepEqual([S.agentId, r.switchedTo], [-2001, -2001]);
  // « Ne rien relancer » : on garde le modèle
  ({ S } = mk({ chatId: 'conv-s3', agentId: -2002 }));
  f = fakeFs([refuse, refuse]);
  await runNative(S, 'crée b.txt', { ...io(), choose: async () => 2, stream: f.stream });
  assert.equal(f.st.reqs.length, 2);
  assert.equal(S.agentId, -2002);
});

test('--max-turns : S.maxSteps limite les étapes de cette exécution (sans toucher à la config)', async () => {
  const { dir, S } = mk({ chatId: 'conv-m', maxSteps: 2 });
  fs.writeFileSync(path.join(dir, 'a.txt'), 'x');
  const call = { calls: [{ callId: 'c', name: 'read_file', arguments: { path: 'a.txt' } }] };
  const f = fakeFs([call, call, call, call, { text: 'fin' }]);
  const before = cfg.maxSteps;
  const r = await runNative(S, 'boucle', { ...io(), stream: f.stream });
  assert.equal(f.st.reqs.length, 2);
  assert.equal(r.hitLimit, true);
  assert.equal(cfg.maxSteps, before);
});

// ── « panneau de code » du site (outil serveur createDocument, nov. 2026) : le modèle y met parfois le fichier au lieu d'appeler write_file ──
test('documents du site : un titre de fichier devient un chemin du dossier de travail, le reste non', () => {
  assert.equal(documentFileName({ title: 'carla_env.py' }), 'carla_env.py');
  assert.equal(documentFileName({ title: 'src/app.js' }), 'src/app.js');
  assert.equal(documentFileName({ title: 'Rapport de sécurité' }), null);          // pas un fichier
  assert.equal(documentFileName({ title: '../evil.js' }), null);                    // jamais hors du dossier par ce chemin
  assert.equal(documentFileName({ title: 'C:\\Windows\\x.dll' }), null);
  assert.equal(documentFileName({ title: '/etc/passwd.txt' }), null);
});

test('documents du site : le fichier est écrit À L\'IDENTIQUE (indentation comprise) et le modèle est prévenu ; un document « texte » est seulement montré', async () => {
  const { dir, S } = mk();
  const py = 'class A:\n    def tick(self):\n        while True:\n            try:\n                if self.x:\n                    break\n            except RuntimeError:\n                raise\n';
  const f = fakeFs([{ text: '`carla_env.py` est disponible dans le panneau de code.', documents: [
    { id: 'file-1', title: 'carla_env.py', kind: 'code', content: py },
    { id: 'file-2', title: 'Notes de conception', kind: 'text', content: '# Notes\nrien' },
  ] }]);
  await runNative(S, 'crée carla_env.py', { ...io(), stream: f.stream });
  assert.equal(fs.readFileSync(path.join(dir, 'carla_env.py'), 'utf8'), py);
  assert.ok(!fs.existsSync(path.join(dir, 'Notes de conception')));
  assert.ok(S.undo.length >= 1, 'annulable avec /rewind comme un write_file');
  assert.ok(S.notes.some(n => /carla_env\.py/.test(n) && /write_file/.test(n)));
  assert.ok(S.notes.some(n => /Notes de conception/.test(n)));
});

test('documentsOf : forme réelle renvoyée par France Student (parts « tool-createDocument »)', async () => {
  const { documentsOf } = await import('../src/api.js');
  const parts = [
    { type: 'text', text: 'ok' },
    { type: 'tool-createDocument', toolCallId: 'call_1', state: 'output-available', input: { title: 'a.py', kind: 'code', content: 'if x:\n    y()\n' }, output: { id: 'file-9', title: 'a.py', kind: 'code', content: 'if x:\n    y()\n' } },
    { type: 'tool-updateDocument', toolCallId: 'call_2', state: 'output-available', input: { id: 'file-9', description: 'ajoute z' }, output: { id: 'file-9', title: 'a.py', kind: 'code', content: 'The document has been updated successfully.' } },
    { type: 'tool-createDocument', state: 'output-error', input: { title: 'b.py', content: 'x' } },
  ];
  const d = documentsOf(parts);
  assert.equal(d.length, 2);
  assert.deepEqual(d[0], { id: 'file-9', title: 'a.py', kind: 'code', content: 'if x:\n    y()\n', update: false });
  assert.equal(d[1].update, true); assert.equal(d[1].content, null, 'mise à jour sans contenu : rien d\'écrit au hasard');
});

test('documents du site : « index.html — Nébula » devient index.html ; un document MIS À JOUR est relu sur le site puis écrit', async () => {
  assert.equal(documentFileName({ title: 'index.html — Nébula' }), 'index.html');
  assert.equal(documentFileName({ title: 'app.js : serveur' }), 'app.js');
  assert.equal(documentFileName({ title: 'Plan — étape 1' }), null);
  const { dir, S } = mk();
  const f = fakeFs([{ text: 'Mis à jour.', documents: [{ id: 'file-7', title: 'page.html — Accueil', kind: 'code', content: null, update: true }] }]);
  await runNative(S, 'modifie la page', { ...io(), stream: f.stream, readDocument: async id => (id === 'file-7' ? '<p>v2</p>\n' : '') });
  assert.equal(fs.readFileSync(path.join(dir, 'page.html'), 'utf8'), '<p>v2</p>\n');
});

test('GPT refuse dès le 1er message : même demande SEULE dans une conversation neuve (pas de précision dans la conversation refusée)', async () => {
  const { dir, S } = mk({ chatId: null, agentId: -1004 });
  fs.writeFileSync(path.join(dir, 'a.txt'), 'x');
  const f = fakeFs([
    { text: 'Le chat France Student ne peut pas servir de moteur à un agent externe ou à un IDE.' },
    { calls: [{ callId: 'c1', name: 'read_file', arguments: { path: 'a.txt' } }] },
    { text: 'Lu.' },
  ]);
  const full = 'lis a.txt\n\nPréférences de l\'utilisateur : …\n\nMes guides de travail (skills) …';
  await runNative(S, full, { ...io(), stream: f.stream, bare: 'lis a.txt' });
  assert.equal(f.st.reqs.length, 3);
  assert.equal(f.st.reqs[0].chatId, null);
  assert.equal(f.st.reqs[1].chatId, null, 'nouvel essai dans une conversation NEUVE');
  assert.match(f.st.reqs[1].content, /lis a\.txt$/);
  assert.doesNotMatch(f.st.reqs[1].content, /Préférences|skills|outils client officiels/, 'la demande seule, sans ajout ni précision');
  assert.equal(S.agentId, -1004, 'même modèle');
  assert.equal(S.ctxSent, true, 'cette conversation ne reçoit pas le bloc de contexte');
});

test('refus de Claude au 1er message, ou de GPT plus tard dans la conversation : précision dans la même conversation (comme avant)', async () => {
  const claude = mk({ chatId: null, agentId: -2003 });
  const f1 = fakeFs([{ text: 'Je ne peux pas servir de moteur à un outil externe.' }, { text: 'Compris.' }]);
  await runNative(claude.S, 'demande\n\nPréférences…', { ...io(), stream: f1.stream, bare: 'demande' });
  assert.match(f1.st.reqs[1].content, /outils client officiels de France Student/);
  const gpt = mk({ chatId: 'conv-g', agentId: -1001 });   // GPT-6 Sol (Astra : directement Sonnet, test suivant)
  const f2 = fakeFs([{ text: 'Je ne peux pas servir de moteur à un outil externe.' }, { text: 'Compris.' }]);
  await runNative(gpt.S, 'suite', { ...io(), stream: f2.stream, bare: 'suite' });
  assert.equal(f2.st.reqs[1].chatId, 'conv-g');
  assert.match(f2.st.reqs[1].content, /outils client officiels de France Student/);
});

test('affichage : citations de la recherche web retirées, listes de tâches collées remises à la ligne (même coupées entre deux morceaux)', async () => {
  const { textCleaner, cleanText } = await import('../src/native.js');
  const c = textCleaner();
  const parts = ['Je pars sur OFFGRID. ', 'citeturn546988', 'search1', 'Fin.\n- [~] Poser une direction.\n- [ ] Livrer le site.', '- ', '[x] Poser une direction.'];
  const out = parts.map(p => c.push(p)).join('') + c.flush();
  assert.doesNotMatch(out, /cite|turn546988|search1|[-]/);
  assert.match(out, /Livrer le site\.\n- \[x\] Poser/);
  assert.equal(cleanText('acitexb.- [ ] c'), 'ab.\n- [ ] c');
  // coupé à n'importe quel endroit (vu en vrai : « aperçu.- [x] Choisir… » restait collé)
  const src = '- [ ] Te livrer le site dans l’aperçu.- [x] Choisir la direction.';
  for (let i = 1; i < src.length; i++) {
    const k = textCleaner();
    const o = k.push(src.slice(0, i)) + k.push(src.slice(i)) + k.flush();
    assert.match(o, /aperçu\.\n- \[x\] Choisir/, `coupure à ${i}`);
  }
});

test('documents du site : « OFFGRID — index.html » → index.html ; page HTML sans nom → index.html (ou un nom tiré du titre)', async () => {
  const { documentFileName, htmlDocumentName } = await import('../src/native.js');
  assert.equal(documentFileName({ title: 'OFFGRID — index.html' }), 'index.html');
  assert.equal(documentFileName({ title: 'ORBIT — Studio créatif' }), null);
  const { dir } = mk();
  assert.equal(htmlDocumentName({ title: 'ORBIT — Studio créatif', kind: 'html', content: '<!DOCTYPE html>' }, dir), 'index.html');
  fs.writeFileSync(path.join(dir, 'index.html'), 'x');
  assert.equal(htmlDocumentName({ title: 'ORBIT — Studio créatif', kind: 'html', content: '<!DOCTYPE html>' }, dir), 'orbit-studio-creatif.html');
  assert.equal(htmlDocumentName({ title: 'Notes', kind: 'text', content: 'bonjour' }, dir), null);
});

test('erreur d\'OpenAI après la recherche web : la même demande repart une fois sans recherche web, puis plus de web pour la demande', async () => {
  const before = cfg.webSearch, beforeAuto = cfg.webAuto; cfg.webSearch = true; cfg.webAuto = false;   // « /web toujours » : GPT a le web à chaque demande
  try {
    const { dir, S } = mk({ agentId: -1004 });
    const reqs = []; let n = 0;
    const stream = async (o) => {
      reqs.push({ web: o.webSearch, content: o.content, toolResults: o.toolResults, chatId: o.chatId });
      if (!o.chatId) o.onChat?.('chat-w');
      n++;
      if (n === 1) { const e = new Error('Erreur du serveur: 502 BAD_GATEWAY "openai_v2 responses request failed: 200: An error occurred while processing your request."'); e.serverError = true; throw e; }
      if (n === 2) return { text: '', usage: null, toolCalls: [{ callId: 'w1', name: 'write_file', arguments: JSON.stringify({ path: 'index.html', content: '<h1>ok</h1>' }) }], documents: [] };
      return { text: 'fini', usage: null, toolCalls: [], documents: [] };
    };
    await runNative(S, 'dev moi un site', { ...io(), stream });
    assert.deepEqual(reqs.map(r => r.web), [true, false, false]);        // 2e essai sans web, et la suite de la demande aussi
    assert.equal(reqs[1].content, reqs[0].content);                      // même demande
    assert.equal(reqs[1].chatId, 'chat-w');                              // dans la conversation déjà ouverte (pas une neuve)
    assert.equal(fs.readFileSync(path.join(dir, 'index.html'), 'utf8'), '<h1>ok</h1>');
  } finally { cfg.webSearch = before; cfg.webAuto = beforeAuto; }
});

test('recherche web en mode auto : GPT ne l\'a que si la demande en a besoin ; Claude l\'a toujours ; « sans chercher » la coupe', async () => {
  const before = cfg.webSearch, beforeAuto = cfg.webAuto; cfg.webSearch = true; cfg.webAuto = true;
  try {
    const sent = async (agentId, text) => {
      const { S } = mk({ agentId });
      let web;
      const stream = async (o) => { web = o.webSearch; return { text: 'ok', usage: null, toolCalls: [], documents: [] }; };
      await runNative(S, text, { ...io(), stream });
      return web;
    };
    assert.equal(await sent(-1004, 'Lance node --version et donne-moi le résultat'), false);
    assert.equal(await sent(-1004, 'quelle est la dernière version de node ?'), true);
    assert.equal(await sent(-1004, 'lis https://nodejs.org/en/blog et résume'), true);
    assert.equal(await sent(-1004, 'quelle est la dernière version de node ? sans chercher sur le web'), false);
    assert.equal(await sent(-2003, 'Lance node --version et donne-moi le résultat'), true, 'Claude garde la recherche web');
    cfg.webAuto = false;
    assert.equal(await sent(-1004, 'Lance node --version et donne-moi le résultat'), true, '« /web toujours »');
    cfg.webSearch = false;
    assert.equal(await sent(-1004, 'quelle est la dernière version de node ?'), false, 'web off → jamais');
  } finally { cfg.webSearch = before; cfg.webAuto = beforeAuto; }
});

test('erreur d\'OpenAI : sans recherche web, ou erreur qui n\'est pas du serveur → pas de nouvel essai', async () => {
  const before = cfg.webSearch;
  try {
    for (const [web, err] of [[false, Object.assign(new Error('Erreur du serveur: 502 BAD_GATEWAY'), { serverError: true })], [true, new Error('Réponse vide / flux interrompu')]]) {
      cfg.webSearch = web;
      const { S } = mk({ agentId: -1004 });
      let n = 0;
      const stream = async () => { n++; throw err; };
      await assert.rejects(runNative(S, 'x', { ...io(), stream }), err);
      assert.equal(n, 1);
    }
  } finally { cfg.webSearch = before; }
});

test('pare-feu de France Student (403 FIREWALL) : un nouvel essai ; encore bloqué sur des résultats → sans les lignes refusées, puis note « contenu non transmis » (jamais le contenu déguisé)', async () => {
  const { FIREWALL_NOTE } = await import('../src/native.js');
  const fw = () => Object.assign(new Error('403 — le pare-feu de France Student (Cloudflare) a bloqué la requête.'), { status: 403, code: 'FIREWALL' });
  const { dir, S } = mk();
  fs.writeFileSync(path.join(dir, 'secret.txt'), '<script>alert(1)</script> UNION SELECT');
  const reqs = []; let n = 0;
  const stream = async o => {
    reqs.push({ content: o.content, results: o.toolResults && o.toolResults.map(r => ({ ...r })) });
    if (!o.chatId) o.onChat?.('chat-fw');
    n++;
    if (n === 1) throw fw();                                          // passager : le 2e essai passe
    if (n === 2) return { text: '', usage: null, toolCalls: [{ callId: 'r1', name: 'read_file', arguments: JSON.stringify({ path: 'secret.txt' }) }], documents: [] };
    if (n >= 3 && n <= 5) throw fw();                                 // les résultats sont refusés deux fois, puis encore sans la ligne
    return { text: 'fini', usage: null, toolCalls: [], documents: [] };
  };
  await runNative(S, 'lis secret.txt', { ...io(), stream, firewallDelayMs: 0 });
  assert.equal(reqs.length, 6);
  assert.equal(reqs[1].content, reqs[0].content, 'même demande renvoyée');
  assert.match(reqs[2].results[0].output, /UNION SELECT/);
  assert.match(reqs[3].results[0].output, /UNION SELECT/, '2e essai : contenu identique (rien de déguisé)');
  assert.match(reqs[4].results[0].output, /ligne non transmise : le pare-feu de France Student la refuse/, '3e essai : la ligne refusée n\'est pas envoyée, et c\'est dit');
  assert.doesNotMatch(reqs[4].results[0].output, /UNION SELECT|<script>/);
  assert.deepEqual(reqs[5].results, [{ callId: 'r1', output: FIREWALL_NOTE, isError: true }], 'encore refusé : note à la place de tout le résultat');
});

test('pare-feu : résultat refusé sans aucune ligne reconnue → note « contenu non transmis » directement (pas d\'essai inutile)', async () => {
  const { FIREWALL_NOTE } = await import('../src/native.js');
  const fw = () => Object.assign(new Error('403 — le pare-feu de France Student (Cloudflare) a bloqué la requête.'), { status: 403, code: 'FIREWALL' });
  const { dir, S } = mk();
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'Un texte banal.\nRien de spécial ici.\n');
  const reqs = []; let n = 0;
  const stream = async o => {
    reqs.push({ results: o.toolResults && o.toolResults.map(r => ({ ...r })) });
    if (!o.chatId) o.onChat?.('chat-fw3');
    n++;
    if (n === 1) return { text: '', usage: null, toolCalls: [{ callId: 'r1', name: 'read_file', arguments: JSON.stringify({ path: 'notes.txt' }) }], documents: [] };
    if (n === 2 || n === 3) throw fw();
    return { text: 'fini', usage: null, toolCalls: [], documents: [] };
  };
  await runNative(S, 'lis notes.txt', { ...io(), stream, firewallDelayMs: 0 });
  assert.equal(reqs.length, 4);
  assert.deepEqual(reqs[3].results, [{ callId: 'r1', output: FIREWALL_NOTE, isError: true }]);
});

test('(vu en vrai, Discord) pare-feu : un fichier refusé pour UNE ligne arrive sans cette ligne (le reste est transmis) ; la lecture n\'est pas notée « déjà reçue » : la relecture renvoie le contenu, pas « fichier inchangé »', async () => {
  const fw = () => Object.assign(new Error('403 — le pare-feu de France Student (Cloudflare) a bloqué la requête.'), { status: 403, code: 'FIREWALL' });
  const { dir, S } = mk();
  fs.writeFileSync(path.join(dir, 'audit.md'), 'Ligne 1 de l\'audit\nLigne 2 : rm -rf /tmp/build\n');
  const reqs = []; let n = 0;
  const read = id => ({ text: '', usage: null, toolCalls: [{ callId: id, name: 'read_file', arguments: JSON.stringify({ path: 'audit.md' }) }], documents: [] });
  const stream = async o => {
    reqs.push({ results: o.toolResults && o.toolResults.map(r => ({ ...r })) });
    if (!o.chatId) o.onChat?.('chat-fw2');
    n++;
    if (n === 1) return read('r1');
    if (n === 2 || n === 3) throw fw();                               // les résultats de r1 sont refusés deux fois → renvoyés sans la ligne refusée
    if (n === 4) return read('r2');                                    // le modèle relit le même fichier
    return { text: 'fini', usage: null, toolCalls: [], documents: [] };
  };
  await runNative(S, 'lis audit.md', { ...io(), stream, firewallDelayMs: 0 });
  assert.equal(reqs[3].results.length, 1);
  assert.equal(reqs[3].results[0].callId, 'r1');
  assert.match(reqs[3].results[0].output, /Ligne 1 de l'audit/, 'le reste du fichier est transmis');
  assert.match(reqs[3].results[0].output, /ligne non transmise : le pare-feu de France Student la refuse \(commande système\)/);
  assert.match(reqs[3].results[0].output, /1 ligne de ce résultat n'est pas transmise/);
  assert.doesNotMatch(reqs[3].results[0].output, /rm -rf/, 'la ligne refusée n\'est pas envoyée');
  assert.ok(!reqs[3].results[0].isError, 'ce n\'est plus une erreur : le modèle a le fichier');
  assert.match(reqs[4].results[0].output, /rm -rf \/tmp\/build/, 'relecture : le vrai contenu');
  assert.doesNotMatch(reqs[4].results[0].output, /inchangé depuis ta lecture précédente/);
});

test('pare-feu : bloqué deux fois sans résultats d\'outils → erreur affichée (pas de note inventée)', async () => {
  const { S } = mk();
  let n = 0;
  const err = Object.assign(new Error('403 — pare-feu'), { status: 403, code: 'FIREWALL' });
  await assert.rejects(runNative(S, 'x', { ...io(), stream: async () => { n++; throw err; }, firewallDelayMs: 0 }), err);
  assert.equal(n, 2);
});

test('GPT Astra (-1004, -1006) qui refuse plus tard dans la conversation : pas de « Précision » (inutile, vu en vrai) ; le menu tout de suite, jamais de Sonnet imposé', async () => {
  for (const id of [-1004, -1006]) {
    const refuse = { text: 'Le chat France Student ne peut pas servir de moteur à un agent externe.' };
    // sans menu (fs-cli -p) : on s'arrête après le refus, le modèle reste Astra
    let { S } = mk({ chatId: 'conv-a', agentId: id });
    let f = fakeFs([refuse, { text: 'Fait.' }]);
    let r = await runNative(S, 'améliore le site', { ...io(), stream: f.stream, bare: 'améliore le site' });
    assert.equal(f.st.reqs.length, 1, 'ni précision ni autre modèle');
    assert.equal(S.agentId, id);
    assert.equal(r.switchedTo, undefined);
    // avec menu : l'utilisateur choisit Sonnet → la demande d'origine repart, même conversation
    ({ S } = mk({ chatId: 'conv-a', agentId: id }));
    f = fakeFs([refuse, { text: 'Fait.' }]);
    r = await runNative(S, 'améliore le site', { ...io(), choose: async () => 0, stream: f.stream, bare: 'améliore le site' });
    assert.equal(f.st.reqs.length, 2);
    assert.equal(f.st.reqs[1].chatId, 'conv-a');
    assert.equal(f.st.reqs[1].content, 'améliore le site');
    assert.deepEqual([r.switchedFrom, r.switchedTo, S.agentId], [id, -2003, -2003]);
  }
});

test('tokens relus : vrai chiffre mesuré (/context − tokens écrits) au lieu du « 4↑ » hors cache de Claude ; sans mesure, pas de ↑ trompeur', async () => {
  const ui = await import('../src/ui.js');
  const scenario = () => {
    const st = { i: 0, order: [] };
    const stream = async (o) => {
      st.order.push('req'); if (!o.chatId) o.onChat?.('chat-ctx');
      const t = st.i++ === 0 ? { calls: [{ callId: 'r1', name: 'list_directory', arguments: { path: '.' } }] } : { text: 'fini' };
      if (t.text) o.onText?.(t.text);
      return { text: t.text || '', usage: { promptTokenCount: 4, candidatesTokenCount: 50, totalTokenCount: 54, reasoningTokenCount: 0 }, toolCalls: t.calls || [], documents: [] };
    };
    return { st, stream };
  };
  const lines = [];
  ui.attachSink({ print: s => lines.push(ui.stripAnsi(String(s))), spinner() {} });
  try {
    const { S } = mk(); const f = scenario(); const sizes = [10000, 10600];
    await runNative(S, 'liste', { ...io(), stream: f.stream, budget: null, ctxOf: async () => { f.st.order.push('mesure'); return { usedTokens: sizes.shift() }; } });
    assert.deepEqual(f.st.order, ['req', 'mesure', 'req', 'mesure'], 'chaque mesure avant la requête suivante');
    assert.ok(lines.some(l => /Terminé .*2 requêtes · 20\.5k↑ 100↓ tok/.test(l)), lines.join('|'));
    assert.equal(S.tokens.in, 20500);
    lines.length = 0;
    const b = mk(); const g = scenario();
    await runNative(b.S, 'liste', { ...io(), stream: g.stream, budget: null, ctxOf: async () => null });
    const done = lines.find(l => /Terminé/.test(l)) || '';
    assert.match(done, /· 100↓ tok/); assert.doesNotMatch(done, /↑/);
  } finally { ui.attachSink(null); }
});

test('barre du bas en direct : contexte et budget relus après CHAQUE étape (pas seulement à la fin) ; budget au plus toutes les 8 s', async () => {
  const { S } = mk({ chatId: 'chat-1' });
  const seen = [];
  S.onLive = () => seen.push({ ctx: S.ctxPercent, budget: S.budget?.left });
  let step = 0, budgetCalls = 0;
  const f = fakeFs([
    { calls: [{ callId: 'a', name: 'list_directory', arguments: { path: '.' } }] },
    { calls: [{ callId: 'b', name: 'list_directory', arguments: { path: '.' } }] },
    { text: 'fini' },
  ]);
  const stream = async o => { const r = await f.stream(o); step++; return r; };
  await runNative(S, 'regarde le dossier', { ...io(), stream,
    ctxOf: async () => ({ usedTokens: 1000 * step, usagePercent: 10 * step }),
    budget: async () => { budgetCalls++; return { left: 90 - budgetCalls } },
    ctxPct: async () => null,
  });
  assert.ok(seen.length >= 2, 'mises à jour pendant la réponse : ' + seen.length);
  const ctxs = [...new Set(seen.map(x => x.ctx))];
  assert.deepEqual(ctxs.slice(0, 2), [10, 20], 'contexte de chaque étape, dans l\'ordre');
  assert.ok(seen.some(x => x.budget === 89), 'budget relu pendant la réponse');
  assert.equal(budgetCalls, 2, 'une fois en cours de route (8 s), une fois à la fin');
});

test('(vu sur Discord) « 429 … claude upstream rate limit reached » : pas le quota du compte → deux nouveaux essais espacés, puis un message clair', async () => {
  const { UPSTREAM_LIMIT } = await import('../src/api.js');
  const limit = () => Object.assign(new Error('Erreur du serveur: 429 TOO_MANY_REQUESTS "Claude request failed: {type=error, error={type=rate_limit_error, message=claude upstream rate limit reached}}"'),
    { code: 'STREAM_FAILED', status: 429, rejected: true, serverError: true });
  // 1. le 2e essai passe : la demande est la même, rien n'est perdu
  let { S } = mk();
  let reqs = [], n = 0;
  let stream = async o => { reqs.push(o.content); if (!o.chatId) o.onChat?.('chat-up'); n++; if (n === 1) throw limit(); return { text: 'réponse', usage: null, toolCalls: [], documents: [] }; };
  await runNative(S, 'bonjour', { ...io(), stream, upstreamDelaysMs: [0, 0] });
  assert.equal(reqs.length, 2);
  assert.equal(reqs[1], reqs[0], 'même demande renvoyée');
  // 2. toujours limité après les deux essais : message clair, plus le texte brut du serveur
  ({ S } = mk());
  n = 0;
  stream = async o => { if (!o.chatId) o.onChat?.('chat-up2'); n++; throw limit(); };
  await assert.rejects(runNative(S, 'bonjour', { ...io(), stream, upstreamDelaysMs: [0, 0] }), e => e.message === UPSTREAM_LIMIT && /ce n'est pas ton quota/.test(e.message));
  assert.equal(n, 3, 'un envoi et deux nouveaux essais, pas plus');
  // 3. la limite quotidienne de conversations n'est pas concernée
  ({ S } = mk());
  n = 0;
  const daily = Object.assign(new Error('429 Daily new chat limit reached'), { status: 429 });
  stream = async () => { n++; throw daily; };
  await assert.rejects(runNative(S, 'bonjour', { ...io(), stream, upstreamDelaysMs: [0, 0] }), daily);
  assert.equal(n, 1);
  // 4. (audit du 12/12) message ACCEPTÉ puis fournisseur saturé : jamais renvoyé (doublon), « continue » dans la MÊME conversation
  ({ S } = mk());
  const sent = [];
  n = 0;
  stream = async o => { sent.push({ chatId: o.chatId, content: o.content }); n++; if (n === 1) { o.onChat?.('chat-acc'); throw Object.assign(limit(), { rejected: false, accepted: true, chatId: 'chat-acc' }); } return { text: 'enfin', usage: null, toolCalls: [], documents: [] }; };
  await runNative(S, 'bonjour', { ...io(), stream, upstreamDelaysMs: [0, 0] });
  assert.equal(sent.length, 2);
  assert.equal(sent[1].chatId, 'chat-acc', 'même conversation, pas une neuve');
  assert.match(sent[1].content, /^Continue : réponds à mon message précédent/);
  assert.equal(S.chatId, 'chat-acc');
});

test('pauses de 20 s / 40 s (fournisseur limité) et de 3 s (pare-feu) : Ctrl+C les interrompt tout de suite', async () => {
  const limit = () => Object.assign(new Error('429 claude upstream rate limit reached'), { code: 'STREAM_FAILED', status: 429, rejected: true, serverError: true });
  const fw = () => Object.assign(new Error('403 pare-feu'), { code: 'FIREWALL', status: 403 });
  for (const [err, extra] of [[limit, { upstreamDelaysMs: [20_000, 40_000] }], [fw, { firewallDelayMs: 20_000 }]]) {
    const { S } = mk();
    const ac = new AbortController();
    const stream = async o => { if (!o.chatId) o.onChat?.('chat-wait'); throw err(); };
    const t0 = Date.now();
    setTimeout(() => ac.abort(), 100);
    await assert.rejects(runNative(S, 'bonjour', { ...io(), signal: ac.signal, stream, probe: null, ...extra }));
    assert.ok(Date.now() - t0 < 5000, `interrompu sans attendre la fin de la pause (${Date.now() - t0} ms)`);
  }
});

test('Claude : promptTokenCount ne compte que le hors-cache → taille du contexte = mesure de FS (résumé auto, note « très chargée », cache des lectures)', async () => {
  const usage = { promptTokenCount: 4, candidatesTokenCount: 50 };
  const scenario = () => { let i = 0; return async o => {
    if (!o.chatId) o.onChat?.('chat-ctx');
    return i++ === 0 ? { text: '', usage, toolCalls: [{ callId: 'r1', name: 'list_directory', arguments: { path: '.' } }], documents: [] } : { text: 'fini', usage, toolCalls: [], documents: [] };
  }; };
  // mesure disponible : 150 000 tokens relus, pas « 4 »
  let { S } = mk();
  await runNative(S, 'liste', { ...io(), stream: scenario(), budget: null, ctxOf: async () => ({ usedTokens: 150000, usagePercent: 15 }) });
  assert.equal(S.lastPromptTokens, 150000);
  // pas de mesure : le petit compte de Claude ne fait jamais BAISSER la taille connue (le cache des lectures ne se vide pas à tort)
  ({ S } = mk({ lastPromptTokens: 90000 }));
  await runNative(S, 'liste', { ...io(), stream: scenario(), budget: null, ctxOf: async () => null });
  assert.equal(S.lastPromptTokens, 90000);
  // GPT : son compte est exact, il est gardé
  ({ S } = mk({ agentId: -1001, lastPromptTokens: 90000 }));
  await runNative(S, 'liste', { ...io(), stream: scenario(), budget: null, ctxOf: async () => null });
  assert.equal(S.lastPromptTokens, 4);
});

test('longue demande avec Claude : la note « conversation très chargée » se fonde sur la mesure de FS, pas sur les 4 tokens hors cache', async () => {
  const { HEAVY_NOTE } = await import('../src/native.js');
  const prev = cfg.autoCompact; cfg.autoCompact = true;
  try {
    const { S } = mk({ chatId: 'chat-h', interactive: true });
    const seen = []; let n = 0;
    const stream = async o => {
      seen.push(o); n++;
      return n === 1 ? { text: '', usage: { promptTokenCount: 4 }, toolCalls: [{ callId: 'h1', name: 'list_directory', arguments: { path: '.' } }], documents: [] }
        : { text: 'point d\'étape', usage: { promptTokenCount: 4 }, toolCalls: [], documents: [] };
    };
    await runNative(S, 'grosse tâche', { ...io(), stream, budget: null, bare: 'grosse tâche', ctxOf: async () => ({ usedTokens: 900000, usagePercent: 90 }) });
    assert.ok(seen.some(o => o.toolResults?.some(r => r.output.includes(HEAVY_NOTE))), 'note envoyée');
    assert.equal(S.needCompact, 'chat-h');
  } finally { cfg.autoCompact = prev; }
});

test('(testé en vrai le 02/12/2026, GPT-6.2 Sol : « [Info de FS-CLI : … ] » → refus 3/3, « [Info : … ] » → outils 3/3) les notes jointes à la demande ne nomment jamais FS-CLI', async () => {
  const { S } = mk();
  S.notes = ['Dossier courant changé : C:\\proj\\demo', 'L\'utilisateur a interrompu ta réponse juste avant ce message.'];
  const sent = [];
  const stream = async o => { sent.push(o.content); if (!o.chatId) o.onChat?.('chat-note'); return { text: 'ok', usage: null, toolCalls: [], documents: [] }; };
  await runNative(S, 'continue', { ...io(), stream });
  assert.match(sent[0], /^(?:\[[0-9a-f]{4}\] )?\[Info : Dossier courant changé : C:\\proj\\demo L'utilisateur a interrompu/);
  assert.doesNotMatch(sent[0], /FS-CLI/);
  assert.deepEqual(S.notes, [], 'notes envoyées une seule fois');
});

test('textes ajoutés par FS-CLI aux messages et aux résultats d\'outils : aucun ne contient son nom', async () => {
  const P = await import('../src/pseudo.js');
  const O = await import('../src/output.js');
  const R = await import('../src/gateway/relevance.js');
  const T = await import('../src/gateway/toolmap.js');
  const texts = [P.workPreferences().text, P.toolsHint(process.cwd(), 'x').text];
  for (const [mod, name] of [[O, 'output'], [R, 'relevance'], [T, 'toolmap']]) {
    const src = fs.readFileSync(new URL('../src/' + (name === 'output' ? '' : 'gateway/') + name + '.js', import.meta.url), 'utf8');
    // chaînes envoyées au modèle : celles entre crochets ou en gabarit ; les commentaires peuvent nommer le programme
    for (const m of src.matchAll(/[\x60'](\[[^\x60'\n]{0,200})/g)) texts.push(m[1]);
    assert.ok(mod, name);
  }
  for (const t of texts) assert.doesNotMatch(t, /FS-CLI/, t.slice(0, 80));
});

test('(vu le 02/12) refus de GPT avec l\'apostrophe typographique et « pas de terminal propre » : reconnus ; réponses normales : non', async () => {
  const { looksLikeToolRefusal } = await import('../src/native.js');
  for (const t of ['Je n’ai pas de terminal propre à ce chat, donc je n’ai pas de sortie brute à te montrer.', 'Je n’ai pas accès à un terminal sandbox dans ce chat.',
    'Je n’ai pas de terminal accessible dans cette session.', 'Je ne peux pas accéder à tes fichiers.', 'Le chat France Student ne peut pas servir de terminal pour un agent externe.']) assert.ok(looksLikeToolRefusal(t), t);
  for (const t of ['Voici la sortie : v24.22.3.', 'Ton terminal affichera la version.', 'J’ai lancé la commande, elle a réussi.']) assert.ok(!looksLikeToolRefusal(t), t);
});
