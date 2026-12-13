// Passerelle Claude Code : lecture de l'environnement, nettoyage des messages user et préambule du 1er message
// (spécification § 3.2). Rien de propre à Claude Code ne doit sortir d'ici vers France Student (invariant I1) :
// system-reminders, balises de commande, auto-mémoire et e-mail de l'utilisateur sont retirés.
import crypto from 'node:crypto';
import { systemText } from './classify.js';
import { tag } from '../chats.js';
import { goalStartFromClaudeCode } from '../goal.js';
import { TODO_PREF } from './todos.js';
import { ASK_PREF } from './askuser.js';

// ── Environnement (prompt système de Claude Code) ──

const line = (s, re) => (s.match(re)?.[1] ?? '').trim();

// « Additional working directories: » : liste indentée (« - X ») ou, selon les variantes, valeurs séparées par des virgules.
function extraDirsOf(sys) {
  const lines = sys.split(/\r?\n/);
  const out = [];
  // bloc d'origine, puis chaque « # Environment update … Additional working directories added: » (dossier ouvert en cours de
  // session dans l'app Claude : vu en vrai, la passerelle l'ignorait)
  lines.forEach((line0, i) => {
    if (!/^\s*-?\s*Additional working directories(?: added)?:/.test(line0)) return;
    const inline = line0.replace(/^[^:]*:/, '').trim();
    if (inline) { out.push(...inline.split(/,\s*/).map(s => s.trim()).filter(Boolean)); return; }
    const indent = line0.match(/^\s*/)[0].length;
    for (const l of lines.slice(i + 1)) {
      const m = l.match(/^(\s*)-\s+(.+?)\s*$/);
      if (!m || m[1].length <= indent) break;
      out.push(m[2]);
    }
  });
  return [...new Set(out)];
}

/**
 * Environnement de la session, lu dans le prompt système. Champ absent → valeur par défaut (cwd → fallbackCwd).
 * @returns {import('./types.js').Env}
 */
/**
 * Texte d'environnement : le prompt système PLUS les messages role:"system" de la conversation. Depuis Claude Code 2.1.3xx
 * (et dans l'app Claude), le bloc « # Environment » (dossier de travail, plateforme, shell) n'est plus dans `system` mais dans
 * un message role:"system" (vu en vrai le 29/11/2026 : le dossier de travail retombait sur celui de la passerelle).
 */
export function envSource(system, messages = null) {
  const extra = (Array.isArray(messages) ? messages : []).filter(m => m?.role === 'system')
    .map(m => (typeof m.content === 'string' ? m.content : (Array.isArray(m.content) ? m.content.map(b => b?.text || '').join('\n') : ''))).join('\n');
  return extra ? `${systemText(system)}\n${extra}` : systemText(system);
}

/**
 * Cowork (app Claude) : les commandes tournent dans un Linux isolé où les dossiers de la session sont montés ailleurs
 * (« ## Shell access » : « - C:\…\outputs → /sessions/nom/mnt/outputs/ (your outputs directory) »).
 * → { mounts:[{ host, guest, readOnly, outputs }] } ou null.
 */
export function sandboxOf(sys) {
  if (!/isolated Linux environment/.test(sys) || !/## Shell access/.test(sys)) return null;
  const mounts = [];
  for (const m of sys.matchAll(/^- (.+?) → (\/[^\n]+?)\/?(?:\s+\(([^)]*)\))?[ \t]*$/gm)) {      // chemin du Linux avec espaces accepté
    mounts.push({ host: m[1].trim().replace(/[\\/]+$/, ''), guest: m[2].replace(/\/+$/, ''), readOnly: /read-only/.test(m[3] || ''), outputs: /outputs directory/.test(m[3] || '') });
  }
  return mounts.length ? { mounts } : null;
}

