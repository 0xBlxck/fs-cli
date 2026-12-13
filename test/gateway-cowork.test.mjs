// App Claude en mode passerelle (Cowork, onglet Code) : formes de requêtes vues en vrai le 29/11/2026 (app 7.37095, Claude
// Code 2.1.331), rejouées ici avec des chemins fictifs. Le bloc « # Environment » est dans un message role:"system", les
// commandes de Cowork tournent dans un Linux isolé, les pages s'ouvrent en artefact, les titres se répondent en balises.
import test from 'node:test';
import assert from 'node:assert/strict';
import { tmpHome } from './gateway-helpers.mjs';

tmpHome();
const { extractEnv, preamble, shellLine } = await import('../src/gateway/context.js');
const { classify } = await import('../src/gateway/classify.js');
const { answerLocally } = await import('../src/gateway/background.js');
const T = await import('../src/gateway/toolmap.js');

const BASE = 'C:\\Users\\bob\\AppData\\Local\\Claude-3p\\local-agent-mode-sessions\\aaaa\\0000\\bbbb';
const SHELL_ACCESS = `## Shell access

Shell commands use \`mcp__workspace__bash\` and run in an isolated Linux environment. Each call is independent.

Paths in bash differ from what file tools (Read/Write/Edit) see:
- ${BASE}\\outputs → /sessions/calm-fox/mnt/outputs/  (your outputs directory)
- C:\\Users\\bob\\Documents\\projet → /sessions/calm-fox/mnt/projet/
- ${BASE}\\uploads → /sessions/calm-fox/mnt/uploads/ (read-only, attached files)

The file tools' own process working directory is a private app folder you cannot read or write.`;
const ENV_MSG = `# Environment
You have been invoked in the following environment:
 - Primary working directory: ${BASE}\\host-cwd
 - Is a git repository: false
 - Additional working directories:
  - ${BASE}\\outputs
 - Platform: win32
 - Shell: bash
 - OS Version: Windows 11 Pro 10.0.26300`;
const str = { type: 'string' };
const tool = (name, props, required = []) => ({ name, description: 'd', input_schema: { type: 'object', properties: props, required } });
const TOOLS = [
  tool('Read', { file_path: str, offset: { type: 'integer' }, limit: { type: 'integer' } }, ['file_path']),
  tool('Write', { file_path: str, content: str }, ['file_path', 'content']),
  tool('Edit', { file_path: str, old_string: str, new_string: str, replace_all: { type: 'boolean' } }, ['file_path', 'old_string', 'new_string']),
  tool('Glob', { pattern: str, path: str }, ['pattern']),
  tool('Grep', { pattern: str, path: str, glob: str }, ['pattern']),
  { name: 'mcp__workspace__bash', description: 'd', input_schema: { type: 'object', properties: { command: { type: 'string' }, timeout_ms: { type: 'integer' } }, required: ['command'] } },
  { name: 'mcp__cowork__create_artifact', description: 'd', input_schema: { type: 'object', properties: { id: { type: 'string' }, html_path: { type: 'string' }, description: { type: 'string' } }, required: ['id', 'html_path'] } },
  { name: 'mcp__cowork__present_files', description: 'd', input_schema: { type: 'object', properties: { files: { type: 'array' } }, required: ['files'] } },
];
const body = () => ({
  model: 'claude-opus-5-5', max_tokens: 128000, tools: TOOLS,
  system: [{ type: 'text', text: 'x-anthropic-billing-header: cc_version=2.1.331; cc_entrypoint=local-agent;' }, { type: 'text', text: `You are a Claude agent.\n\n${SHELL_ACCESS}` }],
  messages: [{ role: 'user', content: 'Salut' }, { role: 'system', content: ENV_MSG }],
});

