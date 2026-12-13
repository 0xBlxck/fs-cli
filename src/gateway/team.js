// Équipe d'agents dans l'app Claude et Claude Code (passerelle) : « lance 3 agents pour améliorer mon site ».
// Le modèle France Student ne voit JAMAIS « lance des agents » : ses consignes lui font refuser tout ce qui ressemble à un
// agent ou un outil externe (vu en vrai avec GPT le 30/11/2026, et Claude s'aligne sur ces refus dans la même conversation).
// Comme /team dans le CLI (src/team.js), c'est donc la passerelle qui découpe le travail, sans appel au modèle, puis qui
// lance les sous-agents de Claude Code elle-même (outil Agent, un par part, en parallèle). Chaque sous-agent est une
// conversation France Student à part (quota : 1 par agent) où le modèle fait un travail normal avec les 6 outils officiels.
// Leurs comptes rendus reviennent ensuite au modèle de la conversation principale, qui relit et finalise.
import fs from 'node:fs';
import path from 'node:path';
import { detectTeam, isOneSubAgent } from '../intent.js';
import { buildPlan } from '../team.js';
import { synthId } from './ids.js';

export const TEAM_PURPOSE = 'team';
export const AGENT_TOOL = 'Agent';
/** fichiers « de travail » d'un projet existant : code et pages (pas les données ni la doc) */
const PRIMARY = /\.(html?|css|scss|sass|less|js|mjs|cjs|ts|tsx|jsx|vue|svelte|py|rb|php|java|kt|go|rs|cs|cpp|cc|c|h|hpp|swift|lua|luau|sql|sh|ps1)$/i;
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'out', 'target', 'coverage', 'vendor', '__pycache__', '.venv', 'venv',
  '.next', '.nuxt', '.cache', '.idea', '.vscode', 'bin', 'obj', '.claude', 'outputs']);
const MAX_FILES = 12;                 // au-delà, le projet est trop gros pour être réparti fichier par fichier
const MAX_SCAN = 400;
const PART_CAP = 4000;                // caractères gardés d'un compte rendu
const REPORT_CAP = 16000;
const MIN_LEFT = 10;                  // marge de quota gardée (comme le garde-fou des sous-agents de index.js)

const ROLE = { html: 'la structure et le contenu de la page', htm: 'la structure et le contenu de la page', css: 'la mise en forme', scss: 'la mise en forme',
  js: 'le comportement', mjs: 'le comportement', ts: 'le comportement', tsx: 'les composants', jsx: 'les composants', py: 'le script Python', lua: 'le script', luau: 'le script' };
const roleOf = f => ROLE[String(f).split('.').pop().toLowerCase()] || null;
const roundRobin = (items, k) => Array.from({ length: k }, (_, i) => items.filter((_, j) => j % k === i)).filter(g => g.length);

function defaultReaddir(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).map(e => ({ name: e.name, dir: e.isDirectory(), file: e.isFile() }));
}

/** module path du PC de l'utilisateur (env.pathMod), jamais celui de la machine qui fait tourner la passerelle */
const P = pathMod => (pathMod === 'win32' ? path.win32 : pathMod === 'posix' ? path.posix : path);

/**
 * Fichiers de travail d'un projet existant (chemins relatifs au dossier, séparateur du PC), profondeur ≤ 3, dossiers
 * techniques ignorés, fichiers de premier niveau d'abord. [] si le dossier est illisible. readdir injectable (tests).
 */
export function projectFiles(dir, { readdir = defaultReaddir, pathMod = null, depth = 3 } = {}) {
  const M = P(pathMod);
  const out = [];
  let scanned = 0;
  const walk = (abs, rel, d) => {
    let entries;
    try { entries = readdir(abs); } catch { return; }
    const files = entries.filter(e => e.file && PRIMARY.test(e.name)).map(e => e.name).sort();
    for (const f of files) { out.push(rel ? `${rel}${M.sep}${f}` : f); if (++scanned >= MAX_SCAN) return; }
    if (d >= depth) return;
    for (const e of entries.filter(e => e.dir && !SKIP_DIRS.has(e.name) && !e.name.startsWith('.')).sort((a, b) => a.name.localeCompare(b.name))) {
      if (scanned >= MAX_SCAN) return;
      walk(M.join(abs, e.name), rel ? `${rel}${M.sep}${e.name}` : e.name, d + 1);
    }
  };
  walk(dir, '', 1);
  return out;
}

