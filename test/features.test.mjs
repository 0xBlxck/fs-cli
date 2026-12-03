// Liste de tâches épinglée, choix automatique des skills, retour en arrière multi-fichiers, mise à jour, intentions.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fakeStreams } from './term-sim.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fscli-feat-'));
process.env.FS_CLI_HOME = path.join(tmp, 'home');
const ui = await import('../src/ui.js');
const { Tui } = await import('../src/tui/tui.js');
const { autoSkills } = await import('../src/discover.js');
const { TOOLS, undoLast } = await import('../src/tools.js');
const { compareVersions } = await import('../src/update.js');
const { detectIntent } = await import('../src/intent.js');
const strip = s => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');

test('liste de tâches : - [ ] / - [~] / - [x] du modèle → ☐ ◐ ☑ et liste courante mise à jour', () => {
  const seen = [];
  ui.tasks.on(l => seen.push(l));
  const md = new ui.MdStream();
  md.push('Mon plan :\n\n- [ ] créer index.html\n- [ ] ajouter le style\n- [ ] tester\n\nJe commence.\n');
  assert.deepEqual(ui.tasks.list.map(t => t.state), ['todo', 'todo', 'todo']);
  md.push('- [x] créer index.html\n\n- [~] ajouter le style\n- [ ] tester\n');
  md.end?.();
  assert.deepEqual(ui.tasks.list.map(t => `${t.state}:${t.text}`), ['done:créer index.html', 'doing:ajouter le style', 'todo:tester']);
  assert.ok(seen.length >= 6);
  const normal = new ui.MdStream(); normal.push('- un point normal\n');            // une liste ordinaire n'est pas une liste de tâches
  assert.deepEqual(ui.tasks.list.map(t => t.state), ['done', 'doing', 'todo']);
  ui.tasks.clear(); assert.deepEqual(ui.tasks.list, []);
});

test('panneau épinglé : « Tâches 1/3 » et les étapes au-dessus de la saisie', () => {
  const f = fakeStreams(70, 24);
  const tui = new Tui({ stdin: f.stdin, stdout: f.stdout, history: [] });
  tui.start();
  tui.setTasks([{ text: 'créer index.html', state: 'done' }, { text: 'ajouter le style', state: 'doing' }, { text: 'tester', state: 'todo' }]);
  const rows = tui.compose().lines.map(strip);
  assert.ok(rows.some(l => /Tâches · 1\/3 faites/.test(l)));
  assert.ok(rows.some(l => /☒ créer index\.html/.test(l)) && rows.some(l => /◐ ajouter le style/.test(l)) && rows.some(l => /☐ tester/.test(l)));
  assert.ok(!rows.some(l => /☑/.test(l)), 'jamais ☑ (affiché en émoji par Windows Terminal)');
  tui.setTasks([]);
  assert.ok(!tui.compose().lines.map(strip).some(l => /Tâches/.test(l)));
  tui.stop();
});

test('skills automatiques : correspondance nette seulement (français → descriptions anglaises)', () => {
  const list = [
    { name: 'web-design-guidelines', description: 'Design guidelines for building beautiful modern websites' },
    { name: 'xlsx', description: 'Create and edit Excel spreadsheet files' },
    { name: 'code-reviewer', description: 'Review code for bugs' },
  ];
  assert.deepEqual(autoSkills(list, 'fais moi un beau site web').map(s => s.name), ['web-design-guidelines']);
  assert.deepEqual(autoSkills(list, 'fais un tableur de mes dépenses').map(s => s.name), ['xlsx']);
  assert.deepEqual(autoSkills(list, 'corrige le code de script.js'), [], 'mots trop génériques : rien d\'imposé');
  assert.deepEqual(autoSkills(list, 'salut'), []);
});

