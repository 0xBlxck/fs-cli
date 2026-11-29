// Aiguillage : la puissance de l'app Claude sans payer tout son catalogue à chaque message.
// L'app décrit au modèle ses 200+ skills (≈ 80 000 caractères) et des centaines d'outils de connecteurs (MCP). France Student
// n'accepte que ses 6 outils, et tout envoyer coûterait des dizaines de milliers de jetons à CHAQUE message (FS renvoie tout
// l'historique). Comme l'app elle-même (qui ne charge un skill que quand il sert), la passerelle compare chaque demande aux
// descriptions et ne joint QUE ce qui y correspond : 1 ou 2 skills (le modèle lit leur SKILL.md avec read_file) et le serveur
// MCP le plus pertinent (ses outils utiles seulement). Une fois par conversation ; rien quand rien ne correspond.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mcpToolsText } from './toolmap.js';

const STOP = new Set(('les des une est pas que qui pour dans sur avec mon mes ton tes son ses nos vos leur leurs fait faire fais moi toi lui elle '
  + 'nous vous ils elles mais donc car ceci cela cette ces aux par plus tout tous toute toutes bien comme quoi peux peut veux vais etre avoir '
  + 'the and for with you your from that this are can will use when what how into any all its not but has have was were been also only '
  + 'use used using user users file files claude skill skills tool tools make create help need want just like then than them they '
  + 'via sur ici stp merci salut bonjour cest jai').split(' '));

const fold = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
/** mots utiles d'un texte (sans accents ni mots vides) */
export function words(text) {
  return fold(text).split(/[^a-z0-9]+/).filter(w => w.length >= 3 && !STOP.has(w) && !/^\d+$/.test(w));
}
/** racine grossière (pluriels, -tion/-ing…) : « documents » ≈ « document », « tester » ≈ « test » */
const stem = w => w.replace(/(ations?|ements?|ings?|ers?|ies|es|s)$/, '') || w;

// Demandes en français, descriptions des skills et outils surtout en anglais : mots français courants → leurs équivalents.
const FR_EN = {
  diapo: 'slides presentation pptx deck', diaporama: 'slides presentation pptx', presentation: 'presentation slides pptx deck', powerpoint: 'pptx slides presentation',
  tableur: 'spreadsheet xlsx excel', excel: 'xlsx spreadsheet', tableau: 'table spreadsheet', word: 'docx document', pdf: 'pdf',
  lettre: 'letter cover', motivation: 'cover letter', candidature: 'application job apply', cv: 'resume cv', entretien: 'interview', salaire: 'salary negotiation',
  emploi: 'job', poste: 'job position', offre: 'offer job',
  jeu: 'game', personnage: 'character avatar', saut: 'jump', sauter: 'jump', camera: 'camera', niveau: 'level', ennemi: 'enemy npc', boutique: 'shop store',
  binaire: 'binary', decompile: 'decompile decompiler', decompiler: 'decompile', desassemble: 'disassemble', retro: 'reverse engineering', ingenierie: 'engineering',
  rendu: 'render', modele: 'model', maillage: 'mesh', scene: 'scene', objet: 'object', materiau: 'material',
  site: 'website web page', page: 'page web', appli: 'app application', application: 'app application', bouton: 'button ui', interface: 'interface design',
  bug: 'bug debug error', erreur: 'error debug', corrige: 'fix debug', tester: 'test testing', securite: 'security',
  base: 'database', donnees: 'data database', requete: 'query sql', graphique: 'chart graph dataviz', courbe: 'chart graph',
  video: 'video', musique: 'music audio', voix: 'voice audio speech', image: 'image picture', photo: 'image photo',
  annonce: 'listing ads', appartement: 'apartment real estate', maison: 'house real estate', voiture: 'car vehicle', immobilier: 'real estate',
  mail: 'email', courriel: 'email', crypto: 'crypto token', portefeuille: 'wallet', resume: 'summary', traduire: 'translate', traduction: 'translation',
};
const expand = text => { const w = words(text); return w.concat(...w.map(x => (FR_EN[x] ? words(FR_EN[x]) : []))); };

/** skills décrits par l'app dans ses instructions (<available_skills>) → [{ name, short, description }] */
export function skillsFromSystem(system) {
  const sys = Array.isArray(system) ? system.map(b => (typeof b === 'string' ? b : b?.text || '')).join('\n') : String(system || '');
  const out = [];
  for (const m of sys.matchAll(/<skill>\s*<name>([\s\S]*?)<\/name>\s*<description>([\s\S]*?)<\/description>/g)) {
    const name = m[1].trim();
    out.push({ name, short: name.includes(':') ? name.split(':').pop() : name, description: m[2].replace(/\s+/g, ' ').trim() });
  }
  return out;
}