/** parts d'un projet existant (une par fichier de travail, 2 à MAX_FILES), null si le projet ne s'y prête pas */
function projectUnits(task, dir, opts) {
  const files = projectFiles(dir, opts);
  if (files.length < 2 || files.length > MAX_FILES) return null;
  return files.map(f => {
    const role = roleOf(f);
    return { titre: P(opts.pathMod).basename(f).slice(0, 24), files: [f], consigne: `fais ta part de « ${task} » sur ${f}${role ? ` (${role})` : ''}` };
  });
}

/**
 * Plan d'équipe pour une demande de l'app. → null si la phrase n'en demande pas ; { fallback, task } si une équipe est
 * demandée mais impossible ici (pas d'outil Agent, quota trop bas, rien à répartir) : la demande part alors seule, sans la
 * consigne d'agents, avec la note `fallback` pour l'utilisateur ; sinon { task, parts, n, model, mode, note, header }.
 * opts : { text, env, tools, provider, quota:{remaining, limitHit}, maxAgents, active (sous-agents déjà en cours), readdir? }
 */
export function planTeam({ text, env, tools = [], provider = 'anthropic', quota = {}, maxAgents = 3, active = 0, readdir } = {}) {
  const team = detectTeam(text);
  if (!team) return null;
  const dir = env?.cwd || '';
  const agentTool = tools.find(t => t?.name === AGENT_TOOL);
  if (!agentTool) return { fallback: '(Pas de sous-agents dans cette session : la demande est traitée en une seule conversation.)', task: team.task };
  const cap = Math.max(0, Math.min(8, Number(maxAgents) || 0) - Math.max(0, active));
  const left = quota.limitHit ? 0 : Math.max(0, (Number(quota.remaining) || 0) - MIN_LEFT - 1);
  const allowed = Math.min(cap, left);
  const gptModel = () => { const en = agentTool.input_schema?.properties?.model?.enum; return provider === 'openai' && (!Array.isArray(en) || en.includes('sonnet')) ? 'sonnet' : null; };
  // UN sous-agent demandé (« lance un sous-agent pour… ») : un vrai sous-agent de l'app, comme avec Claude Desktop (avant : « Rien à
  // répartir entre plusieurs agents… », vu au banc le 12/12). Le modèle FS ne le lance pas lui-même : il refuse les agents (voir plus haut).
  if (!team.agents && isOneSubAgent(text)) {
    if (allowed < 1) {
      const why = cap < 1 ? 'trop de sous-agents déjà en cours (réglage --fs-sous-agents)' : `il reste ${quota.remaining ?? 0} conversation${(quota.remaining ?? 0) > 1 ? 's' : ''} France Student aujourd'hui`;
      return { fallback: `(Pas de sous-agent cette fois : ${why}. La demande est traitée dans cette conversation.)`, task: team.task };
    }
    const model = gptModel();
    const clipT = team.task.length > 70 ? team.task.slice(0, 69).trimEnd() + '…' : team.task;
    return { task: team.task, parts: [{ titre: 'sous-agent', files: [], consigne: team.task }], n: 1, model, mode: 'un seul agent', note: '', single: true, review: false, dir,
      header: `Sous-agent lancé : ${clipT}\n(1 conversation France Student${model ? ' ; GPT refusant les tâches d\'agent, il travaille avec Claude Sonnet, ta conversation garde GPT' : ''}.)` };
  }
  if (allowed < 2) {
    const why = cap < 2 ? `${maxAgents} sous-agent${maxAgents > 1 ? 's' : ''} au plus par session (réglage --fs-sous-agents)` : `il reste ${quota.remaining ?? 0} conversation${(quota.remaining ?? 0) > 1 ? 's' : ''} France Student aujourd'hui`;
    return { fallback: `(Pas d'agents en parallèle cette fois : ${why}. La demande est traitée en une seule conversation.)`, task: team.task };
  }
  const want = team.agents ? Math.min(team.agents, allowed) : null;
  let { task, plan, mode, note } = buildPlan(team.task, { n: want });
  if (!/^(explicite|automatique)$/.test(mode)) {                                // rien de précis dans la demande : les fichiers du projet existant
    const units = projectUnits(task, dir, { readdir, pathMod: env?.pathMod || null });
    if (units) {
      const k = Math.min(units.length, want ?? Math.min(units.length, 4), allowed);
      plan = k >= units.length ? units : roundRobin(units, k).map(g => ({ titre: g.length > 1 ? `${g[0].titre}+${g.length - 1}` : g[0].titre, files: g.flatMap(u => u.files), consigne: g.map(u => u.consigne).join(' ; ') }));
      mode = 'fichiers du projet';
      note = '';
    }
  }
  if (plan.length > allowed) {                                                   // plafond ou quota : regroupées
    plan = roundRobin(plan, allowed).map(g => ({ titre: g.length > 1 ? `${g[0].titre}+${g.length - 1}` : g[0].titre, files: g.flatMap(u => u.files), consigne: g.map(u => u.consigne).join(' ; ') }));
  }
  if (team.agents > allowed) note = `${allowed} agents au plus ici (${cap < left ? 'réglage --fs-sous-agents' : 'quota de conversations'})`;
  if (plan.length < 2) {
    return { fallback: '(Rien à répartir entre plusieurs agents : la demande ne cite qu\'un fichier et le dossier n\'a pas de projet à partager. Cite les fichiers (« avec index.html, style.css et script.js ») ou « | fichier : consigne ». La demande est traitée en une seule conversation.)', task };
  }
  // GPT refuse les tâches d'une équipe (« ne peut pas servir de moteur à un agent externe », 2 refus sur 2 le 19/11) :
  // ses agents travaillent avec Claude Sonnet ; la conversation principale garde GPT
  const model = gptModel();
  const header = [
    `Équipe : ${plan.length} agents en parallèle · ${plan.map(p => p.titre).join(' · ')}`,
    `(${plan.length} conversations France Student${model ? ' ; GPT refusant les tâches d\'une équipe, les agents travaillent avec Claude Sonnet, ta conversation garde GPT' : ''}${note ? ' ; ' + note : ''}.)`,
  ].join('\n');
  return { task, parts: plan, n: plan.length, model, mode, note, header, review: team.review, dir };
}