test('retour en arrière : plusieurs fichiers restaurés d\'un coup, fichier créé mis à la corbeille', async () => {
  const dir = path.join(tmp, 'proj'); fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'a.txt'), 'original');
  const ctx = { cwd: dir, undo: [] };
  const mark = ctx.undo.length;                                         // repère posé au début de la demande
  await TOOLS.read_file.run({ path: 'a.txt' }, ctx);
  await TOOLS.write_file.run({ path: 'a.txt', content: 'modifié' }, ctx);
  await TOOLS.write_file.run({ path: 'b.txt', content: 'nouveau' }, ctx);
  await TOOLS.edit_file.run({ path: 'a.txt', old_string: 'modifié', new_string: 'encore modifié' }, ctx);
  const trash = path.join(tmp, 'corbeille');
  while (ctx.undo.length > mark) undoLast(ctx, trash);
  assert.equal(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8'), 'original');
  assert.equal(fs.existsSync(path.join(dir, 'b.txt')), false);
  assert.equal(fs.readdirSync(trash).length, 1, 'le fichier créé est gardé dans la corbeille, pas supprimé');
});

test('mise à jour : comparaison de versions', () => {
  assert.equal(compareVersions('3.10.0', '3.9.0'), 1);
  assert.equal(compareVersions('3.8.0', '3.8.0'), 0);
  assert.equal(compareVersions('3.8.1', '4.0.0'), -1);
});

test('intention : « reviens en arrière » → /rewind, mais pas une demande nuancée', () => {
  assert.equal(detectIntent('reviens en arrière')?.cmd, '/rewind');
  assert.equal(detectIntent('annule tout ce que tu as fait stp')?.cmd, '/rewind');
  assert.equal(detectIntent('retour en arrière sur le design mais garde le header'), null);
});

