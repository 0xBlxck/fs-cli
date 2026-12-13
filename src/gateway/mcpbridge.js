// Pont des connecteurs de GPT vers l'app Claude. Avec GPT, ce sont les serveurs d'OpenAI (par France Student) qui appellent un
// connecteur du PC, par le tunnel de FS-CLI (remotemcp.js) : l'app n'en voyait qu'une ligne dans la réflexion, et FS-CLI
// demandait l'accord dans une fenêtre à lui. Ici, chaque appel est relayé dans l'app comme un VRAI appel d'outil
// (mcp__blender__execute_blender_code…) : carte de l'outil, autorisation de l'app, exécution par l'app avec sa propre connexion
// au connecteur, résultat affiché, exactement comme avec un modèle Claude. Le résultat repart vers GPT, qui continue.
//
// Déroulé : la passerelle lit la réponse de France Student et ouvre une « place » (sink) pour la conversation ; l'appel arrive
// par le tunnel → call() → la place émet l'appel d'outil dans l'app et se détache du flux SANS annuler la génération (France
// Student attend le résultat) ; l'app renvoie le résultat → answer() le rend au tunnel → la passerelle se rattache au flux.

import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';

const sinks = [];                 // places ouvertes : { tools(), onCall(server, tool, args) → Promise<résultat> | null }
const waiting = new Map();        // identifiant de l'appel dans l'app → { resolve, server, tool, at }
// Plusieurs passerelles (app Claude, fs-cli claude…) mais UN seul hôte du tunnel : chaque passerelle qui lit une réponse de
// GPT s'inscrit dans un annuaire local (<dossier>/<pid>.json : port et jeton, fichier 0600) ; l'hôte y transmet l'appel.
let self = null;                  // { dir, port, token } de CETTE passerelle

const selfFile = () => (self ? path.join(self.dir, `${process.pid}.json`) : null);
function announce(on) {
  const f = selfFile();
  if (!f) return;
  try {
    if (on) { fs.mkdirSync(self.dir, { recursive: true, mode: 0o700 }); fs.writeFileSync(f, JSON.stringify({ pid: process.pid, port: self.port, token: self.token, at: Date.now() }), { mode: 0o600 }); }
    else fs.rmSync(f, { force: true });
  } catch {}
}

/** cette passerelle (port, jeton) pour l'annuaire ; null à sa fermeture */
export function setSelf(s) {
  if (!s && sinks.length) announce(false);
  self = s ? { dir: s.dir, port: s.port, token: s.token } : null;
  if (self && sinks.length) announce(true);
}

const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');

/**
 * Outil de l'app qui correspond à un appel du tunnel (serveur « blender », outil « execute_blender_code ») → nom complet
 * « mcp__<serveur de l'app>__<outil> », ou null. Le serveur de l'app peut s'appeler autrement (« Blender MCP ») : un nom d'outil
 * unique parmi ses connecteurs suffit alors.
 */
export function appToolFor(tools, server, tool) {
  const names = (Array.isArray(tools) ? tools : []).map(t => (typeof t === 'string' ? t : t?.name)).filter(n => /^mcp__.+?__.+/.test(String(n)));
  const parts = n => { const m = /^mcp__(.+?)__(.+)$/.exec(n); return m ? { s: m[1], t: m[2] } : null; };
  const same = names.filter(n => { const p = parts(n); return p && p.t === tool && norm(p.s) === norm(server); });
  if (same.length) return same[0];
  const byTool = names.filter(n => parts(n)?.t === tool);
  return byTool.length === 1 ? byTool[0] : null;
}

/** Place ouverte pendant la lecture d'une réponse de GPT : → fermeture() */
export function open(sink) {
  sinks.push(sink);
  if (sinks.length === 1) announce(true);
  return () => { const i = sinks.indexOf(sink); if (i >= 0) sinks.splice(i, 1); if (!sinks.length) announce(false); };
}

/** des places sont-elles ouvertes (une réponse de GPT est-elle lue en ce moment) ? */
export const active = () => sinks.length > 0;

/**
 * Appel reçu par le tunnel → Promise<résultat MCP> si une réponse de GPT en cours peut le montrer dans l'app (la plus récente
 * dont l'app a cet outil), sinon null (FS-CLI l'exécute alors lui-même, comme avant).
 */
