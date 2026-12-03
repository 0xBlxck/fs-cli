// Serveur MCP (fs-cli --mcp) : d'autres agents (Antigravity, Claude Code, Codex…) utilisent France Student à travers FS-CLI.
// Transport stdio : JSON-RPC 2.0, un message JSON par ligne. STDOUT ne contient QUE du JSON-RPC (tout le reste est redirigé).
// Outils : fs_models (liste des modèles), fs_ask (question simple, sans outils), fs_agent (vrai agent FS-CLI, sans humain : tout ce
// qui demanderait une confirmation est REFUSÉ automatiquement). Aucune dépendance npm.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import util from 'node:util';
import readline from 'node:readline';
import { TOKEN, VERSION, cfg, saveCfgKeys, setToken, FILES, ROOT, HOME_DIR } from './config.js';
import { FALLBACK_AGENTS } from './agents-table.js';               // modèles connus si /chats/agents ne répond pas (mêmes valeurs que cli.js)
import { streamChat, fetchAgents, fetchAgentsFull, requestJson, lastMessageImages, fetchApiFile, setProjectOverride, fetchChatsList, listFsProjects, uploadFile, fetchChat, isBrokenHistory, isForeignHistory, isLockedChat, withDocumentContents } from './api.js';
import { fetchUserUsage } from './account.js';
import { sensitivePathReason } from './permissions.js';
import { newSid, tag, lastReset, createdToday, DAILY_LIMIT } from './chats.js';
import { isFolderTrusted, isBroadFolder, trustFolder } from './trust.js';
import { summarizeChanges } from './changes.js';
import * as ui from './ui.js';

export const PROTOCOL_VERSION = '2025-06-18';
const SUPPORTED_VERSIONS = [PROTOCOL_VERSION, '2025-03-26', '2024-11-05'];
export const SERVER_NAME = 'france-student';

const NO_TOKEN = 'Aucune clé de session France Student n\'est configurée pour FS-CLI. ' +
  'Lance « fs-cli » une fois dans un terminal pour te connecter (assistant de connexion), puis rappelle l\'outil (inutile de redémarrer l\'application de l\'agent).';
const EXPIRED = 'Clé de session France Student expirée ou refusée (401). Lance « fs-cli --login » dans un terminal pour te reconnecter, ' +
  'puis rappelle l\'outil : inutile de redémarrer l\'application de l\'agent.';
/** 401 : clé de session expirée ou révoquée */
const expired = e => e?.status === 401 || /^401\b/.test(String(e?.message || ''));

/** Clés de session écrites dans les .env de FS-CLI : « fs-cli --login » les change pendant que le serveur tourne.
 *  ~/.fs-cli/.env d'abord : c'est celui que « fs-cli --login » écrit (setup.js), donc la clé la plus récente. */
export function envTokens(files = [path.join(HOME_DIR, '.env'), path.join(ROOT, '.env')]) {
  const out = [];
  for (const f of files) {
    let raw = '';
    try { raw = fs.readFileSync(f, 'utf8').replace(/^﻿/, ''); } catch { continue; }
    for (const line of raw.split(/\r?\n/)) {
      const m = line.match(/^\s*FS_SESSION_TOKEN\s*=\s*(.*?)\s*$/);
      if (!m) continue;
      let v = m[1];
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
      if (v) out.push(v);
    }
  }
  return out;
}

const INSTRUCTIONS = 'Serveur MCP de FS-CLI (client communautaire non officiel de France Student AI). ' +
  'fs_models liste les modèles ; fs_ask pose une question à un modèle France Student (texte, recherche web en option) ; ' +
  'fs_agent confie une tâche de code à l\'agent FS-CLI dans un dossier que l\'utilisateur a approuvé ; fs_image génère une image ; ' +
  'fs_web répond avec la recherche web ; fs_files fait analyser des images, PDF ou fichiers texte ; fs_conversations liste, relit ou choisit une conversation du compte ; ' +
  'fs_usage montre ce qu\'il reste du quota. ' +
  'Si un outil répond « Rien n\'a été envoyé… », demande à l\'utilisateur où écrire avant de rappeler l\'outil. Le compte est limité à 50 nouvelles conversations par jour : les conversations sont réutilisées, n\'utilise new_conversation que si c\'est nécessaire.';