test('environnement lu dans le message role:"system" ; Cowork : dossier de travail = dossier des livrables, montages du Linux isolé', () => {
  const b = body();
  const env = extractEnv(b.system, 'C:\\ailleurs', b.messages);
  assert.equal(env.cwd, `${BASE}\\outputs`, 'pas le dossier privé host-cwd, ni celui de la passerelle');
  assert.equal(env.platform, 'win32');
  assert.deepEqual(env.sandbox.mounts.map(m => [m.guest, m.readOnly, m.outputs]), [
    ['/sessions/calm-fox/mnt/outputs', false, true], ['/sessions/calm-fox/mnt/projet', false, false], ['/sessions/calm-fox/mnt/uploads', true, false]]);
  assert.equal(classify(b, {}).kind, 'main');
  // sans le message role:"system" (ancien Claude Code) : rien ne change
  assert.equal(extractEnv([{ type: 'text', text: 'Primary working directory: C:\\proj\nPlatform: win32' }], 'C:\\ailleurs').cwd, 'C:\\proj');
  // onglet Code : bloc d'environnement dans un message role:"system", pas de Linux isolé
  const code = extractEnv([{ type: 'text', text: 'You are Claude Code.' }], 'C:\\ailleurs', [{ role: 'user', content: 'x' }, { role: 'system', content: [{ type: 'text', text: '# Environment\n - Primary working directory: C:\\Users\\bob\\site\n - Platform: win32\n - Shell: bash' }] }]);
  assert.equal(code.cwd, 'C:\\Users\\bob\\site');
  assert.equal(code.sandbox, undefined);
});

