// Connecteurs du PC utilisables par TOUS les modèles France Student (GPT compris) : « fs-cli connecteurs-gpt ».
// France Student sait inscrire des serveurs MCP distants (POST /mcp/servers) : ce sont alors des outils officiels de la
// plateforme, appelés par le fournisseur du modèle (Anthropic, OpenAI) depuis Internet, et GPT s'en sert sans refuser.
// Ici : un serveur MCP « Streamable HTTP » local (une adresse par connecteur, /mcp/<nom>) qui relaie vers les connecteurs du
// PC, un tunnel Cloudflare qui lui donne une adresse https publique, et l'inscription de chaque connecteur sur France Student.
// Sécurité : jeton secret exigé à chaque requête (envoyé par France Student, jamais affiché), seulement les connecteurs
// actifs et approuvés, confirmation sur le PC avant tout outil qui exécute du code ou modifie quelque chose.
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import os from 'node:os';
import { loadMcpConfig } from './mcp.js';
import { isImportApproved } from './approvals.js';

export const PROTOCOL_VERSION = '2025-06-18';
export const LABEL_PREFIX = 'fscli-';
// outils qui agissent (exécuter du code, écrire, supprimer, envoyer…) : confirmés sur le PC à chaque appel
/**
 * Accord à demander sur le PC ? D'abord ce que le connecteur déclare (annotations MCP : destructiveHint → toujours, readOnlyHint →
 * jamais), sinon le nom de l'outil (RISKY_TOOL). Avant le 13/12 : le nom seul (« get_screenshot… » passait, un outil destructeur au
 * nom neutre aussi).
 */
export function needsConfirm(tool, annotations) {
  const a = annotations && typeof annotations === 'object' ? annotations : {};
  if (a.destructiveHint === true) return true;
  if (a.readOnlyHint === true) return false;
  return RISKY_TOOL.test(String(tool || ''));
}
export const RISKY_TOOL = /exec|eval|run|script|luau|python|shell|command|write|edit|delete|remove|create|update|insert|set_|move|rename|upload|send|post|publish|deploy|install|save|import|generate|click|type|key|navigate/i;

/** Connecteurs exposables : actifs, et approuvés s'ils viennent d'un autre assistant ; jamais ceux d'un projet (.mcp.json). */
export function exposableServers(cwd, { config = loadMcpConfig(cwd), approved = isImportApproved } = {}) {
  return Object.entries(config.mcpServers || {})
    .filter(([name, s]) => s && !s.disabled && s._scope !== 'projet' && (s._scope !== 'importé' || approved(name, s)))
    .map(([name]) => name).sort();
}

/** nom inscrit sur France Student : lettres, chiffres, « _ » et « - » seulement (règle du site) */
export const fsLabel = name => (LABEL_PREFIX + String(name).replace(/[^A-Za-z0-9_-]+/g, '-')).slice(0, 64);

const sameToken = (given, token) => {
  const a = Buffer.from(String(given || '')), b = Buffer.from(String(token || ''));
  return !!token && a.length === b.length && crypto.timingSafeEqual(a, b);
};

/**
 * Un message JSON-RPC MCP pour le connecteur `name` → réponse, ou null pour une notification. Partagé par le serveur distant
 * (connecteurs-gpt, avec confirmation sur le PC) et le relais stdio de l'app (fs-cli mcp-relais : l'app demande elle-même).
 * d : { name, manager() → McpManager, confirm?({ server, tool, args }) → Promise<bool>, log? }
 */
/**
 * Schéma d'outil tel que les modèles Claude de France Student l'acceptent : sans « $schema » ni « propertyNames » (mots-clés que
 * des serveurs comme Playwright mettent partout). Vu le 14/12 : avec eux, France Student ne proposait PAS le connecteur
 * navigateur à Claude (aucune erreur, « je n'ai pas de navigateur »), alors que GPT, Blender et DeepWiki marchaient.
 */
export function cleanSchema(v) {
  if (Array.isArray(v)) return v.map(cleanSchema);
  if (!v || typeof v !== 'object') return v;
  const out = {};
  for (const [k, x] of Object.entries(v)) if (k !== '$schema' && k !== 'propertyNames') out[k] = cleanSchema(x);
  return out;
}