test('affichage : gras + lien dans la même phrase restent propres (plus de « 1m » ni de crochets)', () => {
  let out = ''; ui.attachSink({ write: s => out += s, print: s => out += s });
  const md = new ui.MdStream();
  md.push('1. **Installe [Playwright](https://exemple.fr/x).** puis **relance**\n');
  md.end?.();
  ui.attachSink(null);
  const vis = out.replace(/\x1b\[[0-9;]*m/g, '');
  assert.match(vis, /1\. Installe Playwright \(https:\/\/exemple\.fr\/x\)\. puis relance/);
  assert.doesNotMatch(vis, /\d+m[A-Za-z]|\[Playwright/);
});

test('jeton de l\'extension Chrome collé : intercepté (jamais envoyé au modèle)', () => {
  const r = detectIntent('PLAYWRIGHT_MCP_EXTENSION_TOKEN=abcdefghijklmnopqrstuvwxyz123');   // scan-ignore (faux jeton de test)
  assert.equal(r.cmd, '/navigateur'); assert.match(r.arg, /^chrome PLAYWRIGHT_MCP_EXTENSION_TOKEN=/);
});

test('vision : les images d\'un outil MCP sont enregistrées et mises en file pour le modèle', async () => {
  const { captureImages, takeQueuedImages } = await import('../src/vision.js');
  const png = Buffer.from('89504e470d0a1a0a', 'hex').toString('base64');
  const files = captureImages([{ type: 'text', text: 'ok' }, { type: 'image', mimeType: 'image/png', data: png }]);
  assert.equal(files.length, 1); assert.ok(fs.existsSync(files[0]));
  const q = takeQueuedImages();
  assert.equal(q.length, 1); assert.equal(q[0].mime, 'image/png');
  assert.equal(takeQueuedImages().length, 0, 'une capture n\'est envoyée qu\'une fois');
  assert.equal(captureImages([{ type: 'image', data: png }], { queueForModel: false }).length, 1);
  assert.equal(takeQueuedImages().length, 0);
});

test('navigateur : vision, pdf, devtools activés, jeton de l\'extension conservé', async () => {
  const { playwrightServer } = await import('../src/browser.js');
  const sep = playwrightServer({ outDir: '/x' });
  assert.ok(sep.args.includes('vision,pdf,devtools')); assert.ok(!sep.args.includes('--extension')); assert.equal(sep.env, undefined);
  const mine = playwrightServer({ mineChrome: true, token: 'abc', outDir: '/x' });
  assert.ok(mine.args.includes('--extension')); assert.equal(mine.env.PLAYWRIGHT_MCP_EXTENSION_TOKEN, 'abc');
});

test('actions lisibles : les appels fs-mcp sont décodés, les outils ont un type et un libellé', () => {
  const B = String.fromCharCode(92);
  const cmd = `node "C:${B}x${B}fs-cli${B}mcp-cli.js" call Roblox_Studio get_studio_state studio_id=abc`;
  assert.deepEqual(ui.describeAction('shell', cmd), { tag: 'MCP', label: 'Roblox_Studio · get_studio_state', detail: 'studio_id=abc' });
  assert.equal(ui.describeAction('shell', 'npm test').label, process.platform === 'win32' ? 'PowerShell' : 'Bash');   // noms de Claude Code
  assert.equal(ui.describeAction('edit_file', 'a.css').label, 'Update');
  assert.equal(ui.describeAction('read_file', 'a.css').label, 'Read');
  assert.equal(ui.describeAction('mcp blender.get_scene', '{}').tag, 'MCP');
});

test('actions façon Claude Code : lectures résumées en une ligne, commande écrite à la fin avec puce verte ou rouge', async () => {
  const { fakeStreams } = await import('./term-sim.js');
  const f = fakeStreams(90, 30);
  const tui = new Tui({ stdin: f.stdin, stdout: f.stdout, history: [] });
  tui.start();
  ui.attachSink({ print: t => tui.print(t), spinner: s => tui.spinner(s), setActive: l => tui.setActive(l) });
  for (const [n, s] of [['read_file', 'a.js'], ['read_file', 'b.js'], ['grep', 'TODO']]) { ui.toolHeader(n, s); assert.equal(ui.toolDone(true), false, 'exploration réussie : résultat masqué'); }
  ui.toolHeader('shell', 'npm run build');
  assert.ok(tui.active.some(l => /◦/.test(l) && /npm run build/.test(l)), 'commande en cours dans la zone du bas');
  ui.toolDone(false);
  // rendu différé : on attend qu'il soit à l'écran (jusqu'à 2 s sous charge) au lieu d'une pause fixe de 30 ms
  for (const t0 = Date.now(); Date.now() - t0 < 2000 && !/● Lu 2 fichiers[\s\S]*npm run build/.test(f.sim.lines().join('\n')); ) await new Promise(r => setTimeout(r, 15));
  const all = f.sim.lines().join('\n');
  assert.match(all, /● Lu 2 fichiers, cherché 1 motif \(ctrl\+o pour voir\)/);
  assert.match(all, /● (PowerShell|Bash)\(npm run build\)/);
  assert.match(all, /npm run build/);
  assert.equal(tui.active.length, 0, 'zone du bas vidée une fois l\'action terminée');
  ui.attachSink(null); tui.stop();
});

test('diff : exact ligne à ligne, ancienne ligne avant la nouvelle, numéros de ligne', () => {
  const ops = ui.lineDiff('a\nb\nc\nd', 'a\nB\nc\nd\ne');
  assert.deepEqual(ops.map(o => o.t + o.line), [' a', '-b', '+B', ' c', ' d', '+e']);
  assert.equal(ops.find(o => o.t === '+' && o.line === 'e').n, 5);
  assert.equal(ops.find(o => o.t === '-').o, 2);
  assert.deepEqual(ui.lineDiff('x\r\ny', 'x\ny').map(o => o.t), [' ', ' '], 'fins de ligne Windows ignorées');
});

test('commandes perso : fichier .md → /commande, $ARGUMENTS et $1 remplacés', async () => {
  const { loadCustomCommands, expandCommand } = await import('../src/commands.js');
  const p = path.join(tmp, 'projcmd'); fs.mkdirSync(path.join(p, '.fs-cli', 'commands', 'git'), { recursive: true });
  fs.writeFileSync(path.join(p, '.fs-cli', 'commands', 'review.md'), '---\ndescription: relis le code\n---\nRelis $ARGUMENTS et liste les bugs.');
  fs.writeFileSync(path.join(p, '.fs-cli', 'commands', 'git', 'commit.md'), 'Fais un commit pour $1');
  fs.mkdirSync(path.join(p, '.claude', 'commands'), { recursive: true });
  fs.writeFileSync(path.join(p, '.claude', 'commands', 'test.md'), 'Lance les tests');
  const l = loadCustomCommands(p);
  assert.deepEqual(l.map(x => x.name), ['git:commit', 'review', 'test']);
  assert.equal(l.find(x => x.name === 'review').description, 'relis le code');
  assert.equal(expandCommand(l.find(x => x.name === 'review'), 'src/app.js'), 'Relis src/app.js et liste les bugs.');
  assert.equal(expandCommand(l.find(x => x.name === 'git:commit'), 'le header'), 'Fais un commit pour le');
  assert.equal(expandCommand(l.find(x => x.name === 'test'), 'unitaires'), 'Lance les tests\n\nunitaires', 'sans variable : arguments ajoutés à la fin');
});

test('ctrl+o : les sorties résumées et la pensée du modèle sont gardées puis affichées en entier', () => {
  let out = ''; ui.attachSink({ print: s => out += s, spinner: () => {} });
  ui.toolBody(Array.from({ length: 20 }, (_, i) => `ligne ${i + 1}`).join('\n'), { max: 5 });
  assert.match(out, /\+15 lignes \(ctrl\+o pour tout voir\)/);
  ui.rememberThinking('je réfléchis à la question');
  out = ''; ui.showExpanded();
  assert.match(out, /pensée du modèle/); assert.match(out, /ligne 20/);
  out = ''; ui.showExpanded(); assert.match(out, /rien de replié/);
  ui.attachSink(null);
});

test('serveurs locaux : reconnus, lancés en arrière-plan ; Start-Process d\'une console caché (Windows)', async () => {
  const { isServerCommand, guessPort, hideConsoleLaunch } = await import('../src/tools.js');
  for (const c of ['npx serve .', 'cd site; npm run dev', 'python -m http.server 8000', 'npx -y http-server -p 8080', 'php -S localhost:8001']) assert.equal(isServerCommand(c), true, c);
  for (const c of ['npm run build', 'python script.py', 'vite build', 'rm -rf x; npx serve', 'npm test']) assert.equal(isServerCommand(c), false, c);
  assert.equal(guessPort('python -m http.server 8765'), 8765);
  assert.equal(guessPort('npx http-server -p 9090'), 9090);
  assert.equal(guessPort('php -S localhost:8001'), 8001);
  assert.equal(guessPort('npx serve .'), 3000);
  if (process.platform === 'win32') {
    assert.equal(hideConsoleLaunch('Start-Process powershell -ArgumentList "npx serve"'), 'Start-Process -WindowStyle Hidden powershell -ArgumentList "npx serve"');
    assert.equal(hideConsoleLaunch('Start-Process http://localhost:3000'), 'Start-Process http://localhost:3000');   // navigateur : inchangé
    assert.equal(hideConsoleLaunch('Start-Process index.html'), 'Start-Process index.html');
    // -NoNewWindow : le processus garderait les tubes de la commande ouverts (outil bloqué) → fenêtre cachée ; avec -Wait : inchangé
    assert.equal(hideConsoleLaunch('Start-Process node a.js -NoNewWindow'), 'Start-Process node a.js -WindowStyle Hidden');
    assert.equal(hideConsoleLaunch('Start-Process node a.js -NoNewWindow -Wait'), 'Start-Process node a.js -NoNewWindow -Wait');
  }
});

test('relecture d\'un fichier inchangé : pas renvoyé ; renvoyé si redemandé aussitôt ou s\'il a changé', async () => {
  const os = await import('node:os'), fs = await import('node:fs'), path = await import('node:path');
  const { TOOLS } = await import('../src/tools.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fscli-reread-'));
  const f = path.join(dir, 'a.js'); fs.writeFileSync(f, 'const a = 1;\nconst b = 2;\n');
  const ctx = { cwd: dir, readCache: new Map() };
  const read = () => TOOLS.read_file.run({ path: 'a.js' }, ctx);
  assert.match((await read()).output, /const a = 1/);                     // 1re lecture : en entier
  const again = await read();
  assert.match(again.output, /inchangé depuis ta lecture précédente/);       // relecture identique : pas renvoyé
  assert.ok(again.output.length < 400);
  assert.match((await read()).output, /const a = 1/);                     // redemandé aussitôt : en entier (soupape)
  assert.match((await read()).output, /inchangé/);
  fs.writeFileSync(f, 'const a = 42;\n');
  assert.match((await read()).output, /const a = 42/);                    // modifié : en entier
  assert.match((await TOOLS.read_file.run({ path: 'a.js', offset: 1, limit: 1 }, ctx)).output, /const a = 42/);   // autre plage : en entier
  assert.match((await TOOLS.read_file.run({ path: 'a.js' }, { cwd: dir })).output, /const a = 42/);   // pas de conversation : jamais de cache
});

test('modèle qui refuse les outils de FS-CLI : reconnu (sans fausse alerte sur une réponse normale)', async () => {
  const { looksLikeToolRefusal: f } = await import('../src/native.js');
  for (const s of ['Le chat France Student ne peut pas servir de moteur à ton outil externe.', 'colle ici le contenu actuel de index.html', "Je n'ai pas accès à tes fichiers.", 'Je ne peux pas modifier directement tes fichiers.']) assert.equal(f(s), true, s);
  for (const s of ['Voici le formulaire modifié, le fichier est à jour.', 'Je ne peux pas garantir que ce test passe.', 'Tu peux coller ce code dans ton fichier.']) assert.equal(f(s), false, s);
});

test('1er message : aucun protocole d\'outils dans le texte (bloqué par France Student ; voie officielle = outils client)', async () => {
  const { workPreferences } = await import('../src/pseudo.js');
  const t = workPreferences().text;
  assert.doesNotMatch(t, /fs-mcp|programme qui exécute|FS-CLI|serveur MCP|cle=valeur/i);
  assert.match(t, /- \[ \]/);                                              // la liste de tâches reste demandée (préférence de forme)
});

test('/vscode : seulement les éditeurs de la famille VS Code (pas une appli du même nom)', async () => {
  const os = await import('node:os'), fs = await import('node:fs'), path = await import('node:path');
  const { isVsCodeFamily } = await import('../src/vscode-install.js');
  const t = fs.mkdtempSync(path.join(os.tmpdir(), 'fscli-ed-'));
  const mk = (rel, json) => { const f = path.join(t, ...rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, json ? JSON.stringify(json) : ''); return f; };
  const code = mk(['code', 'bin', 'code.cmd']); mk(['code', 'abc1234', 'resources', 'app', 'product.json'], { dataFolderName: '.vscode' });   // VS Code récent
  const fork = mk(['fork', 'bin', 'fork']); mk(['fork', 'resources', 'app', 'product.json'], { dataFolderName: '.fork' });
  const agent = mk(['agent', 'Agent.exe']); mk(['agent', 'resources', 'app.asar']);                                                         // appli Electron ordinaire
  assert.equal(isVsCodeFamily(code), true);
  assert.equal(isVsCodeFamily(fork), true);
  assert.equal(isVsCodeFamily(agent), false);
});

test('images générées par France Student : repérées dans la réponse ; skills auto en simple référence', async () => {
  const { imagesOf } = await import('../src/api.js');
  const parts = [{ type: 'tool-imageGeneration', output: { id: 'abc', kind: 'image', status: 'COMPLETED', contentUrl: '/chats/c/messages/m/images/abc/content', contentType: 'image/png', fileExtension: 'png', revisedPrompt: 'un paysage' } }, { type: 'text' }];
  assert.deepEqual(imagesOf(parts), [{ id: 'abc', url: '/chats/c/messages/m/images/abc/content', contentType: 'image/png', ext: 'png', prompt: 'un paysage' }]);
  assert.deepEqual(imagesOf([{ output: { kind: 'image', status: 'FAILED', url: '/x' } }]), []);
  const { workPreferences } = await import('../src/pseudo.js');
  assert.ok(!workPreferences().text.startsWith('['));                    // un bloc entre crochets s'affichait en formule sur le site
});

test('résumé automatique : seuil adapté à la fenêtre de contexte du modèle, sauf seuil choisi', async () => {
  const { compactLimit } = await import('../src/extra-commands.js');
  const { cfg } = await import('../src/config.js');
  const prev = cfg.compactTokens;
  try {
    cfg.compactTokens = 0;
    const S = w => ({ agentId: 7, ctxWindows: { 7: w } });
    assert.equal(compactLimit(S(1000000)), 200000);
    assert.equal(compactLimit(S(100000)), 45000);                   // Haiku : résumé plus tôt
    assert.equal(compactLimit(S(272000)), 81600);
    assert.equal(compactLimit({ agentId: 7 }), 80000);
    cfg.compactTokens = 150000;
    assert.equal(compactLimit(S(1000000)), 150000);
  } finally { cfg.compactTokens = prev; }
});


test('/export : Markdown et page HTML autonome (code échappé, blocs de code, thème clair/sombre)', async () => {
  const { exportMarkdown, exportHtml } = await import('../src/extra-commands.js');
  const msgs = [{ role: 'user', text: 'Corrige <script> dans **index.html**' }, { role: 'assistant', text: 'Voilà :\n\n```html\n<p>ok</p>\n```\n\n- un\n- deux' }];
  const md = exportMarkdown('Mon titre', 'Claude Sonnet 5.5', msgs);
  assert.match(md, /^# Mon titre\n\n_Claude Sonnet 5\.5_/);
  assert.match(md, /## Toi\n\nCorrige <script>/);
  const html = exportHtml('Mon <titre>', 'meta', msgs);
  assert.match(html, /<title>Mon &lt;titre&gt;<\/title>/);
  assert.match(html, /Corrige &lt;script&gt; dans <strong>index\.html<\/strong>/);
  assert.match(html, /<pre><code>&lt;p&gt;ok&lt;\/p&gt;<\/code><\/pre>/);
  assert.match(html, /<ul><li>un<\/li><li>deux<\/li><\/ul>/);
  assert.match(html, /prefers-color-scheme:dark/);
  assert.ok(!/<script>/.test(html), 'aucun script exécutable');
});

test('webhook : https obligatoire (http seulement en local), envoi JSON réel vers un serveur local', async () => {
  const { webhookAllowed, notifyWebhook } = await import('../src/extra-commands.js');
  const { cfg } = await import('../src/config.js');
  assert.equal(webhookAllowed('https://exemple.fr/hook'), true);
  assert.equal(webhookAllowed('http://exemple.fr/hook'), false);
  assert.equal(webhookAllowed('http://127.0.0.1:9/x'), true);
  assert.equal(webhookAllowed('file:///etc/passwd'), false);
  const http = await import('node:http');
  let got = null;
  const srv = http.createServer((q, r) => { let b = ''; q.on('data', d => b += d); q.on('end', () => { got = { method: q.method, ct: q.headers['content-type'], body: JSON.parse(b) }; r.end('ok'); }); });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const prev = cfg.webhook;
  try {
    cfg.webhook = `http://127.0.0.1:${srv.address().port}/fin`;
    assert.equal(await notifyWebhook({ event: 'turn_done', files_changed: [{ file: 'a.js', added: 2, removed: 0 }] }), true);
    assert.equal(got.method, 'POST'); assert.equal(got.ct, 'application/json');
    assert.equal(got.body.source, 'fs-cli'); assert.equal(got.body.event, 'turn_done'); assert.equal(got.body.files_changed[0].file, 'a.js');
    cfg.webhook = 'http://exemple.invalid/x';
    assert.equal(await notifyWebhook({ event: 'x' }), false, 'adresse non autorisée : rien envoyé');
  } finally { cfg.webhook = prev; srv.close(); }
});

test('modèles rangés du plus puissant au moins puissant, groupés par fournisseur (terminal et panneau)', async () => {
  const { sortedModelIds } = await import('../src/models-order.js');
  const agents = { 66: 'gpt-5.6-terra', 65: 'gpt-5.6-luna', 64: 'gpt-5.6-sol', '-1001': 'GPT 6 Sol', '-1002': 'GPT 6 Luna', '-1003': 'GPT 6.1 Sol', '-1004': 'GPT-6 Astra', '-1005': 'GPT-6.1 Terra',
    '-2001': 'Claude Opus 5.5', '-2002': 'Claude Haiku 5.5', '-2003': 'Claude Sonnet 5.5', '-2005': 'Claude Fable 5.2' };
  assert.deepEqual(sortedModelIds(agents).map(id => agents[id]), ['Claude Fable 5.2', 'Claude Opus 5.5', 'Claude Sonnet 5.5', 'Claude Haiku 5.5',
    'GPT-6 Astra', 'GPT 6.1 Sol', 'GPT-6.1 Terra', 'GPT 6 Sol', 'GPT 6 Luna', 'gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna']);
  const panel = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'vscode', 'media', 'panel.js'), 'utf8');
  assert.match(panel, /\['fable', 'opus', 'sonnet', 'haiku'\]/, 'le panneau suit la même règle');
  assert.match(panel, /\['astra', 'sol', 'terra', 'luna'\]/);
});

test('conversation bloquée par France Student (élément de l\'historique refusé) : reconnue, pour repartir dans une nouvelle', async () => {
  const { isBrokenHistory } = await import('../src/api.js');
  const julot = 'Erreur du serveur: 400 BAD_REQUEST "Claude request failed: {type=error, error={type=invalid_request_error, message=messages.11.content.0: Invalid `encrypted_content` in `search_result` block}, request_id=req_011Ch7VTLpw1WRqeXsDCyzXE}"';
  assert.equal(isBrokenHistory(new Error(julot)), true);
  assert.equal(isBrokenHistory('messages.3.content.1: Invalid `signature` in `thinking` block'), true);
  assert.equal(isBrokenHistory(new Error('Erreur du serveur: 429 Too Many Requests')), false);
  assert.equal(isBrokenHistory(new Error('Chat not found with id x')), false);
  assert.equal(isBrokenHistory(null), false);
  const cli = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'main.js'), 'utf8');
  assert.match(cli, /\(isBrokenHistory\(e\) \|\| isForeignHistory\(e\)\) && S\.chatId && !S\.recovering/, 'une seule reprise automatique (pas de boucle)');
});