test('préambule et note de changement : commandes dans un Linux isolé, dossier monté indiqué, aucun nom d\'outil', () => {
  const b = body();
  const env = extractEnv(b.system, 'C:\\ailleurs', b.messages);
  const pre = preamble(env, { sid: 'ab12', shellTool: T.SANDBOX_SHELL, date: '2026-11-29' });
  assert.match(pre, /dossier de travail C:\\Users\\bob\\AppData\\Local\\Claude-3p\\local-agent-mode-sessions\\aaaa\\0000\\bbbb\\outputs \(Windows/);
  assert.match(pre, /Linux isolé \(bash, syntaxe POSIX\), pas directement sur ce PC : le dossier de travail y est \/sessions\/calm-fox\/mnt\/outputs/);
  assert.match(pre, /C:\\Users\\bob\\Documents\\projet = \/sessions\/calm-fox\/mnt\/projet/);
  assert.match(pre, /uploads = \/sessions\/calm-fox\/mnt\/uploads \(lecture seule\)/);
  assert.doesNotMatch(pre, /mcp__|workspace__bash/);
  assert.match(shellLine(env, null), /run_command n'est pas disponible/);
});

test('run_command → commande dans le Linux isolé (placée dans le dossier monté) ; fichiers : chemin relatif, chemin du PC et chemin du Linux → même fichier du PC', () => {
  const b = body();
  const env = extractEnv(b.system, 'C:\\ailleurs', b.messages);
  const ctx = { env, tools: TOOLS, readSet: { sessionId: 's', paths: {} }, sessionId: 's', fsExists: () => false, chatId: 'chat-1' };
  const r = T.planToolUses([
    { callId: 'a', name: 'run_command', arguments: { command: 'ls -la', timeout_seconds: 30 } },
    { callId: 'b', name: 'run_command', arguments: { command: 'pytest', cwd: 'C:\\Users\\bob\\Documents\\projet\\tests' } },
    { callId: 'c', name: 'write_file', arguments: { path: 'notes/todo.md', content: 'x' } },
    { callId: 'd', name: 'write_file', arguments: { path: '/sessions/calm-fox/mnt/outputs/a.txt', content: 'y' } },
    { callId: 'e', name: 'read_file', arguments: { path: '/sessions/calm-fox/mnt/projet/src/app.js' } },
  ], ctx);
  assert.deepEqual(r.uses[0], { id: r.uses[0].id, name: 'mcp__workspace__bash', input: { command: "cd '/sessions/calm-fox/mnt/outputs' && ls -la", timeout_ms: 30000 } });
  assert.equal(r.uses[1].input.command, "cd '/sessions/calm-fox/mnt/projet/tests' && pytest");
  assert.equal(r.uses[2].input.file_path, `${BASE}\\outputs\\notes\\todo.md`);
  assert.equal(r.uses[3].input.file_path, `${BASE}\\outputs\\a.txt`);
  assert.equal(r.uses[4].input.file_path, 'C:\\Users\\bob\\Documents\\projet\\src\\app.js');
  assert.equal(r.pending.filter(p => p.local).length, 0, 'run_command disponible : rien de refusé');
  assert.equal(T.guestPath('C:\\Users\\bob\\Bureau\\x', env), null, 'dossier non monté');
  assert.equal(T.hostPath('/etc/hosts', env), null);
});

test('(vu le 03/12) dossier accepté en cours de session : chemin Linux lu dans la réponse de Cowork ; lister = ls là-bas ; commande PowerShell → réponse claire', () => {
  const b = body();
  // réponse réelle de request_cowork_directory (app Claude, 03/12/2026), avec un chemin fictif
  const RESULT = 'Folder connected: C:\\Users\\bob\\Downloads\n\nUse this exact path with Read/Write/Edit/Grep/Glob.\n\nFor mcp__workspace__bash ONLY, this folder appears at /sessions/calm-fox/mnt/Downloads. Do NOT pass that /sessions/… form to Read/Write/Edit/Grep/Glob — those run on the host, where that path does not exist.\n\nRead/Write/Edit/Grep/Glob can use this folder immediately.';
  b.messages.push({ role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'mcp__cowork__request_cowork_directory', input: { path: 'C:\\Users\\bob\\Downloads' } }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: RESULT }] }] });
  const env = extractEnv(b.system, 'C:\\ailleurs', b.messages);
  assert.equal(T.guestPath('C:\\Users\\bob\\Downloads\\a.pdf', env), '/sessions/calm-fox/mnt/Downloads/a.pdf');
  const ctx = { env, tools: TOOLS, readSet: { sessionId: 's', paths: {} }, sessionId: 's', fsExists: () => false, chatId: 'chat-1' };
  const r = T.planToolUses([
    { callId: 'a', name: 'list_directory', arguments: { path: 'C:\\Users\\bob\\Downloads' } },
    { callId: 'b', name: 'run_command', arguments: { command: "powershell -NoProfile -Command \"Get-ChildItem -LiteralPath 'C:\\Users\\bob\\Downloads'\"" } },
    { callId: 'c', name: 'run_command', arguments: { command: "ls -la 'C:\\Users\\bob\\Downloads' | head" } },
    { callId: 'd', name: 'list_directory', arguments: { path: 'C:\\Users\\bob\\Bureau' } },
  ], ctx);
  assert.deepEqual(r.uses[0], { id: r.uses[0].id, name: 'mcp__workspace__bash', input: { command: "ls -la -- '/sessions/calm-fox/mnt/Downloads'" } }, 'plus de Glob « * » sur tout le dossier');
  const ps = r.pending.find(p => p.callId === 'b');
  assert.equal(ps.local.isError, true);
  assert.match(ps.local.output, /« powershell » n'existe pas ici : run_command s'exécute dans un Linux \(bash\)/);
  assert.match(ps.local.output, /C:\\Users\\bob\\Downloads = \/sessions\/calm-fox\/mnt\/Downloads/);
  assert.doesNotMatch(ps.local.output, /FS-CLI|fs-cli|France Student/, 'pas de nom de programme (refus de GPT, 3.63.1)');
  assert.equal(r.uses[1].input.command, "cd '/sessions/calm-fox/mnt/outputs' && ls -la '/sessions/calm-fox/mnt/Downloads' | head", 'chemin du PC → chemin du Linux');
  assert.equal(r.uses[2].name, 'Glob', 'dossier non monté : comme avant');
  // (vu le 03/12) chemin entre guillemets doubles DANS un script entre guillemets simples : mêmes guillemets gardés
  const js = `node -e 'const fs=require("fs"); const p=["C:\\\\Users\\\\bob\\\\Downloads","/mnt/c/x"].find(p=>fs.existsSync(p)); console.log(p)'`;
  assert.equal(T.guestPathsIn(js.replace(/\\\\/g, '\\'), env), `node -e 'const fs=require("fs"); const p=["/sessions/calm-fox/mnt/Downloads","/mnt/c/x"].find(p=>fs.existsSync(p)); console.log(p)'`);
  assert.equal(T.guestPathsIn('cat C:\\Users\\bob\\Downloads\\a.txt', env), 'cat /sessions/calm-fox/mnt/Downloads/a.txt');
  assert.equal(T.guestPathsIn('cat C:\\Users\\bob\\Bureau\\a.txt', env), 'cat C:\\Users\\bob\\Bureau\\a.txt', 'non monté : inchangé');
  assert.equal(T.windowsShellIn("cd '/x' && pwsh -c ls"), 'pwsh');
  assert.equal(T.windowsShellIn('cmd /c dir'), 'cmd');
  assert.equal(T.windowsShellIn('ls -la && cat a.txt'), null);
});

