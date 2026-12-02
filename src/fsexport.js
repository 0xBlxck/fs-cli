// Conversations France Student → fichier d'export au format de claude.ai (zip : conversations.json + projects.json).
// L'app Claude l'importe elle-même (Réglages › import des données claude.ai, réglage géré « claudeAiImport ») : chaque
// conversation devient une session de la barre de gauche, chaque projet France Student un projet de l'app.
// La session importée garde un identifiant calculé à partir de celui de la conversation (comme le fait l'import de l'app) :
// la passerelle s'en sert pour continuer dans le MÊME chat France Student (imports.json), sans le recréer.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

/** espace de noms des identifiants de session créés par l'import de l'app (Claude Code « import-conversations », 2.1.331) */
export const IMPORT_NAMESPACE = '5f3a2c5e-6b8f-4b27-9c0e-2d7f1a9b3c44';   // scan-ignore

/** UUID version 5 (SHA-1) de `name` dans l'espace de noms `ns` */
export function uuidV5(name, ns = IMPORT_NAMESPACE) {
  const h = crypto.createHash('sha1').update(Buffer.concat([Buffer.from(ns.replace(/-/g, ''), 'hex'), Buffer.from(String(name), 'utf8')])).digest();
  const b = Buffer.from(h.subarray(0, 16));
  b[6] = (b[6] & 0x0f) | 0x50;
  b[8] = (b[8] & 0x3f) | 0x80;
  const x = b.toString('hex');
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}

const isUuid = s => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(s || ''));
const iso = v => { const d = new Date(v); return isNaN(d) ? new Date(0).toISOString() : d.toISOString(); };

