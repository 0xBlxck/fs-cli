// Commandes « fs-cli claude » (passerelle + vrai Claude Code branché dessus) et « fs-cli gateway » (passerelle seule),
// spécification § 4. La passerelle elle-même (src/gateway/index.js) est chargée à l'exécution seulement.
// Tout ce qui touche au système (processus, terminal, réseau) passe par `io`, remplaçable en test.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import util from 'node:util';
import { spawn as nodeSpawn, spawnSync } from 'node:child_process';
import { HOME_DIR, cfg, saveCfgKeys } from '../config.js';
import { createModels } from './models.js';
import { prepareClaudeHome } from './claudehome.js';
import { quotaState } from './recover.js';
import { chatLine, pickChats, isChatId, pluginFiles, chatDetails, displayTitle } from './fschats.js';

const GW_DIR = () => path.join(HOME_DIR, 'gateway');
/** Dossier Claude Code de fs claude (CLAUDE_CONFIG_DIR) : ses sessions à part de celles du vrai Claude Code. */
export const CLAUDE_HOME = () => path.join(HOME_DIR, 'claude-home');
export const logFile = () => path.join(GW_DIR(), 'gateway.log');
const DEFAULT_GATEWAY_PORT = 8787;

const NO_SESSION = 'Pas de session France Student : lance d\'abord fs-cli --login.';
const NOT_FOUND = 'Claude Code est introuvable. Installe-le (npm i -g @anthropic-ai/claude-code ou https://code.claude.com), puis relance fs-cli claude.';

// ── Arguments ─────────────────────────────────────────────────────────────────

/** Options --fs-* lues par FS-CLI (tout le reste part tel quel à Claude Code). */
const FS_FLAGS = {
  '--fs-projet': { key: 'project', type: 'string' },
  '--fs-web': { key: 'web', type: 'bool' },
  '--fs-memoire': { key: 'memory', type: 'bool' },
  '--fs-claude-md': { key: 'claudeMd', type: 'bool' },
  '--fs-retour': { key: 'rewind', type: 'enum', values: ['auto', 'note', 'chat'] },
  '--fs-sous-agents': { key: 'subagents', type: 'int', min: 0, max: 50 },
  '--fs-flux': { key: 'flows', type: 'int', min: 1, max: 20 },
  '--fs-demander': { key: 'ask', type: 'bool' },
  '--fs-port': { key: 'port', type: 'int', min: 1, max: 65535 },
  '--fs-nouveau-jeton': { key: 'newToken', type: 'bool' },
  '--fs-journal': { key: 'journal', type: 'bool' },
  '--fs-debug': { key: 'debug', type: 'bool' },
  '--fs-mcp': { key: 'mcp', type: 'bool' },
  '--fs-conversation': { key: 'chat', type: 'string' },
  '--fs-conversations': { key: 'pickChat', type: 'bool' },
  '--fs-historique': { key: 'history', type: 'enum', values: ['separe', 'commun'] },
};

/** Lancement avec un GPT : vu en vrai (Discord), ils refusent souvent de travailler comme agent dans Claude Code. */
export const GPT_WARNING = name => `⚠ ${name || 'Ce modèle GPT'} refuse souvent de travailler comme agent dans Claude Code (fichiers non créés, « je ne peux pas »). `
  + 'Pour un agent fiable : fs claude --model sonnet (ou opus, haiku), ou /model dans Claude Code.\n';

/** Valeurs par défaut des options de la passerelle (opts de createGateway / startGateway). */
export const FS_DEFAULTS = Object.freeze({
  project: null, web: false, memory: false, claudeMd: false, rewind: 'auto', subagents: 3, flows: 3,
  ask: false, port: null, newToken: false, journal: false, debug: false, mcp: true, chat: null, pickChat: false, history: 'separe',
});

function readValue(spec, flag, raw) {
  if (spec.type === 'bool') {
    if (raw === undefined) return { value: true };
    if (/^(1|true|on|oui|yes)$/i.test(raw)) return { value: true };
    if (/^(0|false|off|non|no)$/i.test(raw)) return { value: false };
    return { error: `Valeur invalide pour ${flag} : « ${raw} » (on ou off).` };
  }
  if (raw === undefined || raw === '' || raw.startsWith('--')) return { error: `L'option ${flag} attend une valeur.` };
  if (spec.type === 'string') return { value: raw };
  if (spec.type === 'enum') return spec.values.includes(raw) ? { value: raw } : { error: `Valeur invalide pour ${flag} : « ${raw} » (${spec.values.join(', ')}).` };
  const n = Number(raw);
  if (!Number.isInteger(n) || n < spec.min || n > spec.max) return { error: `Valeur invalide pour ${flag} : « ${raw} » (nombre entier de ${spec.min} à ${spec.max}).` };
  return { value: n };
}

/** Valeur d'une option de Claude Code dans ses arguments (« --model x » ou « --model=x »), avant « -- ». */
function claudeOption(rest, name) {
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === '--') break;
    if (a === name) return rest[i + 1] ?? '';
    if (a.startsWith(name + '=')) return a.slice(name.length + 1);
  }
  return null;
}

/**
 * Sépare les options de FS-CLI (--fs-*) de celles de Claude Code.
 * → { fs: { ...FS_DEFAULTS, errors: string[], claudeModel: string|null, claudeSettings: string|null }, rest: string[] }
 * « -- » et tout ce qui le suit partent tels quels à Claude Code (« -- » compris, pour qu'il ne lise pas la suite comme des options).
 */
export function splitArgs(argv) {
  const out = { ...FS_DEFAULTS, errors: [] };
  const rest = [];
  const list = Array.isArray(argv) ? argv.map(String) : [];
  for (let i = 0; i < list.length; i++) {
    const a = list[i];
    if (a === '--') { rest.push(...list.slice(i)); break; }
    if (!a.startsWith('--fs-')) { rest.push(a); continue; }
    const eq = a.indexOf('=');
    const flag = eq < 0 ? a : a.slice(0, eq);
    const spec = FS_FLAGS[flag];
    if (!spec) { out.errors.push(`Option inconnue : ${flag} (options de FS-CLI : ${Object.keys(FS_FLAGS).join(', ')}).`); continue; }
    let raw = eq < 0 ? undefined : a.slice(eq + 1);
    if (raw === undefined && spec.type !== 'bool') raw = list[++i];
    const r = readValue(spec, flag, raw);
    if (r.error) out.errors.push(r.error);
    else out[spec.key] = r.value;
  }
  out.claudeModel = claudeOption(rest, '--model');
  out.claudeSettings = claudeOption(rest, '--settings');
  return { fs: out, rest };
}

// ── Réglages enregistrés (--fs-garder / --fs-oublier) ─────────────────────────