test('document du site : page HTML → écrite puis ouverte en artefact ; autre fichier → écrit puis présenté en carte ; sans ces outils (fs claude) rien de plus', () => {
  const b = body();
  const env = extractEnv(b.system, 'C:\\ailleurs', b.messages);
  const ctx = { env, tools: TOOLS, readSet: { sessionId: 's', paths: {} }, sessionId: 's', fsExists: () => false, chatId: 'chat-1', text: '',
    userText: 'fais un mini diapo [Image : C:\\Users\\bob\\AppData\\Local\\Temp\\x\\images\\1.png]' };
  const r = T.planDocuments([
    { title: 'Mini diapo — 5 astuces pour réviser', kind: 'code', content: '<!doctype html><html><body><h1>A</h1></body></html>' },
    { title: 'todo.py', kind: 'code', content: 'print(1)\n' },
  ], ctx);
  assert.deepEqual(r.uses.map(u => u.name), ['Write', 'mcp__cowork__create_artifact', 'Write', 'mcp__cowork__present_files']);
  assert.equal(r.uses[0].input.file_path, `${BASE}\\outputs\\index.html`, 'dans le dossier des livrables, pas dans le dossier de l\'image collée');
  assert.deepEqual(r.uses[1].input, { id: 'mini-diapo-5-astuces-pour-reviser', html_path: `${BASE}\\outputs\\index.html`, description: 'Mini diapo — 5 astuces pour réviser' });
  assert.deepEqual(r.uses[3].input, { files: [{ file_path: `${BASE}\\outputs\\todo.py` }] });
  assert.deepEqual(r.synthetic.map(s => s.purpose), ['doc', 'artifact', 'doc', 'present']);
  const plain = T.planDocuments([{ title: 'index.html', kind: 'code', content: '<!doctype html><html></html>' }], { ...ctx, tools: TOOLS.slice(0, 5) });
  assert.deepEqual(plain.uses.map(u => u.name), ['Write']);
  // chemin d'image suivi d'un crochet : jamais pris pour un dossier (vu en vrai : la page partait dans …\images\1.png]\index.html)
  assert.deepEqual(T.citedPaths('regarde [Image : C:\\Users\\bob\\Temp\\images\\1.png]', env, { dirs: true }), []);
  assert.deepEqual(T.citedPaths('mets-le dans C:\\Users\\bob\\site]', env, { dirs: true }), ['C:\\Users\\bob\\site']);
});

test('titre de session de l\'app : réponse en balises <title> (et <branch> si demandé), d\'après la description', () => {
  const sys = [{ type: 'text', text: 'You write short session titles. Reply with only the tagged fields the prompt asks for.' }];
  const ask = extra => ({ model: 'claude-haiku-5-5', max_tokens: 2248, system: sys, messages: [{ role: 'user', content:
    `Generate a concise title. Wrap the title in <title> tags.\nExample:\n<description>build a model</description>\n<title>Q3 model</title>${extra}\n\nHere is the session description:\n<description>prépare mon exposé sur les volcans</description>\nPlease generate a title for this session.` }] });
  const k1 = classify(ask(''), {});
  assert.equal(k1.kind, 'session_title');
  assert.equal(answerLocally(k1, ask(''), {}).content[0].text, '<title>Prépare mon exposé sur les volcans</title>');
  const withBranch = ask('\n<branch>claude/q3-model</branch>');
  assert.equal(answerLocally(classify(withBranch, {}), withBranch, {}).content[0].text, '<title>Prépare mon exposé sur les volcans</title>\n<branch>claude/prepare-mon-expose-sur-les-volcans</branch>');
});