export const TOOL_DEFS = [
  {
    name: 'fs_models',
    title: 'Modèles France Student',
    description: 'Liste les modèles disponibles sur le compte France Student de l\'utilisateur : identifiant (ex. -2003), nom (ex. « Claude Sonnet 5.5 ») et taille de la fenêtre de contexte quand elle est connue. ' +
      'Le nom ou l\'identifiant peut ensuite être passé dans le paramètre « model » de fs_ask et fs_agent.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: 'fs_ask',
    title: 'Demander à France Student',
    description: 'Envoie une question à un modèle France Student et renvoie sa réponse en texte. Le modèle n\'a AUCUN accès aux fichiers ni aux commandes : ' +
      'mets dans « prompt » tout le contexte utile. Une seule conversation, choisie par l\'utilisateur, est réutilisée (le modèle se souvient des échanges précédents) ; ' +
      'new_conversation=true en démarre une nouvelle (à éviter : le compte est limité à 50 nouvelles conversations par jour). ' +
      'Les modèles GPT savent GÉNÉRER DES IMAGES : demande-le dans « prompt » ; l\'image est renvoyée dans la réponse (save_dir pour l\'enregistrer aussi sur le disque).',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'La question ou la demande, avec tout le contexte nécessaire.' },
        model: { type: 'string', description: 'Modèle à utiliser : nom (ex. « sonnet », « Claude Opus 5.5 », « luna ») ou identifiant (ex. « -2003 »). Par défaut : le modèle choisi dans fs-cli.' },
        new_conversation: { type: 'boolean', description: 'true = nouvelle conversation (oublie les échanges précédents). Par défaut false.', default: false },
        conversation_id: { type: 'string', description: 'Où écrire : "mcp" (la conversation du MCP), "new" (nouvelle conversation) ou l\'identifiant d\'une conversation France Student. Seulement selon le choix de l\'utilisateur.' },
        save_dir: { type: 'string', description: 'Dossier (chemin absolu) où enregistrer les images générées. Facultatif : sans lui, les images sont seulement renvoyées dans la réponse.' },
        web_search: { type: 'boolean', description: 'true = le modèle peut chercher sur le web pour répondre. Par défaut false.', default: false },
      },
      required: ['prompt'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: 'fs_agent',
    title: 'Agent FS-CLI (France Student)',
    description: 'Confie une tâche à l\'agent FS-CLI : un modèle France Student lit, cherche et modifie les fichiers du dossier « folder » avec les outils officiels de France Student, puis renvoie son compte rendu, ' +
      'la liste des fichiers modifiés et le nombre d\'appels d\'outils. Le dossier doit être un chemin ABSOLU déjà approuvé par l\'utilisateur dans fs-cli (sinon refus). ' +
      'Aucun humain ne répond aux confirmations : les actions sensibles (commandes dangereuses ou à confirmer, chemins protégés, secrets, écritures hors du dossier) sont refusées automatiquement. ' +
      'Les modifications de fichiers dans le dossier sont permises. Chaque dossier a sa propre conversation, réutilisée d\'une tâche à l\'autre (même après un redémarrage), ' +
      'sauf si l\'utilisateur a choisi une conversation précise (conversation_id, ou fs_conversations « select »).',
    inputSchema: {
      type: 'object',
      properties: {
        task: { type: 'string', description: 'La tâche à réaliser, précise et complète (fichiers concernés, résultat attendu).' },
        folder: { type: 'string', description: 'Chemin absolu du dossier de travail (déjà approuvé avec fs-cli).' },
        model: { type: 'string', description: 'Modèle (nom ou identifiant, voir fs_models). Par défaut : le modèle choisi dans fs-cli. Les modèles Claude acceptent le mieux de travailler avec les outils.' },
        new_conversation: { type: 'boolean', description: 'true = nouvelle conversation pour ce dossier. Par défaut false.', default: false },
        conversation_id: { type: 'string', description: 'Où écrire : "mcp", "new" ou l\'identifiant d\'une conversation France Student. Seulement selon le choix de l\'utilisateur.' },
      },
      required: ['task', 'folder'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  },
  {
    name: 'fs_image',
    title: 'Générer une image (France Student)',
    description: 'Génère une image avec un modèle GPT de France Student et la renvoie directement (contenu image). Décris précisément ce que tu veux (sujet, style, cadrage, couleurs, texte éventuel). ' +
      'save_dir (chemin absolu) pour l\'enregistrer aussi sur le disque. Utilise la conversation du MCP (pas de nouvelle conversation).',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'Description de l\'image à générer.' },
        model: { type: 'string', description: 'Modèle GPT à utiliser (facultatif ; par défaut le meilleur modèle GPT du compte).' },
        save_dir: { type: 'string', description: 'Dossier (chemin absolu) où enregistrer l\'image. Facultatif.' },
        conversation_id: { type: 'string', description: 'Où écrire : "mcp", "new" ou l\'identifiant d\'une conversation (selon le choix de l\'utilisateur).' },
      },
      required: ['prompt'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: 'fs_web',
    title: 'Recherche web (France Student)',
    description: 'Pose une question à un modèle France Student AVEC sa recherche web activée : actualité, documentation récente, prix, versions de bibliothèques… Renvoie une réponse rédigée, avec ses sources quand le modèle les donne.',
    inputSchema: {
      type: 'object',
      properties: {
        question: { type: 'string', description: 'La question, précise (ce qu\'il faut chercher et ce qu\'il faut en retenir).' },
        model: { type: 'string', description: 'Modèle (facultatif, voir fs_models).' },
        conversation_id: { type: 'string', description: 'Où écrire : "mcp", "new" ou l\'identifiant d\'une conversation (selon le choix de l\'utilisateur).' },
      },
      required: ['question'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: 'fs_files',
    title: 'Analyser des fichiers (France Student)',
    description: 'Envoie 1 à 5 fichiers du PC à un modèle France Student avec une consigne : images (capture d\'écran, maquette, photo, schéma), PDF, ou fichiers texte (code, Markdown, CSV, JSON, logs). ' +
      'Chemins ABSOLUS. Les fichiers sensibles (clés, mots de passe, .env, dossiers système) sont refusés.',
    inputSchema: {
      type: 'object',
      properties: {
        paths: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 5, description: 'Chemins absolus des fichiers.' },
        prompt: { type: 'string', description: 'Ce que le modèle doit faire avec ces fichiers.' },
        model: { type: 'string', description: 'Modèle (facultatif, voir fs_models).' },
        conversation_id: { type: 'string', description: 'Où écrire : "mcp", "new" ou l\'identifiant d\'une conversation (selon le choix de l\'utilisateur).' },
      },
      required: ['paths', 'prompt'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: 'fs_conversations',
    title: 'Conversations France Student',
    description: 'Les conversations du compte France Student (y compris celles faites sur le site et rangées dans des projets). ' +
      'action « list » : les plus récentes (titre, identifiant, projet, date) ; « read » : relit les messages d\'une conversation (conversation_id) ; ' +
      '« select » : en fait la conversation utilisée par fs_ask / fs_agent / fs_image (seulement si l\'utilisateur le demande).',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'read', 'select'], default: 'list' },
        conversation_id: { type: 'string', description: 'Pour read et select.' },
        limit: { type: 'integer', minimum: 1, maximum: 60, description: 'list : nombre de conversations (20 par défaut) ; read : nombre de derniers messages (20 par défaut).' },
        search: { type: 'string', description: 'list : ne garder que les titres qui contiennent ce texte.' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, openWorldHint: true },
  },
  {
    name: 'fs_usage',
    title: 'Consommation France Student',
    description: 'Ce qu\'il reste sur le compte France Student : budget de chat du jour (pourcentage, heure de remise à zéro), nouvelles conversations créées aujourd\'hui sur 50, autres limites. À consulter avant une grosse tâche.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
];

/** même logique que resolveModel de cli.js : identifiant exact, numéro dans la liste, nom exact, puis nom partiel */
export function resolveModelIn(agents, arg) {
  arg = String(arg ?? '').trim();
  if (!arg) return null;
  if (agents[arg]) return parseInt(arg);
  const keys = Object.keys(agents);
  if (/^\d{1,2}$/.test(arg) && keys[parseInt(arg) - 1]) return parseInt(keys[parseInt(arg) - 1]);
  const low = arg.toLowerCase();
  const hit = keys.find(k => String(agents[k]).toLowerCase() === low) || keys.find(k => String(agents[k]).toLowerCase().includes(low));
  return hit ? parseInt(hit) : null;
}

/** EPERM / EACCES : sur Mac, c'est souvent la confidentialité (Bureau, Documents, iCloud…) qui bloque l'application hôte. */
const deniedCode = e => e?.code === 'EPERM' || e?.code === 'EACCES';
export function deniedMessage(p, platform = process.platform) {
  return platform === 'darwin'
    ? `Accès refusé par macOS (Confidentialité et sécurité) : ${p}\nAutorise l'application qui lance FS-CLI (Claude, Antigravity, VS Code, Terminal…) dans Réglages Système › Confidentialité et sécurité › Fichiers et dossiers (ou Accès complet au disque), puis relance-la.`
    : `Accès refusé : ${p} (droits insuffisants).`;
}
/** Début d'un fichier texte, sans le lire en entier : au plus maxChars × 4 octets (un caractère UTF-8 fait 4 octets au plus).
 *  partial = le fichier continue au-delà ; un caractère coupé en fin de lecture est retiré. */
export function readTextHead(file, size, maxChars) {
  const n = Math.max(0, Math.min(size, maxChars * 4));
  const buf = Buffer.alloc(n);
  const fd = fs.openSync(file, 'r');
  let got = 0;
  try { while (got < n) { const r = fs.readSync(fd, buf, got, n - got, got); if (!r) break; got += r; } }
  finally { fs.closeSync(fd); }
  const partial = got < size;
  let text = buf.subarray(0, got).toString('utf8');
  if (partial) text = text.replace(/�+$/, '');
  return { text, partial };
}
/** Clé d'un dossier pour retrouver sa session : chemin réel ; Windows et Mac (APFS) ne distinguent pas la casse. */
export function folderKey(dir, platform = process.platform) {
  let p = path.resolve(dir); try { p = fs.realpathSync.native(p); } catch {}
  return platform === 'win32' || platform === 'darwin' ? p.toLowerCase() : p;
}

const textResult = (text, isError = false) => ({ content: [{ type: 'text', text: String(text) }], ...(isError ? { isError: true } : {}) });
/** images générées → contenus MCP « image » (+ enregistrement si save_dir est donné) */
const MAX_IMG = 8_000_000;
function imageContents(imgs, saveDir) {
  const out = [], saved = [];
  let failed = '';
  for (const im of imgs) {
    if (!im?.data || im.data.length > MAX_IMG) continue;
    out.push({ type: 'image', data: im.data.toString('base64'), mimeType: /^image\/(png|jpeg|webp|gif)$/.test(im.mime) ? im.mime : 'image/png' });
    if (saveDir) { try { fs.mkdirSync(saveDir, { recursive: true }); const f = path.join(saveDir, String(im.name || 'image.png').replace(/[^\w.-]/g, '_')); fs.writeFileSync(f, im.data); saved.push(f); } catch (e) { failed ||= deniedCode(e) ? deniedMessage(saveDir).split('\n')[0] : String(e?.message || e); } }
  }
  return { out, saved, failed };
}
const withImages = (result, imgs, saveDir) => {
  if (!imgs.length) return result;
  const { out, saved, failed } = imageContents(imgs, saveDir);
  if (!out.length) return result;
  const note = `${out.length} image${out.length > 1 ? 's' : ''} générée${out.length > 1 ? 's' : ''} par France Student (jointe${out.length > 1 ? 's' : ''} ci-dessous)${saved.length ? ` · enregistrée${saved.length > 1 ? 's' : ''} : ${saved.join(', ')}` : failed ? ` · non enregistrée (${failed})` : ' · non enregistrée sur le disque (paramètre save_dir pour l\'enregistrer)'}.`;
  return { ...result, content: [...result.content, { type: 'text', text: note }, ...out] };
};

const rpcError = (id, code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });

/** Réponse automatique aux confirmations : toujours NON (aucun humain derrière le serveur MCP). */
const REFUSAL_NOTE = 'refus automatique : personne n\'est devant l\'écran pour confirmer cette action. Trouve une autre façon de faire, sans cette action, ou explique dans ta réponse ce que l\'utilisateur devra faire lui-même.';

/**
 * Cœur du serveur, sans entrées-sorties (testable). deps : remplaçables dans les tests.
 * handle(msg) → réponse JSON-RPC (objet) ou null (notification).
 */
export function createMcpServer(deps = {}) {
  const d = {
    hasToken: () => !!TOKEN || (!!d.reloadToken() && !!TOKEN),         // pas encore de clé : peut-être ajoutée depuis (fs-cli dans un terminal)
    /** relit les .env : true si une AUTRE clé que celle en cours (et pas déjà essayée : « tried ») a été trouvée, et prise */
    reloadToken: tried => {
      const t = envTokens().find(x => x !== TOKEN && !tried?.has(x));
      if (!t) return false;
      tried?.add(t); setToken(t); return true;
    },
    stream: streamChat,
    fetchAgents,
    fetchAgentsFull,                                                   // liste ModelDto (tableau), null si indisponible
    fetchApiFile,
    listChats: n => fetchChatsList(n),
    listProjects: listFsProjects,
    projectChats: async id => { const j = (await requestJson('GET', `/projects/${encodeURIComponent(id)}/chats`)).data; return Array.isArray(j) ? j : (j?.chats || []); },
    fetchChat,
    upload: uploadFile,
    userUsage: fetchUserUsage,
    runNative: null,                                                   // chargé à la demande (moteur natif + outils locaux)
    allowCommands: process.env.FS_MCP_ALLOW_COMMANDS === '1',
    foldersFile: FOLDERS_FILE,                                         // conversation de chaque dossier de fs_agent
    ...deps,
  };
  let agents = null;
  const askState = { chatId: cfg.mcpChat?.id || null, sid: newSid() };   // conversation du MCP retenue dans ta config : réutilisée après un redémarrage
  if (cfg.mcpProject !== 'same' && cfg.mcpProject !== undefined) setProjectOverride(cfg.mcpProject || false);
  /** conversation à utiliser : celle demandée (conversation_id), sinon celle du MCP */
  const chatFor = args => (typeof args.conversation_id === 'string' && /^[\w-]{8,64}$/.test(args.conversation_id) ? args.conversation_id : null);
  const remember = (id, title) => { if (id && cfg.mcpChat?.id !== id) saveCfgKeys({ mcpChat: { id, title: title || '', since: Date.now() } }); };
  const cleanTitle = t => String(t || '(sans titre)').replace(/^\[[0-9a-f]{4}(?:·[^\]]*)?\]\s*/i, '').replace(/\s+/g, ' ').trim().slice(0, 60) || '(sans titre)';
  // choix de l'utilisateur : « choseNow » vaut pour l'appel en cours ('mcp' = la conversation du MCP, 'new' = une neuve) ;
  // « pinned » = il a désigné une conversation précise (fs_conversations select, identifiant) : fs_agent l'utilise dans tous les dossiers
  let choseNow = false, pinned = false;

  // ── conversation propre à chaque dossier de fs_agent, retenue dans son propre fichier (clé du dossier → { id, at }) ──
  // jamais dans config.json : tout saveCfg() (fs-cli, api.js, native.js) réécrit ce fichier avec les seules clés connues et l'effacerait
  const FOLDERS_MAX = 30, FOLDER_CTX_MAX = 60;                         // dossiers retenus · contexte (%) au-delà duquel le dossier repart à neuf
  const validId = id => typeof id === 'string' && /^[\w-]{8,64}$/.test(id);
  const folderChats = () => readFolders(d.foldersFile);
  const folderChat = key => { const v = folderChats()[key]; return validId(v?.id) ? v.id : null; };
  const rememberFolder = (key, id) => {
    const all = folderChats();
    if (all[key]?.id === id) return;
    const kept = Object.entries(all).filter(([k]) => k !== key).sort((a, b) => (b[1]?.at || 0) - (a[1]?.at || 0)).slice(0, FOLDERS_MAX - 1);
    writeFolders(d.foldersFile, Object.fromEntries([...kept, [key, { id, at: Date.now() }]]));
  };
  const forgetFolderChat = id => {
    const all = folderChats(), left = Object.entries(all).filter(([, v]) => v?.id !== id);
    if (left.length !== Object.keys(all).length) writeFolders(d.foldersFile, Object.fromEntries(left));
  };
  /** limite des 50 nouvelles conversations du jour atteinte (vue par ce serveur, ou enregistrée par un autre fs-cli) */
  const limitHit = () => {
    let at = Number(cfg.dailyLimitHitAt) || 0;
    try { at = Math.max(at, Number(JSON.parse(fs.readFileSync(FILES.cfg, 'utf8')).dailyLimitHitAt) || 0); } catch {}
    return at > lastReset();
  };
  /** limite atteinte et dossier sans conversation : une conversation existante (celle du MCP, sinon celle du dernier dossier utilisé) */
  const borrowChat = () => {
    if (validId(askState.chatId)) return { id: askState.chatId, what: 'la conversation du MCP' };
    const last = Object.values(folderChats()).filter(v => validId(v?.id)).sort((a, b) => (b.at || 0) - (a.at || 0))[0];
    return last ? { id: last.id, what: 'la conversation d\'un autre dossier' } : null;
  };
  /** conversation supprimée ou verrouillée par France Student : plus personne ne l'utilise (MCP, dossiers, config) */
  const forgetChat = id => {
    if (!id) return;
    if (askState.chatId === id) { askState.chatId = null; pinned = false; saveCfgKeys({ mcpChat: null }); }
    for (const S of folders.values()) if (S.chatId === id) { S.chatId = null; S.pendingResults = []; S.own = true; }   // la neuve sera celle du dossier
    forgetFolderChat(id);
  };

  // ── requêtes vers le client (elicitation : l'IDE affiche un petit formulaire à l'utilisateur) ──
  let clientCanAsk = false, askedWhere = false, reqN = 0;
  const waiting = new Map();
  function request(method, params, signal, ms = 10 * 60_000) {
    if (!d.notify) return Promise.reject(new Error('pas de canal vers le client'));
    const id = `fs-cli-${++reqN}`;
    return new Promise((resolve, reject) => {
      const stop = () => { clearTimeout(timer); waiting.delete(id); signal?.removeEventListener?.('abort', onAbort); };
      const onAbort = () => { stop(); reject(Object.assign(new Error('annulé'), { name: 'AbortError' })); };
      const timer = setTimeout(() => { stop(); reject(new Error('pas de réponse de l\'utilisateur')); }, ms);
      timer.unref?.();
      signal?.addEventListener?.('abort', onAbort, { once: true });
      waiting.set(id, msg => { stop(); if (msg.error) reject(new Error(msg.error.message || 'refus du client')); else resolve(msg.result); });
      d.notify({ jsonrpc: '2.0', id, method, params });
    });
  }

  /** premier appel de la session : l'IDE demande où parler (boutons). null = rien demandé · { cancel } = l'utilisateur a fermé la fenêtre */
  /** IDE sans fenêtre de choix (Antigravity…) : rien n'est envoyé, l'agent doit d'abord demander à l'utilisateur où écrire */
  let pendingChoice = false;
  async function choiceText() {
    const [chats, projects] = await Promise.all([d.listChats(15).catch(() => []), d.listProjects().catch(() => [])]);
    const rows = [], seen = new Set();
    const add = (arr, proj) => { for (const x of Array.isArray(arr) ? arr : []) if (x?.id && !seen.has(x.id)) { seen.add(x.id); rows.push({ id: x.id, title: cleanTitle(x.title), proj, at: Date.parse(x.lastMessageAt || x.createdAt) || 0 }); } };
    add(chats);
    const some = (Array.isArray(projects) ? projects : []).filter(x => x?.id).slice(0, 5);
    (await Promise.all(some.map(x => d.projectChats(x.id).catch(() => [])))).forEach((arr, i) => add(arr, some[i].name));
    const list = rows.sort((a, b) => b.at - a.at).slice(0, 12).map(x => `  - ${x.title} · id ${x.id}${x.proj ? ` · projet « ${cleanTitle(x.proj)} »` : ''}`).join('\n');
    return 'Rien n\'a été envoyé à France Student. L\'utilisateur veut choisir la conversation où écrire : DEMANDE-LUI d\'abord, puis rappelle cet outil avec conversation_id :\n' +
      (askState.chatId ? `- "mcp" : la conversation du MCP${cfg.mcpChat?.title ? ` (« ${cleanTitle(cfg.mcpChat.title)} »)` : ''}\n` : '') +
      '- "new" : une nouvelle conversation (compte dans les 50 nouvelles conversations par jour)\n' +
      (list ? `- ou l'identifiant d'une de ses conversations :\n${list}\n` : '') +
      'Ensuite, ne redemande plus pendant cette session : les appels suivants utilisent la conversation choisie.';
  }
  /** choix de l'utilisateur transmis par l'agent : conversation_id = "mcp" | "new" | identifiant */
  function applyChoice(args) {
    const v = typeof args.conversation_id === 'string' ? args.conversation_id.trim() : '';
    if (/^(new|nouvelle?)$/i.test(v)) { delete args.conversation_id; args.new_conversation = true; choseNow = 'new'; pinned = false; }
    else if (/^(mcp|courante|current|session)$/i.test(v)) { delete args.conversation_id; choseNow = 'mcp'; }
    else if (/^[\w-]{8,64}$/.test(v)) { if (pendingChoice) { askState.chatId = v; remember(v); folders.clear(); delete args.conversation_id; choseNow = 'mcp'; pinned = true; } }
    else if (args.new_conversation !== true) return;                   // aucun choix exprimé
    askedWhere = true; pendingChoice = false;
  }

  async function chooseWhere(signal) {
    if (askedWhere || cfg.mcpAskWhere === false) return null;
    if (!clientCanAsk) { pendingChoice = true; return { ask: await choiceText() }; }
    askedWhere = true;
    const [chats, projects] = await Promise.all([d.listChats(12).catch(() => []), d.listProjects().catch(() => [])]);
    const conv = [], convNames = [];
    if (askState.chatId) { conv.push('keep'); convNames.push(`Continuer la conversation du MCP${cfg.mcpChat?.title ? ` (« ${cleanTitle(cfg.mcpChat.title)} »)` : ''}`); }
    conv.push('new'); convNames.push('Nouvelle conversation');
    const titles = new Map();
    for (const ch of (Array.isArray(chats) ? chats : []).slice(0, 10)) {
      if (!ch?.id || ch.id === askState.chatId || !/^[\w-]{8,64}$/.test(ch.id)) continue;
      conv.push(`chat:${ch.id}`); convNames.push(`Conversation « ${cleanTitle(ch.title)} »`); titles.set(ch.id, ch.title || '');
    }
    const properties = {
      conversation: { type: 'string', title: 'Conversation France Student', description: 'Où le MCP doit écrire sur ton compte France Student', enum: conv, enumNames: convNames, default: conv[0] },
    };
    const projs = (Array.isArray(projects) ? projects : []).filter(p => p?.id).slice(0, 10);
    const curProj = cfg.mcpProject === 'same' || cfg.mcpProject === undefined ? 'same' : cfg.mcpProject?.id ? `project:${cfg.mcpProject.id}` : 'none';
    const pe = ['same', 'none', ...projs.map(p => `project:${p.id}`)];
    properties.project = { type: 'string', title: 'Ranger une nouvelle conversation dans', description: 'Seulement pour une nouvelle conversation',
      enum: pe, enumNames: ['Comme FS-CLI', 'Aucun projet (conversations normales)', ...projs.map(p => `Projet « ${cleanTitle(p.name)} »`)], default: pe.includes(curProj) ? curProj : 'same' };
    properties.remember = { type: 'boolean', title: 'Retenir ce choix et ne plus demander', default: false };
    let r;
    try {
      r = await request('elicitation/create', { message: 'France Student : dans quelle conversation le MCP doit-il parler ?', requestedSchema: { type: 'object', properties, required: ['conversation'] } }, signal);
    } catch (e) { if (e?.name === 'AbortError') throw e; return null; }   // le client ne sait pas afficher le formulaire : choix enregistré
    if (r?.action !== 'accept') { askedWhere = false; return { cancel: true }; }   // fenêtre fermée : on redemandera
    const v = r.content || {};
    if (typeof v.project === 'string' && pe.includes(v.project)) {
      const p = v.project === 'same' ? undefined : v.project === 'none' ? false : (pr => pr && { id: pr.id, name: pr.name })(projs.find(x => `project:${x.id}` === v.project));
      setProjectOverride(p);
      if (v.remember === true) saveCfgKeys({ mcpProject: p === undefined ? 'same' : p });
    }
    if (v.conversation === 'new') { askState.chatId = null; askState.sid = newSid(); folders.clear(); choseNow = 'new'; pinned = false; }
    else if (typeof v.conversation === 'string' && v.conversation.startsWith('chat:') && conv.includes(v.conversation)) {
      const id = v.conversation.slice(5);
      askState.chatId = id; remember(id, titles.get(id)); folders.clear(); choseNow = 'mcp'; pinned = true;
    } else if (v.conversation === 'keep') choseNow = 'mcp';
    if (v.remember === true) saveCfgKeys({ mcpAskWhere: false });
    return null;
  }
  /** dossier pas encore approuvé : l'IDE le demande à l'utilisateur (c'est lui qui clique, jamais l'agent). Jamais pour un disque entier ou le dossier personnel. */
  async function askTrust(dir, signal) {
    if (!clientCanAsk || isBroadFolder(dir)) return false;
    let r;
    try {
      r = await request('elicitation/create', {
        message: `Faire confiance à ce dossier ?\n${dir}\n\nL'agent FS-CLI (modèle France Student) pourra y lire, créer et modifier des fichiers. Les commandes et actions sensibles restent refusées automatiquement.`,
        requestedSchema: { type: 'object', properties: { trust: { type: 'string', title: 'Ta réponse', enum: ['always', 'session', 'no'], enumNames: ['Oui, je fais confiance à ce dossier', 'Oui, pour cette session seulement', 'Non'], default: 'always' } }, required: ['trust'] },
      }, signal);
    } catch (e) { if (e?.name === 'AbortError') throw e; return false; }
    const v = r?.action === 'accept' ? r.content?.trust : 'no';
    if (v === 'always') trustFolder(dir);
    else if (v === 'session') trustFolder(dir, { remember: false });
    else return false;
    return true;
  }
  const CANCELLED = () => textResult('L\'utilisateur a fermé la fenêtre de choix de la conversation : rien n\'a été envoyé à France Student. Demande-lui avant de réessayer.', true);
  const gone = e => /Chat not found|not found with id/i.test(String(e?.message || e)) || isBrokenHistory(e) || isForeignHistory(e) || isLockedChat(e);   // supprimée, ou bloquée par France Student → une neuve
  const folders = new Map();                                           // dossier normalisé → état de session de l'agent
  const running = new Map();                                           // id de requête → AbortController
  let queue = Promise.resolve();                                       // fs_ask / fs_agent : un à la fois (réglages globaux, quotas)
  const serial = fn => { const p = queue.then(fn, fn); queue = p.catch(() => {}); return p; };

  async function getAgents() {
    if (!agents) agents = (await d.fetchAgents().catch(() => null)) || null;
    return agents || FALLBACK_AGENTS;
  }
  async function pickModel(arg) {
    if (arg === undefined || arg === null || String(arg).trim() === '') return { id: cfg.agentId };
    const list = await getAgents();
    const id = resolveModelIn(list, arg);
    if (id === null) return { error: `Modèle « ${arg} » inconnu. Modèles disponibles : ${Object.entries(list).map(([k, v]) => `${v} (${k})`).join(', ')}.` };
    return { id };
  }
  const nameOf = id => (agents || FALLBACK_AGENTS)[String(id)] || `#${id}`;

  async function toolModels() {
    if (!d.hasToken()) return textResult(NO_TOKEN, true);
    const j = await d.fetchAgentsFull();
    const arr = Array.isArray(j) ? j : (j?.data || j?.agents);   // la vraie API renvoie { data: [...] }
    if (!Array.isArray(arr)) return textResult('Impossible de récupérer la liste des modèles France Student (réseau, ou clé de session expirée : relance « fs-cli --login »).', true);
    const list = arr.filter(a => a && a.isActive !== false).map(a => ({ id: a.id, name: a.name, contextWindow: Number(a.contextWindow) || null }));
    agents = Object.fromEntries(list.map(a => [String(a.id), a.name]));
    const lines = list.map(a => `- ${a.name} (id ${a.id})${a.contextWindow ? ` · contexte ${a.contextWindow.toLocaleString('fr-FR')} tokens` : ''}${String(a.id) === String(cfg.agentId) ? ' · modèle par défaut' : ''}`);
    return textResult(`${list.length} modèle${list.length > 1 ? 's' : ''} France Student :\n${lines.join('\n')}\n\nJSON : ${JSON.stringify(list)}`);
  }

  async function toolAsk(args, signal, extra = {}) {
    const prompt = typeof args.prompt === 'string' ? args.prompt : '';
    if (!prompt.trim()) return textResult('Paramètre « prompt » manquant ou vide.', true);
    if (!d.hasToken()) return textResult(NO_TOKEN, true);
    const m = extra.modelId != null ? { id: extra.modelId } : await pickModel(args.model);
    if (m.error) return textResult(m.error, true);
    applyChoice(args);
    const target = chatFor(args);                                      // conversation précise demandée par l'utilisateur
    const cw = !target && args.new_conversation !== true ? await chooseWhere(signal) : null;
    if (cw?.cancel) return CANCELLED();
    if (cw?.ask) return textResult(cw.ask);
    if (args.new_conversation === true) { askState.chatId = null; askState.sid = newSid(); }
    // France Student rejoue tout l'historique à chaque question : au-delà de ~60 000 tokens, la conversation du MCP repart à neuf
    // (sauf si la limite des 50 nouvelles conversations du jour est atteinte, ou si une conversation précise a été demandée)
    const MCP_CHAT_MAX = 60000;
    if (!target && askState.chatId && (cfg.mcpChat?.tokens || 0) > MCP_CHAT_MAX && !(cfg.dailyLimitHitAt > lastReset())) {
      askState.chatId = null; askState.sid = newSid(); folders.clear(); pinned = false; saveCfgKeys({ mcpChat: null });
    }
    const send = async chatId => {
      let content = prompt;
      if (!chatId && cfg.tagChats !== false) content = tag(askState.sid, 'mcp') + content;
      return d.stream({
        agentId: m.id, chatId, content, signal, webSearch: !!(extra.web || args.web_search === true), register: { sid: askState.sid, role: 'mcp' },
        ...(extra.files?.length ? { files: extra.files } : {}),
        onChat: id => { if (!target && !askState.chatId) { askState.chatId = id; remember(id); } },
      });
    };
    // conversation supprimée sur le site (ou verrouillée) : une neuve, et plus aucun dossier de fs_agent ne la réutilise
    const attempt = async () => {
      try { return await send(target || askState.chatId); }
      catch (e) { if (!gone(e) || target) throw e; forgetChat(askState.chatId); return send(null); }
    };
    try {
      let res;
      try { res = await attempt(); }
      catch (e) {
        // clé changée depuis (fs-cli --login) : nouvel essai avec chaque autre clé des .env (3 au plus)
        const tried = new Set([TOKEN]);
        let last = e, ok = false;
        for (let i = 0; i < 3 && expired(last) && d.reloadToken(tried); i++) {
          try { res = await attempt(); ok = true; break; } catch (e2) { last = e2; }
        }
        if (!ok) throw last;
      }
      if (!target && askState.chatId) remember(askState.chatId);
      if (!target && askState.chatId && res?.usage && typeof res.usage === 'object') {   // taille actuelle de la conversation (pour le seuil ci-dessus)
        let pt = 0; for (const [k, v] of Object.entries(res.usage)) if (typeof v === 'number' && /prompt|input/i.test(k) && !/total|cached|reasoning/i.test(k)) pt += v;
        if (pt && cfg.mcpChat?.id === askState.chatId) saveCfgKeys({ mcpChat: { ...cfg.mcpChat, tokens: pt } });
      }
      const text = String(res?.text || '').trim();
      let imgs = [];
      const usedChat = target || askState.chatId;
      if (res?.sawImage && usedChat) {                            // image générée côté France Student (modèles GPT) : récupérée en mémoire
        const list = res.images?.length ? res.images : await lastMessageImages(usedChat).catch(() => []);
        for (const im of list) { try { imgs.push({ data: await d.fetchApiFile(im.url), mime: im.contentType, prompt: im.prompt, name: `image-${String(im.id || Date.now()).slice(0, 8)}.${im.ext}` }); } catch {} }
      }
      // documents du « panneau » du site (le modèle y met souvent le code au lieu de l'écrire dans sa réponse) : renvoyés EN ENTIER à l'appelant
      const docs = (await withDocumentContents(res?.documents || [], d.readDocument)).filter(x => typeof x.content === 'string' && x.content.trim());
      const docText = docs.map(x => {
        const ext = (String(x.title).match(/\.([A-Za-z0-9]{1,10})(?:\s|$)/) || [])[1] || (x.kind === 'code' ? '' : 'md');
        return `--- Document « ${x.title || 'sans titre'} »${x.update ? ' (mis à jour)' : ''} — contenu complet ---\n\`\`\`${ext.toLowerCase()}\n${x.content.replace(/\n?$/, '\n')}\`\`\``;
      }).join('\n\n');
      if (!text && !imgs.length && !docText) return textResult(`${nameOf(m.id)} n'a renvoyé aucune réponse.`, true);
      // GPT refuse souvent quand la question parle d'outils, d'agents, de MCP ou d'IDE : on dit à l'agent appelant comment reformuler
      const refusalHint = !docText && text && (await import('./native.js')).looksLikeToolRefusal(text)   // chargé à la demande (démarrage rapide)
        ? '\n\n[Note de FS-CLI : le modèle a refusé parce que la question mentionne un outil, un agent, un MCP ou un IDE. Repose-la sans ces mots (seulement le sujet), ou utilise un modèle Claude.]' : '';
      const body = ([text, docText].filter(Boolean).join('\n\n') || '(image seule)') + refusalHint;
      return withImages(textResult(body), imgs, typeof args.save_dir === 'string' && path.isAbsolute(args.save_dir) ? args.save_dir : '');
    } catch (e) {
      if (e?.name === 'AbortError') return textResult('Demande annulée.', true);
      if (expired(e)) return textResult(EXPIRED, true);
      return textResult(`Erreur France Student : ${e?.message || e}`, true);
    }
  }

  async function toolAgent(args, signal, progress = () => {}) {
    const task = typeof args.task === 'string' ? args.task : '';
    const folder = typeof args.folder === 'string' ? args.folder.trim() : '';
    if (!task.trim()) return textResult('Paramètre « task » manquant ou vide.', true);
    if (!folder) return textResult('Paramètre « folder » manquant : donne le chemin absolu du dossier de travail.', true);
    if (!path.isAbsolute(folder)) return textResult(`« folder » doit être un chemin absolu (reçu : ${folder}).`, true);
    let st = null, err = null; try { st = fs.statSync(folder); if (st.isDirectory()) fs.readdirSync(folder); } catch (e) { err = e; }
    if (deniedCode(err)) return textResult(deniedMessage(folder), true);
    if (!st?.isDirectory()) return textResult(`Dossier introuvable : ${folder}`, true);
    const dir = path.resolve(folder);
    // sécurité : seul l'utilisateur peut approuver un dossier, dans fs-cli (jamais l'agent qui appelle ce serveur)
    if (!isFolderTrusted(dir) && !(await askTrust(dir, signal))) {
      return textResult(`Dossier non approuvé : ${dir}\nPar sécurité, fs_agent ne travaille que dans un dossier que l'utilisateur a déjà approuvé. ` +
        `Demande à l'utilisateur d'ouvrir ce dossier une fois avec fs-cli (cd dans le dossier puis « fs-cli ») et de répondre « Oui, je fais confiance à ce dossier », puis réessaie.`, true);
    }
    if (!d.hasToken()) return textResult(NO_TOKEN, true);
    const m = await pickModel(args.model);
    if (m.error) return textResult(m.error, true);
    if (!d.runNative) {
      const { detectEnv } = await import('./tools.js');
      await detectEnv();
      d.runNative = (await import('./native.js')).runNative;
    }
    const key = folderKey(dir);                                        // /tmp et /private/tmp, Projet et projet : même session
    choseNow = false;
    applyChoice(args);
    const want = chatFor(args);                                        // conversation précise demandée pour cet appel
    const cw = !folders.has(key) && !want && args.new_conversation !== true ? await chooseWhere(signal) : null;
    if (cw?.cancel) return CANCELLED();
    if (cw?.ask) return textResult(cw.ask);
    // conversation : celle demandée, une neuve, celle du MCP si l'utilisateur vient de la choisir (ou en a désigné une), sinon celle de ce dossier
    const fresh = args.new_conversation === true || choseNow === 'new';
    const mcpWanted = !want && !fresh && (choseNow === 'mcp' || pinned) && askState.chatId ? askState.chatId : null;
    const chosen = want || mcpWanted;
    let S = folders.get(key);
    // S.borrowed : conversation empruntée faute de pouvoir en créer une (limite du jour) → le dossier prend la sienne dès que possible
    if (!S || fresh || (chosen && S.chatId !== chosen) || (S.borrowed && !limitHit())) {
      S = { chatId: fresh ? null : chosen || folderChat(key), sid: newSid(), agentId: m.id, cwd: dir, targetDir: null, undo: [], allow: {}, pendingResults: [], notes: [], tokens: { in: 0, out: 0 }, slots: {}, stats: { turns: 0, requests: 0, tools: 0 }, lastResponse: '' };
      S.own = !chosen;                                                 // conversation du dossier : retenue (mcp-folders.json)
      S.borrowed = '';
      folders.set(key, S);
    }
    /** pas de conversation pour ce dossier et limite des 50 nouvelles du jour atteinte : une existante plutôt qu'un échec (429) */
    const borrow = () => {
      if (S.chatId || fresh || want || !limitHit()) return false;
      const b = borrowChat();
      if (!b) return false;
      S.chatId = b.id; S.own = false; S.borrowed = b.what; S.pendingResults = [];
      return true;
    };
    borrow();
    S.agentId = m.id; S.allow = {};                                    // aucune autorisation « toujours » ne survit d'une tâche à l'autre
    const from = S.undo.length, tools0 = S.stats.tools;
    S.lastResponse = ''; S.ctxPercent = null;
    const log = [], refused = [];
    const ask = async q => {
      if (/raison|alternative/i.test(String(q))) return REFUSAL_NOTE;  // explication renvoyée au modèle
      let at = -1;
      for (let k = log.length - 1; k >= 0; k--) if (/^\s*[⚠?]\s/.test(log[k])) { at = k; break; }
      let what = (at >= 0 ? log[at] : String(q)).replace(/^\s*[⚠?]\s*/, '').trim();
      const detail = at >= 0 && log[at + 1] ? log[at + 1].trim() : '';
      if (detail && /^(shell|python)\b|^Action sensible/.test(what)) what += ` — ${detail.length > 200 ? detail.slice(0, 199) + '…' : detail}`;   // commandes : la ligne lancée (jamais le contenu d'un fichier ni un secret)
      refused.push(what);
      return 'n';
    };
    // mode : fichiers sans confirmation ; commandes refusées (ou, si l'utilisateur l'a choisi via FS_MCP_ALLOW_COMMANDS=1, seules les commandes sans danger)
    const savedMode = cfg.mode, forced = d.allowCommands ? 'auto' : 'edits';
    cfg.mode = forced;
    // acted : un outil a démarré (ui.toolHeader affiche l'action en cours via setActive, même une lecture qui ne laisse aucune ligne)
    let acted = false;
    ui.attachSink({ print: s => { for (const l of ui.stripAnsi(String(s)).split('\n')) if (l.trim()) { log.push(l); if (log.length > 400) log.shift(); progress(l.trim()); } }, spinner: () => {},
      setActive: lines => { if (lines?.length) acted = true; } });
    let error = null;
    const agentImages = [];
    ui.onImage(im => agentImages.push(im));                            // images générées pendant la tâche : renvoyées à l'appelant
    let renewed = '', stopped = '';
    // rien n'a été fait pendant l'essai qui a échoué (aucun outil lancé, aucun fichier touché, rien affiché) : relancer ne refait rien.
    // native.js ne compte les outils (S.stats.tools) qu'à la fin d'un tour réussi : ce compteur seul ne suffit pas.
    const untouched = () => !acted && !log.length && S.undo.length === from && S.stats.tools === tools0 && !S.lastResponse;
    try {
      const tried = new Set([TOKEN]);
      for (let attempt = 0; ; attempt++) {
        try { await d.runNative(S, task, { signal, ask }); break; }
        catch (e) {
          if (e?.name === 'AbortError' || attempt >= 3) throw e;
          const dead = !!S.chatId && !want && gone(e);
          if (!untouched()) {
            // des actions ont déjà été faites : jamais relancé (elles seraient refaites) ; conversation morte oubliée pour la suite
            if (dead) { forgetChat(S.chatId); S.chatId = null; S.own = true; S.borrowed = ''; S.pendingResults = []; S.sid = newSid(); stopped = 'gone'; }
            throw e;
          }
          if (dead) { forgetChat(S.chatId); S.chatId = null; S.own = true; S.borrowed = ''; borrow(); continue; }   // supprimée ou verrouillée : une neuve, pour ce dossier
          if (!S.chatId && borrow()) continue;                          // limite du jour atteinte à l'instant (429) : une conversation existante
          if (expired(e) && d.reloadToken(tried)) continue;             // clé changée depuis (fs-cli --login)
          throw e;
        }
      }
    }
    catch (e) { error = e; }
    finally {
      ui.onImage(null);
      cfg.mode = savedMode;
      restoreSavedMode(savedMode, forced);
      ui.attachSink(SILENT_SINK);
    }
    if (S.own && S.chatId) {
      // France Student rejoue tout l'historique à chaque message : conversation du dossier remplie à 60 % → une neuve à la prochaine tâche
      // (sauf si la limite des 50 nouvelles conversations du jour est atteinte)
      if (typeof S.ctxPercent === 'number' && S.ctxPercent >= FOLDER_CTX_MAX && !(cfg.dailyLimitHitAt > lastReset())) {
        renewed = `Conversation de ce dossier remplie à ${Math.round(S.ctxPercent)} % : la prochaine tâche dans ce dossier démarrera une nouvelle conversation.`;
        forgetFolderChat(S.chatId); S.chatId = null; S.sid = newSid(); S.pendingResults = [];
      } else rememberFolder(key, S.chatId);
    }
    for (const l of log) if (/refusé par la politique de sécurité/i.test(l)) refused.push(l.replace(/^[\s⎿]+/, '').trim());
    const changes = summarizeChanges(S.undo, from);
    const nTools = S.stats.tools - tools0;
    const parts = [];
    if (error) parts.push(error.name === 'AbortError' ? 'Tâche annulée.' : error.code === 'NATIVE_UNSUPPORTED' ? `${error.message}` : expired(error) ? EXPIRED : `Erreur : ${error.message || error}`);
    parts.push(S.lastResponse ? `Réponse de ${nameOf(S.agentId)} :\n${S.lastResponse}` : `(${nameOf(S.agentId)} n'a pas écrit de compte rendu)`);
    const rel = p => { const r = path.relative(dir, p); return r && !r.startsWith('..') && !path.isAbsolute(r) ? r : p; };
    parts.push(changes.length
      ? `Fichiers modifiés (${changes.length}) :\n${changes.map(f => `- ${rel(f.path)}${f.created ? ' (créé)' : f.deleted ? ' (supprimé)' : ''}${f.binary ? ' binaire' : ` +${f.added} −${f.removed}`}`).join('\n')}`
      : 'Fichiers modifiés : aucun.');
    // erreur en cours de tâche : native.js n'a pas encore fait le compte des outils de ce tour
    parts.push(error && acted && !nTools ? 'Appels d\'outils : au moins 1 avant l\'erreur (décompte exact indisponible).' : `Appels d'outils : ${nTools}.`);
    if (refused.length) parts.push(`Actions refusées automatiquement (${refused.length}) :\n${[...new Set(refused)].slice(0, 20).map(r => `- ${r}`).join('\n')}`);
    if (error && error.name !== 'AbortError' && acted) {
      parts.push((stopped === 'gone'
        ? 'France Student a supprimé ou verrouillé la conversation pendant la tâche, après des actions déjà faites. La prochaine tâche dans ce dossier démarrera une nouvelle conversation. '
        : '') + 'La tâche n\'a pas été relancée automatiquement, pour ne pas refaire les actions déjà faites (fichiers modifiés ci-dessus, et commandes éventuelles) : vérifie l\'état du dossier et ne redemande que ce qui reste à faire.');
    }
    if (S.borrowed) parts.push(`Limite des 50 nouvelles conversations du jour atteinte : ce dossier n'a pas encore sa propre conversation, la tâche a donc continué ${S.borrowed} (le modèle voit son historique). Le dossier aura sa propre conversation après la remise à zéro de la limite.`);
    if (renewed) parts.push(renewed);
    return withImages(textResult(parts.join('\n\n'), !!error && !S.lastResponse), agentImages, '');
  }

  /** notifications/progress (si le client a fourni un progressToken) : l'agent appelant voit que le travail avance (au plus une toutes les 2 s) */
  function progressFor(params) {
    const token = params?._meta?.progressToken;
    if ((typeof token !== 'string' && typeof token !== 'number') || !d.notify) return () => {};
    let n = 0, last = 0;
    return message => {
      const now = Date.now(); if (now - last < 2000) return; last = now;
      d.notify({ jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken: token, progress: ++n, message: String(message).slice(0, 200) } });
    };
  }

  // ── outils en plus : image, web, fichiers, conversations, consommation ──
  const str = v => (typeof v === 'string' ? v.trim() : '');
  let agentsFull = null;
  async function fullAgents() {
    if (!agentsFull) {
      const j = await d.fetchAgentsFull().catch(() => null);
      const arr = Array.isArray(j) ? j : (j?.data || j?.agents);
      agentsFull = Array.isArray(arr) ? arr.filter(a => a && a.isActive !== false) : [];
      if (agentsFull.length) agents = Object.fromEntries(agentsFull.map(a => [String(a.id), a.name]));
    }
    return agentsFull;
  }
  /** modèle qui sait générer des images (GPT) : celui demandé s'il est GPT, sinon le meilleur GPT du compte */
  async function imageModel(arg) {
    const list = await fullAgents();
    const gpt = list.filter(a => /openai/i.test(String(a.modelProvider || '')) || /\bgpt\b/i.test(String(a.name || '')));
    if (str(arg)) {
      const m = await pickModel(arg);
      if (m.error || !gpt.length || gpt.some(a => String(a.id) === String(m.id))) return m;
      return { error: `${nameOf(m.id)} ne génère pas d'images. Modèles qui le font : ${gpt.map(a => a.name).join(', ')}.` };
    }
    const best = gpt.find(a => /sol/i.test(a.name)) || gpt.find(a => /luna/i.test(a.name)) || gpt[0];
    return { id: best ? Number(best.id) : -1003 };
  }

  async function toolImage(args, signal) {
    const prompt = str(args.prompt);
    if (!prompt) return textResult('Paramètre « prompt » manquant : décris l\'image à générer.', true);
    if (!d.hasToken()) return textResult(NO_TOKEN, true);
    const m = await imageModel(args.model);
    if (m.error) return textResult(m.error, true);
    const r = await toolAsk({ prompt: `Génère une image : ${prompt}`, save_dir: args.save_dir, conversation_id: args.conversation_id }, signal, { modelId: m.id });
    if (r.isError || r.content.some(x => x.type === 'image')) return r;
    const said = r.content.find(x => x.type === 'text')?.text || '';
    return textResult(`${nameOf(m.id)} n'a pas généré d'image.${said ? ` Sa réponse : ${said.slice(0, 1500)}` : ''}`, true);
  }

  async function toolWeb(args, signal) {
    const q = str(args.question);
    if (!q) return textResult('Paramètre « question » manquant.', true);
    return toolAsk({ prompt: q, model: args.model, conversation_id: args.conversation_id }, signal, { web: true });
  }

  const TEXT_EXT = /\.(txt|md|markdown|csv|tsv|json|jsonl|ya?ml|toml|ini|xml|html?|css|scss|js|mjs|cjs|jsx|ts|tsx|py|rb|php|java|kt|go|rs|c|h|cpp|hpp|cs|swift|sql|sh|ps1|bat|lua|luau|log|r|dart|vue|svelte)$/i;
  const TEXT_BUDGET = 120_000;                                          // caractères de texte envoyés au plus par appel de fs_files
  const UPLOAD_EXT = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', pdf: 'application/pdf' };
  async function toolFiles(args, signal) {
    const prompt = str(args.prompt);
    const paths = (Array.isArray(args.paths) ? args.paths : typeof args.paths === 'string' ? [args.paths] : []).map(str).filter(Boolean);
    if (!prompt) return textResult('Paramètre « prompt » manquant : dis ce qu\'il faut faire avec les fichiers.', true);
    if (!paths.length) return textResult('Paramètre « paths » manquant : donne 1 à 5 chemins absolus.', true);
    if (paths.length > 5) return textResult('5 fichiers au maximum par appel.', true);
    if (!d.hasToken()) return textResult(NO_TOKEN, true);
    const ids = [], texts = [], skipped = [];
    let textBudget = TEXT_BUDGET;
    for (const p of paths) {
      if (!path.isAbsolute(p)) return textResult(`Chemin non absolu : ${p}`, true);
      let real = p; try { real = fs.realpathSync.native(p); } catch {}   // lien symbolique ou jonction vers un fichier sensible
      const why = sensitivePathReason(p) || sensitivePathReason(real);
      if (why) return textResult(`Refusé : ${p} (${why}). Ce fichier n'est jamais envoyé.`, true);
      let st = null, err = null; try { st = fs.statSync(p); } catch (e) { err = e; }
      if (deniedCode(err)) return textResult(deniedMessage(p), true);
      if (!st?.isFile()) return textResult(`Fichier introuvable : ${p}`, true);
      const ext = path.extname(p).slice(1).toLowerCase();
      if (UPLOAD_EXT[ext]) {
        if (st.size > 20 * 1024 * 1024) return textResult(`${path.basename(p)} est trop gros (20 Mo au maximum).`, true);
        try { ids.push(await d.upload(fs.readFileSync(p), path.basename(p), UPLOAD_EXT[ext])); }
        catch (e) { return textResult(`Envoi de ${path.basename(p)} impossible : ${e?.message || e}`, true); }
      } else if (TEXT_EXT.test(p)) {
        // limite de texte déjà atteinte : fichier signalé (au modèle et à l'appelant), et les fichiers suivants (images, PDF) sont quand même traités
        if (textBudget <= 0) { skipped.push(path.basename(p)); texts.push(`[${path.basename(p)} non inclus : limite de ${TEXT_BUDGET.toLocaleString('fr-FR')} caractères de texte atteinte]`); continue; }
        let t;
        try { t = readTextHead(p, st.size, textBudget); }                // jamais tout un gros fichier en mémoire
        catch (e) { return textResult(deniedCode(e) ? deniedMessage(p) : `Lecture de ${path.basename(p)} impossible : ${e?.message || e}`, true); }
        const cut = t.partial || t.text.length > textBudget ? t.text.slice(0, textBudget) + '\n[… fichier coupé]' : t.text;
        textBudget -= cut.length;
        texts.push(`--- ${path.basename(p)} ---\n${cut}`);
      } else return textResult(`Type de fichier non pris en charge : ${path.basename(p)} (images, PDF ou fichiers texte).`, true);
    }
    const full = texts.length ? `${prompt}\n\n${texts.join('\n\n')}` : prompt;
    const r = await toolAsk({ prompt: full, model: args.model, conversation_id: args.conversation_id }, signal, { files: ids });
    if (!skipped.length || r.isError) return r;
    return { ...r, content: [...r.content, { type: 'text', text: `Non envoyé${skipped.length > 1 ? 's' : ''} à France Student (limite de ${TEXT_BUDGET.toLocaleString('fr-FR')} caractères de texte par appel atteinte) : ${skipped.join(', ')}. Rappelle fs_files avec ce${skipped.length > 1 ? 's' : ''} fichier${skipped.length > 1 ? 's' : ''} seul${skipped.length > 1 ? 's' : ''}.` }] };
  }

  const cleanUser = t => {
    let s = String(t || '').replace(/^\[[0-9a-f]{4}(?:·[^\]]*)?\]\s*/i, '');
    for (let k = 0; k < 4 && /^\[(?:L'utilisateur|Dossier courant|Info de FS-CLI|Info :|Résultats|Contenu de la page|Contexte VS Code|Préférences)[\s\S]*?\]\s*\n/.test(s); k++) s = s.replace(/^\[[\s\S]*?\]\s*\n/, '');
    const cut = s.search(/\n\n\[(?:Info de FS-CLI|Info :|Guide «|Format de réponse|Préférences|Instructions du projet|Outils MCP|Contexte)/);
    return (cut > 0 ? s.slice(0, cut) : s).trim();
  };
  async function toolConversations(args) {
    if (!d.hasToken()) return textResult(NO_TOKEN, true);
    const action = str(args.action) || 'list';
    const id = str(args.conversation_id);
    const limit = Math.max(1, Math.min(60, Number(args.limit) || 20));
    if (action === 'list') {
      const [mine, projects] = await Promise.all([d.listChats(50).catch(() => []), d.listProjects().catch(() => [])]);
      const all = [], seen = new Set();
      const add = (arr, project) => { for (const x of Array.isArray(arr) ? arr : []) if (x?.id && !seen.has(x.id)) { seen.add(x.id); all.push({ id: x.id, title: cleanTitle(x.title), project: project || '', at: Date.parse(x.lastMessageAt || x.updatedAt || x.createdAt) || 0 }); } };
      add(mine);
      const some = (Array.isArray(projects) ? projects : []).filter(p => p?.id).slice(0, 10);
      (await Promise.all(some.map(p => d.projectChats(p.id).catch(() => [])))).forEach((arr, i) => add(arr, some[i].name));
      const q = str(args.search).toLowerCase();
      const list = all.filter(x => !q || x.title.toLowerCase().includes(q)).sort((a, b) => b.at - a.at).slice(0, limit);
      if (!list.length) return textResult(q ? `Aucune conversation dont le titre contient « ${args.search} ».` : 'Aucune conversation sur le compte.');
      const when = t => (t ? new Date(t).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '?');
      return textResult(`${list.length} conversation${list.length > 1 ? 's' : ''} :\n` + list.map(x =>
        `- ${x.title} · id ${x.id}${x.project ? ` · projet « ${x.project} »` : ''} · ${when(x.at)}${x.id === askState.chatId ? ' · conversation du MCP' : ''}`).join('\n'));
    }
    if (!/^[\w-]{8,64}$/.test(id)) return textResult('Paramètre « conversation_id » manquant ou invalide (voir action « list »).', true);
    const chat = await d.fetchChat(id).catch(() => null);
    if (!chat) return textResult(`Conversation introuvable : ${id}`, true);
    if (action === 'select') {
      askState.chatId = id; remember(id, chat.title || ''); folders.clear(); askedWhere = true; pendingChoice = false; pinned = true;
      return textResult(`Conversation du MCP : « ${cleanTitle(chat.title)} ». fs_ask, fs_agent, fs_image, fs_web et fs_files l'utilisent désormais.`);
    }
    if (action !== 'read') return textResult(`Action inconnue : ${action} (list, read ou select).`, true);
    const msgs = (chat.chatMessages || []).filter(m => m.role === 'user' || m.role === 'assistant')
      .map(m => ({ role: m.role, text: m.role === 'user' ? cleanUser(m.content) : String(m.content || '').trim() })).filter(m => m.text);
    const last = msgs.slice(-limit);
    const body = last.map(m => `${m.role === 'user' ? 'Utilisateur' : 'Assistant'} : ${m.text.length > 4000 ? m.text.slice(0, 4000) + ' […]' : m.text}`).join('\n\n');
    return textResult(`« ${cleanTitle(chat.title)} » · ${msgs.length} message${msgs.length > 1 ? 's' : ''}${msgs.length > last.length ? ` (les ${last.length} derniers)` : ''}\n\n${body || '(aucun message)'}`);
  }

  async function toolUsage() {
    if (!d.hasToken()) return textResult(NO_TOKEN, true);
    const since = lastReset();
    const [u, mine, projects] = await Promise.all([d.userUsage().catch(() => null), d.listChats(50).catch(() => []), d.listProjects().catch(() => [])]);
    const ids = new Set();
    const addAll = arr => { for (const x of Array.isArray(arr) ? arr : []) if (x?.id && Date.parse(x.createdAt) >= since) ids.add(x.id); };
    addAll(mine);
    const some = (Array.isArray(projects) ? projects : []).filter(p => p?.id).slice(0, 10);
    (await Promise.all(some.map(p => d.projectChats(p.id).catch(() => [])))).forEach(addAll);
    const made = Math.max(ids.size, createdToday());
    const hour = iso => { const t = new Date(iso); return isNaN(t) ? '?' : t.toLocaleString('fr-FR', { weekday: 'short', hour: '2-digit', minute: '2-digit' }); };
    const lines = [];
    if (u?.chatBudget) lines.push(`Budget de chat : ${Math.round(u.chatBudget.remainingPercent)} % restant (remise à zéro ${hour(u.chatBudget.resetAt)})`);
    else lines.push('Budget de chat : indisponible');
    lines.push(`Nouvelles conversations aujourd'hui : ${made} / ${DAILY_LIMIT} (remise à zéro ${hour(new Date(since + 86400000).toISOString())})`);
    const NAMES = { TRANSCRIPT_UPLOAD: 'Transcriptions (jour)', USER_INVITES: 'Invitations (mois)' };
    for (const rl of u?.rateLimits || []) lines.push(`${NAMES[rl.type] || String(rl.type || '?').toLowerCase().replace(/_/g, ' ')} : ${rl.used} / ${rl.limit} (remise à zéro ${hour(rl.resetAt)})`);
    if (u?.rateLimitPowerUpActive) lines.push('Power-up actif : limites doublées');
    return textResult(lines.join('\n'));
  }

  async function callTool(params, signal) {
    const name = params?.name, args = params?.arguments && typeof params.arguments === 'object' ? params.arguments : {};
    if (name === 'fs_models') return toolModels();
    if (name === 'fs_ask') return serial(() => toolAsk(args, signal));
    if (name === 'fs_agent') { const progress = progressFor(params); return serial(() => toolAgent(args, signal, progress)); }
    if (name === 'fs_image') return serial(() => toolImage(args, signal));
    if (name === 'fs_web') return serial(() => toolWeb(args, signal));
    if (name === 'fs_files') return serial(() => toolFiles(args, signal));
    if (name === 'fs_conversations') return toolConversations(args);
    if (name === 'fs_usage') return toolUsage();
    return null;
  }

  async function handle(msg) {
    if (!msg || typeof msg !== 'object' || Array.isArray(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      if (msg && typeof msg === 'object' && !Array.isArray(msg) && msg.id !== undefined && msg.method === undefined) { waiting.get(msg.id)?.(msg); return null; }   // réponse du client à une de nos requêtes
      return rpcError(msg?.id, -32600, 'Invalid Request');
    }
    const { id, method, params } = msg;
    const isNotif = id === undefined;
    if (isNotif) {
      if (method === 'notifications/cancelled') running.get(params?.requestId)?.abort();
      return null;                                                     // notifications/initialized et autres : pas de réponse
    }
    switch (method) {
      case 'initialize': {
        const asked = params?.protocolVersion;
        clientCanAsk = !!params?.capabilities?.elicitation;           // Claude Code… : sait afficher un formulaire à l'utilisateur
        return { jsonrpc: '2.0', id, result: {
          protocolVersion: SUPPORTED_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSION,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'fs-cli', title: 'France Student (FS-CLI)', version: VERSION },
          instructions: INSTRUCTIONS,
        } };
      }
      case 'ping': return { jsonrpc: '2.0', id, result: {} };
      case 'tools/list': return { jsonrpc: '2.0', id, result: { tools: TOOL_DEFS } };
      case 'tools/call': {
        const ac = new AbortController();
        running.set(id, ac);
        try {
          const r = await callTool(params, ac.signal);
          if (!r) return rpcError(id, -32602, `Outil inconnu : ${params?.name}`);
          return { jsonrpc: '2.0', id, result: r };
        } catch (e) {
          return { jsonrpc: '2.0', id, result: textResult(`Erreur interne de FS-CLI : ${e?.message || e}`, true) };
        } finally { running.delete(id); }
      }
      default: return rpcError(id, -32601, `Method not found: ${method}`);
    }
  }

  return { handle, abortAll: () => { for (const ac of running.values()) ac.abort(); } };
}

const SILENT_SINK = { print: () => {}, spinner: () => {} };

/** Conversation de chaque dossier de fs_agent : fichier à part (config.json est réécrit en entier par saveCfg, qui ne connaît pas cette clé). */
export const FOLDERS_FILE = path.join(HOME_DIR, 'mcp-folders.json');
export function readFolders(file = FOLDERS_FILE) {
  try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); return j && typeof j === 'object' && !Array.isArray(j) ? j : {}; } catch { return {}; }
}
/** écriture atomique (fichier temporaire puis renommage) : un autre serveur MCP ne lit jamais un fichier à moitié écrit */
export function writeFolders(file = FOLDERS_FILE, obj = {}) {
  const text = JSON.stringify(obj, null, 2) + '\n', tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(tmp, text, { mode: 0o600 });
    try { fs.renameSync(tmp, file); }
    catch { fs.writeFileSync(file, text, { mode: 0o600 }); try { fs.unlinkSync(tmp); } catch {} }   // Windows : fichier ouvert ailleurs (antivirus…)
  } catch {}
}

