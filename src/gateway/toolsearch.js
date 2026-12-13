// Outils « différés » de l'app Claude et de Claude Code (recherche d'outils, ToolSearch). Avec beaucoup de connecteurs, l'app
// n'envoie plus leurs outils : seulement leurs noms dans un rappel système (« The following deferred tools are now available via
// ToolSearch… »), et les serveurs encore en connexion par leur seul nom. La passerelle ne voyait donc ni Canva ni Blender (vu le
// 13/12 : « Canva connecté » dans l'app, « aucun outil Canva » pour le modèle), et le panneau des tâches (TodoWrite) ou le menu à
// choix (AskUserQuestion) pouvaient être différés eux aussi. Ici : la passerelle appelle ToolSearch elle-même, en local, AVANT
// d'envoyer la demande à France Student ; l'app charge les vrais outils, la suite marche comme d'habitude. Le modèle ne le voit pas.
import { mcpNamed } from './toolmap.js';

export const SEARCH_TOOL = 'ToolSearch';
const NAME = /^[A-Za-z0-9_:.*-]+$/;

const textsOf = content => (typeof content === 'string' ? [content]
  : Array.isArray(content) ? content.map(b => (typeof b === 'string' ? b : b?.type === 'text' ? String(b.text || '') : '')) : []);

/** liste de noms (une par ligne) qui suit une phrase d'en-tête dans un rappel, jusqu'à la première ligne vide */
function namesAfter(text, header) {
  const out = [];
  let i = text.search(header);
  while (i >= 0) {
    const rest = text.slice(i).split('\n').slice(1);
    for (const l of rest) { const n = l.trim(); if (!n || n.startsWith('<')) break; if (NAME.test(n)) out.push(n); else break; }
    const next = text.slice(i + 1).search(header);
    i = next >= 0 ? i + 1 + next : -1;
  }
  return out;
}

/** messages de l'app → { tools:[noms différés], connecting:[serveurs MCP encore en connexion] } */
export function deferredInfo(messages) {
  const tools = new Set(), connecting = new Set();
  for (const m of Array.isArray(messages) ? messages : []) {
    for (const t of textsOf(m?.content)) {
      if (!/ToolSearch|still connecting/.test(t)) continue;
      for (const n of namesAfter(t, /deferred tools are (?:now )?available via ToolSearch/)) tools.add(n);
      for (const n of namesAfter(t, /MCP servers are still connecting/)) connecting.add(n);
    }
  }
  return { tools: [...tools], connecting: [...connecting] };
}

/**
 * Recherches à faire avant d'envoyer la demande → [{ key, query, max }] (vide si rien) :
 * - un connecteur nommé dans la demande dont les outils sont différés (ou dont le serveur se connecte encore) ;
 * - le panneau des tâches et le menu à choix, s'ils sont différés (une fois par conversation).
 * done : clés déjà cherchées dans cette conversation. connectors : false pour ne charger que les outils de l'app (GPT aussi charge
 * les connecteurs depuis le pont : ses appels y deviennent de vraies cartes d'outil, gateway/mcpbridge.js).
 */
export function searchPlan({ messages, tools, text, done = [], connectors = true }) {
  const list = Array.isArray(tools) ? tools : [];
  if (!list.some(t => t?.name === SEARCH_TOOL)) return [];
  const loaded = new Set(list.map(t => t?.name).filter(Boolean));
  const d = deferredInfo(messages);
  const out = [];
  const app = ['TodoWrite', 'AskUserQuestion'].filter(n => d.tools.includes(n) && !loaded.has(n));
  if (app.length && !done.includes('app')) out.push({ key: 'app', query: `select:${app.join(',')}`, max: app.length });
  if (connectors && text) {
    const pseudo = [...d.tools.filter(n => n.startsWith('mcp__')).map(name => ({ name })), ...d.connecting.map(s => ({ name: `mcp__${s}__*` }))];
    for (const server of mcpNamed(text, pseudo)) {
      const key = `mcp:${server}`;
      if (done.includes(key) || list.some(t => String(t?.name || '').startsWith(`mcp__${server}__`))) continue;
      const names = d.tools.filter(n => n.startsWith(`mcp__${server}__`));
      out.push(names.length ? { key, query: `select:${names.join(',')}`, max: names.length }
        : { key, query: `+${server}`, max: 50 });                          // serveur encore en connexion : ToolSearch l'attend
    }
  }
  return out;
}