test('le modèle écrit lui-même une page : ouverte en artefact, puis MISE À JOUR (même artefact) quand il la modifie ; autres fichiers des livrables en une seule carte', () => {
  const b = body();
  const env = extractEnv(b.system, 'C:\\ailleurs', b.messages);
  const tools = [...TOOLS, tool('mcp__cowork__update_artifact', { id: str, html_path: str, update_summary: str }, ['id', 'html_path', 'update_summary'])];
  const artifacts = {};
  const ctx = { env, tools, readSet: { sessionId: 's', paths: {} }, sessionId: 's', fsExists: () => false, chatId: 'chat-1', artifacts };
  const r1 = T.planToolUses([
    { callId: 'a', name: 'write_file', arguments: { path: 'diapo.html', content: '<html></html>' } },
    { callId: 'b', name: 'write_file', arguments: { path: 'notes.md', content: '# n' } },
    { callId: 'c', name: 'write_file', arguments: { path: 'data.csv', content: 'a,b' } },
    { callId: 'd', name: 'write_file', arguments: { path: 'C:\\Users\\bob\\Documents\\projet\\src\\app.js', content: 'x' } },
  ], ctx);
  assert.deepEqual(r1.uses.map(u => u.name), ['Write', 'Write', 'Write', 'Write', 'mcp__cowork__create_artifact', 'mcp__cowork__present_files']);
  assert.deepEqual(r1.uses[4].input, { id: 'diapo', html_path: `${BASE}\\outputs\\diapo.html`, description: 'diapo' });
  assert.deepEqual(r1.uses[5].input.files.map(f => f.file_path), [`${BASE}\\outputs\\notes.md`, `${BASE}\\outputs\\data.csv`], 'le fichier du projet n\'est pas un livrable : pas de carte');
  assert.equal(r1.pending.length, 4, 'un résultat attendu par appel du modèle, pas plus');
  const r2 = T.planToolUses([{ callId: 'e', name: 'edit_file', arguments: { path: 'diapo.html', old_text: 'a', new_text: 'b' } }], { ...ctx, fsExists: () => true, readSet: { sessionId: 's', paths: {} } });
  const up = r2.uses.find(u => u.name === 'mcp__cowork__update_artifact');
  assert.deepEqual(up.input, { id: 'diapo', html_path: `${BASE}\\outputs\\diapo.html`, update_summary: 'Mise à jour : diapo' });
  assert.equal(r2.uses.some(u => u.name === 'mcp__cowork__create_artifact'), false);
  // hors Cowork (fs claude, onglet Code) : rien de plus
  const plain = T.planToolUses([{ callId: 'a', name: 'write_file', arguments: { path: 'diapo.html', content: '<html></html>' } }], { ...ctx, env: { ...env, sandbox: undefined }, artifacts: {} });
  assert.deepEqual(plain.uses.map(u => u.name), ['Write']);
});

test('fichier hors des dossiers ouverts à la session : demande d\'accès au dossier (approuvée dans l\'app) puis le même appel, une seule fois', async () => {
  const b = body();
  const env = extractEnv(b.system, 'C:\\ailleurs', b.messages);
  const tools = [...TOOLS, tool('mcp__cowork__request_cowork_directory', { path: str })];
  const ctx = { env, tools, readSet: { sessionId: 's', paths: {} }, sessionId: 's', fsExists: () => false, chatId: 'chat-1' };
  const plan = T.planToolUses([{ callId: 'a', name: 'read_file', arguments: { path: 'C:\\Users\\bob\\Bureau\\cv\\cv.md' } }], ctx);
  const refused = { content: 'PreToolUse:Read hook error: `C:\\Users\\bob\\Bureau\\cv\\cv.md` is outside this session\'s connected folders, so Read can\'t reach it.', is_error: true };
  const c1 = await T.collectResults(plan.pending, { [plan.pending[0].ccId]: refused }, ctx);
  assert.equal(c1.retry.length, 1);
  assert.equal(c1.toolResults.length, 0, 'rien n\'est encore répondu au modèle');
  const again = T.planRetry(c1.retry, { chatId: 'chat-1' });
  assert.deepEqual(again.uses.map(u => u.name), ['mcp__cowork__request_cowork_directory', 'Read']);
  assert.deepEqual(again.uses[0].input, { path: 'C:\\Users\\bob\\Bureau\\cv' });
  assert.equal(again.uses[1].input.file_path, 'C:\\Users\\bob\\Bureau\\cv\\cv.md');
  // accès refusé : le même refus revient → pas de boucle, le modèle reçoit une explication claire
  const c2 = await T.collectResults(plan.pending, { [plan.pending[0].ccId]: refused }, ctx);
  assert.equal(c2.retry.length, 0);
  assert.match(c2.toolResults[0].output, /hors des dossiers ouverts à cette session/);
  assert.equal(c2.toolResults[0].isError, true);
  // sans l'outil de demande d'accès : explication directe, pas de nouvel essai
  const ctx3 = { ...ctx, tools: TOOLS };
  const p3 = T.planToolUses([{ callId: 'z', name: 'read_file', arguments: { path: 'C:\\Users\\bob\\Bureau\\z.md' } }], ctx3);
  const c3 = await T.collectResults(p3.pending, { [p3.pending[0].ccId]: refused }, ctx3);
  assert.equal(c3.retry.length, 0);
  assert.match(c3.toolResults[0].output, /hors des dossiers ouverts/);
});