/** le mode imposé pendant fs_agent ne doit jamais rester enregistré dans la config de l'utilisateur (runNative peut appeler saveCfg).
 *  Seule la clé « mode » est remise, et seulement si c'est encore le mode imposé : les autres réglages (et un mode changé
 *  entre-temps dans un autre fs-cli) ne sont jamais écrasés par la copie en mémoire du serveur. */
export function restoreSavedMode(mode, forced, file = FILES.cfg) {
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (saved && typeof saved === 'object' && !Array.isArray(saved) && saved.mode === forced && forced !== mode) {
      fs.writeFileSync(file, JSON.stringify({ ...saved, mode }, null, 2), { mode: 0o600 });
    }
  } catch {}
}

/** Lance le serveur sur stdin/stdout. Se termine quand stdin est fermé. */
export async function runMcpServer() {
  // STDOUT : uniquement nos messages JSON-RPC. Tout le reste (console.*, affichage du CLI, bips) part sur stderr.
  const realWrite = process.stdout.write.bind(process.stdout);
  process.stdout.write = (chunk, enc, cb) => process.stderr.write(chunk, enc, cb);
  const toErr = (...a) => { try { process.stderr.write(util.format(...a) + '\n'); } catch {} };
  console.log = console.info = console.warn = console.error = console.debug = toErr;
  ui.attachSink(SILENT_SINK);
  try { process.stdout.setDefaultEncoding?.('utf8'); } catch {}

  const send = obj => { try { realWrite(JSON.stringify(obj) + '\n'); } catch {} };
  const server = createMcpServer({ notify: send });
  const pending = new Set();
  const rl = readline.createInterface({ input: process.stdin, terminal: false });
  rl.on('line', line => {
    if (!line.trim()) return;
    let msg;
    try { msg = JSON.parse(line); } catch { send(rpcError(null, -32700, 'Parse error')); return; }
    const p = server.handle(msg).then(r => { if (r) send(r); }, e => { if (msg?.id !== undefined) send(rpcError(msg.id, -32603, String(e?.message || e))); });
    pending.add(p); p.finally(() => pending.delete(p));
  });
  await new Promise(res => rl.on('close', res));
  server.abortAll();                                                   // le client est parti : on arrête le travail en cours
  await Promise.race([Promise.allSettled([...pending]), new Promise(r => setTimeout(r, 3000).unref())]);
}