test('conversation résumée (compactée) avec GPT puis continuée avec Claude (vu sur Discord, 29/11) : reconnue, nouvelle conversation avec la fin de l\'ancienne', async () => {
  const { isForeignHistory, isBrokenHistory } = await import('../src/api.js');
  const vu = 'Erreur du serveur: 400 BAD_REQUEST "Claude request failed: {type=error, error={type=invalid_request_error, message=messages.0.content.0: Input tag \'compaction\' found using \'type\' does not match any of the expected tags: \'bash_code_execution_tool_result\', \'text\'}, request_id=req_x}"';
  assert.equal(isForeignHistory(new Error(vu)), true);
  assert.equal(isBrokenHistory(new Error(vu)), false, 'cas distinct : la passerelle garde le modèle d\'origine, le terminal repart à neuf');
  assert.equal(isForeignHistory(new Error('Erreur du serveur: 429 Too Many Requests')), false);
  assert.equal(isForeignHistory(null), false);
  const mcp = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'mcp-server.js'), 'utf8');
  assert.match(mcp, /isBrokenHistory\(e\) \|\| isForeignHistory\(e\)/, 'serveur MCP : une neuve aussi');
});

test('contexte de l\'éditeur retiré du message (repère « Revenir ici », message remis dans la saisie)', async () => {
  const { stripEditorContext } = await import('../src/editor-context.js');
  assert.equal(stripEditorContext('[Contexte VS Code : fichier ouvert dans l\'éditeur : src/app.js]\n\nAjoute un bouton'), 'Ajoute un bouton');
  assert.equal(stripEditorContext('[Contexte VS Code : dans src/app.js, lignes 3-5 sélectionnées par l\'utilisateur]\n```js\nconst a = 1;\n```\n\nCorrige ça'), 'Corrige ça');
  assert.equal(stripEditorContext('[Contexte VS Code : dans a.md, lignes 1-2 sélectionnées par l\'utilisateur]\n~~~~md\n```x```\n~~~~\n\nRésume'), 'Résume');
  assert.equal(stripEditorContext('Message normal'), 'Message normal');
});