export function call(server, tool, args) {
  for (const s of [...sinks].reverse()) {
    const p = s.onCall(server, tool, args);
    if (p) return p;
  }
  return null;
}

const alive = pid => { try { return !!pid && process.kill(Number(pid), 0); } catch (e) { return e.code === 'EPERM'; } };

/** POST local vers une autre passerelle de l'annuaire → { result | null, status } (null : elle ne lit pas de réponse de GPT avec cet outil) */
function forward(entry, body, { timeoutMs = 15 * 60_000 } = {}) {
  return new Promise(resolve => {
    const data = JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port: entry.port, path: '/fs-cli/pont', method: 'POST', timeout: timeoutMs,
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data), authorization: `Bearer ${entry.token}` } }, res => {
      let s = ''; res.setEncoding('utf8');
      res.on('data', d => { s += d; });
      res.on('end', () => { if (res.statusCode !== 200) return resolve({ result: null, status: res.statusCode }); try { const j = JSON.parse(s); resolve({ result: Array.isArray(j?.content) ? j : null, status: 200 }); } catch { resolve({ result: null, status: 'json' }); } });
      res.on('error', e => resolve({ result: null, status: e.code || 'erreur' }));
    });
    req.on('timeout', () => req.destroy(Object.assign(new Error('délai'), { code: 'délai' })));
    req.on('error', e => resolve({ result: null, status: e.code || 'erreur' }));
    req.end(data);
  });
}

/**
 * Appel reçu par le tunnel (côté hôte) → résultat si une passerelle l'a montré dans son app : celle-ci d'abord, sinon les autres
 * passerelles de l'annuaire (fs-cli claude, app lancée à part…). null : personne → FS-CLI l'exécute lui-même (repli).
 * dir : dossier de l'annuaire (celui de l'hôte, pour les cas où il n'est pas une passerelle : terminal).
 */
export async function relay(server, tool, args, { dir = self?.dir, log = () => {} } = {}) {
  const local = call(server, tool, args);
  if (local) return local;
  if (!dir) return null;
  let entries = [];
  try { entries = fs.readdirSync(dir).filter(n => /^\d+\.json$/.test(n)).map(n => { try { return JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8')); } catch { return null; } }); } catch {}
  const others = entries.filter(x => x && x.pid !== process.pid && x.port && x.token && alive(x.pid)).sort((a, b) => (b.at || 0) - (a.at || 0));
  for (const e of others) {
    const { result, status } = await forward(e, { server, tool, args });
    log({ event: 'pont', transmis: `${server}/${tool}`, vers: e.port, statut: status });
    if (result) return result;
  }
  if (!others.length) log({ event: 'pont', transmis: `${server}/${tool}`, vers: null, annuaire: entries.length });
  return null;
}

/** appel montré dans l'app : en attente de son résultat (rendu au tunnel par answer) */
export function wait(id, info = {}) {
  return new Promise(resolve => waiting.set(String(id), { resolve, ...info, at: Date.now() }));
}

/** l'app a renvoyé le résultat de l'appel `id` → rendu au tunnel ; false si plus personne n'attend (passerelle relancée…) */
export function answer(id, result) {
  const w = waiting.get(String(id));
  if (!w) return false;
  waiting.delete(String(id));
  w.resolve(result);
  return true;
}

/** un appel est-il en attente de son résultat dans l'app ? */
export const pending = id => waiting.has(String(id));

/**
 * Résultat d'un appel d'outil de l'app (tool_result : texte, ou blocs texte/image) → résultat MCP pour le tunnel.
 * { content:[{type:'text'|'image'…}], isError }
 */
export function toMcpResult(r) {
  const c = r?.content;
  const blocks = typeof c === 'string' ? [{ type: 'text', text: c }]
    : (Array.isArray(c) ? c : []).map(b => {
      if (b?.type === 'text') return { type: 'text', text: String(b.text ?? '') };
      if (b?.type === 'image' && b.source?.type === 'base64') return { type: 'image', data: b.source.data, mimeType: b.source.media_type || 'image/png' };
      return null;
    }).filter(Boolean);
  return { content: blocks.length ? blocks : [{ type: 'text', text: r?.is_error ? 'Erreur.' : '(aucun résultat)' }], isError: !!r?.is_error };
}

/** pour les tests : tout oublier */
export function reset() { if (sinks.length) announce(false); sinks.length = 0; waiting.clear(); self = null; }