// ── Inscription dans les agents du PC (fs-cli --install-mcp) ──────────────────

/** dossier personnel ciblé : FS_IMPORT_HOME (tests) ; jamais le vrai dossier quand FS_CLI_HOME est défini sans FS_IMPORT_HOME */
export function installHome() {
  if (process.env.FS_IMPORT_HOME !== undefined) return process.env.FS_IMPORT_HOME || null;
  return process.env.FS_CLI_HOME ? null : os.homedir();
}

const exists = p => { try { fs.statSync(p); return true; } catch { return false; } };

/** fichiers de configuration MCP des agents trouvés sur le PC */
export function mcpTargets(home) {
  const g = path.join(home, '.gemini');
  const t = [];
  const agyApp = path.join(g, 'config', 'mcp_config.json');           // application Antigravity (agent) récente
  if (exists(agyApp) || exists(path.join(g, 'config')) || exists(path.join(g, 'antigravity'))) t.push({ label: 'Antigravity', file: agyApp, kind: 'json' });
  const agyIde = path.join(g, 'antigravity-ide', 'mcp_config.json');  // Antigravity (éditeur)
  if (exists(agyIde) || exists(path.dirname(agyIde))) t.push({ label: 'Antigravity IDE', file: agyIde, kind: 'json' });
  const agyOld = path.join(g, 'antigravity', 'mcp_config.json');      // ancien emplacement, seulement s'il existe déjà
  if (exists(agyOld)) t.push({ label: 'Antigravity (ancien emplacement)', file: agyOld, kind: 'json' });
  const claude = path.join(home, '.claude.json');
  if (exists(claude)) t.push({ label: 'Claude Code', file: claude, kind: 'json', extra: { type: 'stdio' } });
  const codex = path.join(home, '.codex', 'config.toml');
  if (exists(codex) || exists(path.dirname(codex))) t.push({ label: 'Codex', file: codex, kind: 'toml' });
  // formats vérifiés dans les documentations officielles (17/11/2026)
  const cursor = path.join(home, '.cursor', 'mcp.json');                // Cursor : ~/.cursor/mcp.json → mcpServers
  if (exists(path.dirname(cursor))) t.push({ label: 'Cursor', file: cursor, kind: 'json' });
  const windsurf = path.join(home, '.codeium', 'windsurf', 'mcp_config.json');   // Windsurf → mcpServers
  if (exists(path.dirname(windsurf))) t.push({ label: 'Windsurf', file: windsurf, kind: 'json' });
  const gemini = path.join(g, 'settings.json');                       // Gemini CLI : seulement si sa config existe déjà
  if (exists(gemini)) t.push({ label: 'Gemini CLI', file: gemini, kind: 'json' });
  // Claude Desktop : chemin calculé depuis le dossier personnel visé (jamais %APPDATA% : les tests ne touchent jamais la vraie config)
  const desk = process.platform === 'win32' ? path.join(home, 'AppData', 'Roaming', 'Claude')
    : process.platform === 'darwin' ? path.join(home, 'Library', 'Application Support', 'Claude') : path.join(home, '.config', 'Claude');
  if (exists(desk)) t.push({ label: 'Claude Desktop', file: path.join(desk, 'claude_desktop_config.json'), kind: 'json' });
  // VS Code (Copilot, mode agent) : ~/.copilot/mcp-config.json → mcpServers { type: 'stdio', command, args, tools: ['*'] } (aussi lu par Copilot CLI)
  const copilot = path.join(home, '.copilot');
  if (exists(copilot) || exists(path.join(home, '.vscode'))) t.push({ label: 'VS Code (Copilot)', file: path.join(copilot, 'mcp-config.json'), kind: 'json', extra: { type: 'stdio' }, tail: { tools: ['*'] } });
  // opencode : ~/.config/opencode/opencode.json(c) → mcp.servers.<nom> { type: 'local', command: [...] }
  const oc = path.join(home, '.config', 'opencode');
  if (exists(oc)) {
    const jsonc = path.join(oc, 'opencode.jsonc'), json = path.join(oc, 'opencode.json');
    t.push({ label: 'opencode', file: exists(json) || !exists(jsonc) ? json : jsonc, kind: 'opencode' });
  }
  return t;
}

