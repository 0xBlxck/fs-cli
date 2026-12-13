// Config, .env, sessions persistantes
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { scanSecrets } from './permissions.js';

export const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
export const HOME_DIR = process.env.FS_CLI_HOME || path.join(os.homedir(), '.fs-cli');
fs.mkdirSync(HOME_DIR, { recursive: true, mode: 0o700 });      // données privées : lisibles par toi seul (Linux/macOS)

export const FILES = {
  cfg: path.join(HOME_DIR, 'config.json'),
  hist: path.join(HOME_DIR, 'history.txt'),
  sessions: path.join(HOME_DIR, 'sessions.json'),
  legacySession: path.join(HOME_DIR, 'session.json'),
  trash: path.join(HOME_DIR, 'trash'),
};

// ── Historique ↑ : une entrée par ligne, en JSON (un message de plusieurs lignes reste UNE entrée) ──
const HIST_SECRET = /TOKEN\s*=|session-token|sk-[A-Za-z0-9]{20}|ghp_[A-Za-z0-9]{20}|\b[A-Z0-9_]*(?:SECRET|PASSWORD|PASSWD|API_?KEY|PRIVATE_?KEY|ACCESS_?KEY)[A-Z0-9_]*["']?\s*[=:]\s*\S|mot\s+de\s+passe\s*[=:]/i;
/** entrée à garder dans le fichier d'historique ? (jamais un long collage ni ce qui ressemble à un secret : le fichier est en clair) */
export function historyKeeps(t) {
  const s = String(t || '');
  return !!s.trim() && s.length <= 2000 && !HIST_SECRET.test(s) && !scanSecrets(s).length;
}
export const encodeHistory = t => JSON.stringify(String(t));
/** lignes du fichier → entrées (anciennes lignes en texte brut acceptées) */
export function decodeHistory(raw) {
  return String(raw || '').split(/\r?\n/).filter(Boolean).map(l => {
    if (l.startsWith('"')) try { const v = JSON.parse(l); if (typeof v === 'string') return v; } catch {}
    return l;
  });
}

// ── .env : process.env > dossier du CLI > ~/.fs-cli ────────────────────────────
// Sécurité : le .env du dossier COURANT n'est jamais lu (un dépôt piégé pourrait y mettre PATH ou NODE_OPTIONS),
// et seules ces clés sont acceptées, même dans nos propres fichiers .env.
const ENV_ALLOWED = new Set(['FS_SESSION_TOKEN', 'FS_AGENT_ID', 'FS_WORKDIR', 'FS_SEARCH_API_KEY', 'FS_SEARCH_PROVIDER']);
function loadEnv(file) {
  let raw;
  try { raw = fs.readFileSync(file, 'utf8').replace(/^﻿/, ''); } catch { return; }
  for (const line of raw.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!m || !ENV_ALLOWED.has(m[1])) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (v !== '' && !process.env[m[1]]) process.env[m[1]] = v;      // une variable vide compte comme absente
  }
}
// session donnée par l'environnement lui-même (Docker, serveur, réglage du shell), pas par un fichier .env : le gardien de la
// passerelle la transmet à SA passerelle (elle disparaît de l'environnement ci-dessous, et l'enfant n'avait plus de session)
export const TOKEN_FROM_ENV = !!process.env.FS_SESSION_TOKEN;
loadEnv(path.join(ROOT, '.env'));
loadEnv(path.join(HOME_DIR, '.env'));

