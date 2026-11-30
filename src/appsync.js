// Synchronisation automatique : conversations France Student → sessions de la barre de gauche de l'app Claude.
// Fait la même chose que l'import officiel de l'app (Réglages › Importer, export « claude.ai ») : une session « chat »
// par conversation (historique Claude Code .jsonl + fiche local_<id>.json), un projet de l'app par projet France Student.
// Mêmes identifiants que l'import (UUID v5 de l'id de la conversation) : la passerelle continue chaque session importée
// dans SON chat France Student (imports.json). Règles de prudence :
//  - seulement app FERMÉE (elle lit ses sessions au démarrage et réécrit ses fichiers en tournant) ;
//  - ne touche qu'aux sessions créées par cette synchronisation (liste dans appsync.json), jamais aux autres ;
//  - une session déjà continuée dans l'app (historique modifié depuis l'écriture) n'est plus réécrite.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { uuidV5, toClaudeAiConversation, fromClaudeSide, saveImports, readImports, cleanTitle, titleIsCut } from './fsexport.js';
import { appRunningPosix } from './appinstall-posix.js';

export const IMPORTED_FROM = 'claude-ai-chat';                       // valeur posée par l'import officiel (export claude.ai)
const VERSION = 'claude-export-import';
const FORMAT = 3;                                                     // 2 : titres complets (plus « Combien de... »)

/** l'app tourne : elle garde son fichier « lockfile » ouvert (EBUSY, Windows) ; sur macOS et Linux, lien « SingletonLock » d'Electron vers un pid vivant */
export function appRunning(thirdParty, { platform = process.platform } = {}) {
  const f = path.join(thirdParty, 'lockfile');
  try { fs.closeSync(fs.openSync(f, 'r+')); }
  catch (e) { if (e.code === 'EBUSY' || e.code === 'EPERM') return true; }
  return platform !== 'win32' && appRunningPosix(thirdParty);
}

/** journaux possibles de l'app : dans son dossier de données (Windows, Linux) ; sur macOS aussi ~/Library/Logs/<nom> */
export function appLogFiles(thirdParty, { platform = process.platform, home = os.homedir() } = {}) {
  const logs = [path.join(thirdParty, 'logs', 'main.log')];
  if (platform === 'darwin') logs.push(path.join(home, 'Library', 'Logs', 'Claude-3p', 'main.log'), path.join(home, 'Library', 'Logs', 'Claude', 'main.log'));
  return logs;
}

/**
 * Dossier des sessions que l'app a chargé en dernier, d'après son journal (« Loaded N persisted sessions from <dossier> »,
 * écrit à chaque démarrage, même sans aucune conversation). Seulement un dossier sous local-agent-mode-sessions.
 */
export function sessionsDirFromLog(thirdParty, opts = {}) {
  const base = path.resolve(thirdParty, 'local-agent-mode-sessions').toLowerCase() + path.sep;
  for (const log of appLogFiles(thirdParty, opts)) {
    let text = '';
    try {
      const st = fs.statSync(log), len = Math.min(st.size, 4 * 1024 * 1024);
      const fd = fs.openSync(log, 'r');
      try { const buf = Buffer.alloc(len); fs.readSync(fd, buf, 0, len, st.size - len); text = buf.toString('utf8'); } finally { fs.closeSync(fd); }
    } catch { continue; }
    let last = null;
    for (const m of text.matchAll(/Loaded \d+ persisted sessions from (.+?)\s*$/gm)) last = m[1];
    if (!last) continue;
    const d = path.resolve(last.trim());
    if (d.toLowerCase().startsWith(base) && fs.existsSync(d)) return d;
  }
  return null;
}

/**
 * Dossier des sessions du compte actif : local-agent-mode-sessions/<compte>/<organisation>. D'abord celui du journal de
 * l'app ; sinon celui qui a des réglages Cowork ou des conversations ; sinon (app ouverte une fois, encore aucune
 * conversation : vu chez un utilisateur) le dossier de compte le plus récent, même vide.
 */