/** Cowork : dossiers acceptés en cours de session, lus dans les réponses de request_cowork_directory → [{ host, guest }] */
export function connectedFolders(messages) {
  const out = [];
  for (const m of Array.isArray(messages) ? messages : []) {
    if (!Array.isArray(m?.content)) continue;
    for (const b of m.content) {
      if (b?.type !== 'tool_result') continue;
      const t = typeof b.content === 'string' ? b.content : Array.isArray(b.content) ? b.content.map(x => x?.text || '').join('\n') : '';
      const r = /Folder connected:\s*([^\r\n]+?)\s*(?:\r?\n|$)[\s\S]*?appears at\s+(\/sessions\/\S+?)\.?(?:\s|$)/.exec(t);
      if (r) out.push({ host: r[1].trim().replace(/[\\/]+$/, ''), guest: r[2].replace(/\/+$/, '') });
    }
  }
  return out;
}

export function extractEnv(system, fallbackCwd = process.cwd(), messages = null) {
  const sys = envSource(system, messages);
  const sandbox = sandboxOf(sys);
  // Cowork : le dossier « principal » est un dossier privé de l'app où rien ne peut être écrit ; le vrai dossier de travail
  // est le dossier des livrables (outputs)
  const outputs = sandbox?.mounts.find(m => m.outputs && !m.readOnly)?.host || null;
  // dossier ouvert en cours de session : il est monté à côté des autres, sous son nom (« …\Downloads » → « <mnt>/Downloads »)
  if (sandbox && outputs) {
    const root = sandbox.mounts.find(m => m.outputs).guest.replace(/\/[^/]+$/, '');
    const norm = p => String(p).replace(/[\\/]+/g, '/').replace(/\/$/, '').toLowerCase();
    for (const d of extraDirsOf(sys)) {
      if (sandbox.mounts.some(m => norm(m.host) === norm(d))) continue;
      const name = String(d).replace(/[\\/]+$/, '').split(/[\\/]/).pop();
      if (name) sandbox.mounts.push({ host: String(d).replace(/[\\/]+$/, ''), guest: `${root}/${name}`, readOnly: false, outputs: false, inferred: true });
    }
  }
  // dossier accepté en cours de session (request_cowork_directory) : Cowork donne son chemin exact dans le Linux isolé
  // (« Folder connected: C:\…\Downloads … this folder appears at /sessions/x/mnt/Downloads ») ; il prime sur la déduction
  if (sandbox) {
    const norm = p => String(p).replace(/[\\/]+/g, '/').replace(/\/$/, '').toLowerCase();
    for (const c of connectedFolders(messages)) {
      const old = sandbox.mounts.find(m => norm(m.host) === norm(c.host));
      if (old) { if (old.inferred) { old.guest = c.guest; delete old.inferred; } continue; }
      sandbox.mounts.push({ host: c.host, guest: c.guest, readOnly: false, outputs: false });
    }
  }
  // « Working directory: » : OpenCode (bloc <env>), branché ici directement ou par un routeur (issue #5)
  const cwd = outputs || line(sys, /^\s*-?\s*Primary working directory:\s*(.+)$/m) || line(sys, /^\s*Working directory:\s*(.+)$/m) || fallbackCwd;
  const plat = line(sys, /^\s*-?\s*Platform:\s*(win32|darwin|linux)\b/m)
    || (['win32', 'darwin'].includes(process.platform) ? process.platform : 'linux');
  const git = sys.match(/Is a git repository:\s*(true|false)/) || sys.match(/Is directory a git repo:\s*(yes|no)/);
  return {
    cwd,
    platform: plat,
    shell: line(sys, /^\s*-?\s*Shell:\s*([^\s;(]+)/m),                    // « bash », « zsh », « PowerShell »…
    osVersion: line(sys, /^\s*-?\s*OS Version:\s*(.+)$/m),
    isGit: git ? git[1] === 'true' || git[1] === 'yes' : false,
    branch: sys.match(/gitStatus:[\s\S]*?Current branch:\s*(\S+)/)?.[1] || null,
    extraDirs: extraDirsOf(sys),
    pathMod: plat === 'win32' ? 'win32' : 'posix',
    ...(sandbox ? { sandbox } : {}),
  };
}

// ── System-reminders ──

const REMINDER_RE = /<system-reminder>([\s\S]*?)(?:<\/system-reminder>|$)/g;

/** Retire tous les blocs <system-reminder>…</system-reminder> (un bloc non fermé court jusqu'à la fin). */
export function splitReminders(text) {
  const reminders = [];
  const clean = String(text ?? '').replace(REMINDER_RE, (_, inner) => { reminders.push(inner.trim()); return ''; });
  return { clean: clean.replace(/\n{3,}/g, '\n\n').trim(), reminders };
}

// Types de fichiers d'instructions gardés (libellés exacts de Claude Code 2.1.207). Tout le reste est exclu :
// auto-mémoire, règles de l'organisation, instructions globales de l'utilisateur, types inconnus.
const KEPT_TYPES = new Set([
  'project instructions, checked into the codebase',
  "user's private project instructions, not checked in",
]);
const CONTEXT_HEAD = "As you answer the user's questions, you can use the following context:";
const SECTION_RE = /^# (claudeMd|userEmail|attachedProject|currentDate|[a-z]+(?:[A-Z][a-z0-9]*)+)[ \t]*$/;
const FILE_RE = /^Contents of (.+) \(([^()]+)\):[ \t]*$/;

// Sections « # clé » du rappel de contexte → { clé: texte }.
function sectionsOf(text) {
  const body = String(text ?? '').split(/\n[ \t]*IMPORTANT: this context may or may not be relevant/)[0];
  const out = {};
  let key = null;
  for (const l of body.split(/\r?\n/)) {
    const m = l.match(SECTION_RE);
    if (m) { key = m[1]; out[key] = []; continue; }
    if (key) out[key].push(l);
  }
  for (const k of Object.keys(out)) out[k] = out[k].join('\n').trim();
  return out;
}

// Fichiers « Contents of <chemin> (<type>): » d'une section claudeMd.
function filesOf(section) {
  const files = [];
  let cur = null;
  for (const l of String(section ?? '').split(/\r?\n/)) {
    const m = l.match(FILE_RE);
    if (m) { cur = { path: m[1].trim(), type: m[2].trim(), lines: [] }; files.push(cur); continue; }
    if (cur) cur.lines.push(l);
  }
  return files.map(f => ({ path: f.path, type: f.type, body: f.lines.join('\n').trim() }));
}

/**
 * Rappel de contexte de Claude Code (« As you answer the user's questions… »).
 * files : seulement les CLAUDE.md du projet (types gardés) ; date : AAAA-MM-JJ ; email : vrai si un e-mail figurait (jeté).
 */
export function parseContextReminder(text) {
  const s = sectionsOf(String(text ?? '').replace(CONTEXT_HEAD, ''));
  const files = filesOf(s.claudeMd).filter(f => KEPT_TYPES.has(f.type) && f.body);
  const date = (s.currentDate || '').match(/Today's date is\s+(.+?)\.?\s*$/m)?.[1]?.trim() || null;
  return { files, date, email: 'userEmail' in s };
}

// ── Nettoyage d'un message user ──

const INTERRUPT_RE = /\[Request interrupted by user(?: for tool use)?\]/g;
const CONTINUATION_HEAD = 'This session is being continued from a previous conversation that ran out of context.';
const CONTINUE_PARA = 'Continue the conversation from where it left off';
export const CONTINUE_FR = 'Continue la tâche en cours là où tu t\'es arrêté, sans poser de question.';
const MARKER_RE = /\[fs-gw:([A-Za-z0-9_-]{6,40})\]/;

// Rappel → note française, ou null (jeté). Le rappel de contexte est traité à part.
function reminderNote(r) {
  let m = r.match(/^Note: (.+?) was modified, either by the user or by a linter/);
  if (m) return `Fichier modifié hors de la conversation : ${m[1]} (relis-le avant de le modifier).`;
  m = r.match(/^The user selected the lines (\d+) to (\d+) from (.+?):\n([\s\S]*?)(?:\n\nThis may or may not be related to the current task\.?)?\s*$/);
  if (m) {
    const sel = m[4].trim();
    return `Sélection de l'utilisateur : ${m[3]}, lignes ${m[1]} à ${m[2]}.` + (sel && sel.length <= 4000 ? '\n' + sel : '');
  }
  m = r.match(/^The user opened the file (.+?) in the IDE\./);
  if (m) return `Fichier ouvert dans l'éditeur : ${m[1]}.`;
  return null;                                                             // skills, agents, todos, MCP, mode plan, hooks…
}

// Commandes locales de Claude Code et de l'app Claude (réglages, affichage) : jamais pour le modèle, arguments compris.
// Vu en vrai : changer de modèle dans l'app laissait « claude-fs-sol-6-2 » en tête du message suivant.
const LOCAL_COMMANDS = /^\/?(?:model|clear|compact|config|settings|cost|usage|context|help|status|theme|mcp|permissions|login|logout|doctor|effort|fast|resume|rename|export|keybindings|vim|terminal-setup|statusline|hooks|agents|ide|plugins?|privacy-settings|release-notes|upgrade|exit|quit|add-dir|output-style|sandbox|memory|tasks|todos)$/i;

// Balises de commande de Claude Code : on garde les arguments et le prompt développé qui suit, rien d'autre ;
// sauf pour une commande locale (réponse affichée par Claude Code lui-même) : rien du tout.
function stripCommandTags(t) {
  t = t.replace(/<command-name>\s*([^<]*?)\s*<\/command-name>([\s\S]*?)<command-args>[\s\S]*?<\/command-args>/g,
    (all, name, mid) => (LOCAL_COMMANDS.test(name) ? `<command-name>${name}</command-name>${mid}` : all));
  if (/<local-command-(?:stdout|stderr|caveat)>/.test(t)) t = t.replace(/<command-args>[\s\S]*?<\/command-args>/g, '');
  return t
    .replace(/<(command-name|command-message|local-command-stdout|local-command-stderr|local-command-caveat|task-notification)>[\s\S]*?<\/\1>/g, '')
    .replace(/<command-args>([\s\S]*?)<\/command-args>/g, '$1')
    .replace(/<bash-input>([\s\S]*?)<\/bash-input>/g, (_, c) => `(Commande lancée par l'utilisateur : ${c.trim()})`)
    .replace(/<bash-(stdout|stderr)>([\s\S]*?)<\/bash-\1>/g, (_, k, c) => c.trim() ? `${k === 'stdout' ? 'Sortie' : 'Erreurs'} :\n${c.trim()}` : '');
}

// Résumé de compaction : retiré ; on ne garde que ce qui suit le paragraphe « Continue the conversation… ».
function afterContinuation(t) {
  const i = t.lastIndexOf(CONTINUE_PARA);
  if (i < 0) return { rest: '', wantsContinue: false };
  const end = t.indexOf('\n\n', i);
  return { rest: end < 0 ? '' : t.slice(end).trim(), wantsContinue: true };
}

function claudeMdOf(files) {
  if (!files.length) return null;
  const text = files.map(f => f.body).join('\n\n');
  return { text, hash: crypto.createHash('sha1').update(text).digest('hex'), paths: files.map(f => f.path) };
}

/**
 * Nettoie le contenu d'un message user de Claude Code (chaîne ou blocs). Les tool_result sont ignorés ici.
 * @returns {{text:string, images:{media_type:string,data:string}[], notes:string[], interrupted:boolean, marker:string|null,
 *   isContinuation:boolean, claudeMd:import('./types.js').ClaudeMd|null, date:string|null}}
 */
export function cleanUserContent(content) {
  const blocks = typeof content === 'string' ? [{ type: 'text', text: content }] : (Array.isArray(content) ? content : []);
  const out = { text: '', images: [], notes: [], interrupted: false, marker: null, isContinuation: false, claudeMd: null, date: null };
  const texts = [], files = [];
  let wantsContinue = false;
  for (const b of blocks) {
    if (b?.type === 'image' && b.source?.type === 'base64' && b.source.data) {
      out.images.push({ media_type: b.source.media_type || 'image/png', data: b.source.data });
      continue;
    }
    // PDF joint au message : envoyé avec les images (Files v2), le modèle le lit
    if (b?.type === 'document' && b.source?.type === 'base64' && b.source.data) {
      out.images.push({ media_type: b.source.media_type || 'application/pdf', data: b.source.data, name: b.title || null });
      continue;
    }
    if (b?.type === 'document') { texts.push('[document PDF non transmis]'); continue; }
    if (b?.type !== 'text' || typeof b.text !== 'string') continue;
    const { clean, reminders } = splitReminders(b.text);
    for (const r of reminders) {
      if (r.startsWith(CONTEXT_HEAD)) {
        const c = parseContextReminder(r);
        files.push(...c.files);
        out.date = c.date || out.date;
        continue;
      }
      const note = reminderNote(r);
      if (note) out.notes.push(note);
    }
    let t = stripCommandTags(clean);
    // /goal activé dans Claude Code : sa consigne anglaise → la nôtre, qui demande de vérifier avec les outils et de finir
    // par la ligne d'état « 🎯 atteint / pas encore / impossible » (lue par le vérificateur, voir hookCheck)
    const goalStart = goalStartFromClaudeCode(t);
    if (goalStart) t = goalStart;
    const t0 = t;
    t = t.replace(INTERRUPT_RE, '');
    if (t !== t0) out.interrupted = true;
    t = t.trim();
    if (t.startsWith(CONTINUATION_HEAD)) {
      out.isContinuation = true;
      out.marker = t.match(MARKER_RE)?.[1] || out.marker;
      const a = afterContinuation(t);
      wantsContinue = wantsContinue || a.wantsContinue;
      t = a.rest;
    }
    if (t) texts.push(t);
  }
  out.text = texts.join('\n\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!out.text && wantsContinue) out.text = CONTINUE_FR;
  out.claudeMd = claudeMdOf(files);
  return out;
}

// ── Préambule du 1er message d'un chat France Student ──

const CLAUDE_MD_MAX = 6000;
// Lignes de CLAUDE.md jamais transmises : propres à Claude Code, ou qui feraient échouer assertClean (outbound.js).
const CLAUDE_MD_DROP = /Claude Code|subagent|sous-agent|\bskills?\b|\bMCP\b|\b(TodoWrite|Task|Agent)\b/i;
const CLAUDE_MD_DROP_EXACT = /<system-reminder|<command-|<tool_use_error|x-anthropic-billing-header|\b(NotebookEdit|WebFetch|SendMessage|ExitPlanMode)\b|`(Read|Edit|Write|Bash|Grep|Glob|Agent|Task|Skill)`/;

/** CLAUDE.md filtré et coupé (≤ 6 000 caractères, sur une fin de ligne) ; '' s'il ne reste rien. */
export function claudeMdExcerpt(md) {
  const text = typeof md === 'string' ? md : (md?.text || '');
  const kept = text.split(/\r?\n/).filter(l => !CLAUDE_MD_DROP.test(l) && !CLAUDE_MD_DROP_EXACT.test(l)).join('\n')
    .replace(/\n{3,}/g, '\n\n').trim();
  if (kept.length <= CLAUDE_MD_MAX) return kept;
  const cut = kept.slice(0, CLAUDE_MD_MAX);
  const nl = cut.lastIndexOf('\n');
  return (nl > CLAUDE_MD_MAX / 2 ? cut.slice(0, nl) : cut).trimEnd() + '\n[…]';
}

function osLabel(env) {
  if (env.platform === 'darwin') return 'macOS';
  if (env.platform === 'linux') return 'Linux';
  return (env.osVersion || '').replace(/\s+\d+(?:\.\d+)+\s*$/, '').trim() || 'Windows';
}

function frDate(d) {
  if (d == null || d === '') return null;
  const m = String(d).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[3]}/${m[2]}/${m[1]}`;
  const t = new Date(d);
  return isNaN(t) ? null : t.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

const samePath = (a, b, win) => {
  const n = p => { const s = String(p).replace(/[\\/]+/g, '/').replace(/\/$/, ''); return win ? s.toLowerCase() : s; };
  return n(a) === n(b);
};

export function shellLine(env, shellTool) {
  if (env.sandbox && shellTool) {                                       // Cowork : commandes dans un Linux isolé, dossiers montés ailleurs
    const win = env.platform === 'win32';
    const here = env.sandbox.mounts.find(m => samePath(m.host, env.cwd, win));
    const others = env.sandbox.mounts.filter(m => m !== here).map(m => `${m.host} = ${m.guest}${m.readOnly ? ' (lecture seule)' : ''}`);
    return 'Les commandes de run_command s\'exécutent dans un Linux isolé (bash, syntaxe POSIX), pas directement sur ce PC : '
      + `le dossier de travail y est ${here ? here.guest : 'monté sous /sessions'}, et chaque commande repart de ce dossier.`
      + (others.length ? ` Autres dossiers vus depuis les commandes : ${others.join(' ; ')}.` : '')
      + ' Pour lire ou écrire un fichier, préfère read_file, write_file et edit_file avec le chemin du PC.';
  }
  if (shellTool === 'PowerShell') return 'Les commandes de run_command s\'exécutent dans PowerShell.';
  if (shellTool === 'Bash') {
    return env.platform === 'win32'
      ? 'Les commandes de run_command s\'exécutent dans bash (Git pour Windows) : syntaxe POSIX.'
      : `Les commandes de run_command s'exécutent dans ${/^[a-z]+$/.test(env.shell || '') ? env.shell : 'bash'} : syntaxe POSIX.`;
  }
  return 'run_command n\'est pas disponible dans cette session.';
}

/**
 * Préambule français du 1er message d'un chat neuf (se termine par « ---\n », le texte de l'utilisateur suit).
 * Aucun mot propre à Claude Code (vérifié par assertClean). CLAUDE.md : seulement pour un modèle Anthropic, ou forceClaudeMd.
 * opts : { sid, claudeMd, provider, shellTool, date, forceClaudeMd, bare } ; bare → étiquette seule (« [ab12·cc] »).
 */
export function preamble(env, { sid, claudeMd = null, provider = 'anthropic', shellTool = 'Bash', date = null, forceClaudeMd = false, bare = false, claudeTools = '', memory = '', todos = false, ask = false } = {}) {
  const head = tag(sid || '0000', 'cc');
  if (bare) return head;
  const e = env || {};
  const git = e.isGit ? 'dépôt git' + (e.branch ? `, branche ${e.branch}` : '') : 'pas de dépôt git';
  const lines = [`${head}Contexte : dossier de travail ${e.cwd} (${osLabel(e)}, ${git}). Les chemins relatifs partent de ce dossier.`];
  const extra = (e.extraDirs || []).filter(d => !samePath(d, e.cwd, e.platform === 'win32'));
  if (extra.length) lines.push(`Autres dossiers accessibles : ${extra.join(', ')}.`);
  lines.push(shellLine(e, shellTool));
  const d = frDate(date);
  if (d) lines.push(`Date : ${d}.`);
  const md = (provider === 'anthropic' || forceClaudeMd) ? claudeMdExcerpt(claudeMd) : '';
  if (md) lines.push(`[Consignes du projet (CLAUDE.md, extrait) :\n${md}]`);
  if (memory) lines.push(memory);                                    // notes de mémoire (--fs-memoire, gateway/memory.js), déjà mises en forme
  if (todos) lines.push(TODO_PREF);
  if (ask) lines.push(ASK_PREF);                                      // question + options → menu à choix de l'app (gateway/askuser.js)                                  // liste « - [ ] » → panneau des tâches de l'app (gateway/todos.js)
  if (claudeTools) lines.push(claudeTools);                          // claude-tool : MCP, Agent, WebFetch… (toolmap.js)
  // Ligne vide (pas de « --- » : collé sous le texte, le site l'affichait comme un TITRE géant, vu en vrai)
  return lines.join('\n') + '\n\n';
}