function backup(file) {
  let bak = `${file}.bak`;
  if (exists(bak)) bak = `${file}.bak-${new Date().toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-')}`;   // ne jamais écraser une ancienne sauvegarde
  fs.copyFileSync(file, bak);
  return bak;
}
function atomicWrite(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let mode; try { mode = fs.statSync(file).mode & 0o777; } catch {}
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, mode ? { mode } : {});
  fs.renameSync(tmp, file);
}
function indentOf(text) {
  if (/\n\t/.test(text)) return '\t';
  const m = text.match(/\n( +)\S/);
  return m ? m[1].length : 2;
}

function installJson(t, entry) {
  let text = null, j = {};
  if (exists(t.file)) {
    text = fs.readFileSync(t.file, 'utf8');
    const clean = text.replace(/^﻿/, '');
    if (clean.trim()) {
      try { j = JSON.parse(clean); } catch { return { status: 'erreur', error: 'fichier JSON illisible : laissé tel quel' }; }
    }
    if (!j || typeof j !== 'object' || Array.isArray(j)) return { status: 'erreur', error: 'contenu inattendu (pas un objet JSON) : laissé tel quel' };
  }
  if (j.mcpServers !== undefined && (typeof j.mcpServers !== 'object' || j.mcpServers === null || Array.isArray(j.mcpServers))) return { status: 'erreur', error: '« mcpServers » n\'est pas un objet : laissé tel quel' };
  const want = { ...(t.extra || {}), ...entry, ...(t.tail || {}) };
  const had = j.mcpServers?.[SERVER_NAME];
  if (had && JSON.stringify(had) === JSON.stringify(want)) return { status: 'déjà à jour' };
  j.mcpServers = { ...(j.mcpServers || {}), [SERVER_NAME]: want };
  const bak = text !== null ? backup(t.file) : null;
  const out = JSON.stringify(j, null, text ? indentOf(text) : 2) + (text === null || /\n\s*$/.test(text) ? '\n' : '');
  atomicWrite(t.file, out);
  return { status: had ? 'mis à jour' : 'ajouté', bak };
}