test('horloge : la croix « ✕ » supprime une conversation seulement après confirmation (« Annuler » par défaut)', () => {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  const cli = fs.readFileSync(path.join(root, 'main.js'), 'utf8'), panel = fs.readFileSync(path.join(root, 'vscode', 'media', 'panel.js'), 'utf8');
  const h = cli.slice(cli.indexOf("input.on('deleteChat'"), cli.indexOf("input.on('folderPicked'"));
  assert.match(h, /options: \['Supprimer définitivement', 'Annuler'\], defaultIndex: 1/);
  assert.ok(h.indexOf('input.select(') < h.indexOf('deleteChat(chatId)'), 'confirmation avant la suppression');
  assert.match(h, /if \(idx !== 0\) return/);
  assert.match(panel, /type: 'deleteChat', chatId: s\.chatId/);
});

test('onglet « Projets » : « Nouvelle conversation dans ce projet » ne vaut que pour cette conversation (le défaut ne change pas)', () => {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  const cli = fs.readFileSync(path.join(root, 'main.js'), 'utf8'), api = fs.readFileSync(path.join(root, 'src', 'api.js'), 'utf8');
  const h = cli.slice(cli.indexOf("input.on('projectUse'"), cli.indexOf("input.on('resumeChat'"));
  assert.doesNotMatch(h, /cfg\.fsProject\s*=/, 'le projet par défaut n\'est pas modifié');
  assert.match(h, /setProjectOnce\(/);
  assert.match(api, /if \(projectOnce !== undefined\) \{ const p = projectOnce; projectOnce = undefined;/, 'utilisé une seule fois');
});

test('mode « tout autoriser » : plus aucune confirmation, mais les commandes catastrophiques restent refusées ; jamais conservé au redémarrage', async () => {
  const { needsConfirm } = await import('../src/agent.js');
  const { judgeCommand, decide } = await import('../src/permissions.js');
  const { cfg } = await import('../src/config.js');
  const prev = cfg.mode;
  try {
    cfg.mode = 'bypass';
    assert.equal(needsConfirm({ kind: 'exec', danger: 'suppression récursive' }, { allow: {} }), false);
    assert.equal(needsConfirm({ kind: 'write', protectedPath: '.env' }, { allow: {} }), false);
    assert.equal(decide(judgeCommand('format C: /q /y', { cwd: process.cwd() }), process.cwd()).action, 'refuse', 'formater un disque : toujours refusé');
    cfg.mode = 'auto';
    assert.equal(needsConfirm({ kind: 'exec', danger: 'suppression récursive' }, { allow: {} }), true);
  } finally { cfg.mode = prev; }
  const { spawnSync } = await import('node:child_process');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fscli-bypass-'));
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ mode: 'bypass' }));
  const cfgUrl = new URL('../src/config.js', import.meta.url).href;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `const { cfg } = await import(${JSON.stringify(cfgUrl)}); console.log(cfg.mode);`], { env: { ...process.env, FS_CLI_HOME: home }, encoding: 'utf8' });
  assert.equal(r.stdout.trim(), 'auto', 'au redémarrage, retour en auto');
  const panel = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'vscode', 'media', 'panel.js'), 'utf8');
  assert.match(panel, /label: '⚠ Tout autoriser…'/);
  assert.match(panel, /text: '\/mode tout'/, 'activation par la commande (avec confirmation), jamais directement');
});