// ── Config persistante ─────────────────────────────────────────────────────────
const DEFAULTS = {
  agentId: -1002,
  mcpAskImported: false,
  toolRefusals: {},
  btwChat: null,           // /btw : conversation « à côté » réutilisée { id } (n'encombre pas la conversation en cours ni la limite de 50 par jour)
  webhook: '',             // URL appelée (POST JSON) à la fin de chaque demande : CI, notifications… (vide = désactivé)
  refusalRecover: true,    // un modèle croit ne pas avoir le droit d'utiliser les outils : nouvel essai avec le même modèle (demande seule ou 1 précision) ; changer de modèle = choix de l'utilisateur
  mcpChat: null,           // conversation France Student utilisée par le serveur MCP { id, title } : réutilisée même après un redémarrage
  mcpAskWhere: true,       // serveur MCP : au premier appel de chaque session, l'IDE (Claude Code…) affiche un choix de conversation (boutons)
  mcpProject: 'same',      // où ranger la conversation du MCP : 'same' = comme FS-CLI · false = conversations normales · { id, name } = ce projet
  fsProject: null,         // projet du site où ranger les conversations : null/false = conversations normales · { id, name } = ce projet
  fsProjectChosen: false,  // le choix « conversations normales / projet » a été fait (demandé une fois)
  lastWorkDir: '',         // dernier dossier de travail choisi explicitement : proposé en premier quand FS-CLI est lancé depuis un dossier large
  disabledSkills: [],      // skills du PC désactivés (noms en minuscules) : jamais joints ni annoncés au modèle
  dailyLimitHitAt: 0,      // France Student a répondu « limite de 50 nouvelles conversations atteinte » à cette date        // agentId → date : modèles qui refusent de travailler avec les outils de FS-CLI (prévenu à la sélection)   // false = serveurs MCP importés (Claude Code, Codex…) actifs directement · true = accord demandé avant le 1er démarrage (/mcp ask on)
  engine: 'native',    // native = vrais appels d'outils (mode officiel « outils client » de FS) · chat = le modèle écrit du code, le CLI l'exécute (secours)
  engineExplicit: false, // true dès que tu choisis avec /engine (sinon un ancien réglage « chat » est remplacé par « native »)
  autoCompact: true,  // compacte la conversation (résumé → nouvelle conversation) quand le contexte atteint le seuil
  compactThreshold: 80,
  compactTokensUser: false, // true = seuil choisi par toi avec /autocompact <n>k
  compactTokens: 0,        // 0 = automatique selon le modèle (30 % de sa fenêtre, entre 60k et 200k : Claude 1M → 200k, GPT 272k → ~80k) ; sinon ton seuil (/autocompact 150k)    // résumé aussi quand un message envoie plus que ça (l'historique entier repart à chaque message)
  sound: false,       // bip à la fin d'une réponse longue (> 3 s)
  eco: false,         // consignes de concision ajoutées aux demandes de création
  skills: [],         // ids des compétences actives (skills.json)
  tagChats: true,     // préfixe le 1er message d'une conversation avec [id] pour la retrouver dans la liste FS
  teamMode: 'same',   // /team : 'same' = agents à la suite DANS la conversation courante (aucune conversation créée) · 'pool' = agents en parallèle dans des conversations réutilisées
  maxParallel: 3,    // agents de /team travaillant en même temps (1-6)
  workerModel: null, // modèle des agents de /team (null = le modèle courant)
  duelModel: null,   // 2e modèle pour /compare
  showCode: false,   // false : les blocs de code sont repliés en une ligne (« ▸ html index.html · 118 lignes »), façon Claude Code
  fileHint: true,     // chat : ajoute une consigne de FORMAT (fichiers directs, pas de script générateur) quand tu demandes de créer du code/des fichiers
  feedback: true,     // chat + autoRun : renvoie les résultats d'exécution au modèle (false = affichés localement seulement)
  autoRun: true,     // chat : exécute automatiquement les blocs de la réponse (sans taper /run)
  autoRounds: 6,      // chat + autoRun : nombre max d'allers-retours (réparation après échec)
  mode: 'auto',       // auto = tout s'exécute sauf actions dangereuses · ask = confirmation pour écrire/exécuter
  webSearch: false,
  webAuto: true,      // recherche web active : proposée à GPT seulement quand la demande en a besoin (src/webneed.js) ; false = à chaque demande
  theme: 'cyan',
  showThinking: false,
  maxSteps: 40,
  claudeDefaults: [], // fs-cli claude --fs-garder : options reprises à chaque « fs-cli claude » (--fs-* et --model / --permission-mode)
  intents: true,      // /intent : true = les demandes en langage naturel déclenchent les fonctions (équipe, mémoire, quota…) · false = /commandes seulement
  importTools: true,  // /import : true = MCP et skills de Claude Code, Codex… importés · false = désactivé
  vscodeTip: false,   // astuce « panneau de chat dans l'éditeur » déjà montrée (une seule fois)
};
export const cfg = { ...DEFAULTS };
try {
  const saved = JSON.parse(fs.readFileSync(FILES.cfg, 'utf8'));
  for (const k of Object.keys(DEFAULTS)) if (saved[k] !== undefined) cfg[k] = saved[k];
} catch {}
// valeurs telles que lues sur le disque : saveCfg() n'écrit que les clés que CE processus a changées depuis
// (la passerelle ou le serveur MCP peuvent écrire d'autres clés du même fichier en même temps)
const snap = obj => Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, JSON.stringify(v)]));
let cfgDisk = snap(cfg);
if (!['auto', 'edits', 'ask', 'plan'].includes(cfg.mode)) cfg.mode = 'auto';
if (cfg.compactTokens === 80000 && !cfg.compactTokensUser) cfg.compactTokens = 0;   // ancienne valeur par défaut enregistrée → seuil automatique selon le modèle
if (!['native', 'chat'].includes(cfg.engine)) cfg.engine = 'native';
if (!cfg.engineExplicit && cfg.engine === 'chat') cfg.engine = 'native';      // migration : le mode natif est désormais disponible

const sleepSync = ms => { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch {} };
/**
 * Écriture atomique : fichier temporaire du même dossier puis renommage (jamais de fichier à moitié écrit ni lu à moitié par un
 * autre processus). Windows : le renommage échoue tant qu'un autre processus lit le fichier → quelques essais, puis copie.
 */
