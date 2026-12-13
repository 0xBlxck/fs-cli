// Tes propres connecteurs (adresse MCP https, connexion OAuth si le service en demande une) : « fs-cli connecteur ajouter ».
// En mode France Student, l'app Claude n'a pas de bouton « connecteur personnalisé » (aucun réglage du mode tiers ne le
// permet, schéma de l'app 19.9903). Ici : le connecteur est enregistré dans FS-CLI (terminal, panneau VS Code, fs-mcp) et
// ajouté à l'app comme serveur local « Dev local » qui relaie vers lui (fs-cli mcp-relais), sans droits administrateur.
import fs from 'node:fs';
import path from 'node:path';
import { loadMcpConfig, saveMcpConfig } from './mcp.js';
import { nameFromUrl } from './mcpbext.js';

export const RELAY_SUBCOMMAND = 'mcp-relais';
const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/;

/** nom et adresse acceptables ? → message d'erreur, ou null */
export function checkConnector(name, url) {
  if (!NAME.test(String(name || ''))) return 'nom invalide : lettres, chiffres, « - » et « _ », 48 caractères au plus (ex. canva, mon-serveur)';
  let u; try { u = new URL(String(url || '')); } catch { return 'adresse invalide : il faut l\'adresse MCP complète (ex. https://mcp.canva.com/mcp)'; }
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname))) return 'adresse refusée : https obligatoire (http seulement pour un serveur sur ce PC)';
  if (u.username || u.password) return 'adresse refusée : pas d\'identifiants dans l\'adresse';
  return null;
}

const NOT_A_NAME = /^(https?|le|la|les|l|un|une|mon|ma|mes|de|du|des|d|ce|cet|cette|pour|avec|sur|a|à|au|the|my|this|connecteurs?|connectors?|mcp|serveurs?|servers?)$/i;

/**
 * Demande d'ajout d'un connecteur dans une phrase (app Claude, Claude Code, terminal, panneau VS Code) :
 * « ajoute le connecteur https://mcp.notion.com/mcp », « branche le MCP canva https://mcp.canva.com/mcp » → { name, url } ; null sinon.
 * Il faut un verbe d'ajout, le mot connecteur/MCP et une adresse https, sur une seule ligne courte (jamais au milieu d'une tâche).
 */