test('artefacts déjà créés relus dans la conversation de l\'app (redémarrage de la passerelle, session ouverte avant) : le dernier créé pour une page gagne, un échec ne compte pas', () => {
  const page = `${BASE}\\outputs\\index.html`;
  const use = (id, aid, p = page) => ({ type: 'tool_use', id, name: 'mcp__cowork__create_artifact', input: { id: aid, html_path: p } });
  const book = T.knownArtifacts([
    { role: 'user', content: 'fais un diapo' },
    { role: 'assistant', content: [{ type: 'tool_use', id: 'w1', name: 'Write', input: { file_path: page, content: 'x' } }, use('a1', 'mini-diapo')] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'w1', content: 'ok' }, { type: 'tool_result', tool_use_id: 'a1', content: 'Artifact "mini-diapo" created.' }] },
    { role: 'assistant', content: [use('a2', 'rate', `${BASE}\\outputs\\autre.html`)] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a2', content: 'refusé', is_error: true }] },
  ]);
  assert.deepEqual(book, { [page.toLowerCase()]: 'mini-diapo' });
  // la page a déjà son artefact → mise à jour, même si la passerelle vient de redémarrer
  const b = body();
  const env = extractEnv(b.system, 'C:\\ailleurs', b.messages);
  const tools = [...TOOLS, tool('mcp__cowork__update_artifact', { id: str, html_path: str, update_summary: str }, ['id', 'html_path', 'update_summary'])];
  const r = T.planToolUses([{ callId: 'a', name: 'write_file', arguments: { path: 'index.html', content: '<html>v2</html>' } }],
    { env, tools, readSet: { sessionId: 's', paths: {} }, sessionId: 's', fsExists: () => true, chatId: 'chat-1', artifacts: book });
  assert.equal(r.uses.at(-1).name, 'mcp__cowork__update_artifact');
  assert.equal(r.uses.at(-1).input.id, 'mini-diapo');
  assert.deepEqual(T.knownArtifacts(null), {});
});

test('dossier ouvert en cours de session (« # Environment update ») : connu des outils et des commandes, annoncé une fois au modèle', async () => {
  const { buildSend } = await import('../src/gateway/outbound.js');
  const b = body();
  const before = extractEnv(b.system, 'C:\\ailleurs', b.messages);
  b.messages.push({ role: 'assistant', content: 'ok' }, { role: 'user', content: 'et dans Downloads ?' },
    { role: 'system', content: '# Environment update\n - Additional working directories added:\n  - C:\\Users\\bob\\Downloads\n\nAutre rappel.' });
  const env = extractEnv(b.system, 'C:\\ailleurs', b.messages);
  assert.deepEqual(env.extraDirs, [`${BASE}\\outputs`, 'C:\\Users\\bob\\Downloads']);
  assert.equal(T.guestPath('C:\\Users\\bob\\Downloads\\cv\\cv.md', env), '/sessions/calm-fox/mnt/Downloads/cv/cv.md', 'monté à côté des autres, sous son nom');
  assert.equal(T.absPath('/sessions/calm-fox/mnt/Downloads/a.txt', env), 'C:\\Users\\bob\\Downloads\\a.txt');
  const r = T.planToolUses([{ callId: 'a', name: 'run_command', arguments: { command: 'ls', cwd: 'C:\\Users\\bob\\Downloads' } }],
    { env, tools: TOOLS, readSet: { sessionId: 's', paths: {} }, sessionId: 's', fsExists: () => false, chatId: 'chat-1' });
  assert.equal(r.uses[0].input.command, "cd '/sessions/calm-fox/mnt/Downloads' && ls");
  // note de changement : une fois, avec le chemin vu depuis les commandes
  const conv = { chatId: 'chat-1', sid: 'ab12', env: before, shellTool: T.SANDBOX_SHELL, notes: [], fs: { state: 'idle' } };
  const delta = { kind: 'append', userTurns: [{ role: 'user', text: 'et dans Downloads ?', results: [], images: [], notes: [] }] };
  const send = buildSend(conv, delta, { agentId: -2001, native: true, provider: 'anthropic' }, env, { shellTool: T.SANDBOX_SHELL });
  assert.match(send.content, /^\(Dossier maintenant accessible : C:\\Users\\bob\\Downloads \(depuis les commandes : \/sessions\/calm-fox\/mnt\/Downloads\)\.\)\n\net dans Downloads \?$/);
  const again = buildSend({ ...conv, env }, delta, { agentId: -2001, native: true, provider: 'anthropic' }, env, { shellTool: T.SANDBOX_SHELL });
  assert.equal(again.content, 'et dans Downloads ?', 'pas répété');
});