export async function handleMcp(msg, d) {
  if (msg?.id === undefined || msg.id === null) return null;
  const ok = result => ({ jsonrpc: '2.0', id: msg.id, result });
  const err = (code, message) => ({ jsonrpc: '2.0', id: msg.id, error: { code, message } });
  const name = d.name;
  try {
    if (msg.method === 'initialize') {
      return ok({ protocolVersion: msg.params?.protocolVersion || PROTOCOL_VERSION, capabilities: { tools: {} }, serverInfo: { name: `fs-cli ${name}`, version: '1' } });
    }
    if (msg.method === 'ping') return ok({});
    if (msg.method === 'tools/list') {
      const tools = (await d.manager().listTools(name)).map(t => ({ name: t.name, description: t.description || '', inputSchema: cleanSchema(t.inputSchema || { type: 'object', properties: {} }), ...(t.annotations ? { annotations: t.annotations } : {}) }));
      return ok({ tools });
    }
    if (msg.method === 'tools/call') {
      const tool = String(msg.params?.name || ''), args = msg.params?.arguments || {};
      // une réponse de GPT est lue dans l'app : l'appel y part comme un vrai appel d'outil (carte, autorisation et exécution par
      // l'app, gateway/mcpbridge.js) ; ni fenêtre de FS-CLI ni exécution ici
      // d.bridge → Promise<résultat | null> (null : aucune app ne peut le montrer, repli ci-dessous)
      const relayed = d.bridge ? await Promise.resolve(d.bridge(name, tool, args)).catch(() => null) : null;
      if (relayed) {
        d.log?.({ event: 'connecteurs-gpt', server: name, tool, relayé: 'app' });
        return ok({ content: relayed.content, isError: !!relayed.isError });
      }
      const info = d.confirm ? (await d.manager().listTools(name).catch(() => [])).find(t => t.name === tool) : null;
      // « Toujours pour ce connecteur (1 h) » cliqué plus tôt : plus de fenêtre pour lui jusqu'à l'heure dite (d.trust : par tunnel,
      // oublié à son arrêt). Vu le 13/12 : un humain dans Blender = plusieurs execute_blender_code, une fenêtre à chaque étape.
      const now = (d.now || Date.now)();
      const trusted = (d.trust?.get(name) || 0) > now;
      if (d.confirm && !trusted && needsConfirm(tool, info?.annotations)) {
        const yes = await d.confirm({ server: name, tool, args }).catch(() => false);
        d.log?.({ event: 'connecteurs-gpt', server: name, tool, confirmé: yes });
        if (yes === 'always') d.trust?.set(name, now + TRUST_MS);
        if (!yes) return ok({ content: [{ type: 'text', text: `Refusé sur le PC : l'utilisateur n'a pas autorisé ${tool}.` }], isError: true });
      } else d.log?.({ event: 'connecteurs-gpt', server: name, tool, ...(trusted ? { confirmé: 'toujours (1 h)' } : {}) });
      const r = await d.manager().callTool(name, tool, args, { timeoutMs: 600000 });
      const content = r.content?.length ? r.content : [{ type: 'text', text: r.text || r.error || '' }];
      return ok({ content, isError: !r.ok || !!r.isError, ...(r.structuredContent !== undefined ? { structuredContent: r.structuredContent } : {}) });
    }
    return err(-32601, `méthode inconnue : ${msg.method}`);
  } catch (e) { return err(-32603, String(e?.message || e)); }
}

const LOGIN_NEEDED = /401|connexion à ton compte|unauthori[sz]ed|oauth/i;
/** durée de « Toujours pour ce connecteur » dans la fenêtre de confirmation */
export const TRUST_MS = 60 * 60_000;

/**
 * Plusieurs connecteurs derrière un seul serveur MCP (extension « Mes connecteurs MCP » de l'app) : outils préfixés « nom__outil »
 * quand il y en a plusieurs ; un connecteur qui demande une connexion → page de connexion dans le navigateur, une fois, puis nouvel
 * essai ; un connecteur injoignable n'empêche pas les autres. d : { entries:[{ name, url }], manager(), login?(url), log? }
 */
export async function handleMulti(msg, d) {
  if (msg?.id === undefined || msg.id === null) return null;
  const ok = result => ({ jsonrpc: '2.0', id: msg.id, result });
  const err = (code, message) => ({ jsonrpc: '2.0', id: msg.id, error: { code, message } });
  // préfixe « nom__outil » dès qu'il y a plusieurs connecteurs, ou toujours (d.prefix) : le nom du connecteur reste visible
  // (« avec deepwiki… ») derrière un serveur unique comme « mes-connecteurs » du plug-in de l'app
  const many = d.entries.length > 1 || d.prefix === true;
  d.tried ||= new Set();
  const withLogin = async (e, fn) => {
    try { return await fn(); }
    catch (x) {
      if (!d.login || d.tried.has(e.name) || !LOGIN_NEEDED.test(String(x?.message || x))) throw x;
      d.tried.add(e.name);
      d.log?.({ event: 'extension', connecteur: e.name, connexion: 'demandée' });
      await d.login(e.url);
      await d.manager().closeAll?.().catch?.(() => {});
      return fn();
    }
  };
  try {
    if (msg.method === 'initialize') return ok({ protocolVersion: msg.params?.protocolVersion || PROTOCOL_VERSION, capabilities: { tools: {} }, serverInfo: { name: 'fs-cli connecteurs', version: '1' } });
    if (msg.method === 'ping') return ok({});
    if (msg.method === 'tools/list') {
      const tools = [];
      for (const e of d.entries) {
        let list = [];
        try { list = await withLogin(e, () => d.manager().listTools(e.name)); }
        catch (x) { d.log?.({ event: 'extension', connecteur: e.name, erreur: String(x?.message || x).slice(0, 200) }); continue; }
        for (const t of list) tools.push({ name: many ? `${e.name}__${t.name}` : t.name, description: many ? `[${e.name}] ${t.description || ''}` : (t.description || ''),
          inputSchema: t.inputSchema || { type: 'object', properties: {} }, ...(t.annotations ? { annotations: t.annotations } : {}) });
      }
      return ok({ tools });
    }
    if (msg.method === 'tools/call') {
      const full = String(msg.params?.name || ''), args = msg.params?.arguments || {};
      const i = many ? full.indexOf('__') : -1;
      const e = many ? d.entries.find(x => x.name === full.slice(0, i)) : d.entries[0];
      const tool = many ? full.slice(i + 2) : full;
      if (!e || !tool) return err(-32602, `outil inconnu : ${full}`);
      const res = await withLogin(e, async () => { const x = await d.manager().callTool(e.name, tool, args, { timeoutMs: 600000 }); if (!x.ok && LOGIN_NEEDED.test(String(x.error || ''))) throw new Error(x.error); return x; });
      const content = res.content?.length ? res.content : [{ type: 'text', text: res.text || res.error || '' }];
      return ok({ content, isError: !res.ok || !!res.isError, ...(res.structuredContent !== undefined ? { structuredContent: res.structuredContent } : {}) });
    }
    return err(-32601, `méthode inconnue : ${msg.method}`);
  } catch (x) { return err(-32603, String(x?.message || x)); }
}