/**
 * Consigne d'un agent : une demande normale (France Student refuse « tu es l'agent X d'une équipe »), qui se termine par un
 * court compte rendu pour la conversation principale.
 */
export function partPrompt(task, part, parts, dir) {
  if (parts.length === 1 && !part.files.length) {                          // sous-agent unique : la demande telle quelle
    // « …, puis donne-moi sa réponse » s'adresse à la conversation principale, pas au sous-agent (vu au banc le 13/12)
    const s = String(task).trim().replace(/[,;]?\s*(?:puis|et|ensuite)\s+(?:donne|montre|dis|rapporte|résume)[- ]moi\s+(?:sa|ses|son|leur|leurs|la|le|les)\s+[^.!?]{0,40}[.!]?$/i, '').replace(/[,;\s]+$/, '') || String(task).trim();
    return `${s[0].toUpperCase()}${s.slice(1)} (dossier : ${dir}).\nFais le travail complet, avec tes outils si besoin, puis termine par un court compte rendu de ce que tu as fait ou trouvé.`;
  }
  const others = parts.flatMap(p => p.files).filter(f => !part.files.includes(f));
  const c = String(part.consigne || task).trim();
  return `${c[0].toUpperCase()}${c.slice(1)} (dossier : ${dir}).\n`
    + `C'est une partie d'un travail plus large : « ${task} ».`
    + (others.length ? ` Les autres parties (${others.join(', ')}) sont faites en même temps, séparément : garde des noms, ids, classes, chemins et liens cohérents avec elles, sans les créer ni les modifier toi-même.` : '')
    + (part.files.length ? `\nLis d'abord les fichiers concernés s'ils existent, puis crée ou modifie uniquement : ${part.files.join(', ')}. Fais le travail complet avec tes outils.` : '\nFais le travail complet avec tes outils.')
    + '\nTermine par un court compte rendu : ce que tu as changé, et ce que les autres parties doivent savoir (noms, ids, classes, chemins).';
}