export function sessionsDir(thirdParty) {
  const fromLog = sessionsDirFromLog(thirdParty);
  if (fromLog) return fromLog;
  const base = path.join(thirdParty, 'local-agent-mode-sessions');
  const found = [];
  const real = e => e.isDirectory() && !e.name.startsWith('.') && !['skills-plugin', 'plugin-cache'].includes(e.name);
  let accs = []; try { accs = fs.readdirSync(base, { withFileTypes: true }).filter(real); } catch { return null; }
  for (const a of accs) {
    let orgs = []; try { orgs = fs.readdirSync(path.join(base, a.name), { withFileTypes: true }).filter(real); } catch { continue; }
    for (const o of orgs) {
      const d = path.join(base, a.name, o.name);
      let used = fs.existsSync(path.join(d, 'cowork_account_settings.json'));
      if (!used) { try { used = fs.readdirSync(d).some(n => /^local_.+\.json$/.test(n)); } catch {} }
      found.push({ d, used, at: fs.statSync(d).mtimeMs });
    }
  }
  return found.sort((x, y) => (y.used - x.used) || (y.at - x.at))[0]?.d || null;
}

/** pourquoi le dossier des sessions est introuvable, en clair (message de fs-cli app-sync) */
export function sessionsDirProblem(thirdParty) {
  if (!fs.existsSync(thirdParty)) return 'l\'app Claude n\'est pas encore branchée sur France Student sur ce PC : lance « fs-cli app-install »';
  return 'l\'app Claude n\'a pas encore été ouverte avec France Student : ouvre-la une fois, la synchronisation se fait ensuite toute seule';
}

/** sessions de l'app : cliSessionId → { file, record } */
export function appSessions(dir) {
  const out = new Map();
  let names = []; try { names = fs.readdirSync(dir).filter(n => /^local_.+\.json$/.test(n)); } catch { return out; }
  for (const n of names) {
    try { const r = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8')); if (r?.cliSessionId) out.set(String(r.cliSessionId).toLowerCase(), { file: path.join(dir, n), record: r }); } catch {}
  }
  return out;
}

const ADJ = ['upbeat', 'tender', 'inspiring', 'wizardly', 'pensive', 'stoic', 'bright', 'calm', 'gentle', 'brave', 'clever', 'eager', 'jolly', 'keen', 'lively', 'merry', 'noble', 'quiet', 'swift', 'witty'];
const SCI = ['turing', 'hawking', 'knuth', 'curie', 'lovelace', 'hopper', 'noether', 'euler', 'gauss', 'darwin', 'tesla', 'pascal', 'fermat', 'galois', 'kepler', 'newton', 'bohr', 'dirac', 'planck', 'shannon'];
/** nom de processus de la session, comme ceux de l'app (« upbeat-tender-turing »), stable pour un id donné */
export function processName(sid) {
  const h = crypto.createHash('sha1').update(String(sid)).digest();
  return `${ADJ[h[0] % ADJ.length]}-${ADJ[h[1] % ADJ.length]}-${SCI[h[2] % SCI.length]}`;
}

/** historique Claude Code (.jsonl) d'une conversation au format claude.ai, comme l'écrit l'import de l'app */
export function transcriptOf(conv, sid, cwd) {
  const lines = [];
  let parent = null;
  for (const m of conv.chat_messages) {
    const base = { parentUuid: parent, isSidechain: false, uuid: m.uuid, timestamp: m.created_at, cwd, userType: 'external', sessionId: sid, version: VERSION };
    if (m.sender === 'human') lines.push({ ...base, type: 'user', message: { role: 'user', content: m.text } });
    else {
      lines.push({ ...base, type: 'assistant', madeBy: 'other', message: {
        diagnostics: null, id: m.uuid, type: 'message', role: 'assistant', model: VERSION,
        content: [{ type: 'text', text: m.text, citations: [] }], container: null, context_management: null, stop_details: null,
        stop_reason: 'end_turn', stop_sequence: null,
        usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, cache_creation: null, server_tool_use: null, service_tier: null },
      } });
    }
    parent = m.uuid;
  }
  return lines.map(l => JSON.stringify(l)).join('\n') + '\n';
}

/** fiche local_<id>.json d'une session importée (mêmes champs que l'import officiel) */
export function sessionRecord({ sid, title, createdAt, lastActivityAt, cwd, spaceId = null, folder = null }) {
  const name = processName(sid);
  return {
    sessionId: `local_${sid}`, cliSessionId: sid, processName: name, vmProcessName: name, cwd, hostLoopMode: true,
    sessionType: 'chat', importedFrom: IMPORTED_FROM, title,
    ...(spaceId ? { spaceId, spaceIdSetBy: 'auto' } : {}),
    createdAt, lastActivityAt, isArchived: false,
    userSelectedFolders: folder ? [folder] : [], folderMountNames: {},
    resolvedFolderKinds: folder ? [{ display: folder, kind: 'local', unresolved: true }] : [], pendingNotifications: [],
  };
}