/**
 * Relais MCP en stdio (lignes JSON) vers le connecteur `name` de FS-CLI : l'app Claude le lance comme serveur « Dev local »,
 * ce qui rend utilisable dans l'app un connecteur distant (adresse https + connexion OAuth) qu'elle refuse d'ajouter elle-même
 * en mode France Student. → Promise résolue à la fin de l'entrée.
 */
export function runMcpRelay(name, { manager, input = process.stdin, output = process.stdout, log, handler = null } = {}) {
  return new Promise(resolve => {
    let buf = '', pending = 0, ended = false;
    const done = () => { if (ended && pending === 0) resolve(); };
    input.setEncoding?.('utf8');
    input.on('data', chunk => {
      buf += chunk;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!line) continue;
        let msg; try { msg = JSON.parse(line); } catch { output.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'JSON invalide' } }) + '\n'); continue; }
        pending++;
        (handler ? handler(msg) : handleMcp(msg, { name, manager, log })).then(r => { if (r) output.write(JSON.stringify(r) + '\n'); }).finally(() => { pending--; done(); });
      }
    });
    input.on('end', () => { ended = true; done(); });
  });
}

/**
 * Serveur MCP local (127.0.0.1) : POST /mcp/<connecteur>, JSON-RPC MCP (initialize, tools/list, tools/call, ping).
 * deps : { token, servers() → noms exposés, manager() → McpManager, confirm({ server, tool, args }) → Promise<bool>, log }
 * → Promise<{ server, port, close() }>
 */
export function startRemoteServer(d) {
  const trust = new Map();                         // connecteur → autorisé sans fenêtre jusqu'à (« Toujours… ») ; oublié avec ce serveur
  const server = http.createServer((req, res) => {
    const send = (code, obj, headers = {}) => {
      res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'X-FS-CLI': 'connecteurs', ...headers });   // reconnu par waitReachable
      res.end(obj === undefined ? '' : JSON.stringify(obj));
    };
    const m = /^\/mcp\/([^/?#]+)\/?(?:\?.*)?$/.exec(req.url || '');
    if (!m) return send(404, { error: 'introuvable' });
    if (req.headers.origin) return send(403, { error: 'refusé' });                       // jamais depuis une page web
    const auth = String(req.headers.authorization || '');
    if (!sameToken(auth.replace(/^Bearer\s+/i, ''), d.token)) return send(401, { error: 'jeton invalide' }, { 'WWW-Authenticate': 'Bearer' });
    if (req.method !== 'POST') return send(405, { error: 'POST seulement' }, { Allow: 'POST' });
    const name = decodeURIComponent(m[1]);
    if (!d.servers().includes(name)) return send(404, { error: `connecteur inconnu ou désactivé : ${name}` });
    let body = '', tooBig = false;
    req.on('data', c => { body += c; if (body.length > 5_000_000) { tooBig = true; req.destroy(); } });
    req.on('end', async () => {
      if (tooBig) return;
      let msg; try { msg = JSON.parse(body); } catch { return send(400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'JSON invalide' } }); }
      if (Array.isArray(msg)) return send(400, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'lots non pris en charge' } });
      const out = await handleMcp(msg, { name, manager: d.manager, confirm: d.confirm, log: d.log, trust, bridge: d.bridge });
      return out ? send(200, out) : send(202);                        // notification (initialized…) : rien à répondre
    });
  });
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(d.port || 0, '127.0.0.1', () => resolve({ server, port: server.address().port, close: () => new Promise(r => server.close(() => r())) }));
  });
}

// ── cloudflared, installé par FS-CLI s'il manque (téléchargement officiel vérifié) ────────────────────────────────────

const CF_ASSETS = {
  'win32-x64': 'cloudflared-windows-amd64.exe', 'win32-ia32': 'cloudflared-windows-386.exe', 'win32-arm64': 'cloudflared-windows-amd64.exe',
  'darwin-x64': 'cloudflared-darwin-amd64.tgz', 'darwin-arm64': 'cloudflared-darwin-arm64.tgz',
  'linux-x64': 'cloudflared-linux-amd64', 'linux-arm64': 'cloudflared-linux-arm64', 'linux-arm': 'cloudflared-linux-arm', 'linux-ia32': 'cloudflared-linux-386',
};
export const cloudflaredAsset = (platform = process.platform, arch = process.arch) => CF_ASSETS[`${platform}-${arch}`] || null;
/** empreinte SHA-256 d'un fichier dans les notes de version (« cloudflared-linux-amd64: <64 hex> ») */
export function checksumFrom(body, name) {
  const esc = String(name).replace(/[.*+?^${}()|[\]\\]/g, m => '\\' + m);
  const m = new RegExp('^\\s*' + esc + ':\\s*([0-9a-f]{64})\\s*$', 'im').exec(String(body || ''));
  return m ? m[1].toLowerCase() : null;
}
const runsOk = (run, bin) => { try { return run(bin, ['--version'], { encoding: 'utf8', timeout: 15000, windowsHide: true }).status === 0; } catch { return false; } };

/**
 * cloudflared prêt à l'emploi → chemin (ou « cloudflared » s'il est déjà installé). Sinon téléchargé une fois dans
 * ~/.fs-cli/bin depuis la version officielle de Cloudflare sur GitHub, avec deux vérifications avant tout lancement :
 * l'empreinte SHA-256 publiée dans cette version, et (Windows) la signature numérique « Cloudflare ». Un écart : fichier jeté.
 */