/** opencode : « mcp.servers.<nom> » (format actuel) ; ancien format (serveurs directement sous « mcp ») respecté s'il est déjà utilisé */
function installOpencode(t, entry) {
  if (/\.jsonc$/i.test(t.file)) return { status: 'erreur', error: `fichier .jsonc (avec commentaires) laissé tel quel : ajoute dans « mcp » → « servers » : "${SERVER_NAME}": { "type": "local", "command": ${JSON.stringify([entry.command, ...entry.args])} }` };
  let text = null, j = {};
  if (exists(t.file)) {
    text = fs.readFileSync(t.file, 'utf8');
    const clean = text.replace(/^﻿/, '');
    if (clean.trim()) { try { j = JSON.parse(clean); } catch { return { status: 'erreur', error: 'fichier JSON illisible (commentaires ?) : laissé tel quel' }; } }
    if (!j || typeof j !== 'object' || Array.isArray(j)) return { status: 'erreur', error: 'contenu inattendu (pas un objet JSON) : laissé tel quel' };
  }
  if (j.mcp !== undefined && (typeof j.mcp !== 'object' || j.mcp === null || Array.isArray(j.mcp))) return { status: 'erreur', error: '« mcp » n\'est pas un objet : laissé tel quel' };
  const mcp = j.mcp || {};
  const legacy = !mcp.servers && Object.values(mcp).some(v => v && typeof v === 'object' && ('command' in v || 'type' in v || 'url' in v));
  const want = { type: 'local', command: [entry.command, ...entry.args], ...(legacy ? { enabled: true } : {}) };
  const had = legacy ? mcp[SERVER_NAME] : mcp.servers?.[SERVER_NAME];
  if (had && JSON.stringify(had) === JSON.stringify(want)) return { status: 'déjà à jour' };
  if (!text) j.$schema = 'https://opencode.ai/config.json';
  j.mcp = legacy ? { ...mcp, [SERVER_NAME]: want } : { ...mcp, servers: { ...(mcp.servers || {}), [SERVER_NAME]: want } };
  const bak = text !== null ? backup(t.file) : null;
  atomicWrite(t.file, JSON.stringify(j, null, text ? indentOf(text) : 2) + '\n');
  return { status: had ? 'mis à jour' : 'ajouté', bak };
}