/** Options jamais enregistrées (ponctuelles). */
const NOT_KEPT = new Set(['--fs-journal', '--fs-nouveau-jeton', '--fs-conversation', '--fs-conversations']);
/** Options de Claude Code enregistrables (avec leur valeur) : le reste (-p, -c, --resume…) est propre à une exécution. */
const CC_KEPT = ['--model', '--permission-mode'];
const flagOf = a => { const eq = a.indexOf('='); return eq < 0 ? a : a.slice(0, eq); };
/** l'option prend-elle l'argument suivant comme valeur ? (« --model x », pas « --model=x » ni « --fs-web ») */
const takesNext = a => !a.includes('=') && (FS_FLAGS[flagOf(a)] ? FS_FLAGS[flagOf(a)].type !== 'bool' : CC_KEPT.includes(flagOf(a)));
export const showArgs = list => list.map(a => (/[\s"]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a)).join(' ');

/** Options de argv à enregistrer : les --fs-* (sauf ponctuelles) et --model / --permission-mode, avec leur valeur, avant « -- ». */
export function keptArgs(argv) {
  const list = (argv || []).map(String), out = [];
  for (let i = 0; i < list.length; i++) {
    const a = list[i];
    if (a === '--') break;
    const f = flagOf(a);
    if (!FS_FLAGS[f] && !CC_KEPT.includes(f)) continue;
    const v = takesNext(a) ? list[++i] : undefined;
    if (NOT_KEPT.has(f) || (takesNext(a) && v === undefined)) continue;
    out.push(a, ...(v !== undefined ? [v] : []));
  }
  return out;
}

/** Réglages enregistrés placés devant ce qui est tapé ; une option tapée remplace la même option enregistrée.
 *  claude=false (fs-cli gateway) : seulement les --fs-*. */
export function withSaved(saved, argv, { claude = true } = {}) {
  const list = (argv || []).map(String);
  const end = list.indexOf('--');
  const typed = new Set((end < 0 ? list : list.slice(0, end)).map(flagOf));
  const out = [];
  const s = (saved || []).map(String);
  for (let i = 0; i < s.length; i++) {
    const a = s[i], f = flagOf(a);
    const v = takesNext(a) ? s[++i] : undefined;
    if (!FS_FLAGS[f] && !(claude && CC_KEPT.includes(f))) continue;
    if (NOT_KEPT.has(f) || typed.has(f)) continue;
    out.push(a, ...(v !== undefined ? [v] : []));
  }
  return [...out, ...list];
}

const savedDefaults = () => (Array.isArray(cfg.claudeDefaults) ? cfg.claudeDefaults.map(String) : []);

/** --fs-garder / --fs-oublier, puis réglages enregistrés ajoutés. → { argv } ou { done } */
async function applySaved(h, argv, { claude = true } = {}) {
  const list = (argv || []).map(String);
  const end = list.indexOf('--');
  const head = end < 0 ? list : list.slice(0, end);
  const keep = head.includes('--fs-garder'), forget = head.includes('--fs-oublier');
  const clean = list.filter((a, i) => !((end < 0 || i < end) && (a === '--fs-garder' || a === '--fs-oublier')));
  if ((keep || forget) && !claude) return { done: await h.fail(2, 'Les réglages s\'enregistrent avec fs-cli claude --fs-garder (ils servent aussi à fs-cli gateway).') };
  if (forget) {
    h.saveDefaults([]);
    h.err('Réglages de fs-cli claude effacés : retour aux options par défaut.\n');
    if (!keep) return { done: await h.exit(0) };
  }
  if (keep) {
    const k = keptArgs(clean);
    if (!k.length) {
      const cur = h.savedDefaults();
      h.out(cur.length ? `Réglages enregistrés : ${showArgs(cur)}\n(fs-cli claude --fs-oublier pour les effacer)\n`
        : 'Aucun réglage enregistré. Exemple : fs-cli claude --fs-garder --model gpt-6-astra --fs-projet "Mon projet" --permission-mode acceptEdits\n');
      return { done: await h.exit(0) };
    }
    const chk = splitArgs(k);
    if (chk.fs.errors.length) return { done: await h.fail(2, chk.fs.errors.join('\n')) };
    h.saveDefaults(k);
    h.err(`Réglages enregistrés : ${showArgs(k)}\nLa prochaine fois, « fs-cli claude » suffit (--fs-oublier pour les effacer).\n`);
    return { argv: clean };
  }
  const saved = h.savedDefaults();
  const merged = withSaved(saved, clean, { claude });
  const used = merged.slice(0, merged.length - clean.length);
  if (used.length) h.err(`Réglages enregistrés : ${showArgs(used)}  (--fs-oublier pour les effacer)\n`);
  return { argv: merged };
}

// ── Reprendre une conversation France Student (--fs-conversation / --fs-conversations) ──

export { chatLine };

/**
 * Conversation France Student à reprendre. → null (nouvelle conversation), { id, title } ou { error }.
 * o.chat : id, ou mot du titre ; o.pickChat : liste et choix au clavier. projectId : seulement les conversations de ce projet.
 */
export async function chooseChat(h, o, projectId = null) {
  if (!o.chat && !o.pickChat) return null;
  const want = String(o.chat || '').trim();
  if (isChatId(want)) return { id: want.toLowerCase(), title: '' };
  if (!want && h.isTTY && typeof h.pick === 'function') return pickMenu(h, projectId);   // menu à flèches (projets, puis conversations)
  let list = null;
  try { list = projectId ? await h.projectChats(projectId) : await h.recentChats(50); } catch {}
  if (!Array.isArray(list)) return { error: 'Impossible de lire tes conversations France Student (réessaie, ou vérifie ta connexion avec fs-cli --login).' };
  let cands = pickChats(list, want, 1000);
  if (want) {
    if (!cands.length) return { error: `Aucune conversation France Student${projectId ? ' de ce projet' : ''} n'a « ${want} » dans son titre.` };
    if (cands.length === 1) return { id: cands[0].id, title: cands[0].title || '' };
  }
  if (!cands.length) return { error: `Aucune conversation France Student${projectId ? ' dans ce projet' : ''}.` };
  cands = cands.slice(0, 30);
  if (!h.isTTY) return { error: `Plusieurs conversations possibles : choisis avec --fs-conversation <id>.\n${cands.map((c, i) => chatLine(c, i, { withId: true })).join('\n')}` };
  h.err(`Conversations France Student${projectId ? ' du projet' : ' récentes'} :\n${cands.map((c, i) => chatLine(c, i)).join('\n')}\n`);
  const a = String((await h.ask('Numéro à reprendre (Entrée = nouvelle conversation) : ')) ?? '').trim();
  if (!a) return null;
  const n = Number(a);
  if (!Number.isInteger(n) || n < 1 || n > cands.length) return { error: `Numéro invalide : « ${a} ».` };
  return { id: cands[n - 1].id, title: cands[n - 1].title || '' };
}

/**
 * Menu à flèches du lancement : tes projets France Student (ou « toutes les conversations »), puis leurs conversations,
 * 5 lignes visibles qui défilent. Échap sur les conversations revient aux projets ; Échap sur les projets = nouvelle conversation.
 */
async function pickMenu(h, projectId = null) {
  const fail = { error: 'Impossible de lire tes conversations France Student (réessaie, ou vérifie ta connexion avec fs-cli --login).' };
  let projects = [];
  if (!projectId) { try { projects = (await h.projects()) || []; } catch {} }
  for (;;) {
    let pid = projectId, pname = '';
    if (!projectId && projects.length) {
      const items = [{ label: 'Toutes mes conversations récentes', description: 'tous projets' }, ...projects.map(p => ({ label: `📁 ${p.name || 'sans nom'}`, description: 'projet' }))];
      const i = await h.pick({ title: 'Reprendre une conversation France Student : où chercher ?', items, hint: '↑↓ défiler · Entrée choisir · Échap nouvelle conversation' });
      if (i == null) return null;
      if (i > 0) { pid = projects[i - 1].id; pname = projects[i - 1].name || ''; }
    }
    let list = null;
    try { list = pid ? await h.projectChats(pid) : await h.recentChats(50); } catch {}
    if (!Array.isArray(list)) return fail;
    const cands = pickChats(list, '', 1000);
    const items = [{ label: '＋ Nouvelle conversation' }, ...cands.map(c => ({ label: displayTitle(c), description: chatDetails(c) }))];
    const back = !projectId && projects.length;
    const j = await h.pick({ title: pname ? `Conversations du projet « ${pname} » (${cands.length})` : `Conversations récentes (${cands.length})`, items,
      hint: `↑↓ défiler · Entrée choisir · Échap ${back ? 'retour aux projets' : 'nouvelle conversation'}` });
    if (j == null) { if (back) continue; return null; }
    if (j === 0) return null;
    return { id: cands[j - 1].id, title: cands[j - 1].title || '' };
  }
}

/** Plugin de session (commandes /fs:conversations et /fs:reprendre) écrit dans ~/.fs-cli/gateway/claude-plugin ; null en cas d'échec. */
function writePlugin() {
  const dir = path.join(GW_DIR(), 'claude-plugin');
  try {
    let version = '0.0.0';
    try { version = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version || version; } catch {}
    for (const [rel, text] of Object.entries(pluginFiles(version))) {
      const f = path.join(dir, rel);
      fs.mkdirSync(path.dirname(f), { recursive: true });
      if (defaultRead(f) !== text) fs.writeFileSync(f, text);
    }
    return dir;
  } catch { return null; }
}

async function askLine(q) {
  const rl = (await import('node:readline')).createInterface({ input: process.stdin, output: process.stderr });
  try { return await new Promise(resolve => { rl.question(q, resolve); rl.once('close', () => resolve(null)); }); }
  finally { rl.close(); }
}

// ── Recherche de Claude Code ──────────────────────────────────────────────────

/** Variable d'environnement sans tenir compte de la casse sous Windows (Path, PATH…). */
function envGet(env, name, win) {
  if (!win) return env[name];
  const k = Object.keys(env).find(x => x.toUpperCase() === name.toUpperCase());
  return k === undefined ? undefined : env[k];
}

const defaultIsFile = p => { try { return fs.statSync(p).isFile(); } catch { return false; } };
const defaultIsExec = p => { try { fs.accessSync(p, fs.constants.X_OK); return defaultIsFile(p); } catch { return false; } };
const defaultRead = p => { try { return fs.readFileSync(p, 'utf8'); } catch { return ''; } };

/** Programme réellement lancé par le claude.cmd de npm : l'exe (ou l'ancien cli.js, lancé avec node). null si rien de connu. */
function behindCmd(cmdFile, { isFile, readFile, execPath }) {
  const P = path.win32, dir = P.dirname(cmdFile);
  const text = readFile(cmdFile) || '';
  const named = [...text.matchAll(/"%~?dp0%?\\?([^"%]+?\.(?:exe|c?js|mjs))"/gi)].map(m => P.join(dir, m[1]));
  const pkg = P.join(dir, 'node_modules', '@anthropic-ai', 'claude-code');
  const exes = [...named.filter(f => /\.exe$/i.test(f)), P.join(pkg, 'bin', 'claude.exe')];
  for (const f of exes) if (isFile(f)) return { cmd: f, isCmd: false, args: [] };
  const scripts = [...named.filter(f => /\.(?:c?js|mjs)$/i.test(f)), P.join(pkg, 'cli.js')];
  for (const f of scripts) if (isFile(f)) return { cmd: execPath, isCmd: false, args: [f] };
  return null;
}

/**
 * Trouve l'exécutable de Claude Code. → { cmd, isCmd, args } | null (args = arguments à placer avant ceux de l'utilisateur).
 * Windows : claude.exe dans le PATH, sinon l'exe caché derrière claude.cmd (npm), sinon ~/.local/bin/claude.exe ;
 * claude.cmd lui-même seulement en dernier recours (isCmd : lancé par cmd.exe, qui interprète % ^ & dans -p).
 * macOS / Linux : claude dans le PATH, puis les emplacements des installateurs (~/.local/bin, ~/.claude/local, Homebrew).
 * options (tests) : { platform, home, isFile, isExec, readFile, execPath }.
 */
export function findClaude(env = process.env, { platform = process.platform, home = os.homedir(), isFile = defaultIsFile,
  isExec = null, readFile = defaultRead, execPath = process.execPath } = {}) {
  const win = platform === 'win32';
  const P = win ? path.win32 : path.posix;
  const dirs = String(envGet(env || {}, 'PATH', win) || '').split(win ? ';' : ':')
    .map(d => d.trim().replace(/^"(.*)"$/, '$1')).filter(Boolean);
  if (win) {
    for (const d of dirs) { const f = P.join(d, 'claude.exe'); if (isFile(f)) return { cmd: f, isCmd: false, args: [] }; }
    let lastResort = null;
    for (const d of dirs) {
      const f = P.join(d, 'claude.cmd');
      if (!isFile(f)) continue;
      const real = behindCmd(f, { isFile, readFile, execPath });
      if (real) return real;
      lastResort ||= { cmd: f, isCmd: true, args: [] };
    }
    const local = P.join(home, '.local', 'bin', 'claude.exe');
    if (isFile(local)) return { cmd: local, isCmd: false, args: [] };
    return lastResort;
  }
  const exec = isExec || (isFile === defaultIsFile ? defaultIsExec : isFile);
  const extra = [P.join(home, '.local', 'bin'), P.join(home, '.claude', 'local'),
    ...(platform === 'darwin' ? ['/opt/homebrew/bin'] : []), '/usr/local/bin'];
  for (const d of [...dirs, ...extra]) { const f = P.join(d, 'claude'); if (exec(f)) return { cmd: f, isCmd: false, args: [] }; }
  return null;
}

/** Quote un argument pour cmd.exe (règles MSVCRT), comme src/mcp.js : seulement pour le dernier recours claude.cmd. */
function quoteWin(s) {
  s = String(s);
  if (s === '') return '""';
  if (!/[\s"&|<>^()%!,;=]/.test(s)) return s;
  return '"' + s.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1') + '"';
}

/** « claude --version » (5 s au plus) → texte de la version, ou null. */
export function claudeVersion(bin, { timeout = 5000 } = {}) {
  try {
    const r = bin.isCmd
      ? spawnSync([bin.cmd, '--version'].map(quoteWin).join(' '), { shell: true, timeout, encoding: 'utf8', windowsHide: true })
      : spawnSync(bin.cmd, [...(bin.args || []), '--version'], { timeout, encoding: 'utf8', windowsHide: true });
    return String(r.stdout || '').trim().split(/\r?\n/)[0] || null;
  } catch { return null; }
}

/** Version prévue par la passerelle (reconnaissance des requêtes internes faite sur 2.1.207). */
export const testedVersion = v => /\b2\.1\.2\d\d\b/.test(String(v || ''));

// ── Environnement de Claude Code ──────────────────────────────────────────────

/** Variables retirées de l'environnement de Claude Code (elles contourneraient la passerelle, ou sont des secrets de FS-CLI). */
const REMOVED_ENV = ['ANTHROPIC_API_KEY', 'ANTHROPIC_SMALL_FAST_MODEL', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY', 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC', 'CLAUDE_CODE_OAUTH_TOKEN',
  'FS_SESSION_TOKEN', 'FS_PASSWORD', 'FS_EMAIL', 'FS_SEARCH_API_KEY', 'FS_SEARCH_PROVIDER', 'FS_CLI_BRIDGE'];

/** Modèles annoncés par défaut à Claude Code (alias opus/sonnet/haiku de /model, et une entrée GPT). */
export const CC_MODELS = Object.freeze({
  opus: 'claude-opus-5-5', sonnet: 'claude-sonnet-5-5', haiku: 'claude-haiku-5-5',
  custom: Object.freeze({ id: 'claude-fs/gpt-6-astra', name: 'GPT-6 Astra (France Student)' }),
});

/**
 * Environnement du processus Claude Code : celui de FS-CLI, sans les variables qui contourneraient la passerelle,
 * plus ANTHROPIC_BASE_URL / ANTHROPIC_AUTH_TOKEN vers la passerelle et les réglages du § 4.2.
 * model : id à mettre dans ANTHROPIC_MODEL (ignoré si l'utilisateur passe --model : opts.claudeModel).
 * opts : options de splitArgs, plus models (remplace CC_MODELS) si besoin.
 */
export function childEnv(base, { url, token, model = null, opts = {} } = {}) {
  const set = {
    ANTHROPIC_BASE_URL: url, ANTHROPIC_AUTH_TOKEN: token,
    ...(model && !opts.claudeModel ? { ANTHROPIC_MODEL: model } : {}),
  };
  const m = { ...CC_MODELS, ...(opts.models || {}) };
  Object.assign(set, {
    ANTHROPIC_DEFAULT_OPUS_MODEL: m.opus, ANTHROPIC_DEFAULT_SONNET_MODEL: m.sonnet, ANTHROPIC_DEFAULT_HAIKU_MODEL: m.haiku,
    ANTHROPIC_CUSTOM_MODEL_OPTION: m.custom.id, ANTHROPIC_CUSTOM_MODEL_OPTION_NAME: m.custom.name,
    CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY: '1',
    CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION: 'false', CLAUDE_CODE_ATTRIBUTION_HEADER: '0',
    // auto-mémoire coupée à la source, sauf --fs-memoire : ses tâches de fond (extract_memories, auto_dream) sont alors
    // confiées à France Student dans le fil « mémoire » (gateway/memory.js), et les notes jointes aux conversations
    ...(opts.memory ? {} : { CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' }),
    DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1',
    API_TIMEOUT_MS: '1800000', CLAUDE_CODE_MAX_RETRIES: '4',
  });
  // Windows ne distingue pas la casse des noms de variables : on retire toutes les variantes avant de poser les nôtres
  const drop = new Set([...REMOVED_ENV, ...Object.keys(set)].map(k => k.toUpperCase()));
  const env = {};
  for (const [k, v] of Object.entries(base || {})) if (!drop.has(k.toUpperCase()) && v !== undefined) env[k] = v;
  for (const [k, v] of Object.entries(set)) if (v !== undefined && v !== null) env[k] = String(v);
  return env;
}

// ── Réglages Claude Code de l'utilisateur ─────────────────────────────────────

const BYPASS_ENV = ['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY'];
const truthy = v => v !== undefined && v !== null && v !== false && !/^(|0|false|off|no)$/i.test(String(v).trim());

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, '')); } catch { return null; }
}

/** Règle d'autorisation sans restriction : « Bash », « Bash(*) », « Bash(:*) » (idem PowerShell). */
const unrestricted = rule => /^(Bash|PowerShell)(\(\s*:?\*\s*\))?$/.test(String(rule || '').trim());

/**
 * Lit ~/.claude/settings.json puis .claude/settings.json et .claude/settings.local.json du dossier, et signale ce qui
 * pourrait contourner la passerelle ou exécuter les commandes du modèle sans confirmation. Ne bloque jamais.
 * → { warnings: string[] }
 */
export function inspectClaudeSettings(cwd, home = os.homedir(), { subagents = FS_DEFAULTS.subagents } = {}) {
  const files = [...new Set([
    path.join(home, '.claude', 'settings.json'),
    path.join(cwd || '.', '.claude', 'settings.json'),
    path.join(cwd || '.', '.claude', 'settings.local.json'),
  ].map(f => path.resolve(f)))];
  const warnings = [];
  let allowAll = false, teams = false;
  for (const file of files) {
    const j = readJson(file);
    if (!j || typeof j !== 'object') continue;
    const env = j.env && typeof j.env === 'object' ? j.env : {};
    const found = BYPASS_ENV.filter(k => truthy(env[k]));
    if (truthy(j.apiKeyHelper)) found.push('apiKeyHelper');
    if (found.length) warnings.push(`Tes réglages Claude Code définissent ${found.join(', ')} : ils pourraient contourner la passerelle (${file}).`);
    const allow = Array.isArray(j.permissions?.allow) ? j.permissions.allow : [];
    if (allow.some(unrestricted) || j.permissions?.defaultMode === 'bypassPermissions') allowAll = true;
    if (truthy(env.CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS)) teams = true;
  }
  if (allowAll) warnings.push('Attention : tes réglages Claude Code autorisent toutes les commandes sans confirmation. Les commandes proposées par le modèle France Student s\'exécuteront donc sans te demander. Ajoute --fs-demander pour confirmer chaque commande.');
  if (teams) warnings.push(`Les équipes d'agents de Claude Code consomment des conversations France Student (au plus ${subagents} sous-agents).`);
  return { warnings };
}

// ── Fichiers de la passerelle ─────────────────────────────────────────────────

/** écriture privée (0600) et atomique ; repli Windows si le renommage échoue (fichier ouvert ailleurs) */
function writePrivate(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  try { fs.renameSync(tmp, file); }
  catch { fs.writeFileSync(file, text, { mode: 0o600 }); try { fs.unlinkSync(tmp); } catch {} }
  try { fs.chmodSync(file, 0o600); } catch {}
}

/**
 * Fichier de réglages passé avec --settings : env vers la passerelle, et règles « ask » avec --fs-demander.
 * Un fichier PAR PROCESSUS (claudeSettingsFile) : un chemin commun ferait relire à un Claude Code l'URL et le jeton
 * d'une autre passerelle « fs-cli claude » (démarrage simultané, rechargement des réglages). Pas de JSON en ligne :
 * la ligne de commande est lisible par les autres comptes de la machine, le fichier est en 0600.
 */
export const claudeSettingsFile = (pid = process.pid) => path.join(GW_DIR(), `claude-settings-${pid}.json`);

export function writeClaudeSettings(file, { url, token, ask = false }) {
  const j = { env: { ANTHROPIC_BASE_URL: url, ANTHROPIC_AUTH_TOKEN: token }, ...(ask ? { permissions: { ask: ['Bash', 'PowerShell'] } } : {}) };
  writePrivate(file, JSON.stringify(j, null, 2) + '\n');
  return file;
}

/**
 * Tes propres connecteurs (« ajoute le connecteur https://… », fs-cli connecteur ajouter) pour CETTE session de Claude Code,
 * passés avec --mcp-config : par le relais de FS-CLI (fs-cli mcp-relais, qui garde ta connexion au compte), comme dans l'app.
 * Avant (vu le 13/12) : ajoutés à FS-CLI et à l'app seulement, absents de fs-cli claude. Rien n'est écrit dans la configuration
 * de Claude Code ; un serveur qu'il a déjà sous ce nom est laissé tel quel. → chemin du fichier, ou null (aucun connecteur)
 */
export const claudeMcpFile = (pid = process.pid) => path.join(GW_DIR(), `claude-mcp-${pid}.json`);

export function writeConnectorsMcp(file, { servers = {}, known = [], node, cliJs, relayEntry }) {
  const skip = new Set(known.map(n => String(n).toLowerCase()));
  const out = {};
  for (const [name, s] of Object.entries(servers)) {
    if (!s || s.disabled || !s.url || s._scope !== 'user' || skip.has(name.toLowerCase())) continue;
    out[name] = relayEntry(name, { node, cliJs });
  }
  if (!Object.keys(out).length) return null;
  writePrivate(file, JSON.stringify({ mcpServers: out }, null, 2) + '\n');
  return file;
}

/** Jeton persistant de « fs-cli gateway » (HOME_DIR/gateway/token, 0600) ; renew = --fs-nouveau-jeton. */
export function gatewayToken(file = path.join(GW_DIR(), 'token'), { renew = false } = {}) {
  if (!renew) {
    try { const t = fs.readFileSync(file, 'utf8').trim(); if (/^[A-Za-z0-9_-]{20,}$/.test(t)) return t; } catch {}
  }
  const t = crypto.randomBytes(24).toString('base64url');
  writePrivate(file, t + '\n');
  return t;
}

/** Ligne de stdout de « fs-cli gateway » pour un journal { event:'request', kind, chatId, ms, outcome } (main et subagent seulement). */
export function requestLine(obj, now = new Date()) {
  if (!obj || obj.event !== 'request' || !['main', 'subagent'].includes(obj.kind)) return null;
  const t = (obj.t ? new Date(obj.t) : now).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const chat = obj.chatId ? String(obj.chatId).slice(0, 8) : '-';
  const ms = Number.isFinite(obj.ms) ? `${(obj.ms / 1000).toFixed(1).replace('.', ',')} s` : '';
  return [t, obj.kind, chat, ms, obj.outcome || ''].filter(Boolean).join(' · ');
}

// ── Dépendances réelles (production) ──────────────────────────────────────────

/** deps de la passerelle branchées sur France Student (src/api.js), le registre des conversations et le disque. */
export async function realDeps() {
  const api = await import('../api.js');
  const chats = await import('../chats.js');
  const d = {
    stream: api.streamChat,
    resume: api.resumeStream,
    fetchChat: api.fetchChat,
    searchChats: api.searchChats,
    compactChat: api.compactChat,
    /** image générée par France Student → fichier (dossier donné : livrables de Cowork ; sinon ~/.fs-cli/images) → chemin */
    saveImage: async (im, dir) => {
      const data = await api.fetchApiFile(im.url);
      const ext = String(im.ext || 'png').replace(/[^\w]/g, '') || 'png';
      const name = `image-${new Date().toISOString().slice(0, 10)}-${String(im.id || Date.now()).replace(/[^\w-]/g, '').slice(0, 8)}.${ext}`;
      const target = dir || path.join(HOME_DIR, 'images');
      fs.mkdirSync(target, { recursive: true });
      const file = path.join(target, name);
      fs.writeFileSync(file, data);
      return file;
    },
    /** niveau de réflexion GPT du compte France Student (réglage du site, comme /effort) */
    getGptReasoning: async () => (await api.requestJson('GET', '/user/instructions')).data?.gptReasoning ?? null,
    setGptReasoning: async level => { const r = await api.requestJson('PATCH', '/user/instructions', { gptReasoning: level }); return r.status >= 200 && r.status < 300; },
    /** occupation réelle du contexte d'un chat : { usedTokens, contextWindow, compactThreshold } | null */
    chatContext: async id => { const r = await api.requestJson('GET', `/chats/${encodeURIComponent(id)}/context`); return r.status === 200 ? r.data : null; },
    uploadFile: api.uploadFile,
    cancelStream: api.cancelStream,
    /** titre d'une conversation du site (PATCH /chats/{id}, comme le site et /rename) */
    renameChat: api.renameChat,
    /** après un 403 du pare-feu : réseau bloqué ou contenu refusé ? (petite requête sans contenu) */
    probe: () => api.firewallProbe(),
    fetchAgentsFull: api.fetchAgentsFull,
    /** /fs:conversations : conversations du site (celles du projet si projectId) */
    listChats: ({ projectId = null } = {}) => (projectId ? api.projectChats(projectId) : api.allRecentChats()),
    /** /fs:conversations : projets du site (1er menu) */
    listProjects: () => api.listFsProjects(),
    createdToday: () => chats.createdToday(),
    /** /fs:usage : budget de chat du compte ({ left: 0-100, resetAt }) ou null */
    budget: async () => (await import('../account.js')).chatBudget(6000),
    fsExists: p => { try { return fs.existsSync(p); } catch { return false; } },
    fsStat: p => { try { return fs.statSync(p); } catch { return null; } },
    now: () => Date.now(),
    /** 401 de France Student : relit les .env (« fs-cli --login » lancé ailleurs) ; true si une autre clé a été prise */
    reloadToken: async () => {
      const [{ envTokens }, conf] = await Promise.all([import('../mcp-server.js'), import('../config.js')]);
      const t = envTokens().find(x => x !== conf.TOKEN);
      if (!t) return false;
      conf.setToken(t);
      return true;
    },
    /** connecteurs du PC demandés à un modèle GPT : branchés tout seuls (tunnel, inscription ; gptconnect.js) → { ok, reason?… } */
    gptConnectors: async (names, { step, log } = {}) => (await import('../gptconnect.js')).enableFor(names, { home: HOME_DIR, request: api.requestJson, step, log }),
  };
  d.quota = () => quotaState(d);
  return d;
}

/** Journal de la passerelle (src/gateway/log.js ; journal minimal en JSON lignes s'il manque). */
async function openLog(file, opts) {
  try { const m = await import('./log.js'); if (typeof m.createLog === 'function') return m.createLog(file, opts); } catch {}
  return {
    line(obj) {
      try { fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 }); fs.appendFileSync(file, JSON.stringify({ t: new Date().toISOString(), ...obj }) + '\n', { mode: 0o600 }); } catch {}
    },
    debug() {}, close() {},
  };
}

/** --fs-projet : conversations de cette exécution rangées dans ce projet du site (créé s'il n'existe pas). null en cas d'échec. */
async function useFsProject(name) {
  try {
    const api = await import('../api.js');
    const { project } = await api.findOrCreateFsProject(name);
    api.setProjectOverride({ id: project.id, name: project.name || name });
    return project;
  } catch { return null; }
}

/** Plus rien sur le terminal : console.* et l'affichage de FS-CLI partent dans le journal (Claude Code a l'écran). */
async function silence(log) {
  const toLog = level => (...a) => { try { log.line({ event: 'console', level, text: util.format(...a).slice(0, 4000) }); } catch {} };
  for (const k of ['log', 'info', 'warn', 'error', 'debug']) console[k] = toLog(k);
  try { (await import('../ui.js')).attachSink({ print: () => {}, spinner: () => {} }); } catch {}
}

const shortHome = (p, home) => (home && p.toLowerCase().startsWith(home.toLowerCase() + path.sep) ? '~' + p.slice(home.length) : p);

function quotaText(q) {
  if (q.limitHit) return `limite de 50 nouvelles conversations atteinte (remise à zéro ${q.resetText})`;
  return q.remaining === 1 ? '1 nouvelle conversation restante aujourd\'hui' : `${q.remaining} nouvelles conversations restantes aujourd'hui`;
}

/** Accès au système, remplaçables en test (aucun processus, aucun réseau, aucune sortie réelle). */
function makeHost(io) {
  const h = {
    out: t => process.stdout.write(t),
    err: t => process.stderr.write(t),
    exit: code => process.exit(code),
    env: process.env,
    cwd: process.cwd(),
    home: os.homedir(),
    isTTY: !!(process.stdin.isTTY && process.stdout.isTTY),
    token: async () => (await import('../config.js')).TOKEN,
    login: async () => (await import('../setup.js')).loginWizard({ first: true }),
    findClaude: env => findClaude(env),
    version: bin => claudeVersion(bin),
    spawn: nodeSpawn,
    startGateway: async a => (await import('./index.js')).startGateway(a),
    deps: realDeps,
    project: useFsProject,
    savedDefaults,
    saveDefaults: list => saveCfgKeys({ claudeDefaults: list }),
    recentChats: async () => (await import('../api.js')).allRecentChats(),
    projectChats: async id => (await import('../api.js')).projectChats(id),
    ask: askLine,
    pick: async o => (await import('./picker.js')).pickInTerminal(o),
    projects: async () => (await import('../api.js')).listFsProjects(),
    writePlugin,
    // tes propres connecteurs pour cette session (writeConnectorsMcp) ; ceux que Claude Code connaît déjà sous ce nom sont laissés
    connectorsMcp: async () => {
      const { loadMcpConfig } = await import('../mcp.js');
      const { relayEntry } = await import('../connectors.js');
      let known = [];
      try { known = Object.keys(JSON.parse(fs.readFileSync(path.join(os.homedir(), '.claude.json'), 'utf8')).mcpServers || {}); } catch {}
      return writeConnectorsMcp(claudeMcpFile(), { servers: loadMcpConfig(os.homedir()).mcpServers || {}, known, relayEntry,
        node: process.execPath, cliJs: (await import('node:url')).fileURLToPath(new URL('../../cli.js', import.meta.url)) });
    },
    claudeHome: (env, home) => prepareClaudeHome({ target: CLAUDE_HOME(), env, home }),
    checkUpdate: async () => (await import('../update.js')).checkUpdate(),
    openLog,
    silence,
    onSignal: (sig, fn) => { try { process.on(sig, fn); } catch {} },
    // passerelle lancée par son gardien (src/gateway/keeper.js) : elle lui dit qu'elle écoute
    ready: port => { if (process.env.FS_CLI_GARDE === '1') { try { process.send?.({ event: 'prête', port }); } catch {} } },
    ...io,
  };
  h.fail = (code, msg) => { h.err(msg + '\n'); return h.exit(code); };
  return h;
}

/** Début commun aux deux commandes : options invalides (code 2) et --fs-journal (affiche le chemin et quitte).
 *  → { o, rest }, ou { done: valeur de sortie } si la commande s'arrête là. */
async function prepare(h, argv) {
  const { fs: o, rest } = splitArgs(argv);
  if (o.errors.length) return { done: await h.fail(2, o.errors.join('\n')) };
  if (o.journal) { h.out(logFile() + '\n'); return { done: await h.exit(0) }; }
  return { o, rest };
}

/** → { gw }, ou { done } après le message d'erreur (code 1). */
async function startOrFail(h, args, failText) {
  try { return { gw: await h.startGateway(args) }; }
  catch (e) { return { done: await h.fail(1, failText(e)) }; }
}

// ── fs-cli claude ─────────────────────────────────────────────────────────────

/**
 * « fs-cli claude [options --fs-*] [options de Claude Code] » : démarre la passerelle dans ce processus, lance le vrai Claude Code
 * branché dessus (même terminal), puis quitte avec son code de sortie. io : accès système remplaçables (tests).
 */
/** Claude Code lancé en mode « -p / --print » (avant un éventuel « -- ») : il n'imprime que son dernier message */
export const printMode = rest => { const end = rest.indexOf('--'); return (end < 0 ? rest : rest.slice(0, end)).some(a => a === '-p' || a === '--print'); };

export async function runClaude(argv, io = {}) {
  const h = makeHost(io);
  const sv = await applySaved(h, argv, { claude: true });
  if ('done' in sv) return sv.done;
  const p = await prepare(h, sv.argv);
  if ('done' in p) return p.done;
  const { o, rest } = p;
  if (!(await h.token()) && !(h.isTTY && await h.login())) return h.fail(1, NO_SESSION);
  const bin = h.findClaude(h.env);
  if (!bin) return h.fail(1, NOT_FOUND);

  const log = await h.openLog(logFile(), { debugDir: o.debug ? path.join(GW_DIR(), 'debug') : null });
  const version = h.version(bin);
  log.line({ event: 'claude', version, ...(testedVersion(version) ? {} : { warning: 'version de Claude Code non testée (passerelle prévue pour 2.1.2xx)' }) });
  for (const w of inspectClaudeSettings(h.cwd, h.home, { subagents: o.subagents }).warnings) h.err(w + '\n');
  // nouvelle version sur GitHub ? (cache de 12 h ; on attend 1,5 s au plus, le lancement n'est jamais bloqué)
  const upd = await Promise.race([Promise.resolve().then(() => h.checkUpdate()).catch(() => null), new Promise(r => setTimeout(() => r(null), 1500))]);
  if (upd?.newer) h.err(`Nouvelle version de FS-CLI : v${upd.latest} (tu as la v${upd.current}). Pour tout mettre à jour : fs-cli update\n`);
  if (o.claudeSettings !== null) h.err('Tu passes ton propre --settings : FS-CLI branche Claude Code par les variables d\'environnement seulement' + (o.ask ? ' (--fs-demander est sans effet).' : '.') + '\n');
  const proj = o.project ? await h.project(o.project) : null;
  if (o.project && !proj) h.err(`Projet France Student « ${o.project} » inaccessible : les conversations sont rangées comme d'habitude.\n`);
  const chat = await chooseChat(h, o, proj?.id || null);
  if (chat?.error) return h.fail(1, chat.error);
  if (chat) h.err(`Reprise de la conversation France Student ${chat.title ? `« ${chat.title} »` : chat.id} : le modèle se souvient de ce qui y a été dit (Claude Code n'affiche pas les anciens messages).\n`);

  const deps = await h.deps();
  const token = crypto.randomBytes(24).toString('base64url');
  const s = await startOrFail(h, { host: '127.0.0.1', port: 0, token, deps, opts: { ...o, attachChat: chat, listProject: proj?.id || null, printMode: printMode(rest) }, log }, e => `Impossible de démarrer la passerelle : ${e?.message || e}`);
  if ('done' in s) return s.done;
  const { gw } = s;
  const url = gw.url || `http://127.0.0.1:${gw.port}`;
  await h.silence(log);

  const settings = o.claudeSettings === null ? writeClaudeSettings(claudeSettingsFile(), { url, token, ask: o.ask }) : null;
  const plugin = h.writePlugin();                                     // /fs:conversations et /fs:reprendre, pour cette session seulement
  const models = createModels(deps);
  const shown = o.claudeModel ? await models.resolve(o.claudeModel) : await models.fromAgentId(cfg.agentId);
  const ccId = o.claudeModel ? null : await models.ccId(cfg.agentId);
  const q = typeof deps.quota === 'function' ? deps.quota() : quotaState(deps);
  h.err(`FS-CLI → Claude Code · passerelle ${url.replace(/^https?:\/\//, '')} · ${shown?.name || o.claudeModel || 'modèle par défaut'} · ${quotaText(q)} · journal : ${shortHome(logFile(), h.home)}\n`);
  if (shown?.provider === 'openai') h.err(GPT_WARNING(shown.name));

  const env = childEnv(h.env, { url, token, model: ccId, opts: o });
  // sessions de fs claude à part de celles du vrai Claude Code (réglages, skills, MCP… partagés) ; --fs-historique commun : comme avant
  if (o.history !== 'commun') {
    const ch = h.claudeHome(h.env, h.home);
    log.line({ event: 'claude-home', dir: ch?.dir || null, linked: ch?.linked, copied: ch?.copied, errors: ch?.errors });
    if (ch?.dir) env.CLAUDE_CONFIG_DIR = ch.dir;
    else h.err(`Historique à part impossible (${(ch?.errors || []).join(' ; ') || 'erreur inconnue'}) : les sessions vont dans ton Claude Code habituel.\n`);
  }
  // Serveurs MCP gardés par défaut : le modèle FS s'en sert avec « claude-tool mcp__… » (toolmap.js). --fs-mcp=off les coupe
  // (démarrage plus rapide) ; jamais si l'utilisateur passe lui-même --mcp-config / --strict-mcp-config.
  const ownMcp = claudeOption(rest, '--mcp-config') !== null || rest.includes('--strict-mcp-config');
  const noMcp = !o.mcp && !ownMcp;
  // tes propres connecteurs (deepwiki, snov… ajoutés par FS-CLI) : aussi dans Claude Code, pour cette session (writeConnectorsMcp)
  let extraMcp = null;
  if (o.mcp && !ownMcp && h.connectorsMcp) { try { extraMcp = await h.connectorsMcp(); } catch (e) { log.line({ event: 'connecteurs', erreur: e.message }); } }
  if (extraMcp) log.line({ event: 'connecteurs', fichier_mcp: true });
  const tail = [...(settings ? ['--settings', settings] : []), ...(noMcp ? ['--strict-mcp-config'] : []), ...(plugin ? ['--plugin-dir', plugin] : []), ...rest];
  // --mcp-config prend plusieurs valeurs : toujours suivi d'une option, jamais de ta demande (elle serait lue comme un 2e fichier)
  const mcpArgs = extraMcp && String(tail[0] || '').startsWith('-') ? ['--mcp-config', extraMcp] : [];
  const args = [...(bin.args || []), ...mcpArgs, ...tail];
  log.line({ event: 'spawn', cmd: bin.cmd, viaCmd: !!bin.isCmd, args: args.length });
  const child = bin.isCmd
    ? h.spawn([bin.cmd, ...args].map(quoteWin).join(' '), { stdio: 'inherit', env, shell: true })
    : h.spawn(bin.cmd, args, { stdio: 'inherit', env, shell: false });

  h.onSignal('SIGINT', () => {});                                    // Ctrl+C appartient à Claude Code
  for (const sig of ['SIGTERM', 'SIGHUP']) h.onSignal(sig, () => { try { child.kill(sig); } catch {} });
  const code = await new Promise(resolve => {
    let done = false;
    const end = c => { if (!done) { done = true; resolve(c); } };
    child.once('exit', c => end(c));
    child.once('error', e => { log.line({ event: 'spawn_error', message: String(e?.message || e) }); h.err(`Impossible de lancer Claude Code : ${e?.message || e}\n`); end(1); });
  });
  try { await gw.close(); } catch {}
  try { await (await import('../gptconnect.js')).release(HOME_DIR); } catch {}   // tunnel des connecteurs pour GPT ouvert par cette session
  // le fichier de réglages de CE processus contient le jeton de la passerelle, désormais fermée : on ne le laisse pas traîner
  if (settings) { try { fs.unlinkSync(settings); } catch {} }
  if (extraMcp) { try { fs.unlinkSync(extraMcp); } catch {} }
  let made = q.created;
  try { made = Number(deps.createdToday()) || 0; } catch {}
  h.err(`Session terminée · conversations France Student créées aujourd'hui : ${made}/50\n`);
  try { log.close(); } catch {}
  return h.exit(code ?? 1);
}

// ── fs-cli gateway ────────────────────────────────────────────────────────────

/**
 * « fs-cli gateway [--fs-port N] [--fs-nouveau-jeton] … » : la passerelle seule, pour Claude Code lancé à la main ou depuis VS Code.
 * Tourne jusqu'à Ctrl+C. io : accès système remplaçables (tests).
 */
export async function runGatewayCmd(argv, io = {}) {
  const h = makeHost(io);
  const sv = await applySaved(h, argv, { claude: false });
  if ('done' in sv) return sv.done;
  const p = await prepare(h, sv.argv);
  if ('done' in p) return p.done;
  const { o, rest } = p;
  if (rest.length) h.err(`Arguments ignorés par fs-cli gateway : ${rest.join(' ')}\n`);
  if (o.chat || o.pickChat) h.err('--fs-conversation(s) ne marche qu\'avec fs-cli claude : ignoré ici.\n');
  // passerelle seule (app Claude) : la recherche web de France Student est active par défaut (une conversation « web » par jour,
  // seulement quand le modèle cherche) ; --fs-web=off pour la couper. fs-cli claude garde --fs-web explicite.
  if (!sv.argv.some(a => /^--fs-web\b/.test(String(a)))) o.web = true;
  // et sa mémoire automatique (fil « mémoire » France Student, notes jointes aux conversations) ; --fs-memoire=off pour la couper
  if (!sv.argv.some(a => /^--fs-memoire\b/.test(String(a)))) o.memory = true;
  const port = o.port ?? DEFAULT_GATEWAY_PORT;
  const token = gatewayToken(path.join(GW_DIR(), 'token'), { renew: o.newToken });
  if (!(await h.token())) h.err('Pas encore de session France Student : lance fs-cli --login dans un autre terminal (inutile de redémarrer la passerelle).\n');
  if (o.project && !(await h.project(o.project))) h.err(`Projet France Student « ${o.project} » inaccessible : les conversations sont rangées comme d'habitude.\n`);

  const file0 = await h.openLog(logFile(), { debugDir: o.debug ? path.join(GW_DIR(), 'debug') : null });
  // demandes notées avec le port de cette passerelle : le diagnostic de l'app ne compte qu'elles (fs-cli claude écrit dans le même journal)
  const file = Object.assign(Object.create(file0), { line: obj => file0.line(obj && (obj.event === 'request' || obj.event === 'local') ? { ...obj, port } : obj) });
  // vraie passerelle (pas les tests) : une erreur que rien ne rattrape est notée dans le journal au lieu de l'arrêter en silence
  if (!Object.keys(io).length) (await import('./guard.js')).installCrashGuard({ log: obj => file.line(obj) });
  // activité de la passerelle (requêtes du modèle en cours ou récentes) : le rafraîchissement de l'app Claude attend qu'elle soit au repos
  const activity = (await import('../apprefresh.js')).activityTracker();
  const log = {                                                        // journal + une ligne sur stdout par requête principale
    line(obj) {
      if (obj?.event === 'request' && (obj.kind === 'main' || obj.kind === 'subagent')) activity.end();
      file.line(obj); const s = requestLine(obj); if (s) h.out(s + '\n');
    },
    debug: (...a) => { if (/^requete-(?:main|subagent)$/.test(String(a[0] || ''))) activity.start(); return file.debug?.(...a); },
    close: () => file.close?.(),
  };
  const deps = await h.deps();
  // app Claude : la ligne d'état (budget) est tenue à jour dans un fichier que lit le programme installé pour l'app
  const statusFile = await (await import('../claudeapp.js')).statusFile().catch(() => null);
  let appNote = null;                                                  // chose à faire, affichée en fin de ligne d'état de l'app
  const { listenErrorText } = await import('./server.js');             // port pris (EADDRINUSE) ou refusé (EACCES) : dit en clair
  const s = await startOrFail(h, { host: '127.0.0.1', port, token, deps, opts: { ...o, statusFile, statusNote: () => appNote }, log },
    e => listenErrorText(e, port) || `Impossible de démarrer la passerelle : ${e?.message || e}`);
  if ('done' in s) return s.done;
  const { gw } = s;
  await h.silence(file);

  const url = gw.url || `http://127.0.0.1:${gw.port ?? port}`;
  h.out([
    `Passerelle France Student pour Claude Code : ${url}   (Ctrl+C pour arrêter)`,
    `PowerShell :  $env:ANTHROPIC_BASE_URL="${url}"; $env:ANTHROPIC_AUTH_TOKEN="${token}"; Remove-Item Env:ANTHROPIC_API_KEY -ErrorAction SilentlyContinue; claude`,
    `bash / zsh :  ANTHROPIC_BASE_URL=${url} ANTHROPIC_AUTH_TOKEN=${token} claude`,
    'Extension VS Code : réglage « claudeCode.environmentVariables » avec ces deux variables.',
    '',
  ].join('\n'));
  for (const w of inspectClaudeSettings(h.cwd, h.home, { subagents: o.subagents }).warnings) h.err(w + '\n');
  h.ready(gw.port ?? port);                                            // le gardien apprend qu'elle écoute (après les avertissements du démarrage)
  // app Claude branchée sur la passerelle : tes conversations France Student rangées dans sa barre de gauche (au démarrage de la
  // passerelle puis chaque minute ; l'app les affiche à son prochain lancement). Désactivable : FS_CLI_APP_SYNC=0.
  let stopSync = null;
  if (!Object.keys(io).length && process.env.FS_CLI_APP_SYNC !== '0') {          // vrai lancement seulement (pas les tests)
    try {
      const { appDirs } = await import('../claudeapp.js');
      const thirdParty = appDirs().thirdParty;
      if (fs.existsSync(path.join(thirdParty, 'local-agent-mode-sessions'))) {
        const api = await import('../api.js');
        const { startAutoSync } = await import('../appsync.js');
        const { HOME_DIR } = await import('../config.js');
        const { startAppRefresher } = await import('../apprefresh.js');
        // skills en attente (l'installation les range app fermée) : rangés pendant le prochain redémarrage caché
        const pend = await import('../appinstall-run.js');
        const refresher = startAppRefresher({ thirdParty, activity, log: o2 => file.line(o2), onStopped: () => { const r = pend.installPendingSkills({ thirdParty }); if (r.done) file.line({ event: 'app-skills', added: r.added, updated: r.updated }); } });
        if (pend.skillsPending()) { const r = pend.installPendingSkills({ thirdParty }); if (!r.done) refresher.markDirty(); }
        const stopLoop = startAutoSync({ listChats: async () => (await api.allChatsDeep()) || [], listProjects: () => api.listFsProjects(), fetchChat: id => api.fetchChat(id), deleteChat: id => api.deleteChat(id) },
          { thirdParty, fsHome: HOME_DIR, log: o2 => file.line(o2), onChange: () => refresher.markDirty() });
        // mise à jour automatique de FS-CLI quand la passerelle est au repos (src/autoupdate.js) : rien à taper pour l'utilisateur
        const AU = await import('../autoupdate.js');
        const U = await import('../update.js');
        const { ROOT } = await import('../config.js');
        const { fileURLToPath } = await import('node:url');
        const posixUnit = process.platform === 'linux' ? (await import('../appinstall-posix.js')).userPaths('linux').startup : null;
        const stopAuto = AU.startAutoUpdate({
          activity, log: o2 => file.line(o2), check: () => U.checkUpdate({ force: true }),
          firstMs: Number(process.env.FS_CLI_AUTO_UPDATE_FIRST_MS) || undefined,      // tests réels : première vérification plus tôt
          allowed: () => U.autoUpdateAllowed({ root: ROOT, cfgValue: cfg.autoUpdate, unitExists: !!posixUnit && fs.existsSync(posixUnit) }),
          launch: () => AU.launchAutoUpdate({ cliJs: fileURLToPath(new URL('../../cli.js', import.meta.url)), home: HOME_DIR }),
          ask: version => AU.askUpdate({ version, home: HOME_DIR }),
        });
        // nouveaux modèles France Student absents du sélecteur de l'app : proposés une fois (fenêtre Windows), app-install si « Oui »
        const stopModels = AU.startModelsWatch({
          activity, log: o2 => file.line(o2),
          allowed: () => process.platform === 'win32' && cfg.appModelsPrompt !== false && process.env.FS_CLI_MODELS_PROMPT !== '0',
          missing: async () => (await import('../appinstall-run.js')).missingAppModels(),
          ask: names => AU.askModels({ names, home: HOME_DIR }),
          launch: () => AU.launchAppInstall({ cliJs: fileURLToPath(new URL('../../cli.js', import.meta.url)), home: HOME_DIR }),
        });
        // fs-cli connecteurs-gpt activé : connecteurs du PC remis en marche à chaque démarrage de la passerelle (tunnel, inscriptions)
        let stopRemote = () => {};
        try {
          const RM = await import('../remotemcp.js');
          const rst = RM.readState(HOME_DIR);
          let other = false; try { other = !!rst.pid && rst.pid !== process.pid && process.kill(rst.pid, 0); } catch {}
          // hébergement unique du processus (gptconnect.js) : aussi celui qu'utilise un connecteur demandé à GPT en cours de route
          const G = await import('../gptconnect.js');
          stopRemote = () => { G.stopHost().catch(() => {}); };
          if (rst.enabled && !rst.userOff && !other) {
            G.startHost({ home: HOME_DIR, request: api.requestJson, log: o2 => file.line(o2) })
              .catch(e => file.line({ event: 'connecteurs-gpt', erreur: e.code === 'NO_TUNNEL' ? 'cloudflared introuvable' : e.message }));
          }
        } catch (e) { file.line({ event: 'connecteurs-gpt', erreur: e.message }); }
        stopSync = () => { stopLoop(); refresher.stop(); stopAuto(); stopModels(); stopRemote(); };
        file.line({ event: 'app-sync', démarrée: true });
        // retour à l'app officielle en un clic (menu Démarrer), pour ceux qui ont installé avant ce raccourci
        pend.ensureRestoreShortcut().then(made => { if (made) file.line({ event: 'raccourci', retour: 'créé' }); }).catch(() => {});
        // modèles du compte absents du sélecteur de l'app (réglages posés avant leur arrivée, ou « fs-cli update » seul) :
        // signalé dans la ligne d'état, car les y mettre demande l'accord administrateur (fs-cli app-install)
        const checkModels = () => Promise.all([pend.missingAppModels(), pend.egressMissing()]).then(([miss, noNet]) => {
          const next = noNet ? 'bac à sable sans réseau : lance fs-cli app-install'
            : miss.length ? `${miss.length} nouveau${miss.length > 1 ? 'x' : ''} modèle${miss.length > 1 ? 's' : ''} : lance fs-cli app-install` : null;
          if (next !== appNote) file.line({ event: 'modèles-app', absents: miss.slice(0, 12) });
          appNote = next;
        }).catch(() => {});
        setTimeout(checkModels, 8000).unref?.();
        const modelsTimer = setInterval(checkModels, 6 * 3600_000);
        modelsTimer.unref?.();
      }
    } catch (e) { try { file.line({ event: 'app-sync', erreur: `démarrage : ${String(e?.message || e).slice(0, 200)}` }); } catch {} }
  }

  return new Promise(resolve => {
    let stopping = false;
    const stop = async () => {
      if (stopping) return;
      stopping = true;
      try { stopSync?.(); } catch {}
      try { await gw.close(); } catch {}
      try { await (await import('../gptconnect.js')).release(HOME_DIR); } catch {}   // tunnel des connecteurs pour GPT (cloudflared ne survit pas)
      try { file.close(); } catch {}
      resolve(h.exit(0));
    };
    for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) h.onSignal(sig, stop);
  });
}

/**
 * Entrée de « fs-cli gateway » : la passerelle seule sous son gardien (relancée si elle s'arrête sans qu'on le demande,
 * arrêts notés dans gateway/garde.log), ou directement (--fs-sans-garde, sous launchd / systemd, lancée par le gardien).
 */
export async function runGateway(argv) {
  const K = await import('./keeper.js');
  const choice = K.keeperChoice(argv);
  if (!choice.keep) return runGatewayCmd(choice.argv);
  const { createLog } = await import('./log.js');
  const { fileURLToPath } = await import('node:url');
  const glog = createLog(path.join(GW_DIR(), 'garde.log'), { maxBytes: 512 * 1024 });
  const C = await import('../config.js');
  const code = await K.runKeeper(choice.argv, { cliJs: fileURLToPath(new URL('../../cli.js', import.meta.url)), log: obj => glog.line(obj),
    session: C.TOKEN_FROM_ENV ? C.TOKEN : null });
  glog.close();
  return process.exit(code);
}