export async function ensureCloudflared({ home, platform = process.platform, arch = process.arch, fetchImpl = fetch, run = spawnSync, log = () => {}, fsImpl = fs } = {}) {
  if (runsOk(run, 'cloudflared')) return 'cloudflared';
  const binDir = path.join(home, 'bin');
  const bin = path.join(binDir, platform === 'win32' ? 'cloudflared.exe' : 'cloudflared');
  if (fsImpl.existsSync(bin) && runsOk(run, bin)) return bin;
  const asset = cloudflaredAsset(platform, arch);
  if (!asset) throw Object.assign(new Error(`pas de cloudflared officiel pour ce système (${platform}-${arch})`), { code: 'NO_TUNNEL' });
  log({ event: 'cloudflared', étape: 'téléchargement', fichier: asset });
  const headers = { 'User-Agent': 'fs-cli', Accept: 'application/vnd.github+json' };
  const rel = await (await fetchImpl('https://api.github.com/repos/cloudflare/cloudflared/releases/latest', { headers })).json();
  const url = (rel.assets || []).find(a => a.name === asset)?.browser_download_url;
  const want = checksumFrom(rel.body, asset);
  if (!url || !want || !/^https:\/\/github\.com\/cloudflare\/cloudflared\/releases\/download\//.test(url)) throw Object.assign(new Error('version officielle de cloudflared introuvable ou sans empreinte'), { code: 'NO_TUNNEL' });
  const res = await fetchImpl(url, { headers: { 'User-Agent': 'fs-cli' }, redirect: 'follow' });
  if (!res.ok) throw Object.assign(new Error(`téléchargement de cloudflared refusé (HTTP ${res.status})`), { code: 'NO_TUNNEL' });
  const data = Buffer.from(await res.arrayBuffer());
  const got = crypto.createHash('sha256').update(data).digest('hex');
  if (got !== want) throw Object.assign(new Error('cloudflared téléchargé ne correspond pas à l\'empreinte officielle : jeté, rien n\'a été lancé'), { code: 'NO_TUNNEL' });
  fsImpl.mkdirSync(binDir, { recursive: true, mode: 0o700 });
  const tmp = bin + '.part';
  fsImpl.writeFileSync(tmp, data, { mode: 0o700 });
  try {
    if (platform === 'win32') {
      const sig = run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `$s = Get-AuthenticodeSignature -LiteralPath '${tmp.replace(/'/g, "''")}'; '' + $s.Status + '|' + $s.SignerCertificate.Subject`], { encoding: 'utf8', timeout: 30000, windowsHide: true });
      const [status, subject = ''] = String(sig.stdout || '').trim().split('|');
      if (status !== 'Valid' || !/Cloudflare/i.test(subject)) throw new Error(`signature de cloudflared invalide (${status || 'illisible'}) : jeté, rien n'a été lancé`);
      fsImpl.renameSync(tmp, bin);
    } else if (asset.endsWith('.tgz')) {
      const x = run('tar', ['-xzf', tmp, '-C', binDir, 'cloudflared'], { encoding: 'utf8', timeout: 60000 });
      fsImpl.rmSync(tmp, { force: true });
      if (x.status !== 0) throw new Error('archive de cloudflared illisible');
      fsImpl.chmodSync(bin, 0o755);
      if (platform === 'darwin') macSignature({ bin, run, log });
    } else { fsImpl.renameSync(tmp, bin); fsImpl.chmodSync(bin, 0o755); }
  } catch (e) { try { fsImpl.rmSync(tmp, { force: true }); fsImpl.rmSync(bin, { force: true }); } catch {} throw Object.assign(e, { code: 'NO_TUNNEL' }); }
  if (!runsOk(run, bin)) throw Object.assign(new Error('cloudflared téléchargé ne démarre pas'), { code: 'NO_TUNNEL' });
  log({ event: 'cloudflared', étape: 'installé', version: rel.tag_name });
  return bin;
}

/**
 * macOS : signature du binaire extrait (codesign). Signé par un autre que Cloudflare, ou signature cassée → erreur (le fichier
 * est jeté par l'appelant, rien n'est lancé). Pas signé du tout (ou codesign absent) → accepté : l'empreinte SHA-256 officielle
 * est déjà vérifiée, comme avant (aucun utilisateur Mac privé du tunnel si Cloudflare publie un jour un binaire non signé).
 */
export function macSignature({ bin, run = spawnSync, log = () => {} }) {
  let d = null;
  try { d = run('codesign', ['-dv', '--verbose=2', bin], { encoding: 'utf8', timeout: 30000 }); } catch {}
  const info = `${d?.stderr || ''}\n${d?.stdout || ''}`;
  const authority = (/^Authority=(.+)$/m.exec(info)?.[1] || '').trim();
  if (d?.status !== 0 || !authority) { log({ event: 'cloudflared', signature_mac: 'non signé (empreinte officielle vérifiée)' }); return 'non signé'; }
  if (!/Cloudflare/i.test(authority)) throw new Error(`cloudflared signé par « ${authority} », pas par Cloudflare : jeté, rien n'a été lancé`);
  let v = null;
  try { v = run('codesign', ['--verify', '--strict', bin], { encoding: 'utf8', timeout: 30000 }); } catch {}
  if (v?.status !== 0) throw new Error('signature Cloudflare de cloudflared cassée (fichier modifié) : jeté, rien n\'a été lancé');
  log({ event: 'cloudflared', signature_mac: authority });
  return authority;
}

/**
 * Tunnel Cloudflare rapide (sans compte) vers le serveur local → Promise<{ url, child }>.
 * L'adresse (https://….trycloudflare.com) change à chaque lancement : l'inscription sur France Student est mise à jour.
 */
export function startTunnel({ port, bin = 'cloudflared', run = spawn, timeoutMs = 45000 } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try { child = run(bin, ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }); }
    catch (e) { return reject(e); }
    let seen = '', done = false;
    const finish = (e, url) => { if (done) return; done = true; clearTimeout(t); if (e) { try { child.kill(); } catch {} reject(e); } else resolve({ url, child }); };
    const t = setTimeout(() => finish(new Error('le tunnel n\'a pas donné d\'adresse à temps')), timeoutMs);
    const read = b => { seen += b; const m = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i.exec(seen); if (m) finish(null, m[0]); };
    child.stdout?.on('data', read);
    child.stderr?.on('data', read);
    child.on('error', e => finish(e.code === 'ENOENT' ? Object.assign(new Error('cloudflared introuvable'), { code: 'NO_TUNNEL' }) : e));
    child.on('exit', code => finish(new Error(`le tunnel s'est arrêté (code ${code})`)));
  });
}

