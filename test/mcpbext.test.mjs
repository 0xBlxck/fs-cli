// Extension « Mes connecteurs MCP » de l'app Claude (src/mcpbext.js) et relais vers plusieurs connecteurs (remotemcp.handleMulti).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

process.env.FS_CLI_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'fscli-mcpb-'));
const X = await import('../src/mcpbext.js');
const R = await import('../src/remotemcp.js');
const { unzip } = await import('../src/officetext.js');

test('manifeste au format que l\'app accepte (relevé dans l\'app 19.9903 : manifest_version 0.2, serveur node, user_config)', () => {
  const m = X.extManifest({ version: '3.64.7' });
  assert.equal(m.manifest_version, '0.2');
  for (const k of ['name', 'version', 'description']) assert.equal(typeof m[k], 'string', k);
  assert.equal(typeof m.author.name, 'string');
  assert.deepEqual(Object.keys(m.server).sort(), ['entry_point', 'mcp_config', 'type']);
  assert.equal(m.server.type, 'node');
  assert.equal(m.server.mcp_config.command, 'node');
  assert.deepEqual(m.server.mcp_config.args, ['${__dirname}/server/index.js']);
  assert.equal(Object.keys(m.user_config).length, X.SLOTS);
  for (const [k, f] of Object.entries(m.user_config)) {
    assert.equal(f.type, 'string', k);
    assert.ok(f.title && f.description, `${k} : title et description obligatoires`);
    assert.equal(m.server.mcp_config.env[`FS_MCP_${k.split('_')[1]}`], `\${user_config.${k}}`);
  }
  assert.equal(m.user_config.adresse_1.required, true);
  assert.equal(m.user_config.adresse_2.required, false);
});

test('adresses du formulaire : cases vides ou non remplacées ignorées ; noms tirés de l\'adresse, uniques', () => {
  assert.deepEqual(X.urlsFromEnv({ FS_MCP_1: ' https://mcp.notion.com/mcp ', FS_MCP_2: '', FS_MCP_3: '${user_config.adresse_3}', FS_MCP_4: 'https://huggingface.co/mcp' }),
    ['https://mcp.notion.com/mcp', 'https://huggingface.co/mcp']);
  assert.equal(X.nameFromUrl('https://mcp.notion.com/mcp'), 'notion');
  assert.equal(X.nameFromUrl('https://huggingface.co/mcp'), 'huggingface');
  assert.equal(X.nameFromUrl('https://mcp.deepwiki.com/mcp'), 'deepwiki');
  assert.equal(X.nameFromUrl('pas une adresse'), 'connecteur');
  assert.deepEqual(X.relayEntries(['https://mcp.notion.com/mcp', 'https://api.notion.com/v2/mcp']).map(e => e.name), ['notion', 'notion-2']);
});

test('fichier .mcpb : zip avec manifest.json et un lanceur valide qui passe la main au relais de FS-CLI', () => {
  const buf = X.buildMcpb({ node: 'C:\\Program Files\\nodejs\\node.exe', cliJs: 'C:\\outils\\fs-cli\\cli.js', version: '1.2.3' });
  const files = Object.fromEntries(unzip(buf));
  assert.ok(files['manifest.json'] && files['server/index.js'], Object.keys(files).join(', '));
  assert.equal(JSON.parse(files['manifest.json'].toString('utf8')).version, '1.2.3');
  const js = files['server/index.js'].toString('utf8');
  assert.match(js, /'mcp-relais', '--adresses'/);
  assert.match(js, /"C:\\\\outils\\\\fs-cli\\\\cli\.js"/, 'chemin échappé en JSON');
  const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fscli-lanceur-')), 'index.js');
  fs.writeFileSync(tmp, js);
  assert.equal(spawnSync(process.execPath, ['--check', tmp]).status, 0, 'lanceur syntaxiquement valide');
  const file = X.writeMcpb(path.join(process.env.FS_CLI_HOME, 'Documents', 'FS-CLI'), { node: 'n', cliJs: 'c', version: '1' });
  assert.equal(path.basename(file), 'Mes connecteurs MCP.mcpb');
});

test('relais vers plusieurs connecteurs : outils préfixés par connecteur, appels routés, connexion au compte une seule fois si demandée', async () => {
  let loggedIn = false;
  const logins = [];
  const manager = () => ({
    listTools: async name => {
      if (name === 'notion' && !loggedIn) throw new Error('HTTP 401 : ce serveur demande une connexion à ton compte');
      return name === 'notion' ? [{ name: 'search', description: 'Cherche', annotations: { readOnlyHint: true } }] : [{ name: 'ask', description: 'Demande' }];
    },
    callTool: async (name, tool, args) => ({ ok: true, content: [{ type: 'text', text: `${name}/${tool}/${JSON.stringify(args)}` }] }),
    closeAll: async () => {},
  });
  const d = { entries: [{ name: 'notion', url: 'https://mcp.notion.com/mcp' }, { name: 'deepwiki', url: 'https://mcp.deepwiki.com/mcp' }], manager,
    login: async url => { logins.push(url); loggedIn = true; } };
  const list = await R.handleMulti({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, d);
  assert.deepEqual(list.result.tools.map(t => t.name), ['notion__search', 'deepwiki__ask']);
  assert.match(list.result.tools[0].description, /^\[notion\] /);
  assert.deepEqual(list.result.tools[0].annotations, { readOnlyHint: true });
  assert.deepEqual(logins, ['https://mcp.notion.com/mcp'], 'page de connexion ouverte une fois');
  const call = await R.handleMulti({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'deepwiki__ask', arguments: { q: 'x' } } }, d);
  assert.equal(call.result.content[0].text, 'deepwiki/ask/{"q":"x"}');
  const bad = await R.handleMulti({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'inconnu__x', arguments: {} } }, d);
  assert.match(bad.error.message, /outil inconnu/);
  // un seul connecteur : noms d'origine, sans préfixe
  const one = await R.handleMulti({ jsonrpc: '2.0', id: 4, method: 'tools/list' }, { ...d, entries: [d.entries[1]] });
  assert.deepEqual(one.result.tools.map(t => t.name), ['ask']);
  // un connecteur injoignable n'empêche pas les autres
  const broken = () => ({ ...manager(), listTools: async n => { if (n === 'notion') throw new Error('Connexion impossible'); return [{ name: 'ask' }]; } });
  const part = await R.handleMulti({ jsonrpc: '2.0', id: 5, method: 'tools/list' }, { ...d, manager: broken, login: null });
  assert.deepEqual(part.result.tools.map(t => t.name), ['deepwiki__ask']);
});