const writeAtomic = (f, text) => { const tmp = `${f}.fscli-${process.pid}.tmp`; fs.writeFileSync(tmp, text); fs.renameSync(tmp, f); };
const safeDirName = n => String(n || 'Projet').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/, '').slice(0, 80) || 'Projet';

/** projets de l'app (spaces.json) : retrouve ou crée celui d'un projet France Student → { spaceId, folder } */
function spaceFor(dir, project, state, { home, now }) {
  const known = state.projects[project.id];
  const file = path.join(dir, 'spaces.json');
  let spaces = { spaces: [] };
  try { spaces = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  if (!Array.isArray(spaces.spaces)) spaces.spaces = [];
  const byId = known && spaces.spaces.find(s => s.id === known.spaceId);
  if (byId) return { spaceId: byId.id, folder: byId.folders?.[0]?.path || null };
  const byName = spaces.spaces.find(s => String(s.name).toLowerCase() === String(project.name).toLowerCase());
  if (byName) { state.projects[project.id] = { spaceId: byName.id }; return { spaceId: byName.id, folder: byName.folders?.[0]?.path || null }; }
  const folder = path.join(home, 'Claude', 'Projects', safeDirName(project.name));
  fs.mkdirSync(folder, { recursive: true });
  if (project.customInstructions && !fs.existsSync(path.join(folder, 'project-instructions.md'))) fs.writeFileSync(path.join(folder, 'project-instructions.md'), String(project.customInstructions));
  const id = crypto.randomUUID(), at = now.getTime();
  spaces.spaces.push({ id, name: String(project.name), folders: [{ path: folder }], projects: [], links: [], origin: 'import', createdAt: at, updatedAt: at });
  writeAtomic(file, JSON.stringify(spaces));
  state.projects[project.id] = { spaceId: id };
  return { spaceId: id, folder };
}

export const stateFile = fsHome => path.join(fsHome, 'claude-app', 'appsync.json');
function readState(fsHome) {
  try {
    const j = JSON.parse(fs.readFileSync(stateFile(fsHome), 'utf8'));
    return { sessions: j.sessions || {}, projects: j.projects || {}, seen: j.seen || {}, removed: j.removed || {}, options: j.options || {}, lastRun: j.lastRun || null };
  } catch { return { sessions: {}, projects: {}, seen: {}, removed: {}, options: {}, lastRun: null }; }
}

/** au-delà, des conversations disparues d'un coup ne sont pas des suppressions de l'utilisateur (app réinstallée, compte changé) */
export const MAX_REMOVED_AT_ONCE = 5;

/** réglage « supprimer aussi sur le site » (appsync.json) ; désactivé par défaut */
export function setDeleteOnSite(fsHome, on) {
  const file = stateFile(fsHome);
  let j = {}; try { j = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  j.options = { ...(j.options || {}), deleteOnSite: !!on };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(j, null, 1) + '\n');
}

/**
 * Chats France Student de la passerelle (index.json + conv/<id>.json) : session de l'app → { convId, chatId, sole }.
 * sole = le chat n'appartient qu'à cette conversation : pas une conversation du site reprise (/fs-reprendre, import),
 * pas un chat prêté par une autre conversation (emprunt), et l'index des chats pointe bien sur elle.
 */
export function gatewayChats(fsHome) {
  const out = new Map();
  let idx = null; try { idx = JSON.parse(fs.readFileSync(path.join(fsHome, 'gateway', 'index.json'), 'utf8')); } catch { return out; }
  const convs = new Map();
  let names = []; try { names = fs.readdirSync(path.join(fsHome, 'gateway', 'conv')).filter(n => n.endsWith('.json')); } catch {}
  for (const n of names) { try { const c = JSON.parse(fs.readFileSync(path.join(fsHome, 'gateway', 'conv', n), 'utf8')); if (c?.id) convs.set(c.id, c); } catch {} }
  const lent = new Set([...convs.values()].map(c => c.borrowedBy).filter(Boolean));
  for (const [key, convId] of Object.entries(idx.sessions || {})) {
    const m = /^(.+)\|main$/.exec(key);
    const c = m && convs.get(convId);
    if (!c?.chatId) continue;
    const sole = c.resumedChat !== c.chatId && !lent.has(c.id) && idx.chats?.[c.chatId] === c.id;
    out.set(String(m[1]).toLowerCase(), { convId: c.id, chatId: c.chatId, sole });
  }
  return out;
}

const safeName = s => String(s || 'conversation').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50) || 'conversation';
/** copie d'une conversation avant sa suppression sur le site (corbeille locale) → chemin du fichier, null si l'écriture échoue */
function backupChat(fsHome, entry, chat, now) {
  try {
    const dir = path.join(fsHome, 'claude-app', 'corbeille');
    fs.mkdirSync(dir, { recursive: true });
    const stamp = now.toISOString().slice(0, 16).replace(/[-:T]/g, '');
    const file = path.join(dir, `${stamp}-${safeName(entry.title)}-${String(entry.chatId).slice(0, 8)}.json`);
    fs.writeFileSync(file, JSON.stringify({ chatId: entry.chatId, title: entry.title || null, deletedAt: now.toISOString(), chat }, null, 1));
    return file;
  } catch { return null; }
}