/**
 * Inscriptions sur France Student, une par connecteur exposé : créée, ou mise à jour (adresse du tunnel, jeton), et désactivée
 * pour un connecteur qui n'est plus exposé. Ne touche JAMAIS un serveur que FS-CLI n'a pas créé (préfixe + ids mémorisés).
 * deps : { request(method, path, body) → { status, data }, baseUrl, token, servers:string[], state:{ ids:{nom:id} } }
 * → { state, added, updated, disabled, failed }
 */
export async function syncFsServers({ request, baseUrl, token, servers, state = { ids: {} }, retries = [5000, 10000, 20000], sleep = ms => new Promise(r => setTimeout(r, ms)) }) {
  const ids = { ...(state.ids || {}) };
  const out = { added: [], updated: [], disabled: [], failed: [] };
  const listed = await request('GET', '/mcp/servers').catch(() => null);
  const list = Array.isArray(listed?.data) ? listed.data : Array.isArray(listed?.data?.data) ? listed.data.data : [];
  const byLabel = new Map(list.filter(s => String(s?.server_label || '').startsWith(LABEL_PREFIX)).map(s => [s.server_label, s]));
  for (const name of servers) {
    const label = fsLabel(name);
    const url = `${baseUrl.replace(/\/+$/, '')}/mcp/${encodeURIComponent(name)}`;
    const id = ids[name] || byLabel.get(label)?.id;
    const body = { server_url: url, auth_type: 'manual', authorization: token, headers: {}, enabled: true };
    const once = () => (id
      ? request('POST', `/mcp/servers/${encodeURIComponent(id)}`, body).catch(e => ({ status: 0, error: e }))
      : request('POST', '/mcp/servers', { server_label: label, server_description: `${name} (connecteur du PC, via FS-CLI)`, ...body }).catch(e => ({ status: 0, error: e })));
    let r = await once();
    // France Student teste l'adresse : tunnel encore en train de s'ouvrir → nouveaux essais (5 s, 10 s, 20 s)
    for (const ms of retries) {
      if (!(r.status === 422 && UNREACHABLE.test(String(r.data?.message || r.data?.error || '')))) break;
      await sleep(ms);
      r = await once();
    }
    if (r.status >= 200 && r.status < 300) {
      ids[name] = id || r.data?.id || r.data?.data?.id;
      (id ? out.updated : out.added).push(name);
    } else out.failed.push({ name, status: r.status, message: String(r.data?.message || r.data?.error || r.error?.message || '').slice(0, 200) });
  }
  for (const [name, id] of Object.entries(ids)) {
    if (servers.includes(name)) continue;
    const r = await request('POST', `/mcp/servers/${encodeURIComponent(id)}`, { enabled: false }).catch(() => ({ status: 0 }));
    if (r.status >= 200 && r.status < 300) out.disabled.push(name);
  }
  return { state: { ids }, ...out };
}

/**
 * Adresse trycloudflare toute neuve : elle met quelques secondes à répondre (DNS, connexion du tunnel). France Student teste
 * l'adresse à l'inscription et répondait 422 « MCP server is unreachable » quand FS-CLI l'inscrivait aussitôt (vu le 13/12).
 * → true dès qu'une réponse HTTP arrive (401 sans jeton : normal), false après le délai.
 */
export async function waitReachable(url, { fetchImpl = fetch, tries = 30, delayMs = 2000, sleep = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetchImpl(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(8000) });
      // un tunnel pas encore prêt répond aussi en HTTP (page d'erreur 502/530 de Cloudflare) : vu le 13/12, inscription refusée
      if (r && String(r.headers?.get?.('x-fs-cli') || '') === 'connecteurs') return true;
    } catch {}
    if (i < tries - 1) await sleep(delayMs);
  }
  return false;
}
const UNREACHABLE = /unreachable|TLS certificate/i;

/**
 * Tunnel laissé par un hôte arrêté de force (passerelle relancée, mise à jour) : sous Windows, cloudflared survit à son parent.
 * Arrêté seulement si le processus est bien cloudflared (un numéro peut avoir été réutilisé). → true s'il a été arrêté.
 */