/** garde seulement les champs connus du schéma de l'outil (jamais de champ inconnu vers Claude Code) */
function fit(input, tool) {
  const props = tool?.input_schema?.properties;
  if (!props) return input;
  return Object.fromEntries(Object.entries(input).filter(([k, v]) => v !== undefined && Object.hasOwn(props, k)));
}

/** blocs tool_use Agent d'un plan → { uses, team } (team : état à garder sur la conversation jusqu'aux comptes rendus) */
export function teamUses(tp, tools = []) {
  const tool = tools.find(t => t?.name === AGENT_TOOL);
  const uses = tp.parts.map((p, i) => ({
    id: synthId(TEAM_PURPOSE, i + 1),
    name: AGENT_TOOL,
    input: fit({
      description: (tp.single ? `Sous-agent : ${tp.task}` : `Agent ${i + 1}/${tp.parts.length} : ${p.titre}`).slice(0, 80),
      prompt: partPrompt(tp.task, p, tp.parts, tp.dir),
      run_in_background: false,                                             // le compte rendu revient avec la requête suivante
      ...(tp.model ? { model: tp.model } : {}),
    }, tool),
  }));
  return { uses, team: { ids: uses.map(u => u.id), parts: tp.parts.map(p => ({ titre: p.titre, files: p.files })), task: tp.task, dir: tp.dir, model: tp.model, single: !!tp.single, at: Date.now() } };
}

const textOf = c => typeof c === 'string' ? c : Array.isArray(c) ? c.map(b => (typeof b === 'string' ? b : b?.type === 'text' ? b.text : '')).filter(Boolean).join('\n') : c == null ? '' : String(c);
const clip = (s, n) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);

/**
 * Comptes rendus des agents (tool_result de Claude Code, par id) → { note, done, failed } pour la conversation principale ;
 * null tant qu'aucun compte rendu n'est arrivé. La note est une demande normale : relire, vérifier la cohérence, bilan.
 */
export function teamReport(team, byId = {}) {
  if (!team?.ids?.some(id => byId[id])) return null;
  const blocks = [];
  let done = 0, failed = 0;
  team.ids.forEach((id, i) => {
    const p = team.parts[i] || { titre: `part ${i + 1}`, files: [] };
    const r = byId[id];
    const label = p.files.length ? p.files.join(', ') : p.titre;
    if (!r) { failed++; blocks.push(`### ${i + 1}. ${label} — pas de compte rendu`); return; }
    const t = textOf(r.content).trim();
    if (r.is_error) { failed++; blocks.push(`### ${i + 1}. ${label} — interrompu ou en échec\n${clip(t, 600)}`); return; }
    done++;
    blocks.push(`### ${i + 1}. ${label}\n${clip(t || '(aucun compte rendu)', PART_CAP)}`);
  });
  const files = [...new Set(team.parts.flatMap(p => p.files))];
  const body = clip(blocks.join('\n\n'), REPORT_CAP);
  if (team.single) {
    const t1 = clip(textOf(byId[team.ids[0]]?.content).trim(), PART_CAP);
    return { done, failed, note: failed
      ? `(Le sous-agent chargé de « ${team.task} » s'est interrompu${t1 ? ` : ${clip(t1, 600)}` : ''}.)\n\nFais toi-même ce travail dans ${team.dir}, puis réponds.`
      : `(Ta demande « ${team.task} » a été confiée à un sous-agent, dans une conversation séparée, dans ${team.dir}. Son compte rendu :\n\n${t1 || '(aucun compte rendu)'}\n)\n\nRéponds-moi à partir de ce compte rendu.` };
  }
  const note = `(Ta demande « ${team.task} » a été traitée en ${team.ids.length} parties en parallèle, chacune dans une conversation séparée, dans ${team.dir}. Comptes rendus :\n\n${body}\n)\n\n`
    + `Relis ${files.length ? files.join(', ') : 'les fichiers concernés'}${files.length ? ` dans ${team.dir}` : ''} : ${files.length > 1 ? 'ils forment un seul projet, vérifie la cohérence entre eux (ids, classes, chemins, liens, noms de fonctions) et ' : ''}corrige directement avec tes outils ce qui ne va pas`
    + `${failed ? `, et termine ce qui manque (${failed} partie${failed > 1 ? 's' : ''} sans compte rendu)` : ''}. Puis fais un court bilan de ce qui a été fait.`;
  return { note, done, failed };
}