/**
 * Une synchronisation. deps : { listChats() → [méta], listProjects() → [projet], fetchChat(id) }.
 * opts : { thirdParty (dossier Claude-3p), fsHome (dossier de FS-CLI), home (dossier utilisateur), now, force (même app ouverte : tests) }
 * → { ok, reason?, added, updated, kept, skipped, dir }
 */
export async function syncOnce(deps, opts = {}) {
  const { thirdParty, fsHome, home = os.homedir(), now = new Date(), onlyWhenClosed = false, concurrency = 4 } = opts;
  if (onlyWhenClosed && appRunning(thirdParty)) return { ok: false, reason: 'app ouverte' };
  const dir = sessionsDir(thirdParty);
  if (!dir) return { ok: false, reason: sessionsDirProblem(thirdParty) };
  const state = readState(fsHome);
  const existing = appSessions(dir);
  let list = ((await deps.listChats()) || []).filter(c => /^[0-9a-f-]{36}$/i.test(String(c?.id || '')) && !fromClaudeSide(c));
  const projects = new Map(((await deps.listProjects().catch(() => [])) || []).map(p => [p.id, p]));
  const imported = readImports(fsHome);
  // Supprimées dans l'app : une conversation France Student déjà VUE dans l'app (synchro, import officiel) dont la fiche a
  // disparu n'est plus jamais recréée. Beaucoup d'un coup, ou plus aucune fiche : ce n'est pas l'utilisateur (app réinstallée,
  // compte changé, dossier vidé) → rien n'est noté et elles reviennent normalement.
  const gone = Object.keys(state.seen).filter(sid => !existing.has(sid) && !state.removed[sid]);
  const wiped = existing.size === 0 || gone.length > MAX_REMOVED_AT_ONCE;
  const removed = [];
  const deleteOnSite = opts.deleteOnSite ?? !!state.options.deleteOnSite;
  if (!wiped) {
    for (const sid of gone) {
      // site : null = à supprimer aussi sur le site ; 'non' = réglage coupé au moment de la suppression (jamais rattrapé)
      state.removed[sid] = { ...state.seen[sid], at: now.toISOString(), site: deleteOnSite ? null : 'non' };
      delete state.seen[sid];
      removed.push(state.removed[sid]);
    }
  }
  // conversations créées dans l'app : leur chat France Student est retrouvé au moment de la suppression (index de la passerelle)
  for (const [sid, h] of existing) if (!state.seen[sid] && !h.record?.importedFrom) state.seen[sid] = { app: true, title: h.record?.title || null };
  const todo = [], kept = [];
  for (const c of list) {
    const sid = uuidV5(String(c.id).toLowerCase());
    const have = existing.get(sid);
    const fsAt = String(c.lastMessageAt || c.createdAt || '');
    if (!have) { if (!state.removed[sid]) todo.push({ c, sid, fsAt, mode: 'new' }); continue; }
    state.seen[sid] = { chatId: String(c.id), title: have.record?.title || cleanTitle(c.title) };
    const mine = state.sessions[sid];
    let untouched = false;
    if (mine) { try { untouched = fs.statSync(mine.jsonl).size === mine.size; } catch {} }
    // suite écrite sur le site, ou session écrite par une version plus ancienne de la synchro : historique réécrit
    // (seulement s'il n'a pas été continué dans l'app depuis : l'app a alors la suite, on n'y touche plus)
    if (mine && untouched && (fsAt > mine.fsAt || mine.v !== FORMAT)) { todo.push({ c, sid, fsAt, mode: 'update', have }); continue; }
    // titre coupé par le site (« Combien de... ») jamais renommé dans l'app : seulement le titre (sessions venues de France Student)
    const oldTitle = mine?.title ?? cleanTitle(c.title);
    if ((mine || imported[sid]) && have.record?.title === oldTitle && titleIsCut(oldTitle)) { todo.push({ c, sid, fsAt, mode: 'title', have }); continue; }
    if (!mine) kept.push(sid);                                        // créée autrement (import officiel, app) : jamais touchée
  }
  const added = [], updated = [], retitled = [], skipped = [], sessions = {};
  let next = 0;
  const ready = [];
  async function worker() {
    while (next < todo.length) {
      const t = todo[next++];
      let chat = null;
      try { chat = await deps.fetchChat(t.c.id); } catch {}
      const conv = chat ? toClaudeAiConversation(t.c, chat) : null;
      if (!conv) skipped.push(t.c.id);
      else ready.push({ t, conv });
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, todo.length)) }, worker));
  // l'app a pu être rouverte pendant la lecture : rien n'est écrit, le prochain passage (app refermée) recommencera
  if (onlyWhenClosed && ready.length && appRunning(thirdParty)) return { ok: false, reason: 'app rouverte pendant la lecture' };
  for (const { t, conv } of ready) {
    if (t.mode === 'title') {
      if (conv.name && conv.name !== t.have.record.title) {
        writeAtomic(t.have.file, JSON.stringify({ ...t.have.record, title: conv.name }, null, 2));
        if (state.sessions[t.sid]) state.sessions[t.sid].title = conv.name;
        retitled.push(conv.name);
      }
      continue;
    }
    {
      const p = conv.project_uuid ? projects.get(t.c.projectId) : null;
      const space = p ? spaceFor(dir, p, state, { home, now }) : null;
      // dossier de la session : 8 premiers caractères de l'id comme l'import (id complet si ce nom est déjà pris par une autre)
      const s8 = t.sid.slice(0, 8);
      const isNew = t.mode === 'new';
      const sdir = !isNew && state.sessions[t.sid]?.jsonl ? path.resolve(path.dirname(state.sessions[t.sid].jsonl), '..', '..', '..')
        : path.join(dir, fs.existsSync(path.join(dir, s8)) ? t.sid : s8);
      const cwd = path.join(sdir, 'outputs');
      const jdir = path.join(sdir, '.claude', 'projects', 'session');
      fs.mkdirSync(cwd, { recursive: true });
      fs.mkdirSync(jdir, { recursive: true });
      const jsonl = path.join(jdir, `${t.sid}.jsonl`);
      writeAtomic(jsonl, transcriptOf(conv, t.sid, cwd));
      const rec = sessionRecord({ sid: t.sid, title: conv.name, createdAt: Date.parse(conv.created_at) || now.getTime(),
        lastActivityAt: Date.parse(conv.updated_at) || now.getTime(), cwd, spaceId: space?.spaceId, folder: space?.folder });
      const recFile = path.join(dir, `local_${t.sid}.json`);
      if (!isNew && t.have?.record) {
        for (const k of ['processName', 'vmProcessName', 'isArchived', 'spaceId', 'spaceIdSetBy']) if (t.have.record[k] !== undefined) rec[k] = t.have.record[k];
        const was = state.sessions[t.sid]?.title ?? cleanTitle(t.c.title);
        if (t.have.record.title && t.have.record.title !== was) rec.title = t.have.record.title;   // renommée dans l'app : gardé
      }
      writeAtomic(recFile, JSON.stringify(rec, null, 2));
      state.sessions[t.sid] = { chatId: conv.uuid, fsAt: t.fsAt, jsonl, size: fs.statSync(jsonl).size, title: rec.title, v: FORMAT };
      state.seen[t.sid] = { chatId: conv.uuid, title: rec.title };
      sessions[t.sid] = { chatId: conv.uuid, title: rec.title };
      (isNew ? added : updated).push(rec.title);
    }
  }
  // supprimées dans l'app → supprimées aussi sur le site (réglage deleteOnSite) : copie locale d'abord (corbeille), au plus
  // MAX_REMOVED_AT_ONCE par passage, jamais un chat qu'une autre conversation utilise (reprise, emprunt).
  const siteDeleted = [];
  const pending = Object.entries(state.removed).filter(([, r]) => r.site == null);
  if (pending.length && deleteOnSite && typeof deps.deleteChat === 'function') {
    const gw = gatewayChats(fsHome);
    const inUse = new Set([...existing.keys()].map(s => gw.get(s)?.chatId).filter(Boolean));
    for (const [sid, r] of pending.slice(0, MAX_REMOVED_AT_ONCE)) {
      if (r.app) {
        const g = gw.get(sid);
        if (!g) { r.site = 'sans chat'; continue; }
        if (!g.sole) { r.site = 'chat partagé'; continue; }
        r.chatId = g.chatId;
      }
      if (!r.chatId) { r.site = 'sans chat'; continue; }
      if (inUse.has(r.chatId)) { r.site = 'utilisée ailleurs'; continue; }
      r.tries = (r.tries || 0) + 1;
      let chat = null;
      try { chat = await deps.fetchChat(r.chatId); } catch {}
      const backup = chat ? backupChat(fsHome, r, chat, now) : null;
      let ok = false;
      if (backup) { try { ok = !!(await deps.deleteChat(r.chatId)); } catch {} }
      if (ok) { r.site = 'supprimée'; r.backup = backup; siteDeleted.push(r); }
      else {
        if (backup) { try { fs.rmSync(backup); } catch {} }
        if (r.tries >= 3) r.site = chat ? 'refusée' : 'illisible';
      }
    }
  }
  if (Object.keys(sessions).length) saveImports(fsHome, sessions, now);
  state.lastRun = now.toISOString();
  fs.mkdirSync(path.dirname(stateFile(fsHome)), { recursive: true });
  fs.writeFileSync(stateFile(fsHome), JSON.stringify(state, null, 1) + '\n');
  return { ok: true, added, updated, retitled, kept: kept.length, skipped, removed, siteDeleted, wiped: wiped && gone.length > 0, dir };
}