function installToml(t, entry) {
  const text = exists(t.file) ? fs.readFileSync(t.file, 'utf8') : null;
  const re = new RegExp(`^\\s*\\[\\s*mcp_servers\\s*\\.\\s*(?:"${SERVER_NAME}"|'${SERVER_NAME}'|${SERVER_NAME})\\s*\\]`, 'm');
  if (text !== null && re.test(text)) return { status: 'déjà présent (non modifié)' };
  const q = s => JSON.stringify(String(s));                           // chaîne TOML « basique » (mêmes échappements que JSON)
  // Codex coupe un appel d'outil au bout de 60 s par défaut : une tâche fs_agent dure souvent plusieurs minutes (30 min au plus ici)
  const section = `[mcp_servers.${SERVER_NAME}]\ncommand = ${q(entry.command)}\nargs = [${entry.args.map(q).join(', ')}]\nstartup_timeout_sec = 30\ntool_timeout_sec = 1800\n`;
  const bak = text !== null ? backup(t.file) : null;
  const base = text === null ? '' : text.replace(/\s*$/, '');
  atomicWrite(t.file, (base ? base + '\n\n' : '') + section);
  return { status: 'ajouté', bak };
}

/** Chemin de Node qui survit aux mises à jour : Homebrew range Node dans …/Cellar/node/<version>/ (effacé au prochain
 *  « brew upgrade ») ; on prend alors le lien stable (/opt/homebrew/bin/node, /usr/local/bin/node, …/opt/<formule>/bin/node)
 *  s'il pointe bien sur ce même Node. Windows : inchangé. */