export function stopStaleTunnel(pid, { platform = process.platform, run = spawnSync, kill = (p, s) => process.kill(p, s) } = {}) {
  if (!pid) return false;
  try { kill(Number(pid), 0); } catch { return false; }                 // plus là
  const name = platform === 'win32'
    ? String(run('tasklist', ['/FI', `PID eq ${Number(pid)}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true, timeout: 10000 }).stdout || '')
    : String(run('ps', ['-p', String(Number(pid)), '-o', 'comm='], { encoding: 'utf8', timeout: 10000 }).stdout || '');
  if (!/cloudflared/i.test(name)) return false;
  try { kill(Number(pid)); return true; } catch { return false; }
}

/** Coupe toutes les inscriptions de FS-CLI (fs-cli connecteurs-gpt off) : désactivées, pas supprimées. */
export async function disableFsServers({ request, state }) {
  const done = [];
  for (const [name, id] of Object.entries(state?.ids || {})) {
    const r = await request('POST', `/mcp/servers/${encodeURIComponent(id)}`, { enabled: false }).catch(() => ({ status: 0 }));
    if (r.status >= 200 && r.status < 300) done.push(name);
  }
  return done;
}

// ── état sur disque (jeton secret et ids France Student) ─────────────────────────────────────────────────────────────

export const stateFile = home => path.join(home, 'connecteurs-gpt.json');
export function readState(home) {
  // pid : l'hôte en marche (terminal ou passerelle de l'app). Il manquait (13/12) : « déjà en marche ? » ne voyait jamais rien et deux
  // hôtes inscrivaient chacun leur adresse pour le même connecteur
  // userOff : « fs-cli connecteurs-gpt off » tapé par l'utilisateur ; rien ne les rallume alors tout seul (gptconnect.js)
  try { const j = JSON.parse(fs.readFileSync(stateFile(home), 'utf8')); return { enabled: !!j.enabled, token: String(j.token || ''), ids: j.ids || {}, url: j.url || null, noConfirm: j.noConfirm === true, only: Array.isArray(j.only) ? j.only : null, pid: Number(j.pid) || null, tunnelPid: Number(j.tunnelPid) || null, failed: Array.isArray(j.failed) ? j.failed : [], userOff: j.userOff === true, beat: Number(j.beat) || 0, why: Array.isArray(j.why) ? j.why : [] }; }
  catch { return { enabled: false, token: '', ids: {}, url: null, noConfirm: false, only: null, pid: null, tunnelPid: null, failed: [], userOff: false, beat: 0, why: [] }; }
}
/**
 * L'hôte noté dans l'état (pid) tient-il vraiment le tunnel ? Un numéro de processus ne suffit pas : terminal fermé ou PC
 * redémarré, Windows redonne le numéro à un autre programme et FS-CLI croyait « déjà en marche » pour toujours (vu le 14/12 chez un
 * membre : « connecteur pas encore joignable par France Student » à chaque demande, aucun tunnel ; la passerelle de l'app ne
 * rouvrait pas non plus le tunnel à son démarrage). L'hôte écrit donc un signe de vie (beat) toutes les 10 s : sans signe récent,
 * personne n'héberge. Un hôte d'une version d'avant (sans signe de vie) est remplacé : il s'arrête de lui-même en voyant le nouveau.
 */
export const HOST_BEAT_MS = 10_000, HOST_FRESH_MS = 45_000;
export function hostRunning(st, { now = Date.now(), kill = (p, sig) => process.kill(p, sig) } = {}) {
  const pid = Number(st?.pid) || 0;
  if (!pid || now - (Number(st?.beat) || 0) >= HOST_FRESH_MS) return false;
  try { kill(pid, 0); return true; } catch { return false; }
}
/** un AUTRE processus héberge (pas celui-ci) */
export const hostAlive = (st, o = {}) => Number(st?.pid) !== (o.self ?? process.pid) && hostRunning(st, o);

export function writeState(home, st) {
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  fs.writeFileSync(stateFile(home), JSON.stringify(st, null, 2), { mode: 0o600 });
}
export const newToken = () => crypto.randomBytes(32).toString('base64url');

/**
 * Confirmation sur le PC avant un outil qui agit : fenêtre Windows Oui/Non au premier plan (fermée seule = refus).
 * Mac : boîte de dialogue « Refuser / Autoriser ». Linux (pas de fenêtre fiable) : refus, l'outil n'est pas lancé.
 */
/**
 * Paramètres d'un outil lisibles dans la fenêtre de confirmation : le code (texte sur plusieurs lignes) sur de vraies lignes,
 * pas en « \n » collés (vu le 13/12 avec execute_blender_code : illisible) ; long → coupé avec le nombre de lignes.
 */
export function previewArgs(args, { maxLines = 18, width = 90, max = 1100 } = {}) {
  const parts = [];
  for (const [k, v] of Object.entries(args && typeof args === 'object' ? args : {})) {
    if (typeof v === 'string' && v.includes('\n')) {
      const lines = v.replace(/\r\n/g, '\n').split('\n');
      const shown = lines.slice(0, maxLines).map(l => (l.length > width ? l.slice(0, width - 1) + '…' : l));
      parts.push(`${k} :\n${shown.join('\n')}${lines.length > maxLines ? `\n… (${lines.length} lignes en tout)` : ''}`);
    } else parts.push(`${k} = ${(typeof v === 'string' ? v : JSON.stringify(v)).slice(0, 200)}`);
  }
  const text = parts.join('\n') || '(sans paramètre)';
  return text.length > max ? text.slice(0, max - 1) + '…' : text;
}

/**
 * Fenêtre Windows de confirmation : le code dans une zone qui défile (police à chasse fixe), trois boutons. Refuser est le choix
 * par défaut (Entrée, Échap, fenêtre fermée, délai dépassé). Codes de sortie : 6 autoriser, 10 toujours pour ce connecteur, 7 refus.
 */
/** lancement d'une fenêtre Windows (WinForms) cachée de sa console : sorties en tuyaux, sinon la fenêtre reste invisible */
export const WIN_STDIO = ['ignore', 'pipe', 'pipe'];

export const WIN_CONFIRM_SCRIPT = [
  'Add-Type -AssemblyName System.Windows.Forms; Add-Type -AssemblyName System.Drawing',
  // Windows applique l'état « caché » du lancement (console cachée) au PREMIER affichage de fenêtre du processus : un leurre
  // transparent hors de l'écran l'absorbe, sinon la vraie fenêtre restait invisible et l'appel était refusé au bout du délai (13/12)
  '$l = New-Object Windows.Forms.Form; $l.Opacity = 0; $l.StartPosition = \'Manual\'; $l.Location = New-Object Drawing.Point(-4000, -4000); $l.Size = New-Object Drawing.Size(1, 1); $l.Show(); $l.Close(); $l.Dispose()',
  '$f = New-Object Windows.Forms.Form; $f.Text = $env:FSCLI_TITRE; $f.TopMost = $true; $f.StartPosition = \'CenterScreen\'',
  '$f.ClientSize = New-Object Drawing.Size(640, 420); $f.FormBorderStyle = \'FixedDialog\'; $f.MaximizeBox = $false; $f.MinimizeBox = $false',
  '$t = New-Object Windows.Forms.TextBox; $t.Multiline = $true; $t.ReadOnly = $true; $t.ScrollBars = \'Both\'; $t.WordWrap = $false',
  '$t.Font = New-Object Drawing.Font(\'Consolas\', 9); $t.Text = $env:FSCLI_TEXTE; $t.SetBounds(12, 12, 616, 350)',
  '$a = New-Object Windows.Forms.Button; $a.Text = \'Autoriser\'; $a.SetBounds(12, 374, 150, 34); $a.DialogResult = \'Yes\'',
  '$b = New-Object Windows.Forms.Button; $b.Text = $env:FSCLI_TOUJOURS; $b.SetBounds(170, 374, 300, 34); $b.DialogResult = \'Retry\'',
  '$c = New-Object Windows.Forms.Button; $c.Text = \'Refuser\'; $c.SetBounds(478, 374, 150, 34); $c.DialogResult = \'No\'',
  '$f.Controls.AddRange(@($t, $a, $b, $c)); $f.AcceptButton = $c; $f.CancelButton = $c; $f.Add_Shown({ $f.Activate(); $c.Focus() })',
  '$k = New-Object Windows.Forms.Timer; $k.Interval = [int]$env:FSCLI_DELAI * 1000; $k.Add_Tick({ $f.DialogResult = \'No\'; $f.Close() }); $k.Start()',
  '$r = $f.ShowDialog(); if ($r -eq \'Yes\') { exit 6 } elseif ($r -eq \'Retry\') { exit 10 } else { exit 7 }',
].join('\n');

/** → true (cette fois), 'always' (ce connecteur, 1 h), false (refus, fenêtre fermée, délai dépassé) */
export function confirmOnPc({ server, tool, args }, { platform = process.platform, run = spawn, timeoutSec = 120 } = {}) {
  const preview = previewArgs(args);
  const texte = `Un modèle France Student veut utiliser le connecteur « ${server} » de ton PC :\n\n${tool}\n${preview}\n\nAutoriser cette action ?`;
  const toujours = `Toujours pour ${String(server).slice(0, 24)} (1 h)`;
  const delay = Number(timeoutSec) || 120;
  if (platform === 'darwin') {
    const env = { ...process.env, FSCLI_TEXTE: texte, FSCLI_TITRE: 'FS-CLI : action d\'un connecteur', FSCLI_TOUJOURS: toujours };
    return new Promise(resolve => {
      const child = run('osascript', ['-e', `display dialog (system attribute "FSCLI_TEXTE") with title (system attribute "FSCLI_TITRE") buttons {"Refuser", (system attribute "FSCLI_TOUJOURS"), "Autoriser"} default button "Refuser" giving up after ${delay}`],
        { stdio: ['ignore', 'pipe', 'ignore'], env });
      let out = '';
      child.stdout?.on('data', b => { out += b; });
      child.on('error', () => resolve(false));
      child.on('exit', () => resolve(/gave up:true/.test(out) ? false : /button returned:Autoriser/.test(out) ? true : /button returned:Toujours/.test(out) ? 'always' : false));
    });
  }
  if (platform !== 'win32') return Promise.resolve(false);
  // retours à la ligne Windows dans la zone de texte (sinon tout le code sur une ligne)
  const env = { ...process.env, FSCLI_TEXTE: texte.replace(/\r?\n/g, '\r\n'), FSCLI_TITRE: 'FS-CLI : action d\'un connecteur', FSCLI_TOUJOURS: toujours, FSCLI_DELAI: String(delay) };
  return new Promise(resolve => {
    // sorties en tuyaux, pas « ignore » : avec windowsHide, une fenêtre WinForms lancée sans tuyaux ne s'affiche JAMAIS (vu le 13/12 :
    // aucune fenêtre, l'appel refusé au bout du délai) ; les tuyaux sont vidés pour ne rien bloquer
    const child = run('powershell.exe', ['-NoProfile', '-STA', '-Command', WIN_CONFIRM_SCRIPT], { windowsHide: true, stdio: WIN_STDIO, env });
    child.stdout?.resume?.(); child.stderr?.resume?.();
    child.on('error', () => resolve(false));
    child.on('exit', code => resolve(code === 6 ? true : code === 10 ? 'always' : false));   // fermée ou délai dépassé = refus
  });
}

/**
 * Tout en marche et tenu à jour : serveur local, tunnel (relancé s'il tombe, nouvelle adresse réinscrite), inscriptions sur
 * France Student (un connecteur activé plus tard est inscrit à la vérification suivante, toutes les minutes).
 * deps : { home, cwd, request, manager, log, confirm?, tunnel?, everyMs? } → Promise<{ url, servers, sync, stop() }>
 */
export async function runConnecteursGpt(d) {
  const ctl = { beat: null };
  try { return await runHost(d, ctl); }
  catch (e) {
    clearInterval(ctl.beat);
    try { const c = readState(d.home); if (c.pid === process.pid) writeState(d.home, { ...c, pid: null, beat: 0 }); } catch {}
    throw e;
  }
}
async function runHost(d, ctl) {
  // fonction en test chez France Student (drapeau 2026_07_mcp) : sans elle, rien ne servirait d'ouvrir un tunnel (vu le 12/12 :
  // GET /mcp/servers → 403 sur un compte qui y avait accès le 03/12)
  const probe = await d.request('GET', '/mcp/servers').catch(() => ({ status: 0 }));
  if (probe.status === 403) throw Object.assign(new Error('les serveurs MCP ne sont pas activés sur ton compte France Student'), { code: 'NO_MCP_FLAG' });
  if (probe.status === 401) throw Object.assign(new Error('session France Student expirée : fs-cli --login'), { code: 'NO_SESSION' });
  const st = readState(d.home);
  const otherHost = hostAlive(st);
  if (!otherHost && st.tunnelPid && !d.tunnel) { if (stopStaleTunnel(st.tunnelPid)) (d.log || (() => {}))({ event: 'connecteurs-gpt', ancien_tunnel_arrêté: st.tunnelPid }); }
  // jeton NEUF à chaque démarrage (France Student reçoit le nouveau à l'inscription) : un jeton qui aurait fuité ne sert plus
  const token = d.keepToken && st.token ? st.token : newToken();
  // place d'hôte prise tout de suite (les autres FS-CLI attendent celui-ci pendant l'ouverture du tunnel), puis signe de vie
  const claim = () => { try { const c = readState(d.home); if (!hostAlive(c)) writeState(d.home, { ...c, pid: process.pid, beat: Date.now() }); } catch {} };
  writeState(d.home, { ...readState(d.home), token });
  if (!otherHost) claim();
  ctl.beat = setInterval(claim, d.beatMs || HOST_BEAT_MS);
  ctl.beat.unref?.();
  // « fs-cli connecteurs-gpt on blender robloxstudio » : ceux-là seulement (sinon tous les connecteurs actifs et approuvés).
  // Liste relue à chaque fois : un connecteur demandé à GPT en cours de route s'y ajoute (gptconnect.js)
  const pick = () => { const only = readState(d.home).only; return exposableServers(d.cwd).filter(n => !only?.length || only.some(o => o.toLowerCase() === n.toLowerCase())); };
  let servers = pick();
  const log = d.log || (() => {});
  const confirm = st.noConfirm ? async () => true : (d.confirm || confirmOnPc);
  const srv = await startRemoteServer({ token, servers: () => servers, manager: d.manager, confirm, log, bridge: d.bridge });
  let url = null, child = null, stopped = false, ids = st.ids || {}, lastFailed = 0;
  const sync = async () => {
    const r = await syncFsServers({ request: d.request, baseUrl: url, token, servers, state: { ids } });
    ids = r.state.ids;
    writeState(d.home, { ...readState(d.home), enabled: true, token, ids, url, failed: r.failed.map(f => f.name), why: r.failed.map(f => ({ name: f.name, status: f.status, message: f.message })) });
    lastFailed = r.failed.length;
    log({ event: 'connecteurs-gpt', url, ajoutés: r.added, mis_à_jour: r.updated, coupés: r.disabled, échecs: r.failed });
    return r;
  };
  const bin = d.tunnel ? null : await (d.ensureTunnel || (o => ensureCloudflared(o)))({ home: d.home, log });
  const openTunnel = async () => {
    const t = await (d.tunnel || startTunnel)({ port: srv.port, ...(bin ? { bin } : {}) });
    url = t.url; child = t.child;
    if (child?.pid) writeState(d.home, { ...readState(d.home), tunnelPid: child.pid });
    child?.on?.('exit', () => {
      if (stopped) return;
      setTimeout(async () => {
        if (stopped || !readState(d.home).enabled) return;                 // coupés entre-temps (off) : ni tunnel ni inscription
        try {
          await openTunnel();
          if (servers.length) await waitReachable(`${url}/mcp/${encodeURIComponent(servers[0])}`);
          if (!stopped && readState(d.home).enabled) await sync();
        } catch (e) { log({ event: 'connecteurs-gpt', erreur: e.message }); }
      }, 5000).unref?.();
    });
  };
  await openTunnel();
  // l'adresse publique doit répondre avant l'inscription (France Student la teste aussitôt)
  if (servers.length && !d.tunnel) await (d.waitReachable || waitReachable)(`${url}/mcp/${encodeURIComponent(servers[0])}`);
  const first = await sync();
  // « fs-cli connecteurs-gpt off » (ou un autre hôte : la passerelle de l'app, le terminal) : celui-ci s'arrête de lui-même.
  // Vu le 13/12 : « off » désactivait l'inscription, puis le tunnel de la passerelle la réinscrivait ; deux hôtes en même temps
  // inscrivaient chacun leur adresse pour le même connecteur.
  const watch = setInterval(() => {
    if (stopped) return;
    const cur = readState(d.home);
    if (!cur.enabled || hostAlive(cur)) {
      log({ event: 'connecteurs-gpt', arrêt: !cur.enabled ? 'coupés (off)' : `hébergés par le processus ${cur.pid}` });
      stopAll().catch(() => {});
      return;
    }
    // connecteur demandé à GPT par un autre processus (terminal, Claude Code) : inscrit en 10 s au plus, pas 60 (il attend)
    const now = pick();
    if (now.join('\n') !== servers.join('\n')) { servers = now; sync().catch(() => {}); }
  }, d.watchMs || 10000);
  watch.unref?.();
  const timer = setInterval(() => {
    const now = pick();
    // liste changée, ou inscription refusée au dernier essai (adresse pas encore joignable) : on réinscrit
    if (now.join('\n') !== servers.join('\n') || lastFailed) { servers = now; sync().catch(() => {}); }
  }, d.everyMs || 60000);
  timer.unref?.();
  async function stopAll() { stopped = true; clearInterval(timer); clearInterval(watch); clearInterval(ctl.beat); try { child?.kill?.(); } catch {} await srv.close(); }
  return {
    url, servers, sync: first,
    stop: stopAll,
    /** liste relue et inscriptions faites tout de suite (connecteur ajouté à la demande, sans attendre la minute) */
    refresh: async () => { if (stopped) throw new Error('tunnel arrêté'); servers = pick(); return sync(); },
    get stopped() { return stopped; },
  };
}