test('image générée par France Student : rangée dans le dossier des livrables et montrée en carte ; hors Cowork, une ligne avec le chemin', () => {
  const b = body();
  const env = extractEnv(b.system, 'C:\\ailleurs', b.messages);
  const ctx = { env, tools: TOOLS };
  assert.equal(T.imagesDir(ctx), `${BASE}\\outputs`);
  const file = `${BASE}\\outputs\\image-2026-11-29-img1.png`;
  const r = T.planImages([file], ctx);
  assert.deepEqual(r.uses.map(u => [u.name, u.input]), [['mcp__cowork__present_files', { files: [{ file_path: file }] }]]);
  assert.deepEqual(r.synthetic.map(s => s.purpose), ['present']);
  const plain = T.planImages(['C:\\x\\image.png'], { env: { cwd: 'C:\\x', platform: 'win32' }, tools: TOOLS.slice(0, 5) });
  assert.deepEqual(plain.uses, []);
  assert.ok(plain.text.includes('Image générée, enregistrée ici : C:\\x\\image.png'), plain.text);
  assert.equal(T.imagesDir({ env: { cwd: 'C:\\x' } }), null);
  // vu en vrai : conversation venue du site, sans montages Cowork (dossier de travail host-cwd) → « outputs » de la session ;
  // un fichier hors des dossiers permis n'est jamais présenté en carte (l'app refusait : « Files must be under …\outputs »)
  const S = 'C:\\Users\\bob\\AppData\\Local\\Claude-3p\\local-agent-mode-sessions\\a1b2c3d4\\00000000\\deadbeef';
  const chatCtx = { env: { cwd: `${S}\\host-cwd`, platform: 'win32' }, tools: TOOLS };
  assert.equal(T.imagesDir(chatCtx), `${S}\\outputs`);
  assert.deepEqual(T.planImages([`${S}\\outputs\\image.png`], chatCtx).uses.map(u => u.name), ['mcp__cowork__present_files']);
  const outside = T.planImages(['C:\\Users\\bob\\.fs-cli\\images\\image.png'], chatCtx);
  assert.deepEqual(outside.uses, []);
  assert.ok(outside.text.includes('C:\\Users\\bob\\.fs-cli\\images\\image.png'));
});

test('(vu le 10/12 sur Mac) fichiers créés par une commande dans le dossier des livrables → carte « fichier » à la réponse finale, une fois', () => {
  const b = body();
  const env = extractEnv(b.system, 'C:\\ailleurs', b.messages);
  const outputs = `${BASE}\\outputs`;
  const files = { [`${outputs}\\TD.docx`]: 2000, [`${outputs}\\TD.pdf`]: 2000, [`${outputs}\\ancien.txt`]: 500, [`${outputs}\\~$TD.docx`]: 2000, [`${outputs}\\sous\\fig.png`]: 2000 };
  const fsImpl = {
    readdirSync: (dir) => {
      const names = new Map();
      for (const f of Object.keys(files)) if (f.startsWith(dir + '\\')) { const rest = f.slice(dir.length + 1); const [n, ...more] = rest.split('\\'); names.set(n, more.length > 0); }
      return [...names].map(([name, isDir]) => ({ name, isDirectory: () => isDir, isFile: () => !isDir }));
    },
    statSync: f => ({ mtimeMs: files[f] }),
  };
  const ctx = { env, tools: TOOLS, fsImpl };
  const seen = { [`${outputs}\\TD.pdf`]: true };                         // déjà montré en carte (write_file)
  const r = T.presentNewOutputs(ctx, 1000, seen);
  assert.equal(r.uses.length, 1);
  assert.equal(r.uses[0].name, 'mcp__cowork__present_files');
  assert.deepEqual(r.uses[0].input.files.map(f => f.file_path).sort(), [`${outputs}\\TD.docx`, `${outputs}\\sous\\fig.png`].sort(), 'nouveaux seulement, sans fichier temporaire ni déjà montré');
  assert.deepEqual(r.synthetic[0].names.sort(), ['TD.docx', 'fig.png']);
  for (const f of r.files) seen[f.full] = f.mtime;
  assert.equal(T.presentNewOutputs(ctx, 1000, seen).uses.length, 0, 'pas deux fois');
  assert.equal(T.presentNewOutputs({ ...ctx, env: { ...env, sandbox: undefined } }, 1000, {}).uses.length, 0, 'hors Cowork : rien');
});