export function writeFileAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`;
  fs.writeFileSync(tmp, text, { encoding: 'utf8', mode: 0o600 });
  let lastErr = null;
  for (let attempt = 0; attempt < 6; attempt++) {
    try { fs.renameSync(tmp, file); return; } catch (e) { lastErr = e; sleepSync(15 * (attempt + 1)); }
  }
  try { fs.copyFileSync(tmp, file); } catch { throw lastErr; } finally { try { fs.unlinkSync(tmp); } catch {} }
}
const readCfgFile = () => {
  try { const j = JSON.parse(fs.readFileSync(FILES.cfg, 'utf8')); return j && typeof j === 'object' && !Array.isArray(j) ? j : {}; } catch { return {}; }
};

/** enregistre seulement certaines clés (relit le fichier d'abord) : un autre processus FS-CLI peut tourner en même temps */
export function saveCfgKeys(obj) {
  Object.assign(cfg, obj);
  try {
    writeFileAtomic(FILES.cfg, JSON.stringify({ ...readCfgFile(), ...obj }, null, 2));
    for (const k of Object.keys(obj)) cfgDisk[k] = JSON.stringify(cfg[k]);
  } catch {}
}

/** enregistre les réglages que CE processus a changés (relit le fichier : les clés écrites entre-temps par un autre processus sont gardées) */
export function saveCfg() {
  const changed = {}, removed = [];
  for (const k of Object.keys(cfg)) if (JSON.stringify(cfg[k]) !== cfgDisk[k]) changed[k] = cfg[k];
  for (const k of Object.keys(cfgDisk)) if (!(k in cfg)) removed.push(k);
  if (!fs.existsSync(FILES.cfg)) Object.assign(changed, cfg);         // premier enregistrement : tous les réglages
  else if (!Object.keys(changed).length && !removed.length) return;
  const cur = readCfgFile();
  for (const k of removed) delete cur[k];
  try {
    writeFileAtomic(FILES.cfg, JSON.stringify({ ...cur, ...changed }, null, 2));
    cfgDisk = snap(cfg);
  } catch {}
}

export let TOKEN = process.env.FS_SESSION_TOKEN || '';
/** Token fourni pendant l'exécution (assistant de premier lancement, /login) : jamais placé dans l'environnement. */
export function setToken(t) { TOKEN = String(t || '').trim(); }
// Sécurité : le token ne doit JAMAIS être hérité par les programmes que le CLI lance (commandes du modèle, serveurs MCP, python…)
// idem pour la clé de recherche web : elle est lue ici, puis passée explicitement à web.js (jamais laissée dans l'environnement des enfants)
export const SEARCH_KEY = process.env.FS_SEARCH_API_KEY || '';
export const SEARCH_PROVIDER = process.env.FS_SEARCH_PROVIDER || '';
for (const k of ['FS_SESSION_TOKEN', 'FS_PASSWORD', 'FS_EMAIL', 'FS_SEARCH_API_KEY', 'FS_SEARCH_PROVIDER']) delete process.env[k];

export const VERSION = (() => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version; } catch { return '0.0.0'; } })();
if (process.env.FS_AGENT_ID && !isNaN(parseInt(process.env.FS_AGENT_ID))) cfg.agentId = parseInt(process.env.FS_AGENT_ID);
if (cfg.mode === 'bypass') cfg.mode = 'auto';                       // « tout autoriser » ne vaut que pour la session où il a été activé

// ── Sessions ───────────────────────────────────────────────────────────────────
export function loadSessions() {
  try {
    const list = JSON.parse(fs.readFileSync(FILES.sessions, 'utf8'));
    if (Array.isArray(list)) return list;
  } catch {}
  // migration de l'ancien session.json
  try {
    const s = JSON.parse(fs.readFileSync(FILES.legacySession, 'utf8'));
    if (s.chatId) return [{ chatId: s.chatId, agentId: s.agentId, cwd: s.cwd, title: '(ancienne session)', updatedAt: Date.now(), primed: false }];
  } catch {}
  return [];
}

/** conversations supprimées du site : marquées (jamais effacées du fichier), puis masquées des listes */
export function markSessionsGone(ids) {
  const set = new Set(ids); if (!set.size) return;
  const list = loadSessions().map(x => (set.has(x.chatId) ? { ...x, gone: true } : x));
  try { writeFileAtomic(FILES.sessions, JSON.stringify(list, null, 1)); } catch {}
}

/** conversations masquées à tort (elles existent encore sur le site) : de nouveau visibles */
export function unmarkSessionsGone(ids) {
  const set = new Set(ids); if (!set.size) return;
  const list = loadSessions().map(x => (set.has(x.chatId) && x.gone ? (({ gone, ...rest }) => rest)(x) : x));
  try { writeFileAtomic(FILES.sessions, JSON.stringify(list, null, 1)); } catch {}
}

export function upsertSession(s, { touch = true } = {}) {
  let list = loadSessions();
  const i = list.findIndex(x => x.chatId === s.chatId);
  if (!touch && i >= 0) list[i] = { ...list[i], ...s };               // simple mise à jour (ex. titre renommé) : ni date ni place changées
  else { list = list.filter(x => x.chatId !== s.chatId); list.unshift({ ...s, updatedAt: Date.now() }); }
  try { writeFileAtomic(FILES.sessions, JSON.stringify(list.slice(0, 50), null, 1)); } catch {}
}
