// fs-cli connecteurs-gpt : serveur MCP distant protégé par jeton, tunnel, inscriptions sur France Student (src/remotemcp.js)
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';

process.env.FS_CLI_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'fscli-remote-'));
const R = await import('../src/remotemcp.js');

const TOKEN = 'jeton-de-test-0123456789abcdef';                      // scan-ignore
const post = async (port, server, body, { token = TOKEN, headers = {} } = {}) => {
  const r = await fetch(`http://127.0.0.1:${port}/mcp/${server}`, {
    method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, body: JSON.stringify(body),
  });
  return { status: r.status, json: await r.json().catch(() => null) };
};

test('exposableServers : actifs, approuvés s\'ils viennent d\'un autre assistant, jamais ceux d\'un projet', () => {
  const config = { mcpServers: {
    blender: { _scope: 'importé' }, roblox: { _scope: 'importé' }, mien: { _scope: 'user' }, coupé: { _scope: 'user', disabled: true }, projet: { _scope: 'projet' },
  } };
  assert.deepEqual(R.exposableServers('/x', { config, approved: name => name === 'blender' }), ['blender', 'mien']);
  assert.equal(R.fsLabel('Roblox Studio!'), 'fscli-Roblox-Studio-');
});

test('serveur distant : jeton exigé, pages web refusées, relais des outils, confirmation avant ce qui agit', async t => {
  const calls = [], asked = [];
  let allow = false;
  const manager = () => ({
    listTools: async name => [{ name: 'get_objects_summary', description: `objets de ${name}`, inputSchema: { type: 'object', properties: {} } }, { name: 'execute_blender_code', description: 'code' }],
    callTool: async (server, tool, args) => (calls.push([server, tool, args]), { ok: true, text: 'fait', content: [{ type: 'text', text: 'fait' }] }),
  });
  const srv = await R.startRemoteServer({ token: TOKEN, servers: () => ['blender'], manager, confirm: async x => (asked.push(x.tool), allow) });
  t.after(() => srv.close());
  assert.equal((await post(srv.port, 'blender', { jsonrpc: '2.0', id: 1, method: 'ping' }, { token: null })).status, 401, 'sans jeton');
  assert.equal((await post(srv.port, 'blender', { jsonrpc: '2.0', id: 1, method: 'ping' }, { token: 'faux' })).status, 401, 'mauvais jeton');
  assert.equal((await post(srv.port, 'blender', { jsonrpc: '2.0', id: 1, method: 'ping' }, { headers: { origin: 'https://evil.example' } })).status, 403, 'depuis une page web');
  assert.equal((await post(srv.port, 'roblox', { jsonrpc: '2.0', id: 1, method: 'ping' })).status, 404, 'connecteur non exposé');
  const init = await post(srv.port, 'blender', { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } });
  assert.equal(init.json.result.protocolVersion, '2025-03-26');
  assert.deepEqual(init.json.result.capabilities, { tools: {} });
  assert.equal((await post(srv.port, 'blender', { jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202);
  const list = await post(srv.port, 'blender', { jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.deepEqual(list.json.result.tools.map(x => x.name), ['get_objects_summary', 'execute_blender_code']);
  assert.deepEqual(list.json.result.tools[1].inputSchema, { type: 'object', properties: {} }, 'schéma toujours présent');
  const read = await post(srv.port, 'blender', { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_objects_summary', arguments: {} } });
  assert.equal(read.json.result.isError, false);
  assert.deepEqual(asked, [], 'lecture : pas de confirmation');
  const refused = await post(srv.port, 'blender', { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'execute_blender_code', arguments: { code: 'x' } } });
  assert.equal(refused.json.result.isError, true);
  assert.match(refused.json.result.content[0].text, /Refusé sur le PC/);
  assert.equal(calls.length, 1, 'refusé : jamais lancé');
  allow = true;
  const done = await post(srv.port, 'blender', { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'execute_blender_code', arguments: { code: 'x' } } });
  assert.equal(done.json.result.isError, false);
  assert.deepEqual(calls.at(-1), ['blender', 'execute_blender_code', { code: 'x' }]);
  assert.deepEqual(asked, ['execute_blender_code', 'execute_blender_code']);
  assert.equal((await post(srv.port, 'blender', { jsonrpc: '2.0', id: 6, method: 'resources/list' })).json.error.code, -32601);
});

test('tunnel : adresse trycloudflare lue dans la sortie ; cloudflared absent → erreur NO_TUNNEL', async () => {
  const run = () => { const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.kill = () => {}; setImmediate(() => c.stderr.emit('data', 'INF |  https://calm-fox-test.trycloudflare.com  |')); return c; };
  assert.equal((await R.startTunnel({ port: 1234, run })).url, 'https://calm-fox-test.trycloudflare.com');
  const missing = () => { const c = new EventEmitter(); c.kill = () => {}; setImmediate(() => c.emit('error', Object.assign(new Error('spawn'), { code: 'ENOENT' }))); return c; };
  await assert.rejects(R.startTunnel({ port: 1234, run: missing }), e => e.code === 'NO_TUNNEL');
});

test('inscriptions : créées, mises à jour (nouvelle adresse), coupées quand le connecteur disparaît ; jamais un serveur étranger', async () => {
  const reqs = [];
  const site = [{ id: 'mcp_srv_evil', server_label: 'evil-poc' }, { id: 'mcp_srv_old', server_label: 'fscli-roblox' }];
  const request = async (method, p, body) => {
    reqs.push([method, p, body]);
    if (method === 'GET') return { status: 200, data: site };
    if (p === '/mcp/servers') return { status: 201, data: { id: 'mcp_srv_new' } };
    return { status: 200, data: {} };
  };
  const r = await R.syncFsServers({ request, baseUrl: 'https://a.trycloudflare.com/', token: TOKEN, servers: ['blender', 'roblox'], state: { ids: { ancien: 'mcp_srv_gone' } } });
  assert.deepEqual(r.added, ['blender']);
  assert.deepEqual(r.updated, ['roblox'], 'retrouvé par son nom fscli-');
  assert.deepEqual(r.disabled, ['ancien']);
  assert.deepEqual(r.state.ids, { ancien: 'mcp_srv_gone', blender: 'mcp_srv_new', roblox: 'mcp_srv_old' });
  const create = reqs.find(x => x[1] === '/mcp/servers' && x[0] === 'POST')[2];
  assert.deepEqual(create, { server_label: 'fscli-blender', server_description: 'blender (connecteur du PC, via FS-CLI)', server_url: 'https://a.trycloudflare.com/mcp/blender', auth_type: 'manual', authorization: TOKEN, headers: {}, enabled: true });
  assert.ok(!reqs.some(x => x[1].includes('mcp_srv_evil')), 'evil-poc jamais touché');
  assert.deepEqual(reqs.find(x => x[1] === '/mcp/servers/mcp_srv_gone')[2], { enabled: false });
  const off = await R.disableFsServers({ request, state: r.state });
  assert.deepEqual(off.sort(), ['ancien', 'blender', 'roblox']);
});

test('état : jeton gardé en 0600 ; confirmation sur le PC : Windows Oui → oui, Linux → refus', async () => {
  const home = process.env.FS_CLI_HOME;
  R.writeState(home, { enabled: true, token: TOKEN, ids: { a: 'b' }, url: 'u', noConfirm: false });
  assert.deepEqual(R.readState(home), { enabled: true, token: TOKEN, ids: { a: 'b' }, url: 'u', noConfirm: false, only: null, pid: null, tunnelPid: null, failed: [], userOff: false, beat: 0, why: [] });
  if (process.platform !== 'win32') assert.equal(fs.statSync(R.stateFile(home)).mode & 0o777, 0o600);
  assert.ok(R.newToken().length >= 40);
  const yes = (cmd, args, opts) => { const c = new EventEmitter(); assert.match(opts.env.FSCLI_TEXTE, /execute_luau/); setImmediate(() => c.emit('exit', 6)); return c; };
  assert.equal(await R.confirmOnPc({ server: 'roblox', tool: 'execute_luau', args: { code: 'print(1)' } }, { platform: 'win32', run: yes }), true);
  assert.equal(await R.confirmOnPc({ server: 'roblox', tool: 'execute_luau', args: {} }, { platform: 'linux' }), false);
});

test('connecteurs-gpt : fonction non activée par France Student (403 sur /mcp/servers) → arrêt clair, aucun tunnel ni serveur local', async () => {
  let tunnels = 0;
  await assert.rejects(R.runConnecteursGpt({ home: process.env.FS_CLI_HOME, cwd: os.tmpdir(), request: async () => ({ status: 403, data: null }), manager: () => ({}), tunnel: async () => (tunnels++, { url: 'x' }) }),
    e => e.code === 'NO_MCP_FLAG');
  assert.equal(tunnels, 0);
});

test('cloudflared : déjà installé → utilisé ; sinon téléchargé et vérifié (empreinte officielle + signature Cloudflare) ; un écart → jeté', async () => {
  const crypto = await import('node:crypto');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fscli-cf-'));
  const exe = Buffer.from('MZ faux cloudflared');
  const sha = crypto.createHash('sha256').update(exe).digest('hex');
  const release = (hash = sha) => ({ tag_name: '2026.12.0', body: `### SHA256 Checksums:\n\`\`\`\ncloudflared-windows-amd64.exe: ${hash}\ncloudflared-windows-amd64.msi: ${'0'.repeat(64)}\n\`\`\``,
    assets: [{ name: 'cloudflared-windows-amd64.exe', browser_download_url: 'https://github.com/cloudflare/cloudflared/releases/download/2026.12.0/cloudflared-windows-amd64.exe' }] });
  const fetchImpl = (rel, data = exe) => async url => (/api\.github\.com/.test(url) ? { json: async () => rel } : { ok: true, status: 200, arrayBuffer: async () => data });
  const run = ({ inPath = false, sig = 'Valid|CN=Cloudflare, Inc., O=Cloudflare, Inc.' } = {}) => (cmd, args) => {
    if (cmd === 'cloudflared') return { status: inPath ? 0 : 1 };
    if (cmd === 'powershell.exe') return { status: 0, stdout: sig };
    return { status: fs.existsSync(cmd) ? 0 : 1 };
  };
  const opts = (extra = {}) => ({ home, platform: 'win32', arch: 'x64', ...extra });
  assert.equal(await R.ensureCloudflared(opts({ run: run({ inPath: true }), fetchImpl: async () => { throw new Error('pas de téléchargement'); } })), 'cloudflared');
  await assert.rejects(R.ensureCloudflared(opts({ run: run(), fetchImpl: fetchImpl(release('f'.repeat(64))) })), /empreinte officielle/);
  assert.equal(fs.existsSync(path.join(home, 'bin', 'cloudflared.exe')), false, 'empreinte fausse : rien gardé');
  await assert.rejects(R.ensureCloudflared(opts({ run: run({ sig: 'NotSigned|' }), fetchImpl: fetchImpl(release()) })), /signature/);
  assert.deepEqual(fs.existsSync(path.join(home, 'bin')) ? fs.readdirSync(path.join(home, 'bin')) : [], [], 'signature fausse : rien gardé');
  const bin = await R.ensureCloudflared(opts({ run: run(), fetchImpl: fetchImpl(release()) }));
  assert.equal(bin, path.join(home, 'bin', 'cloudflared.exe'));
  assert.deepEqual(fs.readFileSync(bin), exe);
  assert.equal(await R.ensureCloudflared(opts({ run: run(), fetchImpl: async () => { throw new Error('déjà là'); } })), bin, 'déjà téléchargé : réutilisé');
  await assert.rejects(R.ensureCloudflared(opts({ platform: 'aix', arch: 'ppc', run: run() })), e => e.code === 'NO_TUNNEL');
  assert.equal(R.checksumFrom(release().body, 'cloudflared-windows-amd64'), null, 'nom exact seulement');
});

test('(13/12, vu en vrai) adresse trycloudflare neuve : FS-CLI attend qu\'elle réponde, puis réessaie l\'inscription sur 422 « unreachable »', async () => {
  const R2 = await import('../src/remotemcp.js');
  let n = 0;
  const ours = { status: 401, headers: { get: h => (h.toLowerCase() === 'x-fs-cli' ? 'connecteurs' : null) } };
  const cloudflarePage = { status: 530, headers: { get: () => null } };
  const flaky = async () => { ++n; if (n === 1) throw new Error('getaddrinfo ENOTFOUND'); if (n === 2) return cloudflarePage; return ours; };
  assert.equal(await R2.waitReachable('https://x.trycloudflare.com/mcp/blender', { fetchImpl: flaky, sleep: async () => {} }), true);
  assert.equal(n, 3, 'page d\'erreur de Cloudflare (tunnel pas prêt) ignorée ; réponse de NOTRE serveur (401 sans jeton) = joignable');
  assert.equal(await R2.waitReachable('https://x', { fetchImpl: async () => { throw new Error('down'); }, tries: 3, sleep: async () => {} }), false);
  const calls = [];
  const request = async (method, p, body) => {
    calls.push([method, p]);
    if (method === 'GET') return { status: 200, data: { object: 'list', data: [] } };
    return calls.filter(c => c[0] === 'POST').length === 1
      ? { status: 422, data: { message: 'MCP server is unreachable or its TLS certificate is invalid.' } }
      : { status: 200, data: { id: 'mcp_1' } };
  };
  const waits = [];
  const r = await R2.syncFsServers({ request, baseUrl: 'https://x.trycloudflare.com', token: 't', servers: ['blender'], sleep: async ms => { waits.push(ms); } });
  assert.deepEqual(r.added, ['blender']);
  assert.deepEqual(r.failed, []);
  assert.deepEqual(waits, [5000], 'un seul nouvel essai a suffi');
  assert.deepEqual(R2.readState(process.env.FS_CLI_HOME).failed || [], [], 'état : rien en échec');
  const bad = await R2.syncFsServers({ request: async m => (m === 'GET' ? { status: 200, data: [] } : { status: 422, data: { message: 'unreachable' } }), baseUrl: 'https://x', token: 't', servers: ['blender'], sleep: async () => {} });
  assert.equal(bad.failed[0].status, 422, 'toujours injoignable : échec dit clairement');
});

test('(13/12, vu en vrai) hôte des connecteurs : « off » ou un autre hôte en marche → il s\'arrête de lui-même (tunnel coupé, plus aucune réinscription)', async () => {
  const R3 = await import('../src/remotemcp.js');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fscli-hote-'));
  const posts = [];
  const request = async (m, p, b) => { if (m === 'POST') posts.push(p); return m === 'GET' ? { status: 200, data: { data: [] } } : { status: 200, data: { id: 'mcp_1' } }; };
  const start = async () => {
    let killed = 0;
    const child = { kill: () => { killed++; }, on: () => {} };
    R3.writeState(home, { enabled: true, token: 't', ids: {}, only: null });
    const run = await R3.runConnecteursGpt({ home, cwd: os.tmpdir(), request, manager: () => ({}), tunnel: async () => ({ url: 'https://x.trycloudflare.com', child }), watchMs: 20, everyMs: 60000 });
    return { run, killed: () => killed };
  };
  const a = await start();
  let b = null;
  try {
  R3.writeState(home, { ...R3.readState(home), enabled: false });          // fs-cli connecteurs-gpt off
  await new Promise(r => setTimeout(r, 80));
  assert.equal(a.killed(), 1, 'tunnel coupé par l\'hôte lui-même');
  b = await start();
  R3.writeState(home, { ...R3.readState(home), pid: process.ppid, beat: Date.now() });      // un autre processus (vivant) héberge déjà
  await new Promise(r => setTimeout(r, 80));
  assert.equal(b.killed(), 1, 'deux hôtes jamais en même temps');
  assert.equal(R3.readState(home).pid, process.ppid, 'readState rend l\'hôte en marche');
  } finally { await a.run.stop(); await b?.run.stop(); }
});

test('(13/12) ancien tunnel orphelin : arrêté seulement si c\'est bien cloudflared', async () => {
  const R4 = await import('../src/remotemcp.js');
  const killed = [];
  const kill = (p, s) => { if (s === 0) return true; killed.push(p); };
  assert.equal(R4.stopStaleTunnel(4242, { platform: 'win32', kill, run: () => ({ stdout: '"cloudflared.exe","4242","Console","1","40 000 K"' }) }), true);
  assert.deepEqual(killed, [4242]);
  assert.equal(R4.stopStaleTunnel(4343, { platform: 'win32', kill, run: () => ({ stdout: '"chrome.exe","4343","Console","1","40 000 K"' }) }), false, 'numéro réutilisé par un autre programme : jamais arrêté');
  assert.equal(R4.stopStaleTunnel(4444, { platform: 'linux', kill: () => { throw new Error('ESRCH'); }, run: () => ({ stdout: 'cloudflared' }) }), false, 'déjà parti');
  assert.deepEqual(killed, [4242]);
});

test('(13/12) accord sur le PC selon ce que le connecteur DÉCLARE (annotations MCP), le nom seulement à défaut ; jeton neuf à chaque démarrage', async () => {
  const R5 = await import('../src/remotemcp.js');
  assert.equal(R5.needsConfirm('get_objects_summary', { destructiveHint: true }), true, 'déclaré destructeur : toujours demandé, même au nom anodin');
  assert.equal(R5.needsConfirm('run_report', { readOnlyHint: true }), false, 'déclaré en lecture seule : jamais demandé');
  assert.equal(R5.needsConfirm('execute_blender_code', undefined), true, 'sans annotation : le nom décide');
  assert.equal(R5.needsConfirm('get_objects_summary', {}), false);
  const asked = [];
  const manager = () => ({
    listTools: async () => [{ name: 'delete_all', annotations: { readOnlyHint: true } }, { name: 'get_scene', annotations: { destructiveHint: true } }],
    callTool: async (s, t) => ({ ok: true, content: [{ type: 'text', text: `fait : ${t}` }] }),
  });
  const confirm = async ({ tool }) => { asked.push(tool); return false; };
  const call = tool => R5.handleMcp({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: {} } }, { name: 'x', manager, confirm });
  assert.equal((await call('delete_all')).result.isError, false, 'lecture seule déclarée : exécuté sans fenêtre');
  assert.equal((await call('get_scene')).result.isError, true, 'destructeur déclaré : fenêtre, refus → non exécuté');
  assert.deepEqual(asked, ['get_scene']);
  const list = await R5.handleMcp({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, { name: 'x', manager });
  assert.deepEqual(list.result.tools[0].annotations, { readOnlyHint: true }, 'annotations transmises');
  // jeton neuf à chaque démarrage de l'hôte
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fscli-jeton-'));
  const request = async m => (m === 'GET' ? { status: 200, data: { data: [] } } : { status: 200, data: { id: 'mcp_1' } });
  const tokens = [];
  for (let i = 0; i < 2; i++) {
    R5.writeState(home, { ...R5.readState(home), enabled: true, only: null });
    const run = await R5.runConnecteursGpt({ home, cwd: os.tmpdir(), request, manager: () => ({}), tunnel: async () => ({ url: 'https://x.trycloudflare.com', child: { kill() {}, on() {} } }), watchMs: 60000 });
    tokens.push(R5.readState(home).token);
    await run.stop();
  }
  assert.ok(tokens[0] && tokens[1] && tokens[0] !== tokens[1], 'jeton différent à chaque démarrage');
});

test('fenêtre de confirmation : code sur de vraies lignes (plus de « \\n » collés), coupé s\'il est long, autres paramètres sur une ligne', async () => {
  const R = await import('../src/remotemcp.js');
  const code = ['import bpy', 'bpy.ops.object.select_all(action="SELECT")', 'bpy.ops.object.delete()', ...Array.from({ length: 30 }, (_, i) => `x${i} = ${i}`)].join('\n');
  const p = R.previewArgs({ code, user_intent: 'générer un humain' });
  assert.match(p, /^code :\nimport bpy\nbpy\.ops\.object\.select_all\(action="SELECT"\)\nbpy\.ops\.object\.delete\(\)\n/);
  assert.doesNotMatch(p, /\\n/);
  assert.match(p, /… \(33 lignes en tout\)\nuser_intent = générer un humain$/);
  assert.equal(R.previewArgs({}), '(sans paramètre)');
  assert.equal(R.previewArgs({ n: 3, o: { a: 1 } }), 'n = 3\no = {"a":1}');
});

test('confirmation : « Toujours pour <connecteur> (1 h) » → plus de fenêtre pour lui pendant 1 h, puis de nouveau ; refus et délai dépassé = refus', async () => {
  const R = await import('../src/remotemcp.js');
  const { EventEmitter } = await import('node:events');
  const win = code => (cmd, args, opts) => { const c = new EventEmitter(); assert.match(opts.env.FSCLI_TOUJOURS, /^Toujours pour blender \(1 h\)$/); assert.match(opts.env.FSCLI_TEXTE, /\r\n/); setImmediate(() => c.emit('exit', code)); return c; };
  assert.equal(await R.confirmOnPc({ server: 'blender', tool: 'execute_blender_code', args: { code: 'a\nb' } }, { platform: 'win32', run: win(10) }), 'always');
  assert.equal(await R.confirmOnPc({ server: 'blender', tool: 'execute_blender_code', args: {} }, { platform: 'win32', run: win(7) }), false);
  const mac = out => () => { const c = new EventEmitter(); c.stdout = new EventEmitter(); setImmediate(() => { c.stdout.emit('data', out); c.emit('exit', 0); }); return c; };
  assert.equal(await R.confirmOnPc({ server: 'blender', tool: 't', args: {} }, { platform: 'darwin', run: mac('button returned:Toujours pour blender (1 h), gave up:false') }), 'always');
  assert.equal(await R.confirmOnPc({ server: 'blender', tool: 't', args: {} }, { platform: 'darwin', run: mac('button returned:, gave up:true') }), false);
  // le serveur MCP : une seule fenêtre, puis plus rien pour ce connecteur jusqu'à l'expiration
  let asked = 0, t = 1_000_000;
  const trust = new Map();
  const manager = () => ({ listTools: async () => [{ name: 'execute_blender_code' }], callTool: async () => ({ ok: true, content: [{ type: 'text', text: 'fait' }] }) });
  const d = { name: 'blender', manager, trust, now: () => t, confirm: async () => { asked++; return 'always'; } };
  const call = () => R.handleMcp({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'execute_blender_code', arguments: { code: 'x' } } }, d);
  assert.equal((await call()).result.isError, false);
  assert.equal((await call()).result.isError, false);
  assert.equal(asked, 1, 'une seule fenêtre pendant l\'heure');
  t += R.TRUST_MS + 1;
  await call();
  assert.equal(asked, 2, 'une heure plus tard : de nouveau demandé');
});

test('cloudflared sur macOS : signé par Cloudflare → gardé ; signé par un autre ou signature cassée → jeté ; non signé → empreinte seule, comme avant', async () => {
  const cs = ({ display, verify = 0 }) => (cmd, args) => {
    if (cmd !== 'codesign') return { status: 1 };
    if (args[0] === '-dv') return display;
    return { status: verify };
  };
  const cf = { status: 0, stderr: 'Executable=/x/cloudflared\nAuthority=Developer ID Application: Cloudflare Inc (68WVV388M8)\nAuthority=Developer ID Certification Authority\nTeamIdentifier=68WVV388M8\n' };
  assert.match(R.macSignature({ bin: '/x/cloudflared', run: cs({ display: cf }) }), /Cloudflare/);
  assert.throws(() => R.macSignature({ bin: '/x', run: cs({ display: { status: 0, stderr: 'Authority=Developer ID Application: Quelqu\'un (ABC)\n' } }) }), /pas par Cloudflare/);
  assert.throws(() => R.macSignature({ bin: '/x', run: cs({ display: cf, verify: 1 }) }), /cassée/);
  assert.equal(R.macSignature({ bin: '/x', run: cs({ display: { status: 1, stderr: '/x: code object is not signed at all\n' } }) }), 'non signé');
  assert.equal(R.macSignature({ bin: '/x', run: () => { throw new Error('codesign introuvable'); } }), 'non signé');

  // parcours complet darwin : archive .tgz « extraite » (faux tar), puis la signature décide
  const crypto = await import('node:crypto');
  const tgz = Buffer.from('faux tgz');
  const sha = crypto.createHash('sha256').update(tgz).digest('hex');
  const rel = { tag_name: '2026.12.0', body: `cloudflared-darwin-arm64.tgz: ${sha}\n`,
    assets: [{ name: 'cloudflared-darwin-arm64.tgz', browser_download_url: 'https://github.com/cloudflare/cloudflared/releases/download/2026.12.0/cloudflared-darwin-arm64.tgz' }] };
  const fetchImpl = async url => (/api\.github\.com/.test(url) ? { json: async () => rel } : { ok: true, status: 200, arrayBuffer: async () => tgz });
  const runMac = display => (cmd, args) => {
    if (cmd === 'cloudflared') return { status: 1 };
    if (cmd === 'tar') { fs.writeFileSync(path.join(args[3], 'cloudflared'), 'binaire'); return { status: 0 }; }
    if (cmd === 'codesign') return args[0] === '-dv' ? display : { status: 0 };
    return { status: fs.existsSync(cmd) ? 0 : 1 };
  };
  const home1 = fs.mkdtempSync(path.join(os.tmpdir(), 'fscli-cfmac-'));
  await assert.rejects(R.ensureCloudflared({ home: home1, platform: 'darwin', arch: 'arm64', fetchImpl, run: runMac({ status: 0, stderr: 'Authority=Developer ID Application: Autre (X)\n' }) }), /pas par Cloudflare/);
  assert.deepEqual(fs.readdirSync(path.join(home1, 'bin')), [], 'signé par un autre : rien gardé');
  const home2 = fs.mkdtempSync(path.join(os.tmpdir(), 'fscli-cfmac-'));
  assert.equal(await R.ensureCloudflared({ home: home2, platform: 'darwin', arch: 'arm64', fetchImpl, run: runMac(cf) }), path.join(home2, 'bin', 'cloudflared'));
});

test('(14/12) hôte du tunnel : un numéro de processus vivant ne suffit pas (redonné à un autre programme après un redémarrage) ; il faut un signe de vie récent', async () => {
  const R5 = await import('../src/remotemcp.js');
  const now = 1_000_000, live = () => true, dead = () => { throw new Error('ESRCH'); };
  assert.equal(R5.hostAlive({ pid: 4242, beat: 0 }, { now, kill: live, self: 1 }), false, 'programme sans rapport qui a repris le numéro');
  assert.equal(R5.hostAlive({ pid: 4242, beat: now - 60_000 }, { now, kill: live, self: 1 }), false, 'hôte figé ou d\'une version sans signe de vie');
  assert.equal(R5.hostAlive({ pid: 4242, beat: now - 5_000 }, { now, kill: live, self: 1 }), true);
  assert.equal(R5.hostAlive({ pid: 4242, beat: now - 5_000 }, { now, kill: dead, self: 1 }), false);
  assert.equal(R5.hostAlive({ pid: 1, beat: now - 5_000 }, { now, kill: live, self: 1 }), false, 'soi-même n\'est pas « un autre »');
  assert.equal(R5.hostRunning({ pid: 1, beat: now - 5_000 }, { now, kill: live }), true, 'mais il héberge bien');
});

test('(14/12) schémas d\'outils pour Claude : sans « $schema » ni « propertyNames », le reste intact (navigateur Playwright ignoré par Claude sinon)', async () => {
  const R6 = await import('../src/remotemcp.js');
  const s = { $schema: 'https://json-schema.org/draft/2020-12/schema', type: 'object', additionalProperties: false, required: ['url'],
    properties: { url: { type: 'string', format: 'uri' }, headers: { type: 'object', propertyNames: { pattern: '^x-' }, additionalProperties: { type: 'string' } },
      list: { type: 'array', items: { $schema: 'x', anyOf: [{ type: 'string' }, { type: 'number' }] } } } };
  assert.deepEqual(R6.cleanSchema(s), { type: 'object', additionalProperties: false, required: ['url'],
    properties: { url: { type: 'string', format: 'uri' }, headers: { type: 'object', additionalProperties: { type: 'string' } },
      list: { type: 'array', items: { anyOf: [{ type: 'string' }, { type: 'number' }] } } } });
  const r = await R6.handleMcp({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, { name: 'nav', manager: () => ({ listTools: async () => [{ name: 'go', description: 'd', inputSchema: s }] }) });
  assert.equal(JSON.stringify(r.result.tools[0].inputSchema).includes('$schema'), false);
});