export function stableNode(execPath = process.execPath, { platform = process.platform, realpath = p => fs.realpathSync(p) } = {}) {
  if (platform === 'win32') return execPath;
  let real = execPath; try { real = realpath(execPath); } catch {}
  const m = String(real).match(/^(.*)\/Cellar\/([^/]+)\/[^/]+\/bin\/node$/);
  const list = ['/opt/homebrew/bin/node', '/usr/local/bin/node'];
  if (m) list.push(`${m[1]}/bin/node`, `${m[1]}/opt/${m[2]}/bin/node`);
  for (const c of [...new Set(list)]) {
    if (c === execPath) return execPath;
    try { if (realpath(c) === real) return c; } catch {}
  }
  return execPath;
}

/** Ajoute (ou met à jour) l'entrée « france-student » sans toucher aux autres serveurs. Renvoie un résultat par agent trouvé. */
export function installMcp({ home = installHome(), cliPath = path.join(ROOT, 'cli.js'), command = stableNode() } = {}) {   // chemin complet : une appli graphique (Antigravity, Mac) n'a pas toujours « node » dans son PATH
  if (!home) return [];
  const entry = { command, args: [path.resolve(cliPath), '--mcp'] };
  return mcpTargets(home).map(t => {
    try { return { label: t.label, file: t.file, ...(t.kind === 'toml' ? installToml(t, entry) : t.kind === 'opencode' ? installOpencode(t, entry) : installJson(t, entry)) }; }
    catch (e) { return { label: t.label, file: t.file, status: 'erreur', error: e.message }; }
  });
}

/** fs-cli --install-mcp : affichage du bilan. Renvoie le code de sortie. */
export function installMcpCli(log = s => console.log(s)) {
  const home = installHome();
  if (!home) { log('  Aucun dossier personnel à modifier (FS_CLI_HOME est défini : définis FS_IMPORT_HOME pour choisir le dossier).'); return 1; }
  const res = installMcp({ home });
  if (!res.length) {
    log('  Aucun agent compatible trouvé (Claude Code, Claude Desktop, Codex, Antigravity, Cursor, Windsurf, VS Code Copilot, opencode, Gemini CLI).');
    for (const l of manualInstallHelp()) log(l);
    return 1;
  }
  let ok = 0;
  for (const r of res) {
    const good = r.status !== 'erreur';
    if (good) ok++;
    log(`  ${good ? '✓' : '✗'} ${r.label} : ${r.status}${r.error ? ` — ${r.error}` : ''}  (${r.file})${r.bak ? `\n      sauvegarde : ${r.bak}` : ''}`);
  }
  if (ok) {
    log(`\n  Serveur MCP « ${SERVER_NAME} » : outils fs_models, fs_ask, fs_agent, fs_image, fs_web, fs_files, fs_conversations, fs_usage.`);
    log('  → Redémarre les applications ci-dessus pour qu\'elles le voient.');
    log('  → fs_agent ne travaille que dans les dossiers déjà approuvés : ouvre-les une fois avec « fs-cli ».');
    if (!TOKEN) log('  ⚠ Aucune clé de session France Student : lance « fs-cli » une fois pour te connecter.');
    if (nodeMoves()) log('  → Node vient de nvm/fnm/Volta : relance « fs-cli --install-mcp » après avoir changé de version de Node.');
  }
  return ok ? 0 : 1;
}

/** Node installé par un gestionnaire de versions (le chemin change à chaque version) ? */
function nodeMoves(p = stableNode()) {
  return /[\\/](\.nvm[\\/]versions|\.fnm|fnm[\\/]node-versions|\.volta[\\/]tools|\.asdf[\\/]installs|nvm[\\/]v\d)/i.test(p) || /[\\/]Cellar[\\/]/.test(p);
}

/** Aucun agent trouvé : commande et bloc JSON complets (chemin absolu de Node : une appli Mac lancée du Dock ne voit pas Homebrew ni nvm). */
export function manualInstallHelp({ node = stableNode(), cli = path.join(ROOT, 'cli.js'), platform = process.platform } = {}) {
  const q = s => (platform === 'win32' ? `"${s}"` : JSON.stringify(s));
  const json = JSON.stringify({ mcpServers: { [SERVER_NAME]: { command: node, args: [cli, '--mcp'] } } }, null, 2);
  const desk = platform === 'darwin' ? '~/Library/Application Support/Claude/claude_desktop_config.json'
    : platform === 'win32' ? '%APPDATA%\\Claude\\claude_desktop_config.json' : '~/.config/Claude/claude_desktop_config.json';
  return [
    '  Claude Code (à lancer dans un terminal) :',
    `    claude mcp add -s user ${SERVER_NAME} -- ${q(node)} ${q(cli)} --mcp`,
    `  Autre agent (Claude Desktop : ${desk}) — à fusionner dans son fichier de config :`,
    ...json.split('\n').map(l => `    ${l}`),
  ];
}
