// Tes propres connecteurs (src/connectors.js) : enregistrés dans FS-CLI, connexion OAuth si demandée, relais dans l'app
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fscli-conn-'));
process.env.FS_CLI_HOME = path.join(tmp, '.fs-cli');
const C = await import('../src/connectors.js');
const appDir = path.join(tmp, 'Claude-3p'), appConfig = path.join(appDir, 'claude_desktop_config.json');
const deps = extra => ({ home: tmp, appConfig, node: 'C:\\node.exe', cliJs: 'C:\\fs\\cli.js', out: () => {}, ...extra });

test('checkConnector : https obligatoire (http seulement sur ce PC), nom simple, pas d\'identifiants dans l\'adresse', () => {
  assert.equal(C.checkConnector('canva', 'https://mcp.canva.com/mcp'), null);
  assert.equal(C.checkConnector('local', 'http://127.0.0.1:3000/mcp'), null);
  assert.match(C.checkConnector('x', 'http://exemple.com/mcp'), /https obligatoire/);
  assert.match(C.checkConnector('x', 'https://a:b@exemple.com/mcp'), /identifiants/);   // scan-ignore : fausse adresse avec identifiants
  assert.match(C.checkConnector('mauvais nom!', 'https://exemple.com'), /nom invalide/);
  assert.match(C.checkConnector('x', 'pas une adresse'), /adresse invalide/);
});

test('ajout : service qui demande une connexion → connexion OAuth puis nouvel essai ; relais ajouté à l\'app ; liste ; retrait', async () => {
  fs.mkdirSync(appDir, { recursive: true });
  fs.writeFileSync(appConfig, JSON.stringify({ mcpServers: { blender: { command: 'blender-mcp' } } }));
  let logged = 0, tries = 0;
  const manager = () => ({ closeAll: async () => {}, test: async name => (++tries === 1 ? { ok: false, tools: [], error: 'HTTP 401 : ce serveur demande une connexion à ton compte' } : { ok: true, tools: [{ name: 'generate-design' }] }) });
  const r = await C.addConnector('canva', 'https://mcp.canva.com/mcp', deps({ manager, login: async () => { logged++; } }));
  assert.equal(r.ok, true, r.error);
  assert.equal(logged, 1);
  assert.equal(r.app, 'ajouté');
  const app = JSON.parse(fs.readFileSync(appConfig, 'utf8')).mcpServers;
  assert.deepEqual(app.canva, { command: 'C:\\node.exe', args: ['C:\\fs\\cli.js', 'mcp-relais', 'canva'] });
  assert.deepEqual(app.blender, { command: 'blender-mcp' }, 'les autres serveurs de l\'app restent');
  assert.deepEqual(C.listConnectors(tmp).map(c => [c.name, c.url]), [['canva', 'https://mcp.canva.com/mcp']]);
  const again = await C.addConnector('canva', 'https://mcp.canva.com/mcp', deps({ manager: () => ({ closeAll: async () => {}, test: async () => ({ ok: true, tools: [] }) }) }));
  assert.equal(again.app, 'à jour');
  assert.deepEqual(C.removeConnector('canva', deps()), { removed: true, app: true });
  assert.equal(JSON.parse(fs.readFileSync(appConfig, 'utf8')).mcpServers.canva, undefined);
  assert.deepEqual(C.listConnectors(tmp), []);
});

test('ajout refusé : nom pris dans l\'app par un serveur qui n\'est pas de FS-CLI (jamais écrasé) ; service muet → erreur claire', async () => {
  fs.mkdirSync(appDir, { recursive: true });
  fs.writeFileSync(appConfig, JSON.stringify({ mcpServers: { blender: { command: 'blender-mcp' } } }));
  await assert.rejects(C.addConnector('blender', 'https://exemple.com/mcp', deps({ manager: () => ({ closeAll: async () => {}, test: async () => ({ ok: true, tools: [] }) }) })), /n'est pas de FS-CLI/);
  assert.deepEqual(JSON.parse(fs.readFileSync(appConfig, 'utf8')).mcpServers.blender, { command: 'blender-mcp' });
  C.removeConnector('blender', deps());
  const down = await C.addConnector('muet', 'https://exemple.com/mcp', deps({ manager: () => ({ closeAll: async () => {}, test: async () => ({ ok: false, tools: [], error: 'Délai dépassé' }) }) }));
  assert.equal(down.ok, false);
  assert.match(down.error, /ne répond pas comme un serveur MCP/);
  assert.equal(down.saved, true);
  assert.equal(C.removeFromApp(appConfig, 'blender'), false, 'jamais retiré : pas un relais de FS-CLI');
});

test('(13/12) « ajoute le connecteur https://… » reconnu partout (app, Claude Code, terminal, VS Code) ; jamais une demande ordinaire', async () => {
  const C = await import('../src/connectors.js');
  const I = await import('../src/intent.js');
  assert.deepEqual(C.connectorRequest('ajoute le connecteur https://mcp.notion.com/mcp'), { name: 'notion', url: 'https://mcp.notion.com/mcp' });
  assert.deepEqual(C.connectorRequest('branche le MCP canva https://mcp.canva.com/mcp'), { name: 'canva', url: 'https://mcp.canva.com/mcp' });
  assert.deepEqual(C.connectorRequest('Ajoute mon connecteur « deepwiki » https://mcp.deepwiki.com/mcp.'), { name: 'deepwiki', url: 'https://mcp.deepwiki.com/mcp' });
  assert.deepEqual(C.connectorRequest('add the mcp connector https://huggingface.co/mcp'), { name: 'huggingface', url: 'https://huggingface.co/mcp' });
  for (const s of ['lis https://example.com et résume', 'installe le connecteur', 'crée un serveur mcp qui appelle https://api.x.com', 'ajoute le connecteur ftp://x', `ajoute le connecteur\nhttps://mcp.notion.com/mcp`])
    assert.equal(C.connectorRequest(s), null, s);
  assert.deepEqual(I.detectIntent('ajoute le connecteur https://mcp.notion.com/mcp')?.cmd, '/connecteur');
  assert.equal(I.detectIntent('ajoute le connecteur https://mcp.notion.com/mcp').arg, 'ajouter notion https://mcp.notion.com/mcp');
});
