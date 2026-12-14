// MCP installés par une phrase (src/mcpcatalog.js) : reconnaissance de la demande, installation sans jamais remplacer un
// serveur déjà configuré, écriture aux trois endroits (FS-CLI, app, Claude Code). Faux programmes : rien sur le réseau.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fscli-catalog-'));
process.env.FS_CLI_HOME = path.join(tmp, '.fs-cli');
const K = await import('../src/mcpcatalog.js');

test('phrase : MCP du PC, service en ligne connu, nom inconnu ; une vraie tâche n\'est pas une installation', () => {
  for (const t of ['installe le MCP de Roblox Studio', 'Installe moi le mcp roblox studio stp', 'ajoute le connecteur blender', 'branche le MCP du navigateur', 'install the blender mcp'])
    assert.equal(K.installRequest(t)?.kind, 'local', t);
  assert.equal(K.installRequest('installe le MCP de Roblox Studio').entry.name, 'Roblox_Studio');
  assert.equal(K.installRequest('ajoute le connecteur blender').entry.id, 'blender');
  const n = K.installRequest('installe le mcp notion');
  assert.deepEqual([n.kind, n.url], ['remote', 'https://mcp.notion.com/mcp']);
  assert.equal(K.installRequest('ajoute le mcp hugging face').url, 'https://huggingface.co/mcp');
  assert.deepEqual(K.installRequest('installe le mcp spotify'), { kind: 'inconnu', what: 'spotify' });
  for (const t of ['installe blender', 'ajoute le connecteur https://mcp.notion.com/mcp', 'ajoute un outil au mcp de mon projet', 'installe le mcp roblox\npuis fais une map',
    'corrige le bug du code de mon serveur mcp', 'liste les objets de ma scène blender avec le mcp'])
    assert.equal(K.installRequest(t), null, t);
});

function fakeManager(tools = [{ name: 'run_code' }]) { return { test: async () => ({ ok: true, tools }) }; }

test('Roblox Studio : lanceur officiel réutilisé, sinon le nôtre ; écrit dans FS-CLI, l\'app et Claude Code ; studio absent → raison claire', async () => {
  const home = path.join(tmp, 'h1'), cwd = path.join(tmp, 'u1'), local = path.join(tmp, 'la1');
  fs.mkdirSync(path.join(local, 'Roblox'), { recursive: true });
  fs.mkdirSync(path.join(tmp, 'app1'), { recursive: true });
  const appConfig = path.join(tmp, 'app1', 'claude_desktop_config.json');
  const calls = [];
  const run = (cmd, args) => { calls.push([cmd, ...args]); return { status: 0 }; };
  const e = K.LOCAL_MCP.find(x => x.id === 'roblox-studio');
  const r = await K.installLocal(e, { home, cwd, platform: 'win32', localAppData: local, findStudio: () => 'C:\\R\\StudioMCP.exe', run,
    manager: () => fakeManager(), appConfig, claude: { cmd: 'claude.exe', args: [] }, readClaudeCode: () => ({}) });
  assert.equal(r.ok, true);
  const launcher = path.join(home, 'mcp', 'roblox-studio-mcp.cmd');
  assert.match(fs.readFileSync(launcher, 'utf8'), /StudioMCP\.exe/);
  assert.deepEqual(JSON.parse(fs.readFileSync(appConfig, 'utf8')).mcpServers.Roblox_Studio, { command: 'cmd.exe', args: ['/c', launcher] });
  assert.deepEqual(calls[0].slice(0, 6), ['claude.exe', 'mcp', 'add-json', '--scope', 'user', 'Roblox_Studio']);
  assert.deepEqual(r.places, { fscli: 'ajouté', app: 'ajouté', claudeCode: 'ajouté' });
  assert.match(K.installText(e, r, { registering: true }), /Roblox Studio est installé \(1 outil\)[\s\S]*tous les modèles[\s\S]*Ouvre Roblox Studio/);
  // lanceur officiel de Studio présent : c'est lui qui sert
  fs.writeFileSync(path.join(local, 'Roblox', 'mcp.bat'), '@echo off');
  const p = await K.prepareLocal(e, { home, platform: 'win32', localAppData: local, findStudio: () => 'C:\\R\\StudioMCP.exe' });
  assert.deepEqual(p.entry.args, ['/c', path.join(local, 'Roblox', 'mcp.bat')]);
  const none = await K.prepareLocal(e, { home, platform: 'win32', findStudio: () => null });
  assert.match(none.error, /Roblox Studio n'est pas installé/);
});

test('déjà configuré ailleurs (même programme sous un autre nom) : réutilisé tel quel, rien d\'installé ni de remplacé', async () => {
  const home = path.join(tmp, 'h2'), cwd = path.join(tmp, 'u2');
  fs.mkdirSync(path.join(tmp, 'app2'), { recursive: true });
  const appConfig = path.join(tmp, 'app2', 'claude_desktop_config.json');
  const mine = { command: 'C:\\Users\\bob\\.blender-mcp\\venv\\Scripts\\blender-mcp.exe', env: { BLENDER_PATH: 'C:\\B\\blender.exe' } };
  fs.writeFileSync(appConfig, JSON.stringify({ mcpServers: { 'mon-blender': mine } }));
  let prepared = false;
  const r = await K.installLocal(K.LOCAL_MCP.find(x => x.id === 'blender'), { home, cwd, appConfig, manager: () => fakeManager(), readClaudeCode: () => ({}),
    findBlender: () => { prepared = true; return null; }, claude: null });
  assert.equal(r.ok, true);
  assert.equal(prepared, false);
  assert.equal(r.name, 'mon-blender');
  assert.equal(r.places.app, 'déjà là');
  assert.deepEqual(JSON.parse(fs.readFileSync(appConfig, 'utf8')).mcpServers['mon-blender'], mine, 'jamais réécrit');
  assert.match(r.notes[0], /Déjà configuré \(app\)/);
});

test('Blender : Python trop vieux ou absent → raison claire ; serveur officiel installé depuis blender.org, pas le paquet PyPI', async () => {
  const e = K.LOCAL_MCP.find(x => x.id === 'blender');
  const noPy = await K.prepareLocal(e, { home: path.join(tmp, 'h3'), platform: 'win32', findBlender: () => 'C:\\B\\blender.exe', findPython: () => null });
  assert.match(noPy.error, /Python 3\.10/);
  assert.equal(K.BLENDER_MCP_GIT, 'git+https://projects.blender.org/lab/blender_mcp.git#subdirectory=mcp', 'méthode du README officiel');
  const old = K.findPython({ platform: 'win32', run: () => ({ status: 0, stdout: '3.8\n' }) });
  assert.equal(old, null);
  assert.deepEqual(K.findPython({ platform: 'win32', run: (cmd) => (cmd === 'python' ? { status: 0, stdout: '3.12\n' } : { status: 1, stdout: '' }) }), { cmd: 'python', args: [] });
});