/** titre coupé par le site (« Combien de... »), commencé par une note technique (« [Reprise : ... ») ou vide */
export const titleIsCut = t => !String(t || '').trim() || /(?:\.\.\.|…)\s*$/.test(String(t)) || /^\s*\[/.test(String(t));

/**
 * Titre lisible d'une conversation : celui du site s'il est complet ; sinon le début du 1er message de l'utilisateur
 * (France Student titre une conversation par ses 2-3 premiers mots suivis de « ... »).
 */
export function betterTitle(fsTitle, userTexts, max = 70) {
  const t = cleanTitle(fsTitle);
  if (!titleIsCut(t)) return t;
  const texts = (Array.isArray(userTexts) ? userTexts : [userTexts]).map(x => String(x || '')).filter(Boolean);
  // messages techniques de FS-CLI : objectif de /goal (on garde l'objectif), reprise après un résumé (on prend le message suivant)
  const fromText = x => {
    const goal = /^\[Objectif fixé avec \/goal : « ([\s\S]*?) »/.exec(x);
    if (goal) return `Objectif : ${goal[1]}`;
    if (/^\[Reprise\b/.test(x)) return x.replace(/^\[[^\]]*\]\s*/, '').split('\n').map(l => l.trim()).find(l => l && !/^\d+\.\s*[\p{L} ]{0,30}$/u.test(l)) || '';
    return x.split('\n').map(l => l.trim()).find(Boolean) || '';
  };
  const first = texts.find(x => !/^\[Reprise\b/.test(x)) ?? texts[0] ?? '';
  const s = fromText(first).replace(/\s+/g, ' ');
  if (!s) return t.replace(/^\[[^\]]*\]?\s*/, '').trim() || 'Conversation France Student';
  if (s.length <= max) return s;
  const c = s.slice(0, max - 1), sp = c.lastIndexOf(' ');
  return (sp > max / 2 ? c.slice(0, sp) : c) + '…';
}

/** titre affiché, sans l'étiquette technique de FS-CLI (« [8ef0] », « [7eee·cc] ») */
export const cleanTitle = t => String(t || '').replace(/^\s*\[[0-9a-z]{2,8}(?:·[0-9a-z]{1,4})?\]\s*/i, '').replace(/\s+/g, ' ').trim();

// Ajouts techniques de FS-CLI (moteur, passerelle) dans les messages enregistrés chez France Student : jamais montrés comme
// si l'utilisateur les avait écrits.
const NOTE_START = /^\[(?:Ces fichiers|Dossier cible|L'utilisateur|Dossier courant|Info de FS-CLI|Info :|Résultats|Contenu de la page|Contexte VS Code|Ton document|Le document|Une image générée|Image générée|Avant l'interruption|Suite de cette conversation|Nouvelle tâche|Retour en arrière|Consignes du projet mises à jour)[\s\S]*?\]\s*(?:\n|$)/;
const PAREN_NOTE = /^\((?:L'utilisateur a interrompu|Réponse affichée entre-temps|Le dossier de travail est maintenant|Les commandes de run_command|Les consignes du projet|Dossiers ajoutés|Nouveaux dossiers)[^\n]*\)\s*(?:\n|$)/;
const TRAILING = /\n\n\[(?:Info de FS-CLI|Info :|Guide «|Format de réponse|Instructions du projet|Sois concis|Outils MCP|Préprompt|Mémoire|Faits|Contexte)/;
const TECHNICAL = [
  /^Continue\s*:/i,                                                // reprises techniques (coupure, erreur)
  /^Précision\s*:\s*tu as le droit/i,
];

/** texte lisible d'un message enregistré chez France Student ('' : rien à montrer) */
export function cleanMessage(role, text) {
  let s = String(text ?? '').replace(/\r\n/g, '\n');
  if (role !== 'user') return s.trim();
  s = s.replace(/^\s*\[[0-9a-z]{2,8}(?:·[0-9a-z]{1,4})?\]\s*/i, '');
  for (let k = 0; k < 8; k++) {
    const before = s;
    s = s.replace(NOTE_START, '').replace(PAREN_NOTE, '').replace(/^\s*\[[0-9a-z]{2,8}(?:·[0-9a-z]{1,4})?\]\s*/i, '');
    // préambule de la passerelle : « Contexte : dossier de travail … » jusqu'à la ligne vide (après les consignes CLAUDE.md s'il y en a)
    if (/^Contexte : dossier de travail /.test(s)) {
      const md = s.indexOf('\n[Consignes du projet (CLAUDE.md, extrait) :');
      const from = md >= 0 ? Math.max(md, s.indexOf(']\n\n', md)) : 0;
      const end = s.indexOf('\n\n', from);
      s = end >= 0 ? s.slice(end + 2) : '';
    }
    if (s === before) break;
  }
  const cut = s.search(TRAILING);
  if (cut > 0) s = s.slice(0, cut);
  s = s.trim();
  return TECHNICAL.some(re => re.test(s)) ? '' : s;
}

/**
 * Conversation France Student (GET /chats/{id}) → conversation au format de claude.ai. Messages vides (appels d'outils,
 * résultats d'outils, reprises techniques) laissés de côté ; deux messages de suite du même côté sont réunis.
 * → { uuid, name, created_at, updated_at, project_uuid, chat_messages } | null (rien de lisible)
 */
export function toClaudeAiConversation(meta, chat) {
  const msgs = Array.isArray(chat?.chatMessages) ? chat.chatMessages : [];
  const out = [];
  for (const m of msgs) {
    if (m?.role !== 'user' && m?.role !== 'assistant') continue;
    const text = cleanMessage(m.role, m.content);
    if (!text) continue;
    const sender = m.role === 'user' ? 'human' : 'assistant';
    const last = out.at(-1);
    if (last && last.sender === sender) {
      last.text += '\n\n' + text;
      last.content[0].text = last.text;
      last.updated_at = iso(m.createdAt);
      continue;
    }
    const at = iso(m.createdAt);
    const uuid = isUuid(m.id) ? String(m.id).toLowerCase() : uuidV5(`${meta.id}:${m.id ?? out.length}`);
    out.push({
      uuid, parent_message_uuid: last ? last.uuid : null, sender, text,
      content: [{ type: 'text', text, start_timestamp: at, stop_timestamp: at, citations: [] }],
      created_at: at, updated_at: at, attachments: [], files: [],
    });
  }
  if (!out.length) return null;
  return {
    uuid: String(meta.id).toLowerCase(),
    name: betterTitle(meta.title || chat?.title, out.filter(m => m.sender === 'human').map(m => m.text)),
    summary: '',
    created_at: iso(meta.createdAt || chat?.createdAt),
    updated_at: iso(meta.lastMessageAt || chat?.lastMessageAt || meta.createdAt),
    project_uuid: meta.projectId || chat?.projectId || null,
    chat_messages: out,
  };
}

/** projet France Student → projet au format de claude.ai (consignes du projet gardées) */
export function toClaudeAiProject(p) {
  const at = iso(p.createdAt);
  return { uuid: String(p.id).toLowerCase(), name: String(p.name || 'Projet France Student'), description: '', is_private: true,
    prompt_template: String(p.customInstructions || ''), created_at: at, updated_at: at, docs: [], files: [] };
}

// ── Zip (sans dépendance) ────────────────────────────────────────────────────────────────────────────────────────────

const CRC_TABLE = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(buf) {
  if (typeof zlib.crc32 === 'function') return zlib.crc32(buf) >>> 0;
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** zip (compression « deflate ») de fichiers { nom: Buffer | texte } → Buffer */
export function zipFiles(files, date = new Date()) {
  const dosTime = ((date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2)) & 0xffff;
  const dosDate = (((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate()) & 0xffff;
  const locals = [], centrals = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
    const packed = zlib.deflateRawSync(data, { level: 9 });
    const fname = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(8, 8);
    local.writeUInt16LE(dosTime, 10); local.writeUInt16LE(dosDate, 12); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(fname.length, 26); local.writeUInt16LE(0, 28);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10); central.writeUInt16LE(dosTime, 12); central.writeUInt16LE(dosDate, 14); central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(packed.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(fname.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, fname, packed);
    centrals.push(central, fname);
    offset += local.length + fname.length + packed.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  const count = Object.keys(files).length;
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(count, 8); end.writeUInt16LE(count, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

// ── Export complet ───────────────────────────────────────────────────────────────────────────────────────────────────

/** fichier des conversations importées dans l'app : { idDeSession: { chatId, title, at } } (lu par la passerelle) */
export function importsFile(home) { return path.join(home, 'claude-app', 'imports.json'); }

export function readImports(home) {
  try { const j = JSON.parse(fs.readFileSync(importsFile(home), 'utf8')); return j && typeof j === 'object' ? j : {}; } catch { return {}; }
}

/**
 * Exporte des conversations France Student. deps : { listChats() → [méta], listProjects() → [projet], fetchChat(id) }.
 * opts : { ids (seulement celles-ci), projectId (seulement ce projet), limit, concurrency, onProgress(n, total) }.
 * → { zip: Buffer, conversations: n, projects: n, skipped: [{ id, why }], sessions: { idDeSession: { chatId, title } } }
 */
/** conversation créée par la passerelle (app Claude, fs-cli claude) : étiquette « [ab12·cc] » ; elle existe déjà côté Claude */
export const fromClaudeSide = c => /^\s*\[[0-9a-z]{2,8}·cc\]/i.test(String(c?.title || ''));

export async function buildFsExport(deps, { ids = null, projectId = null, limit = 0, concurrency = 4, onProgress = null, now = new Date(), withClaudeSide = false } = {}) {
  let list = (await deps.listChats()) || [];
  const claudeSide = withClaudeSide ? [] : list.filter(fromClaudeSide);
  if (!withClaudeSide) list = list.filter(c => !fromClaudeSide(c));
  if (ids?.length) { const want = new Set(ids.map(x => String(x).toLowerCase())); list = list.filter(c => want.has(String(c.id).toLowerCase())); }
  if (projectId) list = list.filter(c => c.projectId === projectId);
  list = list.filter(c => isUuid(c?.id));
  list.sort((a, b) => String(b.lastMessageAt || b.createdAt || '').localeCompare(String(a.lastMessageAt || a.createdAt || '')));
  if (limit > 0) list = list.slice(0, limit);
  const projects = ((await deps.listProjects().catch(() => [])) || []).filter(p => isUuid(p?.id));
  const conversations = [], skipped = [], sessions = {};
  let done = 0, next = 0;
  async function worker() {
    while (next < list.length) {
      const meta = list[next++];
      let chat = null;
      try { chat = await deps.fetchChat(meta.id); } catch {}
      if (!chat) skipped.push({ id: meta.id, why: 'illisible' });
      else {
        const conv = toClaudeAiConversation(meta, chat);
        if (!conv) skipped.push({ id: meta.id, why: 'vide' });
        else { conversations.push(conv); sessions[uuidV5(conv.uuid)] = { chatId: conv.uuid, title: conv.name }; }
      }
      onProgress?.(++done, list.length);
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, list.length)) }, worker));
  conversations.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  const used = new Set(conversations.map(c => c.project_uuid).filter(Boolean));
  const projectList = projects.filter(p => used.has(String(p.id).toLowerCase()) || used.has(p.id)).map(toClaudeAiProject);
  const known = new Set(projectList.map(p => p.uuid));
  for (const c of conversations) if (c.project_uuid && !known.has(String(c.project_uuid).toLowerCase())) c.project_uuid = null;
  else if (c.project_uuid) c.project_uuid = String(c.project_uuid).toLowerCase();
  const zip = zipFiles({ 'conversations.json': JSON.stringify(conversations), 'projects.json': JSON.stringify(projectList) }, now);
  return { zip, conversations: conversations.length, projects: projectList.length, skipped, sessions, claudeSide: claudeSide.length };
}

/** note les sessions importées (fusion avec les précédentes) pour que la passerelle les rattache à leur chat France Student */
export function saveImports(home, sessions, now = new Date()) {
  const all = readImports(home);
  for (const [sid, v] of Object.entries(sessions)) all[sid] = { ...v, at: now.toISOString() };
  fs.mkdirSync(path.dirname(importsFile(home)), { recursive: true });
  fs.writeFileSync(importsFile(home), JSON.stringify(all, null, 1) + '\n');
  return importsFile(home);
}