/** index de recherche : documents → fréquences des racines, pondération par rareté (idf) */
function index(docs) {
  const df = new Map();
  const toks = docs.map(d => { const set = new Set(words(d.text).map(stem)); for (const w of set) df.set(w, (df.get(w) || 0) + 1); return { ...d, set, name: new Set(words(d.title).map(stem)) }; });
  const n = Math.max(1, docs.length);
  return { toks, idf: w => Math.log(1 + n / (df.get(w) || n)) };
}

/** documents les plus proches de la demande : score ≥ min, au plus max → [{ ...doc, score }] */
export function bestMatches(query, docs, { max = 2, min = 7 } = {}) {
  const q = [...new Set(expand(query).map(stem))];
  if (!q.length || !docs.length) return [];
  const { toks, idf } = index(docs);
  const scored = toks.map(d => {
    let s = 0, specific = false;
    for (const w of q) {
      if (!d.set.has(w)) continue;
      const v = idf(w);
      s += v * (d.name.has(w) ? 2.2 : 1);
      if (d.name.has(w) || v >= 2.5) specific = true;               // au moins un mot rare ou du nom : pas un simple mot courant
    }
    return { ...d, score: specific ? s : 0 };
  }).filter(d => d.score >= min).sort((a, b) => b.score - a.score);
  // un second n'est gardé que s'il est presque aussi pertinent que le premier
  return scored.filter((d, i) => i === 0 || d.score >= scored[0].score * 0.75).slice(0, max).map(({ set, name, ...d }) => d);
}

/**
 * Où lire le SKILL.md d'un skill : dans Cowork, le dossier des skills est monté (lecture seule) dans le Linux isolé → { file, guest }
 * (lu avec run_command cat) ; sinon ~/.claude/skills → { file } (lu avec read_file). null si introuvable.
 */
export function skillFile(short, env, { home = os.homedir(), exists = f => { try { return fs.statSync(f).isFile(); } catch { return false; } } } = {}) {
  for (const m of env?.sandbox?.mounts || []) {
    if (!/\/\.claude\/skills\/?$/.test(m.guest)) continue;
    const f = path.join(m.host, short, 'SKILL.md');
    if (exists(f)) return { file: f, guest: `${m.guest.replace(/\/+$/, '')}/${short}/SKILL.md` };
  }
  const f = path.join(home, '.claude', 'skills', short, 'SKILL.md');
  return exists(f) ? { file: f } : null;
}

/** note pour un skill pertinent (le modèle le lit avec ses propres outils) */
export function skillNote(skill, where) {
  const d = skill.description.length > 220 ? skill.description.slice(0, 219) + '…' : skill.description;
  const how = where.guest ? `avec run_command : cat '${where.guest}'` : `avec read_file ${where.file}`;
  return `[Info de FS-CLI : l'utilisateur a un guide (« skill ») qui correspond à cette demande : « ${skill.short} » — ${d} `
    + `Lis-le d'abord ${how}, puis suis ses consignes pour faire la demande.]`;
}

/** note pour un serveur MCP pertinent (pas nommé par l'utilisateur) : ses outils utiles seulement, appel par fs-mcp */
export function mcpHint(server, tools, total = tools.length) {
  return `[Info de FS-CLI : le serveur MCP « ${server} » du PC de l'utilisateur peut servir pour cette demande. S'il est utile, lance-le avec run_command via le programme fs-mcp. `
    + 'N\'affirme jamais avoir fait ou vérifié quelque chose sans avoir réellement lancé l\'outil dans cette réponse.\n'
    + `${mcpToolsText(server, tools)}${total > tools.length ? `\n(${total - tools.length} autres outils : fs-mcp tools ${server})` : ''}]`;
}

/** serveurs MCP des outils de la requête → [{ server, title, text, tools }] (document de recherche par serveur) */
export function mcpDocs(tools) {
  const by = new Map();
  for (const t of tools || []) {
    const m = /^mcp__(.+?)__(.+)$/.exec(String(t?.name || ''));
    if (!m || ['cowork', 'plugins', 'skills', 'session_info', 'workspace', 'scheduled-tasks'].includes(m[1])) continue;   // outils de l'app elle-même
    if (!by.has(m[1])) by.set(m[1], []);
    by.get(m[1]).push(t);
  }
  return [...by].map(([server, list]) => ({
    server, title: server.replace(/[_-]+/g, ' '), tools: list,
    text: `${server.replace(/[_-]+/g, ' ')} ${list.map(t => `${String(t.name).split('__').pop().replace(/_/g, ' ')} ${String(t.description || '').slice(0, 300)}`).join(' ')}`,
  }));
}

/** outils les plus utiles d'un serveur pour la demande (au plus max), dans l'ordre du serveur sinon */
export function usefulTools(query, list, max = 12) {
  if (list.length <= max) return list;
  const picked = bestMatches(query, list.map(t => ({ t, title: String(t.name).split('__').pop().replace(/_/g, ' '), text: `${String(t.name).split('__').pop().replace(/_/g, ' ')} ${t.description || ''}` })), { max, min: 0.5 });
  return picked.length ? picked.map(p => p.t) : list.slice(0, max);
}