/**
 * Boucle de la passerelle : une synchronisation au démarrage, puis toutes les `everyMs`. L'app ne relit ses sessions qu'à son
 * démarrage (rien ne surveille ce dossier pendant qu'elle tourne) : ce qui est écrit s'affiche à sa prochaine ouverture.
 * Chaque passage qui change quelque chose (ou échoue) est noté dans le journal de la passerelle. → arrêt()
 */
export function startAutoSync(deps, { thirdParty, fsHome, everyMs = 60_000, firstMs = 5000, log = () => {}, onChange = () => {} } = {}) {
  let busy = false, stopped = false;
  const tick = async () => {
    if (busy || stopped) return;
    busy = true;
    try {
      const r = await syncOnce(deps, { thirdParty, fsHome });
      if (!r.ok) log({ event: 'app-sync', raison: r.reason });
      else if (r.added.length || r.updated.length || r.retitled.length || r.skipped.length || r.removed?.length || r.siteDeleted?.length || r.wiped) {
        log({ event: 'app-sync', added: r.added.length, updated: r.updated.length, retitled: r.retitled.length, skipped: r.skipped.length,
          ...(r.removed?.length ? { supprimées: r.removed.length } : {}), ...(r.siteDeleted?.length ? { supprimeesSurLeSite: r.siteDeleted.length } : {}),
          ...(r.wiped ? { disparuesEnMasse: true } : {}) });
        if (r.added.length || r.updated.length || r.retitled.length) onChange(r);
      }
    } catch (e) { log({ event: 'app-sync', erreur: String(e?.message || e).slice(0, 200) }); }
    finally { busy = false; }
  };
  const t = setInterval(tick, everyMs);
  t.unref?.();
  const first = setTimeout(tick, firstMs);
  first.unref?.();
  return () => { stopped = true; clearInterval(t); clearTimeout(first); };
}