export function connectorRequest(text) {
  const t = String(text || '').trim();
  if (!t || t.length > 300 || t.includes('\n')) return null;
  const url = /(https?:\/\/[^\s<>"')\]»]+)/i.exec(t)?.[1]?.replace(/[.,;:!?]+$/, '');
  if (!url) return null;
  if (!/\b(ajout\w*|ajoute[rz]?|branche[rz]?|connecte[rz]?|install\w*|add|connect)\b/i.test(t)) return null;
  if (!/\b(connecteurs?|connectors?|mcp)\b/i.test(t)) return null;
  const m = /\b(?:connecteur|connector|mcp)\s+(?:(?:nomm[ée]|appel[ée]|named)\s+)?[«"']?\s*([A-Za-z0-9][A-Za-z0-9_-]{1,47})\s*[»"']?\s+(?:[:(]\s*)?(?:à l'adresse\s+|at\s+)?https?:/i.exec(t);
  const name = m && !NOT_A_NAME.test(m[1]) ? m[1].toLowerCase() : nameFromUrl(url);
  return checkConnector(name, url) ? null : { name, url };
}

/** connecteurs enregistrés par l'utilisateur (serveurs MCP distants du scope « user » de FS-CLI) */
export function listConnectors(home) {
  return Object.entries(loadMcpConfig(home).mcpServers || {}).filter(([, s]) => s?._scope === 'user' && s.url).map(([name, s]) => ({ name, url: s.url, disabled: !!s.disabled }));
}

function saveUser(home, fn) {
  const all = loadMcpConfig(home).mcpServers || {};
  const user = Object.fromEntries(Object.entries(all).filter(([, s]) => s?._scope === 'user'));
  return saveMcpConfig('user', home, { mcpServers: fn(user) });
}

/** connecteur saisi dans l'extension « Mes connecteurs MCP » : enregistré (scope user) s'il manque ou si son adresse a changé ;
 *  jamais par-dessus un serveur d'un autre assistant ou d'un projet → { ok, name, error? } */
export function ensureUserConnector(home, name, url) {
  const why = checkConnector(name, url);
  if (why) return { ok: false, name, error: why };
  const cur = loadMcpConfig(home).mcpServers?.[name];
  if (cur && cur._scope !== 'user') return { ok: false, name, error: `un serveur « ${name} » existe déjà ailleurs` };
  if (cur?.url === String(url)) return { ok: true, name };
  const saved = saveUser(home, all => ({ ...all, [name]: { url: String(url), description: 'connecteur ajouté depuis l\'extension « Mes connecteurs MCP » de l\'app' } }));
  return saved.ok ? { ok: true, name } : { ok: false, name, error: saved.error };
}

/** entrée « Dev local » de l'app pour ce connecteur (relais stdio de FS-CLI) */
export const relayEntry = (name, { node, cliJs }) => ({ command: node, args: [cliJs, RELAY_SUBCOMMAND, name] });
const isOurRelay = e => Array.isArray(e?.args) && e.args.includes(RELAY_SUBCOMMAND);

/** ajoute (ou met à jour) le relais dans claude_desktop_config.json de l'app → 'ajouté' | 'à jour' | 'app absente' */
export function addToApp(configFile, name, entry) {
  if (!fs.existsSync(path.dirname(configFile))) return 'app absente';
  let cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(configFile, 'utf8')); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  cfg.mcpServers ||= {};
  const cur = cfg.mcpServers[name];
  if (cur && !isOurRelay(cur)) throw new Error(`l'app a déjà un serveur nommé « ${name} » qui n'est pas de FS-CLI : choisis un autre nom`);
  if (cur && JSON.stringify(cur) === JSON.stringify(entry)) return 'à jour';
  cfg.mcpServers[name] = entry;
  fs.writeFileSync(configFile, JSON.stringify(cfg, null, 2) + '\n');
  return cur ? 'mis à jour' : 'ajouté';
}

/** retire le relais de l'app (seulement si c'est le nôtre) → true si retiré */
export function removeFromApp(configFile, name) {
  let cfg; try { cfg = JSON.parse(fs.readFileSync(configFile, 'utf8')); } catch { return false; }
  if (!isOurRelay(cfg.mcpServers?.[name])) return false;
  delete cfg.mcpServers[name];
  fs.writeFileSync(configFile, JSON.stringify(cfg, null, 2) + '\n');
  return true;
}

export const needsLogin = msg => /401|connexion à ton compte|unauthori[sz]ed|login|oauth/i.test(String(msg || ''));

/**
 * Ajoute un connecteur : enregistré, testé (connexion OAuth dans le navigateur si le service la demande, puis nouvel essai),
 * ajouté à l'app. deps : { home, manager() → McpManager, login(url, opts), appConfig (chemin de claude_desktop_config.json),
 * node, cliJs, out(texte) } → { ok, tools, app, error? }
 */
export async function addConnector(name, url, d) {
  const why = checkConnector(name, url);
  if (why) return { ok: false, error: why };
  const existing = loadMcpConfig(d.home).mcpServers?.[name];
  if (existing && existing._scope !== 'user') return { ok: false, error: `un serveur « ${name} » existe déjà (${existing._scope === 'importé' ? `configuré dans ${existing._source || 'un autre assistant'}` : 'dans un projet'}) : choisis un autre nom` };
  const saved = saveUser(d.home, cur => ({ ...cur, [name]: { url: String(url), description: `connecteur ajouté avec fs-cli connecteur` } }));
  if (!saved.ok) return { ok: false, error: saved.error };
  const mgr = d.manager();
  await mgr.closeAll?.().catch?.(() => {});
  let r = await mgr.test(name, 20000);
  if (!r.ok && needsLogin(r.error) && d.login) {
    d.out?.('Ce service demande une connexion à ton compte : la page s\'ouvre dans ton navigateur…');
    try { await d.login(String(url), { onUrl: u => d.out?.(`(sinon ouvre ce lien : ${u})`) }); }
    catch (e) { return { ok: false, error: `connexion refusée ou abandonnée : ${e.message}`, saved: true }; }
    await mgr.closeAll?.().catch?.(() => {});
    r = await mgr.test(name, 20000);
  }
  if (!r.ok) return { ok: false, error: `le service ne répond pas comme un serveur MCP : ${r.error}`, saved: true };
  const app = d.appConfig ? addToApp(d.appConfig, name, relayEntry(name, d)) : 'app absente';
  return { ok: true, tools: r.tools || [], app };
}

/** retire un connecteur de FS-CLI et de l'app → { removed, app } */
export function removeConnector(name, d) {
  const had = !!listConnectors(d.home).find(c => c.name === name);
  if (had) saveUser(d.home, cur => { const n = { ...cur }; delete n[name]; return n; });
  const app = d.appConfig ? removeFromApp(d.appConfig, name) : false;
  return { removed: had, app };
}