test('liste de tâches (terminal) : mise à jour partielle FUSIONNÉE (vu : étapes non répétées disparues, étape reformulée en double) ; une étape cochée coche celles d\'avant', () => {
  ui.tasks.clear();
  const md = new ui.MdStream();
  md.push('- [ ] Relire le code actuel et les guides de design\n- [ ] Définir une nouvelle direction artistique\n- [ ] Réécrire entièrement la vitrine\n- [ ] Tester les fonctions et inspecter les captures\n\nJe commence.\n');
  md.push('- [x] Réécrire entièrement la vitrine\n- [x] Tester les fonctions et vérifier les captures\n\nC\'est fini.\n');
  md.end?.();
  assert.deepEqual(ui.tasks.list.map(t => `${t.state}:${t.text}`), [
    'done:Relire le code actuel et les guides de design', 'done:Définir une nouvelle direction artistique',
    'done:Réécrire entièrement la vitrine', 'done:Tester les fonctions et vérifier les captures']);
  // étape en cours : celles d'après restent à faire ; deux étapes qui commencent pareil ne sont pas fusionnées
  ui.tasks.clear();
  const m2 = new ui.MdStream();
  m2.push('- [ ] Tester le menu principal\n- [ ] Tester le paiement par carte bancaire\n- [ ] Publier\n\nok\n');
  m2.push('- [~] Tester le paiement par carte bancaire\n\nok\n');
  assert.deepEqual(ui.tasks.list.map(t => t.state), ['todo', 'doing', 'todo']);
  ui.tasks.clear();
  assert.equal(ui.sameTask({ text: 'Tester le menu principal' }, { text: 'Tester le paiement par carte' }), false);
});