test('(vu le 10/12 sur Mac) PDF lu par un outil : joint à France Student (Files v2) au lieu de « non transmis »', async () => {
  const b = body();
  const env = extractEnv(b.system, 'C:\\ailleurs', b.messages);
  const pdf = Buffer.from('%PDF-1.4 test').toString('base64');
  const block = { type: 'tool_result', tool_use_id: 'cc1', content: [{ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: pdf } }] };
  const uploaded = [];
  const pending = [{ callId: 'c1', ccId: 'cc1', ccName: 'Read', path: `${BASE}\\uploads\\TD brief.pdf` }];
  const r = await T.collectResults(pending, { cc1: block }, { env, uploadFile: async (buf, name, type) => (uploaded.push({ name, type, size: buf.length }), 'file-pdf-1') });
  assert.deepEqual(uploaded, [{ name: 'TD brief.pdf', type: 'application/pdf', size: Buffer.from(pdf, 'base64').length }]);
  assert.deepEqual(r.files, ['file-pdf-1']);
  assert.match(r.toolResults[0].output, /document joint : TD brief\.pdf/);
  const failed = await T.collectResults(pending, { cc1: block }, { env, uploadFile: async () => null });
  assert.match(failed.toolResults[0].output, /document non transmis : TD brief\.pdf/);
});

test('document Word lu par le modèle : son texte extrait par la passerelle (France Student refuse ces fichiers aux modèles Claude) ; vieux .doc → message ; hors des dossiers de la session → refusé', async () => {
  const { zipFiles } = await import('../src/fsexport.js');
  const b = body();
  const env = extractEnv(b.system, 'C:\\ailleurs', b.messages);
  const docx = `${BASE}\\uploads\\rapport.docx`, old = `${BASE}\\uploads\\vieux.doc`, outside = 'C:\\Users\\bob\\Secret\\budget.docx';
  const word = zipFiles({ 'word/document.xml': '<w:document><w:body><w:p><w:r><w:t>Budget : 8 312 €</w:t></w:r></w:p><w:p><w:r><w:t>Livraison le 22 avril</w:t></w:r></w:p></w:body></w:document>' });
  const data = { [docx]: word, [old]: Buffer.from('ancien'), [outside]: word };
  const fsImpl = { realpathSync: Object.assign(x => x, { native: x => x }), statSync: x => ({ isFile: () => true, size: data[x].length }), readFileSync: x => data[x] };
  const ctx = { env, tools: TOOLS, fsExists: x => !!data[x], fsImpl, uploadFile: async () => { throw new Error('jamais téléversé'); } };
  const plan = T.planToolUses([docx, old, outside].map((p, i) => ({ callId: `c${i}`, name: 'read_file', arguments: { path: p } })), ctx);
  assert.equal(plan.uses.length, 0, 'aucun Read : l\'outil ne sait pas lire un docx');
  const r = await T.collectResults(plan.pending, {}, ctx);
  assert.deepEqual(r.files, [], 'rien de téléversé');
  assert.equal(r.toolResults[0].isError, false);
  assert.match(r.toolResults[0].output, /Contenu texte de rapport\.docx[\s\S]*Budget : 8 312 €\nLivraison le 22 avril/);
  assert.equal(r.toolResults[1].isError, true);
  assert.match(r.toolResults[1].output, /avant 2007.*\.docx ou en PDF/);
  assert.equal(r.toolResults[2].isError, true);
  assert.match(r.toolResults[2].output, /hors des dossiers de travail/);
});
