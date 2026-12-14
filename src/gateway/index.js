// Passerelle « API Anthropic Messages » de FS-CLI pour Claude Code : assemblage (spécification § 2.1 et § 3).
// Relie le serveur HTTP (server.js), la classification (classify.js), l'état persistant (store.js), le delta
// (transcript.js), le seul constructeur d'envois (outbound.js), le tour France Student (fsturn.js) et les réponses
// locales (background.js). Toutes les dépendances réseau, disque et horloge arrivent par `deps` (faux FS en test).
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import crypto from 'node:crypto';
import { HOME_DIR, cfg } from '../config.js';
import { classify, lastUserText } from './classify.js';
import { extractEnv } from './context.js';
import { canonicalize, computeDelta, requestKey, fpAssistant, findLastIndex } from './transcript.js';
import { openStore, pushAnchor, pushReply, atomicWrite } from './store.js';
import { buildSend, afterSend, mergeUserTurns } from './outbound.js';
import { collectResults, planRetry, translateResult, mcpNamed, mcpBrief, SANDBOX_SHELL, knownArtifacts, toolNamesOf } from './toolmap.js';
import { Reply, wholeReply, sendError, sendJson, estimateTokens } from './anthropic.js';
import { handleHttp, listen } from './server.js';
import { createModels } from './models.js';
import { answerLocally, compactFsInBackground, SUBAGENT_REFUSAL, SUBAGENT_BUSY } from './background.js';
import { recapOf, quotaState, limitMessage, MESSAGES, isRefusalLoose, errorKind } from './recover.js';
import { runFsTurn, reconcile, applyReconcile, resultsText } from './fsturn.js';
import { decodeId } from './ids.js';
import { fsCommand, pickChats, chatLine, isChatId, pickLabel, pickAnswer, chatDetails, displayTitle } from './fschats.js';
import { synthId } from './ids.js';
import { searchPlan, SEARCH_TOOL } from './toolsearch.js';
import * as MB from './mcpbridge.js';
import { connectorRequest } from '../connectors.js';
import { installRequest, catalogText, installText } from '../mcpcatalog.js';
import { fsLabel } from '../remotemcp.js';
import { textCleaner } from '../native.js';
import { needsWeb, webFor } from '../webneed.js';
import { hookVerdict } from '../goal.js';
import { readImports } from '../fsexport.js';

/** connecteur MCP demandé avec un modèle GPT de France Student (qui refuse les outils externes) */
// (03/12 : l'ancien texte, « GPT refuse les connecteurs », faisait croire que le connecteur était en panne)
// GPT ne pilote pas les connecteurs du PC par FS-CLI (ses consignes FS le font refuser) ; il se sert en revanche des connecteurs
// INSCRITS sur France Student (fs-cli connecteurs-gpt : le site les appelle lui-même, vérifié en vrai le 13/12 avec Blender)
/** installation réelle d'un MCP du PC (src/mcpcatalog.js) : FS-CLI, app (chat, Cowork) et Claude Code (onglet Code) */
async function installMcpHere(entry, { say } = {}) {
  const K = await import('../mcpcatalog.js');
  const { McpManager } = await import('../mcp.js');
  const { appDirs, claudeCodeMcp } = await import('../claudeapp.js');
  const { findClaude } = await import('./launch.js');
  const cwd = os.homedir();
  const mgr = new McpManager({ cwd });
  try {
    return await K.installLocal(entry, { home: HOME_DIR, cwd, say, manager: () => mgr,
      appConfig: path.join(appDirs().thirdParty, 'claude_desktop_config.json'),
      claudeJson: path.join(cwd, '.claude.json'), readClaudeCode: claudeCodeMcp, claude: findClaude() });
  } finally { await mgr.closeAll().catch(() => {}); }
}

/** ajout réel d'un connecteur (src/connectors.js) : registre de FS-CLI + entrée « Dev local » de l'app */
async function addConnectorHere(name, url, { out } = {}) {
  const C = await import('../connectors.js');
  const { McpManager } = await import('../mcp.js');
  const { login } = await import('../mcp-oauth.js');
  const { appDirs } = await import('../claudeapp.js');
  const home = os.homedir();
  const mgr = new McpManager({ cwd: home });
  try {
    return await C.addConnector(name, url, { home, manager: () => mgr, login, out,
      appConfig: path.join(appDirs().thirdParty, 'claude_desktop_config.json'), node: process.execPath, cliJs: fileURLToPath(new URL('../../cli.js', import.meta.url)) });
  } finally { await mgr.closeAll().catch(() => {}); }
}

export const gptMcpNote = (servers, { stopped = false, reason = null, error = null } = {}) => {
  const list = servers.join(', '), many = servers.length > 1;
  const claude = 'choisis un modèle Claude en bas à droite';
  // branchement automatique pour GPT impossible (gptconnect.enableFor) : pourquoi, et quoi faire
  if (reason === 'off') return `(Tu as coupé les connecteurs du PC pour GPT (fs-cli connecteurs-gpt off) : GPT ne peut pas utiliser ${list}. Lance « fs-cli connecteurs-gpt on » pour les rebrancher, ou ${claude}.)`;
  if (reason === 'absent') return `(${many ? 'Les connecteurs' : 'Le connecteur'} ${list} ${many ? 'ne sont' : 'n\'est'} pas ${many ? 'des connecteurs' : 'un connecteur'} de ton PC que FS-CLI peut ouvrir à GPT (connecteur en ligne de l'app, ou pas encore approuvé : /mcp dans le terminal FS-CLI). Pour ${many ? 'les' : 'l\''}utiliser maintenant, ${claude}.)`;
  if (reason === 'compte') return `(France Student n'a pas ouvert les serveurs MCP sur ton compte : GPT ne peut pas utiliser ${list}. ${claude[0].toUpperCase() + claude.slice(1)}.)`;
  if (reason === 'erreur') return `(Impossible de rendre ${list} joignable par GPT${error ? ` : ${String(error).slice(0, 160)}` : ''}. Réessaie, ou ${claude}.)`;
  if (stopped === 'pending' || reason === 'attente') return `(${many ? 'Les connecteurs' : 'Le connecteur'} ${list} ${many ? 'ne sont' : 'n\'est'} pas encore joignable${many ? 's' : ''} par France Student (adresse du tunnel en cours d'inscription, nouvel essai chaque minute${error ? ` ; réponse de France Student : ${String(error).slice(0, 160)}` : ''}) : GPT ne pourra pas ${many ? 'les' : 'le'} utiliser pour cette demande. Réessaie dans une minute.)`;
  if (stopped) return `(${many ? 'Les connecteurs' : 'Le connecteur'} ${list} ${many ? 'sont inscrits' : 'est inscrit'} pour GPT sur France Student, mais le tunnel de FS-CLI est coupé : lance « fs-cli connecteurs-gpt on » dans un terminal, sinon GPT ne pourra pas ${many ? 'les' : 'le'} joindre.)`;
  return `(${many ? 'Les connecteurs' : 'Le connecteur'} ${list} ${many ? 'sont' : 'est'} sur ton PC : les modèles GPT ne peuvent s'en servir qu'une fois ${many ? 'inscrits' : 'inscrit'} sur France Student. Lance « fs-cli connecteurs-gpt on ${servers.join(' ')} » dans un terminal, ou choisis un modèle Claude en bas à droite.)`;
};
/** connecteurs inscrits sur France Student par « fs-cli connecteurs-gpt » → { names:Set (minuscules), running } */
export function gptConnecteurs(home = HOME_DIR) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(home, 'connecteurs-gpt.json'), 'utf8'));
    // hôte vraiment en marche : processus vivant ET signe de vie récent (remotemcp.hostRunning ; un numéro seul peut avoir été
    // redonné à un autre programme après un redémarrage)
    let running = false;
    try { running = !!j.pid && Date.now() - (Number(j.beat) || 0) < 45_000 && process.kill(Number(j.pid), 0); } catch {}
    const failed = new Set((Array.isArray(j.failed) ? j.failed : []).map(n => String(n).toLowerCase()));
    return { names: new Set(j.enabled ? Object.keys(j.ids || {}).map(n => n.toLowerCase()) : []), running: running, failed };
  } catch { return { names: new Set(), running: false, failed: new Set() }; }
}
import { skillsFromSystem, bestMatches, skillFile, skillNote, mcpDocs, usefulTools, mcpHint } from './relevance.js';
import { planTeam, teamUses, teamReport } from './team.js';
import { MEMORY_MIN_MS, memoryDirFrom, memoryFromMessages, memoryIndexFromSystem, memoryHowTo, memoryExcerpt, memoryNote, memoryInstruction, recentExchanges, readMemoryChat, saveMemoryChat } from './memory.js';
/** ligne de la liste de tâches du modèle (« - [x] étape ») : jamais répétée dans la réponse reprise pour fs-cli claude -p */
const TODO_LINE = /^\s*[-*] \[[ xX~]\] /;

const MAX_IMAGES = 4;
const LOCAL_KINDS_WITH_CONV = new Set(['compact', 'away_summary']);
const TIMING = { pingMs: 10000, headerWaitMs: 25000, idleMs: 8000, reattachDelays: [1000, 3000, 8000] };
const SIDE_AGENT = -2002;                                     // Claude Haiku : chat annexe de la recherche web (--fs-web)
const BORROW_IDLE_MS = 10 * 60_000;                           // emprunt : seulement une conversation inactive depuis 10 min

const NOOP_LOG = { line() {}, debug() {}, close() {} };
const isoDay = t => new Date(t).toISOString().slice(0, 10);

/**
 * Passerelle prête à servir (sans écoute réseau) : { handle(req, res), store, close() }.
 * deps : faux FS en test, src/api.js en production (launch.realDeps). opts (noms de launch.splitArgs().fs, plus) :
 *   token (jeton exigé des clients), web, claudeMd, rewind ('auto'|'note'|'chat'), subagents (3), flows (3),
 *   log ({ line, debug }), storeDir (HOME_DIR/gateway), agentsFile, defaultAgentId (cfg.agentId),
 *   timing ({ pingMs, headerWaitMs, idleMs, reattachDelays } : tests), cwd (dossier de repli de extractEnv).
 */
export function createGateway(deps, opts = {}) {
  const o = { web: false, webAuto: cfg.webAuto !== false, claudeMd: false, rewind: 'auto', subagents: 3, flows: 3, ...opts };
  const timing = { ...TIMING, ...(o.timing || {}) };
  const log = o.log && typeof o.log.line === 'function' ? o.log : NOOP_LOG;
  const line = obj => { try { log.line(obj); } catch {} };
  const debug = (name, body) => { try { log.debug?.(name, body); } catch {} };
  const now = () => (typeof deps.now === 'function' ? deps.now() : Date.now());
  const dir = o.storeDir || path.join(HOME_DIR, 'gateway');
  const store = openStore(dir, { now, flows: o.flows || 3, log: x => line({ event: 'store', ...x }) });
  const models = o.models || createModels(deps, o.agentsFile ? { file: o.agentsFile } : undefined);
  const replyOpts = { pingMs: timing.pingMs, headerWaitMs: timing.headerWaitMs, idleMs: timing.idleMs };
  const live = new Map();                                     // 's:<session|agent>' et 'c:<convId>' → génération en cours
  const seen = new Set();                                     // conversations déjà vues par ce processus
  let disabled = false, unknownBackground = 0;
  // --fs-conversation : la 1re session principale de ce processus continue une conversation France Student existante
  const attach = o.attachChat?.id ? { id: String(o.attachChat.id), used: false } : null;
  const listed = new Map();                                   // session → dernière liste de /fs:conversations (numéros de /fs:reprendre)
  let lastAgentId = null;
  // sessions de l'app Claude importées depuis un export de FS-CLI → leur chat France Student (fichier relu au plus toutes les 5 s)
  const importsHome = o.importsHome || (o.storeDir ? path.dirname(o.storeDir) : HOME_DIR);
  let importsCache = { at: 0, map: {} };
  const importedChat = sid => {
    if (!sid) return null;
    if (Date.now() - importsCache.at > 5000) importsCache = { at: Date.now(), map: readImports(importsHome) };
    const hit = importsCache.map[String(sid).toLowerCase()];
    return hit?.chatId && isChatId(hit.chatId) ? hit : null;
  };                                      // modèle du dernier tour principal (ligne d'état de l'app Claude)

  const quota = () => {
    try { return typeof deps.quota === 'function' ? deps.quota() : quotaState(deps); }
    catch { return { created: 0, limitHit: false, remaining: 50, resetText: '' }; }
  };

  /** /fs:usage : budget de chat restant (la limite du site) et nouvelles conversations du jour, sans appel au modèle */
  async function usageText() {
    const q = quota();
    let b = null;
    try { b = typeof deps.budget === 'function' ? await deps.budget() : null; } catch { b = null; }
    const pct = n => (n > 0 && n < 1 ? `${n.toFixed(1).replace('.', ',')} %` : `${Math.round(n)} %`);
    const reset = b?.resetAt ? new Date(b.resetAt) : null;
    const when = reset && !isNaN(reset) ? ` · remise à zéro ${reset.toLocaleString('fr-FR', { weekday: 'long', hour: '2-digit', minute: '2-digit' })}` : '';
    const lines = ['**Usage France Student**', ''];
    lines.push(b ? `- Budget de chat restant : **${pct(b.left)}**${when}` : '- Budget de chat : illisible pour le moment (réessaie dans un instant)');
    lines.push(`- Nouvelles conversations aujourd'hui : **${q.created} / ${q.created + q.remaining}**${q.limitHit ? ' (limite atteinte)' : ''}${q.resetText ? ` · remise à zéro à ${q.resetText}` : ''}`);
    line({ event: 'commande', name: 'usage', budget: b ? Math.round(b.left) : null });
    return lines.join('\n');
  }

  // ── Requêtes locales (arrière-plan, § 3.11) : 0 appel France Student ──

  /**
   * Vérificateur d'un crochet « prompt » de Claude Code (/goal crée un crochet Stop : « Condition: … »). Réponse attendue :
   * {"ok": true|false, "reason": …}. Le modèle de France Student refuse de servir de vérificateur séparé (vu en vrai) : on lit
   * la ligne d'état que le modèle de la session écrit après avoir vérifié avec ses outils (« 🎯 atteint : … »). 0 appel à FS ;
   * jamais un « atteint » sans cette ligne ; sinon la raison renvoyée lui rappelle de vérifier et de la donner.
   */
  async function hookCheck(res, body, cls) {
    const v = hookVerdict(body.messages);
    line({ event: 'goal', ok: v.ok, impossible: v.impossible || undefined });
    const text = JSON.stringify(v);
    wholeReply(res, { model: body.model, stream: cls.stream, content: [{ type: 'text', text }], stop: 'end_turn', usage: { input_tokens: estimateTokens(body), output_tokens: Math.ceil(text.length / 4) } });
  }

  async function local(res, body, cls) {
    const est = estimateTokens(body);
    if (cls.kind === 'web_search' && o.web) return webSearch(res, body, cls, est);
    const turns = canonicalize(body.messages);
    let conv = null;
    if (LOCAL_KINDS_WITH_CONV.has(cls.kind)) { try { conv = store.find(cls, turns); } catch { conv = null; } }
    const modelKnown = cls.kind === 'probe' ? !!(await models.resolve(cls.model)) : undefined;
    const a = answerLocally(cls, body, { conv, turns, est, modelKnown });
    if (cls.kind === 'background_other') {
      line({ event: 'background_other', unknownBackground: ++unknownBackground });
      // journal de diagnostic (gateway/debug-background-other.jsonl, 2 Mo au plus) : de quoi sont faites les requêtes de fond
      // non reconnues, pour en reconnaître de nouvelles (titres, vérifications de l'app…)
      try {
        const txt = v => (typeof v === 'string' ? v : Array.isArray(v) ? v.map(b => b?.text || '').join('\n') : '');
        const f = path.join(dir, 'debug-background-other.jsonl');
        if ((fs.statSync(f, { throwIfNoEntry: false })?.size || 0) > 2_000_000) fs.rmSync(f, { force: true });
        fs.appendFileSync(f, JSON.stringify({ t: new Date().toISOString(), model: body.model,
          sys: txt(body.system).slice(0, 4000), lastUser: txt(body.messages?.at(-1)?.content).slice(0, 2000), tools: (body.tools || []).map(t => t?.name) }) + '\n');
      } catch {}
    }
    line({ event: 'local', kind: cls.kind });
    if (!a) return sendError(res, 400, 'invalid_request_error', 'Requête non prise en charge par la passerelle FS-CLI.');
    if (a.error) return sendError(res, a.error.status, a.error.type, a.error.message);
    wholeReply(res, { model: body.model, stream: cls.stream, content: a.content, stop: a.stop, usage: a.usage });
    // Sous le verrou de la conversation, sans l'attendre ici : la requête principale suivante (post_compact) passe après
    // (résultats d'outils mis de côté, compactage FS terminé : pas de 409 sur un chat en cours de compactage).
    if (cls.kind === 'compact' && conv) store.lock(conv.key, () => afterCompact(conv, body, turns)).catch(() => {});
  }

  /**
   * Après une compaction locale. 1) Auto-compaction juste après l'exécution des tool_use : les tool_result ne sont que
   * dans la requête de compaction (la requête suivante n'a que le résumé) ; on les traduit et on les garde dans
   * conv.fs.partial, que collectResults réutilise au prochain envoi. Les appels sans résultat restent absents (ils
   * partiront en « Non exécuté »). 2) Compactage côté FS si le chat est long (§ 3.11).
   */
  async function afterCompact(conv, body, turns) {
    const last = turns.at(-1);
    if (conv.chatId && conv.fs?.state === 'pending' && last?.role === 'user' && last.results.length) {
      const byId = Object.fromEntries(last.results.map(r => [r.id, r]));
      const ready = new Set((conv.fs.pending || []).filter(p => p.local || (p.ccId && byId[p.ccId])).map(p => p.callId));
      for (const r of conv.fs.partial || []) ready.add(r.callId);
      const env = extractEnv(body.system, o.cwd || process.cwd(), body.messages);
      const c = await collectResults(conv.fs.pending, byId, { env, readSet: conv.readSet, uploadFile: deps.uploadFile, partial: conv.fs.partial, synthetic: conv.fs.synthetic });
      // Edit/Write sur un fichier non lu : pas de micro-tour possible ici, FS reçoit l'explication et refera l'action
      const retried = c.retry.map(p => ({ callId: p.callId, output: translateResult(byId[p.ccId], p, { env, readSet: conv.readSet }).output, isError: true }));
      conv.fs.partial = [...c.toolResults, ...retried].filter(r => ready.has(r.callId));
      conv.notes.push(...c.notes);
      store.save(conv);
      line({ event: 'compact_résultats', gardés: conv.fs.partial.length, attendus: conv.fs.pending.length });
    }
    const agent = await models.fromAgentId(conv.agentId).catch(() => null);
    const status = await compactFsInBackground(conv, { contextWindow: agent?.contextWindow || 200000, compactChat: deps.compactChat });
    if (status != null) line({ event: 'compact_fs', chatId: conv.chatId, status });
  }

  /**
   * --fs-web : recherche web par France Student, dans la conversation « web » du jour (side.json, une seule, réutilisée :
   * 1 conversation du quota au plus par jour). → { text, sources:[{title,url}], usage } ; onText(delta) facultatif pour le
   * flux, onWait() si un flux FS doit être attendu. Lève en cas d'échec.
   * Une recherche à la fois (store.lock) : deux recherches simultanées ouvraient deux chats, ou se croisaient dans le même.
   * Chat neuf chaque jour (champ day), sauf limite du jour atteinte (on garde celui de la veille). Chat supprimé, verrouillé ou
   * à l'historique cassé : side.json oublié et un nouvel essai, une fois, dans un chat neuf (avant : erreur à chaque recherche).
   */
  async function searchWeb(query, { onText = null, onAccepted = null, onWait = null } = {}) {
    return store.lock('web|side', async () => {
      const release = await store.acquireFlow(onWait);
      try {
        try { return await searchWebOnce(query, { onText, onAccepted }); }
        catch (e) {
          if (!e?.retrySide) throw e;
          line({ event: 'recherche web', note: 'chat annexe perdu : nouveau chat', kind: e.retrySide });
          return await searchWebOnce(query, { onText, onAccepted, fresh: true });
        }
      } finally { release(); }
    });
  }

  async function searchWebOnce(query, { onText = null, onAccepted = null, fresh = false } = {}) {
    const sideFile = path.join(dir, 'side.json');
    const today = isoDay(now());
    let side = null;
    if (!fresh) { try { side = JSON.parse(fs.readFileSync(sideFile, 'utf8')); } catch {} }
    if (side?.chatId && side.day !== today) {                          // chat d'un autre jour : neuf, si le quota le permet
      const q = quota();
      if (!q.limitHit && q.remaining > 0) side = null;
    }
    const cleaner = textCleaner();
    const sources = [];
    let text = '', accepted = false;
    const reused = side?.chatId || null;
    let r;
    try {
      r = await deps.stream({
        agentId: SIDE_AGENT, chatId: reused, webSearch: true,
        content: `Recherche sur le web, puis réponds en français avec un court résumé et les liens utiles en markdown : ${query}`,
        ...(reused ? {} : { register: { sid: 'web0', role: 'cc' } }),
        onAccepted: () => { accepted = true; onAccepted?.(); },
        onChat: id => { if (id && id !== side?.chatId) { side = { chatId: id, day: today }; try { atomicWrite(sideFile, JSON.stringify(side)); } catch {} } },
        onEvent: (type, d) => {                                        // sources des recherches (événements du flux FS)
          if (type !== 'response.output_item.done' || d?.item?.type !== 'web_search_call') return;
          for (const s of Array.isArray(d.item.action?.sources) ? d.item.action.sources : []) {
            const url = typeof s === 'string' ? s : s?.url;
            if (typeof url === 'string' && /^https?:\/\//.test(url) && !sources.some(x => x.url === url)) sources.push({ title: String((typeof s === 'object' && (s.title || s.name)) || '').trim(), url });
          }
        },
        onText: d => { const t = cleaner.push(d); text += t; onText?.(t); },
      });
    } catch (e) {
      const kind = errorKind(e);
      if (reused && !fresh && !accepted && !text && ['gone', 'locked', 'broken'].includes(kind)) {
        try { atomicWrite(sideFile, JSON.stringify({ chatId: null, day: today, lost: reused })); } catch {}   // oublié (le fichier reste)
        e.retrySide = kind;
      }
      throw e;
    }
    const tail = cleaner.flush();
    text += tail; onText?.(tail);
    // liens markdown de la réponse : sources aussi (quand FS n'envoie pas d'événement de sources)
    for (const m of text.matchAll(/\[([^\]\n]{1,200})\]\((https?:\/\/[^\s)]+)\)/g)) if (!sources.some(x => x.url === m[2])) sources.push({ title: m[1].trim(), url: m[2] });
    return { text, sources, usage: r?.usage || null };
  }

  /** outil serveur web_search de Claude Code (fs claude --fs-web) : réponse en texte, en flux */
  async function webSearch(res, body, cls, est) {
    const reply = new Reply({ model: body.model, inputTokens: est, ...replyOpts });
    reply.subscribe(res, cls.stream);
    const query = lastUserText(body.messages).replace(/^Perform a web search for the query:\s*/i, '').trim();
    try {
      // le flux FS est pris par searchWeb, sous son verrou (une recherche à la fois)
      const r = await searchWeb(query, { onWait: () => reply.headersIfWaiting(), onAccepted: () => reply.headers(), onText: t => reply.text(t) });
      reply.finish('end_turn', r.usage);
    } catch (e) {
      reply.fail(reply.hasContent ? 'api_error' : 'overloaded_error', `Recherche web indisponible : ${String(e?.message || e).slice(0, 200)}`);
    }
  }


  // ── Moteur (requête principale et sous-agents) ──

  async function engine(res, body, cls) {
    const turns = canonicalize(body.messages);
    const sessionKey = `${cls.sessionId}|${cls.agentId || 'main'}`;
    const key = requestKey(turns, cls.model);
    const cur = live.get('s:' + sessionKey);
    if (cur && !cur.reply.done) {
      if (cur.key === key) { cur.reply.subscribe(res, cls.stream); return { outcome: 'rejointe', chatId: cur.conv?.chatId }; }   // I5
      if (!cur.reply.listeners) cur.abandon();                // Échap puis nouveau message : on n'attend pas les 8 s
    }
    // tâche de mémoire : sa conversation par clé exacte (jamais le repli par ancre : la transcription est celle de la
    // conversation principale), et un seul envoi à la fois dans le fil « mémoire » partagé par toutes les sessions
    if (cls.kind === 'memory') return store.lock('memory|chat', () => store.lock(sessionKey, () => withConv(store.findKey(sessionKey), res, body, cls, turns, sessionKey)));
    return store.lock(sessionKey, async () => {
      const conv = store.find(cls, turns);
      if (conv && conv.key !== sessionKey) return store.lock(conv.key, () => withConv(conv, res, body, cls, turns, sessionKey));
      return withConv(conv, res, body, cls, turns, sessionKey);
    });
  }

  async function withConv(found, res, body, cls, turns, sessionKey) {
    const delta = computeDelta(found, turns, cls.model);
    if (delta.kind === 'replay') {
      const snap = found.lastReplies.find(r => r.key === delta.key).snapshot;
      Reply.fromSnapshot(snap, replyOpts).subscribe(res, cls.stream);
      return { outcome: 'rejouée', chatId: found.chatId };
    }
    if (delta.kind === 'join') {
      const cur = live.get('c:' + found.id);
      if (cur && cur.key === delta.key && !cur.reply.done) { cur.reply.subscribe(res, cls.stream); return { outcome: 'rejointe', chatId: found.chatId }; }
    }
    const reply = new Reply({ model: body.model, inputTokens: estimateTokens(body), ...replyOpts });
    reply.subscribe(res, cls.stream);
    const entry = { key: delta.key, reply, conv: found, abandon: () => {} };
    live.set('s:' + sessionKey, entry);
    if (found) live.set('c:' + found.id, entry);
    let out = { outcome: 'erreur', chatId: found?.chatId || null };
    try {
      out = await processRequest(found, delta, reply, body, cls, turns, entry);
    } catch (e) {
      line({ event: 'erreur', message: String(e?.message || e).slice(0, 300) });
      reply.fail('api_error', `Erreur interne de la passerelle FS-CLI : ${String(e?.message || e).slice(0, 200)}`);
    } finally {
      for (const k of ['s:' + sessionKey, 'c:' + entry.conv?.id]) if (live.get(k) === entry) live.delete(k);
      const conv = entry.conv;
      const snap = conv && reply.done && out.cache !== false ? reply.snapshot(delta.key) : null;
      if (snap?.phase === 'done') { pushReply(conv, delta.key, snap); store.save(conv); }   // I5 : un réessai sera rejoué (jamais un échec)
    }
    if (cls.kind === 'main' && entry.conv?.agentId != null) lastAgentId = entry.conv.agentId;   // modèle qui vient de répondre (ligne d'état)
    return { outcome: out.outcome, chatId: entry.conv?.chatId || out.chatId || null };
  }

  /**
   * Effort choisi dans le sélecteur de l'app pour un modèle GPT qu'on y a ajouté (alias local) → niveau de réflexion GPT du
   * compte France Student (le seul réglage de FS, le même que sur le site et que /effort de FS-CLI). Rien pour les modèles
   * Claude, ni pour un GPT choisi par /fs-modele (l'effort affiché est alors celui d'un modèle Claude). Réglage changé
   * seulement quand il diffère de celui du compte.
   */
  let accountEffort;                                                     // undefined : pas encore lu
  const EFFORT_TO_FS = { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'xhigh' };
  async function applyEffort(agent, cls, body) {
    const want = EFFORT_TO_FS[String(body?.output_config?.effort || '').toLowerCase()];
    if (!want || agent?.provider !== 'openai' || typeof models.isAlias !== 'function' || !models.isAlias(cls.model)) return;
    if (typeof deps.getGptReasoning !== 'function' || typeof deps.setGptReasoning !== 'function') return;
    try {
      if (accountEffort === undefined) accountEffort = await deps.getGptReasoning();
      if (accountEffort === want) return;
      if (await deps.setGptReasoning(want)) { line({ event: 'effort', avant: accountEffort ?? null, après: want }); accountEffort = want; }
    } catch {}
  }

  /** Agent FS de la requête : le modèle demandé, sauf passage à Sonnet après un refus (gardé tant que /model ne change pas). */
  async function agentFor(conv, cls) {
    if (cls.kind === 'memory') {                              // fil « mémoire » : Claude Haiku, le moins cher (notes courtes)
      const a = await models.fromAgentId(SIDE_AGENT).catch(() => null);
      if (a) return { ...a, native: !!a.native };
    }
    const { agent, unknown } = await models.resolveMain(cls.model, o.defaultAgentId ?? cfg.agentId);
    if (unknown) line({ event: 'modèle', note: 'modèle inconnu', model: cls.model });
    let a = agent;
    if (conv) {
      if (conv.ccModel === cls.model && conv.agentId !== agent.agentId) a = (await models.fromAgentId(conv.agentId)) || agent;
      else if (conv.ccModel !== cls.model && conv.foreign && conv.foreign.chatId === conv.chatId && conv.foreign.provider === agent.provider) {
        // ce chat a été compacté avec une autre famille de modèle : le fournisseur du modèle demandé ne le relit pas (vu en vrai),
        // la conversation garde donc son modèle tant qu'elle reste dans ce chat
        conv.ccModel = cls.model;
        a = (await models.fromAgentId(conv.agentId)) || agent;
      } else if (conv.ccModel !== cls.model) {
        if (conv.provider !== agent.provider) conv.refusal = { stage: 0, toolsSeen: false };
        conv.agentId = agent.agentId;
        conv.provider = agent.provider;
        conv.native = agent.native;
        conv.ccModel = cls.model;
      }
    }
    // conv.native n'est plus consulté : le mode texte seul après un 403 vit dans models (limité dans le temps)
    return { ...a, native: !!a.native };
  }

  /**
   * Empreinte du dernier refus d'outils de l'historique (réponse sans appel d'outil qui refuse : regex de native.js, ou avis
   * « Le modèle a refusé… » de la passerelle), s'il n'est suivi d'aucune réponse AVEC appel d'outil (sinon le modèle s'en est
   * remis). null s'il n'y en a pas.
   */
  function lastRefusalFp(turns, ia) {
    for (let i = ia; i >= 0; i--) {
      const t = turns[i];
      if (t.role !== 'assistant') continue;
      if (t.toolUses?.length) return null;
      if (isRefusalLoose(t.text) || String(t.text || '').startsWith(MESSAGES.giveUp.slice(0, 40))) return fpAssistant(t);
    }
    return null;
  }

  /**
   * sous-agents de la session encore au travail : génération vivante dans ce processus, appel d'outil en cours depuis moins
   * de 10 min, ou touchés il y a moins de 20 s. Un sous-agent interrompu (Échap) pendant un outil reste « pending » sur
   * disque pour toujours : il ne compte plus au bout de 10 min (avant, tous les suivants étaient refusés).
   */
  const SUBAGENT_STALE_MS = 10 * 60_000;
  function activeSubagents(sessionId) {
    const t = now();
    return store.list().filter(c => {
      if (!c.key.startsWith(`${sessionId}|`) || c.key.endsWith('|main') || c.key.endsWith('|memory')) return false;
      const age = t - (Number(c.updatedAt) || 0);
      const running = live.get('c:' + c.id)?.reply?.done === false;
      return running || age < 20_000 || (c.fs?.state && c.fs.state !== 'idle' && age < SUBAGENT_STALE_MS);
    }).length;
  }

  /**
   * Chat FS du fil « mémoire » partagé (memory.json, ou tenu par une conversation …|memory) : jamais emprunté ni repris par
   * une session, sinon les tâches de mémoire de toutes les sessions arriveraient dans sa conversation (et inversement).
   */
  const MEMORY_CHAT_TAKEN = 'Cette conversation France Student est le fil « mémoire » de la passerelle (notes gardées d\'une session à l\'autre) : elle ne peut pas être reprise ici. Choisis-en une autre.';
  function isMemoryChat(chatId) {
    if (!chatId) return false;
    const id = String(chatId).toLowerCase();
    if (String(readMemoryChat(dir) || '').toLowerCase() === id) return true;
    return store.list().some(c => String(c.key || '').endsWith('|memory') && String(c.chatId || '').toLowerCase() === id);
  }

  /** Oublie le chat FS de la conversation : le prochain envoi ouvre un nouveau chat (préambule, récapitulatif). */
  function resetChat(conv) {
    conv.chatId = null;
    conv.fs = { state: 'idle', pending: [], lastEventId: null, inflightKey: null };
    conv.preambleSent = false;
    conv.bare = false;
    conv.refusal = { stage: 0, toolsSeen: conv.refusal?.toolsSeen || false };
    conv.readSet = { sessionId: conv.readSet?.sessionId ?? null, paths: {} };
    conv.lastReplies = [];
    conv.undelivered = null;
    conv.mcpBriefed = []; conv.skillsBriefed = []; conv.gptMcpWarned = []; conv.memoryBriefed = false; conv.memoryHash = null;   // notes à redonner dans le nouveau chat
  }

  /**
   * Limite du jour atteinte : on emprunte le chat d'une conversation INACTIVE (ni génération, ni appel en attente,
   * rien depuis BORROW_IDLE_MS : l'autre terminal pourrait s'en servir), d'abord une de la même session, sinon la plus
   * ancienne. Le chat change de propriétaire : la conversation prêteuse l'oublie (b.chatId = null, b.borrowedBy) et
   * repartira dans un nouveau chat avec récapitulatif. Jamais deux conversations sur un même chat FS. → true si possible
   */
  function borrowInto(conv, prefix) {
    const b = store.recentGatewayChat({ exclude: conv.id, sessions: conv.sessions || [], minIdleMs: BORROW_IDLE_MS, oldest: true, excludeChats: [readMemoryChat(dir)] });
    if (!b || !b.chatId) return false;
    const chatId = b.chatId;
    resetChat(b);
    b.borrowedBy = conv.id;
    store.save(b);
    conv.chatId = chatId;
    conv.fs = { state: 'idle', pending: [], lastEventId: null, inflightKey: null };
    prefix.push(MESSAGES.borrow);
    line({ event: 'emprunt', chatId, de: b.id });
    return true;
  }

  /** Images du message utilisateur → Files v2 (4 au plus) ; échec silencieux. */
  async function uploadImages(images) {
    const ids = [];
    for (const [i, img] of (images || []).slice(0, MAX_IMAGES).entries()) {
      try {
        const ext = (String(img.media_type).split('/')[1] || 'png').replace('jpeg', 'jpg');
        const name = img.name && /\.\w{2,5}$/.test(img.name) ? img.name : `${ext === 'pdf' ? 'document' : 'image'}-${i + 1}.${ext}`;
        const id = await deps.uploadFile?.(Buffer.from(img.data || '', 'base64'), name, img.media_type);
        if (id) ids.push(id);
      } catch {}
    }
    return ids;
  }

  /** Réponse locale terminée (micro-tour, document écrit…) : état mémorisé AVANT l'émission (I4). */
  function localTurn(conv, reply, text, uses = []) {
    // commandes France Student dans l'app Claude (Cowork) : ce sont des skills, « /fs-usage » et non « /fs:usage » (vu : « Skill inconnu : fs:usage »)
    if (text && conv._skillCommands) text = text.split('/fs:').join('/fs-');
    if (text) reply.text(text);
    conv.undelivered = null;
    conv.lastText = reply.canonicalText;                    // blocs texte joints par « \n », comme Claude Code les renverra
    conv.lastFp = fpAssistant({ text: reply.canonicalText, toolUses: uses });
    pushAnchor(conv);
    store.save(conv);
    for (const u of uses) reply.toolUse(u.id, u.name, u.input);
    reply.finish(uses.length ? 'tool_use' : 'end_turn');
  }

  /** Conversations du site : projectId donné (null = toutes), sinon celles du projet de --fs-projet ; null si illisibles. */
  async function siteChats(projectId = o.listProject || null) {
    try { return typeof deps.listChats === 'function' ? await deps.listChats({ projectId }) : null; }
    catch { return null; }
  }

  const PICK_PAGE = 3;                                        // menu de Claude Code : 4 choix au plus → 3 + « Suivantes ▸ »
  const NO_LIST = 'Impossible de lire tes conversations France Student pour le moment (réessaie dans un instant).';

  /** Menu à flèches de Claude Code (AskUserQuestion), une page de st.items ; la réponse revient dans conv.pick. */
  function askPage(conv, reply, st, text) {
    const total = st.items.length, pages = Math.max(1, Math.ceil(total / PICK_PAGE)), fits = total <= 4;
    const page = fits ? 0 : st.page % pages;
    const shown = (fits ? st.items : st.items.slice(page * PICK_PAGE, page * PICK_PAGE + PICK_PAGE)).map(it => ({ ...it }));
    if (!fits) shown.push({ label: page + 1 < pages ? `Suivantes ▸ (page ${page + 1}/${pages})` : `↺ Retour au début (page ${pages}/${pages})`, description: 'faire défiler la liste', nav: true });
    const id = synthId('pick');
    conv.pick = { ccId: id, stage: st.stage, page, items: st.items, shown: shown.map(x => ({ label: x.label, nav: !!x.nav, value: x.value })), question: st.question, header: st.header };
    return localTurn(conv, reply, text, [{
      id, name: 'AskUserQuestion',
      input: { questions: [{ question: st.question, header: st.header, multiSelect: false, options: shown.map(x => ({ label: x.label, description: x.description || '' })) }] },
    }]);
  }

  /** liste des conversations (toutes, d'un projet, ou filtrées par un mot) : texte numéroté + menu à flèches si possible */
  async function projectStage(conv, reply, avail) {
    let projects = null;
    try { projects = await deps.listProjects(); } catch {}
    if (!Array.isArray(projects) || !projects.length) return localTurn(conv, reply, Array.isArray(projects) ? 'Aucun projet sur ton compte France Student.' : NO_LIST);
    const items = [{ label: 'Toutes mes conversations', description: 'les plus récentes, tous projets', value: { projectId: null } },
      ...projects.map(p => ({ label: `📁 ${String(p.name || 'sans nom').replace(/["“”]/g, '\'').slice(0, 40)}`, description: 'projet du site France Student', value: { projectId: p.id, name: p.name || '' } }))];
    line({ event: 'commande', name: 'projets', n: projects.length });
    return askPage(conv, reply, { stage: 'project', page: 0, items, question: 'Quel projet ? (« Other » : un mot cherché dans les titres)', header: 'Projet' },
      `Projets France Student : ${projects.map(p => p.name).join(', ')}`);
  }

  async function chatStage(conv, reply, avail, { projectId, projectName = '', word = '', byProject = false } = {}) {
    const key = conv.key || conv.id;
    const list = await siteChats(projectId === undefined ? (o.listProject || null) : projectId);
    if (!Array.isArray(list)) return localTurn(conv, reply, NO_LIST);
    const cands = pickChats(list, word, 50);
    listed.set(key, cands.map(c => ({ id: c.id, title: c.title || '' })));
    line({ event: 'commande', name: 'conversations', n: cands.length });
    const where = projectName ? ` du projet « ${projectName} »` : (projectId === undefined && o.listProject) ? ' du projet' : '';
    if (!cands.length) return localTurn(conv, reply, `Aucune conversation France Student${where}${word ? ` dont le titre contient « ${word} »` : ''}.`);
    const text = `Conversations France Student${where}${word ? ` (titre contenant « ${word} »)` : ''} :\n\n${cands.map((c, i) => chatLine(c, i).trim()).join('\n')}`;
    if (!avail.has('AskUserQuestion') || (cands.length < 2 && !byProject)) return localTurn(conv, reply, `${text}\n\nPour continuer l'une d'elles ici : /fs:reprendre <numéro>`);
    const items = cands.map((c, i) => ({ label: pickLabel(c, i), description: chatDetails(c), value: { id: c.id, title: displayTitle(c) } }));
    if (byProject) items.unshift({ label: '📁 Par projet…', description: 'voir les conversations d\'un projet du site', value: { projects: true } });
    return askPage(conv, reply, { stage: 'chat', page: 0, items, question: 'Quelle conversation continuer ici ? (« Other » : un numéro ou un mot du titre)', header: 'Conversation' },
      `${text}\n\nChoisis avec les flèches, ou plus tard : /fs:reprendre <numéro>`);
  }

  /** la session continue dans ce chat FS (le prochain message y part, avec la note « suite de cette conversation ») */
  function resumeChat(conv, reply, target) {
    if (target.id === conv.chatId) return localTurn(conv, reply, 'Tu es déjà dans cette conversation.');
    if (isMemoryChat(target.id)) return localTurn(conv, reply, MEMORY_CHAT_TAKEN);
    const owner = store.list().find(c => c.id !== conv.id && c.chatId === target.id);
    if (owner) { resetChat(owner); owner.borrowedBy = conv.id; store.save(owner); }   // jamais deux conversations sur un même chat FS
    resetChat(conv);
    conv.chatId = target.id;
    conv.resumedChat = target.id;                        // reprise voulue : un refus de GPT ne la déplace pas
    conv.fs = { state: 'uncertain', pending: [], lastEventId: null, inflightKey: null };   // vérifié avant le prochain envoi
    conv.attachNext = true;
    line({ event: 'reprise', chatId: target.id, via: 'commande' });
    return localTurn(conv, reply, `Conversation France Student ${target.title ? `« ${target.title} »` : target.id} reprise : ton prochain message part dedans, le modèle se souvient de ce qui y a été dit.`);
  }

  /** réponse au menu à flèches (résultat d'AskUserQuestion) */
  async function answerPick(conv, picked, reply, avail) {
    const st = conv.pick;
    conv.pick = null;
    const answer = pickAnswer(picked);
    if (st.stage === 'model') {
      if (picked.is_error || !answer) return localTurn(conv, reply, 'Modèle inchangé (choix annulé).');
      const hit = (st.shown || []).find(x => x.label === answer);
      if (hit?.nav) {
        const pages = Math.max(1, Math.ceil(st.items.length / PICK_PAGE)), next = (st.page + 1) % pages;
        return askPage(conv, reply, { ...st, page: next }, `Page ${next + 1}/${pages}`);
      }
      if (hit?.value?.agentId != null) return setModel(conv, reply, await models.fromAgentId(hit.value.agentId));
      return modelCommand(conv, answer, reply, avail);                          // « Other » : un numéro ou un mot du nom
    }
    if (picked.is_error || !answer) return localTurn(conv, reply, 'Aucune conversation reprise (choix annulé). /fs:conversations pour revoir la liste.');
    const opt = (st.shown || []).find(x => x.label === answer);
    if (opt?.nav) {
      const pages = Math.max(1, Math.ceil(st.items.length / PICK_PAGE)), next = (st.page + 1) % pages;
      return askPage(conv, reply, { ...st, page: next }, `Page ${next + 1}/${pages}`);
    }
    if (st.stage === 'project') {
      if (opt) return chatStage(conv, reply, avail, { projectId: opt.value?.projectId ?? null, projectName: opt.value?.name || '' });
      return chatStage(conv, reply, avail, { projectId: null, word: answer });   // « Other » : un mot cherché dans toutes les conversations
    }
    if (opt?.value?.projects) return projectStage(conv, reply, avail);
    if (opt?.value?.id) return resumeChat(conv, reply, opt.value);
    return runFsCommand(conv, { name: 'reprendre', arg: answer }, reply, avail);   // « Other » : numéro de la liste ou mot du titre
  }

  /** /fs:conversations [mot] : projets puis conversations (menu à flèches) ; /fs:reprendre <n° | mot | id> : la session continue dans ce chat FS. */
  /** le modèle France Student de la session devient `a` ; gardé tant que le modèle choisi dans le client ne change pas (agentFor) */
  function setModel(conv, reply, a) {
    if (!a) return localTurn(conv, reply, 'Ce modèle n\'est plus dans la liste de France Student. /fs:modele pour la revoir.');
    if (conv.foreign && conv.foreign.chatId === conv.chatId && conv.foreign.provider === a.provider) {
      return localTurn(conv, reply, `Cette conversation a été compactée avec un modèle d'une autre famille : France Student ne peut pas la faire lire à ${a.name}, elle garde donc son modèle. Pour utiliser ${a.name}, ouvre une nouvelle session.`);
    }
    if (conv.provider !== a.provider) conv.refusal = { stage: 0, toolsSeen: false };
    conv.agentId = a.agentId;
    conv.provider = a.provider;
    conv.native = !!a.native;
    lastAgentId = a.agentId;
    line({ event: 'commande', name: 'modele', agentId: a.agentId });
    refreshStatus();
    return localTurn(conv, reply, `Modèle de cette session : **${a.name}**. C'est lui qui répond à tes prochains messages${a.native ? '' : ' (en texte seul : ce modèle ne peut pas agir sur tes fichiers)'}.\n\n`
      + 'Le sélecteur de modèle du client ne connaît pas ce choix : il continue d\'afficher son propre modèle. Si tu y changes de modèle, c\'est ce nouveau choix qui s\'applique.');
  }

  /** /fs:modele [numéro | mot du nom] : tous les modèles du compte France Student (Claude, GPT, Ministral…), menu à flèches si possible */
  async function modelCommand(conv, arg, reply, avail = new Set()) {
    let list = [];
    try { list = (await models.list()).filter(a => a && a.name && Number.isFinite(a.agentId)); } catch {}
    if (!list.length) return localTurn(conv, reply, 'Impossible de lire la liste des modèles France Student pour le moment (réessaie dans un instant).');
    const family = a => (a.provider === 'anthropic' ? 'Claude' : a.provider === 'openai' ? 'GPT' : a.provider === 'google' ? 'Gemini' : a.provider === 'mistral' ? 'Mistral' : a.provider || 'autre');
    const about = a => `${family(a)} · ${a.native ? 'peut agir sur tes fichiers' : 'texte seul'} · contexte ${Math.round(a.contextWindow / 1000)}k`;
    const numbered = list.map((a, i) => `${String(i + 1).padStart(3)}. ${a.name} · ${about(a)}${a.agentId === conv.agentId ? '  ← actuel' : ''}`).join('\n');
    const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const word = norm(arg);
    let shown = list;
    if (word) {
      const byNumber = /^\d+$/.test(word) ? list[Number(word) - 1] : null;
      const hits = byNumber ? [byNumber] : list.filter(a => norm(a.name).includes(word) || norm(a.model).includes(word));
      const exact = hits.find(a => norm(a.name) === word || norm(a.model) === word);
      if (exact || hits.length === 1) return setModel(conv, reply, exact || hits[0]);
      if (!hits.length) return localTurn(conv, reply, `Aucun modèle France Student ne correspond à « ${String(arg).trim()} ».\n\n${numbered}\n\nChoisis : /fs:modele <numéro ou nom>`);
      shown = hits;
    }
    const current = list.find(a => a.agentId === conv.agentId);
    const text = `Modèle de cette session : **${current?.name || 'inconnu'}**\n\nModèles de ton compte France Student :\n\n${numbered}\n\nChoisis avec les flèches, ou plus tard : /fs:modele <numéro ou nom>`;
    line({ event: 'commande', name: 'modeles', n: list.length });
    if (!avail.has('AskUserQuestion')) return localTurn(conv, reply, text);
    const items = shown.map(a => ({ label: String(a.name).replace(/["“”]/g, '\'').slice(0, 40), description: about(a), value: { agentId: a.agentId } }));
    return askPage(conv, reply, { stage: 'model', page: 0, items, question: 'Quel modèle pour cette session ? (« Other » : un numéro ou un mot du nom)', header: 'Modèle' }, text);
  }

  /** ajout d'un connecteur demandé dans la discussion : tout se passe ici, rien n'est envoyé à France Student */
  async function connectorTurn(conv, reply, { name, url }) {
    reply.headers();
    reply.thinking(`Ajout du connecteur « ${name} » (${url}) : test de connexion…\n`);
    let r;
    try { r = await (deps.addConnector || addConnectorHere)(name, url, { out: m => reply.thinking(String(m).replace(/\s*$/, '') + '\n') }); }
    catch (e) { r = { ok: false, error: String(e?.message || e) }; }
    line({ event: 'connecteur', nom: name, ok: !!r.ok, outils: r.tools?.length ?? null });
    const n = r.tools?.length || 0;
    const text = r.ok
      ? `Connecteur « ${name} » ajouté : ${n} outil${n > 1 ? 's' : ''}${n ? ` (${r.tools.slice(0, 5).map(x => x.name).join(', ')}${n > 5 ? '…' : ''})` : ''}.\n\n`
        + (r.app === 'app absente' ? '' : 'Dans l\'app Claude, il apparaît dans **Plug-ins › Connecteurs** après la relance de l\'app (Ctrl+Alt+R). ')
        + 'Il est aussi disponible dans le terminal et le panneau VS Code (/mcp). Pour le retirer : « fs-cli connecteur retirer ' + name + ' ».'
      : `Connecteur « ${name} » non ajouté : ${r.error}.${r.saved ? ' (Il reste enregistré : redemande quand le problème est réglé.)' : ''}`;
    localTurn(conv, reply, text);
  }

  async function installTurn(conv, reply, req) {
    if (req.kind === 'remote') return connectorTurn(conv, reply, { name: req.name, url: req.url });
    if (req.kind === 'inconnu') return localTurn(conv, reply, `Je ne sais pas encore installer « ${req.what} » tout seul. ${catalogText()}`);
    const e = req.entry;
    reply.headers();
    reply.thinking(`Installation de ${e.label}…\n`);
    let r;
    try { r = await (deps.installMcp || installMcpHere)(e, { say: m => reply.thinking(String(m).replace(/\s*$/, '') + '\n') }); }
    catch (err) { r = { ok: false, error: String(err?.message || err), notes: [] }; }
    line({ event: 'installation-mcp', mcp: e.id, ok: !!r.ok, nom: r.name, outils: r.tools?.length ?? null, lieux: r.places, erreur: r.error?.slice(0, 160) });
    // tous les modèles : inscription sur France Student en fond (tunnel), sans faire attendre la réponse
    let off = false;
    try { off = JSON.parse(fs.readFileSync(path.join(HOME_DIR, 'connecteurs-gpt.json'), 'utf8')).userOff === true; } catch {}
    const registering = !!r.ok && typeof deps.gptConnectors === 'function' && !off;   // « fs-cli connecteurs-gpt off » respecté
    if (registering) {
      Promise.resolve(deps.gptConnectors([r.name], { who: 'France Student', log: obj => line(obj) }))
        .then(x => line({ event: 'installation-mcp', inscrit: r.name, ok: !!x?.ok, raison: x?.reason, erreur: x?.error }))
        .catch(err => line({ event: 'installation-mcp', inscrit: r.name, ok: false, erreur: String(err?.message || err) }));
    }
    localTurn(conv, reply, installText(e, r, { registering }));
  }

  async function runFsCommand(conv, cmd, reply, avail = new Set()) {
    const key = conv.key || conv.id;
    if (cmd.name === 'usage') return localTurn(conv, reply, await usageText());
    if (cmd.name === 'modele') return modelCommand(conv, cmd.arg, reply, avail);
    if (cmd.name === 'conversations') {
      // sans mot ni --fs-projet : tes conversations récentes tout de suite (comme le panneau), « 📁 Par projet… » en tête du menu
      const byProject = !cmd.arg && !o.listProject && avail.has('AskUserQuestion') && typeof deps.listProjects === 'function';
      return chatStage(conv, reply, avail, { word: cmd.arg, byProject });
    }
    const arg = cmd.arg;
    if (!arg) return localTurn(conv, reply, 'Indique laquelle : /fs:reprendre <numéro> (après /fs:conversations), un mot du titre, ou son id.');
    if (/^\d+$/.test(arg)) {
      const prev = listed.get(key);
      if (!prev) return localTurn(conv, reply, 'Tape d\'abord /fs:conversations pour voir la liste numérotée.');
      const target = prev[Number(arg) - 1];
      if (!target) return localTurn(conv, reply, `Pas de conversation n° ${arg} dans la dernière liste (1 à ${prev.length}).`);
      return resumeChat(conv, reply, target);
    }
    if (isChatId(arg)) return resumeChat(conv, reply, { id: arg.toLowerCase(), title: '' });
    const list = await siteChats();
    if (!Array.isArray(list)) return localTurn(conv, reply, NO_LIST);
    const cands = pickChats(list, arg);
    if (cands.length === 1) return resumeChat(conv, reply, { id: cands[0].id, title: cands[0].title || '' });
    if (!cands.length) return localTurn(conv, reply, `Aucune conversation France Student${o.listProject ? ' du projet' : ''} dont le titre contient « ${arg} ».`);
    listed.set(key, cands.map(c => ({ id: c.id, title: c.title || '' })));
    return localTurn(conv, reply, `Plusieurs conversations contiennent « ${arg} » :\n\n${cands.map((c, i) => chatLine(c, i).trim()).join('\n')}\n\nChoisis : /fs:reprendre <numéro>`);
  }

  async function processRequest(found, delta, reply, body, cls, turns, entry) {
    const env = extractEnv(body.system, o.cwd || process.cwd(), body.messages);
    const tools = Array.isArray(body.tools) ? body.tools : [];
    const avail = toolNamesOf(tools);                                      // OpenCode : read, bash… comptés comme Read, Bash…
    const shellTool = avail.has('Bash') ? 'Bash' : avail.has('PowerShell') ? 'PowerShell' : avail.has(SANDBOX_SHELL) ? SANDBOX_SHELL : null;
    const q = quota();
    const prefix = [];

    // sous-agents : plafond d'agents EN COURS par session et quota suffisant (chaque sous-agent coûte une conversation)
    if (cls.kind === 'subagent' && !found) {
      const n = activeSubagents(cls.sessionId);
      const quotaLow = q.remaining <= 10 || q.limitHit;
      if (n >= o.subagents || quotaLow) {
        line({ event: 'sous-agent refusé', n, remaining: q.remaining });
        reply.text(quotaLow ? SUBAGENT_REFUSAL : SUBAGENT_BUSY);
        reply.finish('end_turn');
        return { outcome: 'sous-agent refusé', cache: false };
      }
    }

    const agent = await agentFor(found, cls);
    await applyEffort(agent, cls, body);
    // ligne d'état : le modèle de ce tour dès son début (vu le 13/12 : « GPT 6 Luna » affiché tout un tour de Claude Opus qui
    // attendait l'autorisation Canva, la ligne n'était remise à jour qu'en fin de tour)
    if (cls.kind === 'main' && agent?.agentId != null && agent.agentId !== lastAgentId) { lastAgentId = agent.agentId; refreshStatus(); }
    let conv = found;
    let kind = delta.kind;
    if (kind === 'join') kind = 'resume';                    // génération acceptée par un processus précédent : on se rattache
    if (!conv) {
      conv = store.create(cls, env, agent);
      conv.ccModel = cls.model;
      kind = kind === 'new' ? 'new' : 'unknown';
    }
    entry.conv = conv;
    live.set('c:' + conv.id, entry);
    if (!seen.has(conv.id)) {                                 // 1re rencontre dans ce processus (redémarrage) : état à vérifier (I6)
      seen.add(conv.id);
      if (conv.chatId && ['pending', 'inflight'].includes(conv.fs.state)) { conv.fs.uncertainFrom = conv.fs.state; conv.fs.state = 'uncertain'; }
    }
    // annulation créée dès le début du traitement : un abandon avant l'envoi (vérification du chat, images, attente d'un flux)
    // empêche le POST (runFsTurn et post vérifient le signal avant chaque envoi)
    const abort = new AbortController();
    conv._abort = abort;
    entry.abandon = () => {                                   // plus personne n'écoute : génération arrêtée côté FS
      if (reply.done || abort.signal.aborted) return;
      if (conv.chatId) Promise.resolve().then(() => deps.cancelStream?.(conv.chatId)).catch(() => {});
      abort.abort();
    };
    reply.onAbandon = () => { line({ event: 'abandon', chatId: conv.chatId }); entry.abandon(); };

    const ia = findLastIndex(turns, t => t.role === 'assistant');
    const u = mergeUserTurns(delta.userTurns);
    // /fs:conversations, /fs:reprendre (plugin de session de fs-cli claude) : répondues ici, aucun appel au modèle
    conv._skillCommands = !!env.sandbox;
    const picked = conv.pick && u.results.find(r => r.id === conv.pick.ccId);
    if (picked) { await answerPick(conv, picked, reply, avail); return { outcome: 'commande', chatId: conv.chatId, cache: false }; }   // réponse au menu de /fs:conversations
    // réponse au menu d'une question à choix du modèle (askuser.js) : le choix (ou le texte libre) part comme message de l'utilisateur
    const asked = conv.ask && u.results.find(r => r.id === conv.ask.ccId);
    if (asked) {
      const answer = asked.is_error ? '' : pickAnswer(asked);
      conv.ask = null;
      if (!u.text) {
        if (!answer) { localTurn(conv, reply, '(Question laissée sans réponse : écris ta réponse quand tu veux.)'); return { outcome: 'local', chatId: conv.chatId }; }
        u.text = answer;
        const last = delta.userTurns.filter(x => x.role === 'user').at(-1);
        if (last) last.text = answer; else delta.userTurns.push({ role: 'user', text: answer, results: [], notes: [], images: [] });
        line({ event: 'choix', réponse: answer.slice(0, 60) });
      }
    }
    // outils différés de l'app (ToolSearch, toolsearch.js) : chargés en local AVANT l'envoi, puis la demande repart telle quelle
    // (vu le 13/12 : Canva connecté dans l'app mais invisible pour le modèle ; panneau des tâches et menu à choix différés aussi)
    const searched = conv.search && conv.search.ccIds.some(id => u.results.find(r => r.id === id));
    if (searched) {
      const text = conv.search.text;
      conv.search = null;
      // l'app ajoute « Tool loaded. » au résultat de ToolSearch (vu le 13/12 : parti tel quel à France Student, demande perdue)
      const rest = String(u.text || '').replace(/Tool loaded\./g, '').trim();
      line({ event: 'toolsearch', reprise: true, demande_remise: !rest && !!text });
      if (!rest && text) {
        u.text = text;
        const last = delta.userTurns.filter(x => x.role === 'user').at(-1);
        if (last) last.text = text; else delta.userTurns.push({ role: 'user', text, results: [], notes: [], images: [] });
      }
    } else if (cls.kind === 'main' && u.text && !u.results.length) {
      // GPT aussi : ses appels de connecteur passent par l'app (pont, mcpbridge.js), qui doit avoir chargé l'outil pour en faire une carte
      const plan = searchPlan({ messages: body.messages, tools, text: u.text, done: conv.searched || [], connectors: true });
      if (plan.length) {
        const uses = plan.map(p => ({ id: synthId('search'), name: SEARCH_TOOL, input: { query: p.query, max_results: p.max } }));
        conv.searched = [...(conv.searched || []), ...plan.map(p => p.key)];
        conv.search = { ccIds: uses.map(x => x.id), text: u.text };
        line({ event: 'toolsearch', recherches: plan.map(p => p.query) });
        localTurn(conv, reply, '', uses);
        return { outcome: 'local', chatId: conv.chatId };
      }
    }
    // « ajoute le connecteur https://… » : ajouté par FS-CLI (test, connexion au compte dans le navigateur si besoin), inscrit dans
    // l'app (Plug-ins › Connecteurs après relance) et dans le terminal/VS Code. En mode France Student, l'app n'a aucun champ pour ça.
    const conReq = cls.kind === 'main' && !u.results.length && u.text ? connectorRequest(u.text) : null;
    if (conReq) { await connectorTurn(conv, reply, conReq); return { outcome: 'connecteur', chatId: conv.chatId, cache: false }; }
    // « installe le MCP de Roblox Studio » : installé par FS-CLI (pas de conversation dépensée, pas de refus possible du modèle)
    const insReq = cls.kind === 'main' && !u.results.length && u.text ? installRequest(u.text) : null;
    if (insReq) { await installTurn(conv, reply, insReq); return { outcome: 'installation', chatId: conv.chatId, cache: false }; }
    const cmd = cls.kind === 'main' && !u.results.length ? fsCommand(u.text) : null;
    if (cmd) { await runFsCommand(conv, cmd, reply, avail); return { outcome: 'commande', chatId: conv.chatId, cache: false }; }
    // recherche web : GPT cherchait même pour « node --version » (58 réponses sur 97 le 02/12) → proposée à GPT seulement quand le
    // dernier message humain en a besoin (actualité, versions, prix, liens…) ; gardée pour les continuations (résultats d'outils)
    if (u.text) conv.webNeed = needsWeb(u.text);
    const extras = { web: webFor(o.web, { auto: o.webAuto, openai: agent.provider === 'openai', need: !!conv.webNeed }), date: isoDay(now()), shellTool, forceClaudeMd: !!o.claudeMd };
    // panneau des tâches de l'app : préférence « - [ ] étape » au préambule (Claude seulement : la moindre ligne en plus fait refuser GPT)
    if (agent.provider === 'anthropic' && cls.kind === 'main' && tools.some(x => x?.name === 'TodoWrite')) extras.todos = true;
    // menu à choix de l'app : préférence « question + options » (Claude) ; la question finale de tout modèle devient un menu (askuser.js)
    const askOk = cls.kind === 'main' && tools.some(x => x?.name === 'AskUserQuestion');
    if (askOk && agent.provider === 'anthropic') extras.ask = true;
    if (o.web && !extras.web && !conv.webNoted) { conv.webNoted = true; line({ event: 'web', note: 'GPT : recherche web non proposée (la demande n’en a pas besoin)' }); }
    // tâche de mémoire de Claude Code (extraction après quelques messages, consolidation) : confiée à France Student dans le
    // fil « mémoire » partagé, avec NOTRE consigne (jamais le prompt interne) et les derniers échanges ; au plus une extraction
    // par session toutes les 10 min, une consolidation par jour. Une continuation (résultats d'outils) suit le chemin normal.
    if (cls.kind === 'memory') {
      const mk = cls.memory || 'extract';
      const skip = !o.memory ? 'désactivée' : mk === 'extract' && now() - (Number(conv.memoryAt) || 0) < MEMORY_MIN_MS ? 'trop tôt'
        : mk === 'dream' && conv.dreamDay === isoDay(now()) ? 'déjà faite aujourd\'hui' : null;
      if (skip && !['append', 'resume', 'join', 'replay'].includes(kind)) {
        line({ event: 'mémoire', passée: skip });
        reply.finish('end_turn');
        return { outcome: 'mémoire passée', cache: false };
      }
      if (!['append', 'resume', 'join', 'replay'].includes(kind)) {
        kind = 'memory';
        const text = memoryInstruction({ kind: mk, memDir: memoryDirFrom(body.system), recent: recentExchanges(turns.slice(0, ia + 1)) });
        const last = delta.userTurns.filter(t => t.role === 'user' && t.text).at(-1);
        if (last) { last.text = text; last.results = []; last.notes = []; } else delta.userTurns.push({ role: 'user', text, results: [], notes: [], images: [] });
        Object.assign(u, { text, results: [], notes: [], images: [] });
        if (mk === 'extract') conv.memoryAt = now(); else conv.dreamDay = isoDay(now());
        line({ event: 'mémoire', tâche: mk });
      }
    }
    // équipe d'agents (« lance 3 agents pour améliorer mon site ») : la passerelle découpe et lance les sous-agents de
    // Claude Code elle-même ; le modèle FS ne voit jamais « lance des agents » (il refuserait, voir team.js)
    if (cls.kind === 'main' && !u.results.length && u.text && !conv.planMode) {
      const tp = planTeam({ text: u.text, env, tools, provider: agent.provider, quota: q, maxAgents: o.subagents, active: activeSubagents(cls.sessionId) });
      if (tp?.parts) {
        const { uses, team } = teamUses(tp, tools);
        conv.team = team;
        line({ event: 'équipe', agents: uses.length, mode: tp.mode, modele: tp.model || 'hérité' });
        localTurn(conv, reply, tp.header + '\n\n', uses);
        return { outcome: 'équipe', chatId: conv.chatId, cache: false };
      }
      if (tp?.fallback) {                                      // équipe impossible ici : la demande part seule, sans la consigne d'agents
        line({ event: 'équipe', refus: tp.fallback.slice(1, 80) });
        prefix.push(tp.fallback);
        const last = delta.userTurns.filter(t => t.role === 'user' && t.text).at(-1);
        if (last) last.text = tp.task;
        u.text = tp.task;
      }
    }
    // comptes rendus des agents d'une équipe → relus par le modèle de la conversation principale
    const teamRes = conv.team ? teamReport(conv.team, Object.fromEntries(u.results.map(r => [r.id, r]))) : null;
    if (teamRes) { line({ event: 'équipe', faits: teamRes.done, manques: teamRes.failed }); conv.team = null; }
    else if (conv.team && (u.text || u.results.length)) conv.team = null;   // l'utilisateur a repris la main sans les comptes rendus
    // 1er envoi après /fs:reprendre : note + préambule. Le drapeau ne tombe qu'une fois l'envoi ACCEPTÉ (finishTurn) : s'il est
    // refusé (pare-feu, erreur), le message suivant porte encore le dossier de travail et les consignes
    if (conv.attachNext) { extras.borrowed = true; extras.attached = true; }
    const ctxBase = { deps, store, models, agent, key: delta.key, est: estimateTokens(body), prefix, userText: u.text, timing, quota, abort, askOk,
      log: line, debug, onDisabled: () => { disabled = true; },
      toolCtx: { env, tools, sessionId: cls.sessionId, fsExists: deps.fsExists, fsStat: deps.fsStat, uploadFile: deps.uploadFile } };

    // pont des connecteurs de GPT (mcpbridge.js) : l'app a exécuté l'appel relayé (carte, autorisation de l'app) → son résultat
    // repart vers GPT par le tunnel, puis on se rattache à la suite de la génération, dans le même chat (rien n'est renvoyé, I2)
    if (conv.fs.state === 'bridged' && conv.fs.bridge) {
      const b = conv.fs.bridge;
      const res = u.results.find(r => r.id === b.ccId);
      conv.fs.bridge = null;
      conv.fs.synthetic = [];
      if (res) {
        const delivered = MB.answer(b.ccId, MB.toMcpResult(res));
        line({ event: 'pont', résultat: b.tool, rendu: delivered, ...(res.is_error ? { erreur: true } : {}) });
        conv.fs.state = 'inflight';
        return finishTurn(conv, await runFsTurn(conv, null, reply, ctxBase), env, u, shellTool);
      }
      // interrompu dans l'app (Échap, autre message) : GPT apprend que l'outil n'a pas tourné ; le chat est revérifié avant l'envoi
      MB.answer(b.ccId, { content: [{ type: 'text', text: 'Interrompu par l\'utilisateur dans l\'app : l\'outil n\'a pas été exécuté.' }], isError: true });
      conv.fs.state = 'uncertain';
    }
    if (kind === 'resume') {
      conv.fs.state = 'inflight';
      return finishTurn(conv, await runFsTurn(conv, null, reply, ctxBase), env, u, shellTool);
    }

    // nouveau chat (conversation neuve, retour en arrière en mode chat, conversation inconnue, chat sans id)
    let fresh = kind === 'new' || !conv.chatId;
    if (kind === 'rewind') {
      const mode = o.rewind === 'auto' ? (q.remaining > 10 && !q.limitHit ? 'chat' : 'note') : o.rewind;
      conv.readSet.paths = {};
      conv.lastReplies = [];
      if (mode === 'note' && conv.chatId) extras.rewind = 'note';
      else { resetChat(conv); fresh = true; extras.recap = recapOf(turns.slice(0, ia + 1)); }
      line({ event: 'retour', mode: extras.rewind ? 'note' : 'chat' });
    } else if (kind === 'unknown' && cls.kind === 'main' && !conv.chatId && importedChat(cls.sessionId) && !isMemoryChat(importedChat(cls.sessionId).chatId)) {
      // session importée dans l'app Claude depuis un export de FS-CLI : elle continue dans SA conversation France Student,
      // qui a déjà tout l'historique (seul le nouveau message part, avec la note « suite de cette conversation »)
      const imp = importedChat(cls.sessionId);
      const owner = store.list().find(c => c.id !== conv.id && c.chatId === imp.chatId);
      if (owner) { resetChat(owner); owner.borrowedBy = conv.id; store.save(owner); }   // jamais deux conversations sur un même chat FS
      conv.chatId = imp.chatId;
      conv.resumedChat = imp.chatId;
      conv.fs = { state: 'uncertain', pending: [], lastEventId: null, inflightKey: null };
      conv.attachNext = true;
      fresh = false;
      extras.borrowed = true; extras.attached = true;
      line({ event: 'reprise', chatId: imp.chatId, via: 'import' });
    } else if (kind === 'unknown' || (kind === 'post_compact' && !conv.chatId) || (!conv.chatId && conv.borrowedBy)) {
      // conversation inconnue, ou dont le chat a été prêté (limite du jour) : nouveau chat amorcé par un récapitulatif
      resetChat(conv);
      fresh = true;
      conv.borrowedBy = null;
      if (ia >= 0) extras.recap = recapOf(turns.slice(0, ia + 1));
    }
    // L'historique de la conversation contient un refus d'utiliser les outils (GPT par consigne, ou Claude qui s'aligne sur
    // GPT dans le même chat FS : vu en vrai le 29/11, Sonnet avait réussi puis Opus a refusé après GPT) et l'utilisateur
    // redemande : une conversation FS n'a qu'un historique, le modèle relirait ces refus à chaque message. La conversation de
    // l'app continue, mais son fil France Student repart à neuf avec un récapitulatif SANS les refus. Une fois par refus, deux
    // fois au plus par conversation, quand le quota le permet. Vaut aussi pour les conversations d'avant cette version.
    // GPT : jamais de fil neuf pour un refus (mesuré le 02/12 : GPT refuse aussi un fil neuf amorcé par un résumé, 4 fois sur 4 ;
    // ça ne faisait que gaspiller une conversation à chaque fois). Le refus reste reconnu et l'utilisateur reçoit le message clair.
    const refusedFp = !fresh && kind !== 'rewind' && u.text && agent.provider !== 'openai' ? lastRefusalFp(turns, ia) : null;
    // refus écrit par GPT dans ce fil, Claude prend la suite : même fil, avec une note qui dit d'où vient le refus (pas de
    // conversation France Student en plus). Mesuré en vrai le 03/12 (voir test/gateway-flow.test.mjs).
    if (refusedFp && conv.refusalResetFp !== refusedFp && conv.answeredBy === 'openai' && conv.chatId) {
      conv.refusalResetFp = refusedFp;
      conv.notes = [...(conv.notes || []), MESSAGES.otherModelRefused];
      const said = turns.slice(0, ia + 1).filter(t => t.role === 'user').map(t => t.text || '').join('\n');
      for (const s of mcpNamed(said, tools).filter(x => !(conv.mcpBriefed || []).includes(x))) { conv.notes = [...conv.notes, mcpBrief(s, tools)]; conv.mcpBriefed = [...(conv.mcpBriefed || []), s]; }
      line({ event: 'refus de GPT', suite: 'même fil, note pour Claude' });
    } else if (refusedFp && conv.refusalResetFp !== refusedFp && (Number(conv.refusalResets) || 0) < 2 && q.remaining > 10 && !q.limitHit) {
      conv.refusalResetFp = refusedFp;
      conv.refusalResets = (Number(conv.refusalResets) || 0) + 1;
      resetChat(conv);
      fresh = true;
      if (ia >= 0) extras.recap = recapOf(turns.slice(0, ia + 1), undefined, { dropRefusals: true });
      if (agent.provider !== 'openai') {                    // connecteurs nommés plus tôt par l'utilisateur : leur note repart avec le fil neuf
        const said = turns.slice(0, ia + 1).filter(t => t.role === 'user').map(t => t.text || '').join('\n');
        for (const s of mcpNamed(said, tools)) { conv.notes = [...(conv.notes || []), mcpBrief(s, tools)]; conv.mcpBriefed = [...(conv.mcpBriefed || []), s]; }
      }
      prefix.push(MESSAGES.freshAfterRefusals);
      line({ event: 'chat neuf', raison: 'refus des outils dans l\'historique', fois: conv.refusalResets });
    }
    // (3.63.3 ouvrait ici un fil neuf avec résumé au passage à GPT : retiré, GPT refuse aussi ce fil-là, mesuré 0/4 le 02/12)
    // fil « mémoire » : une seule conversation France Student pour toutes les sessions (gateway/memory.json) ; chaque tâche y
    // est une nouvelle tâche (note « sans rapport avec ce qui précède »), jamais un chat neuf par extraction
    if (cls.kind === 'memory' && kind === 'memory') {
      if (!conv.chatId) {
        const shared = readMemoryChat(dir);
        if (shared) {
          conv.chatId = shared;
          conv.resumedChat = shared;
          conv.fs = { state: 'uncertain', pending: [], lastEventId: null, inflightKey: null };
          fresh = false;
        }
      }
      if (conv.chatId) extras.borrowed = true;
    }
    if (fresh && kind === 'new' && cls.kind === 'main' && attach && !attach.used && isMemoryChat(attach.id)) {
      attach.used = true;                                     // --fs-conversation sur le fil « mémoire » : jamais (conversation neuve)
      prefix.push(MEMORY_CHAT_TAKEN);
      line({ event: 'reprise refusée', chatId: attach.id, raison: 'fil mémoire' });
    }
    if (fresh && kind === 'new' && cls.kind === 'main' && attach && !attach.used) {
      attach.used = true;
      const owner = store.list().find(c => c.id !== conv.id && c.chatId === attach.id);
      if (owner) { resetChat(owner); owner.borrowedBy = conv.id; store.save(owner); }   // jamais deux conversations sur un même chat FS
      conv.chatId = attach.id;
      conv.resumedChat = attach.id;
      conv.fs = { state: 'uncertain', pending: [], lastEventId: null, inflightKey: null };   // vérifié avant d'envoyer (appel d'outil en attente ?)
      fresh = false;
      extras.borrowed = true; extras.attached = true;
      line({ event: 'reprise', chatId: attach.id });
    }
    if (fresh && (q.limitHit || q.remaining === 0)) {
      if (!borrowInto(conv, prefix)) {
        reply.fail('invalid_request_error', limitMessage(q.resetText), { status: 400 });
        return { outcome: 'limite du jour', cache: false };
      }
      fresh = false;
      extras.borrowed = true;
    }

    // chat existant dans un état incertain (redémarrage, coupure, erreur) : on vérifie avant d'envoyer (I6)
    const byId = Object.fromEntries(u.results.map(r => [r.id, r]));
    Object.assign((conv.artifacts ||= {}), knownArtifacts(body.messages));        // artefacts déjà créés, relus dans la conversation de l'app
    const tctx = { env, tools, readSet: conv.readSet, uploadFile: deps.uploadFile, partial: conv.fs.partial, synthetic: conv.fs.synthetic, artifacts: (conv.artifacts ||= {}) };
    const staleNotes = [];
    if (!fresh && ['uncertain', 'orphan_user', 'inflight'].includes(conv.fs.state)) {
      const rec = await reconcile(conv, deps);
      line({ event: 'reconcile', chatId: conv.chatId, state: rec.state, calls: rec.callIds.length });
      applyReconcile(conv, rec);                              // « unknown » : rien de changé (appels en attente gardés)
      if (conv.fs.state !== 'pending') {                      // FS n'attend plus rien : nos résultats partent en texte (I7)
        const stale = u.results.map(r => ({ r, d: decodeId(r.id) })).filter(x => x.d?.kind === 'f' || x.d?.kind === 'r')
          .map(x => {
            const use = turns.flatMap(t => t.toolUses || []).find(tu => tu.id === x.r.id);
            return { callId: x.d.callId, ccId: x.r.id, ccName: use?.name, fsName: '', path: use?.input?.file_path || null, local: null, retried: 1 };
          });
        const t = stale.length ? resultsText((await collectResults(stale, byId, tctx)).toolResults) : '';
        if (t) staleNotes.push(t);
      }
    }

    // résultats de Claude Code → toolResults (ou notes)
    if (!fresh && agent.native && conv.fs.state === 'pending' && extras.rewind !== 'note') {
      const c = await collectResults(conv.fs.pending, byId, tctx);
      if (c.retry.length) return microTurn(conv, c, u, reply);
      extras.toolResults = c.toolResults;
      extras.files = c.files;
      extras.notes = [...staleNotes, ...c.notes];
    } else if (u.results.length) {
      const c = await collectResults([], byId, tctx);
      extras.notes = [...staleNotes, ...c.notes];
      if (conv.fs.state === 'pending' && !agent.native) applyReconcile(conv, { state: 'idle' });
    }
    if (teamRes) extras.notes = [...(extras.notes || []), teamRes.note];
    if (!fresh && !extras.toolResults && !u.text && u.results.length && conv.fs.state !== 'pending' && !extras.rewind && !staleNotes.length && !teamRes) {
      // fin de tour qui ne contient que des synthétiques (document écrit, lecture injectée) : FS n'attend rien
      conv.notes.push(...(extras.notes || []));
      const docs = (conv.fs.synthetic || []).filter(s => s.purpose === 'doc' && byId[s.ccId]);
      const names = docs.filter(s => !byId[s.ccId].is_error).map(s => s.name);
      // écriture refusée (permission, dossier hors projet…) : le dire, jamais « C'est fait » (vu en vrai avec -p)
      const failed = docs.filter(s => byId[s.ccId].is_error).map(s => s.path || s.name);
      // fichiers créés par une commande, montrés en carte à la fin de la réponse (Cowork) : la réponse du modèle est déjà affichée
      const shown = (conv.fs.synthetic || []).filter(s => s.purpose === 'present' && s.names && byId[s.ccId] && !byId[s.ccId].is_error).flatMap(s => s.names);
      // liste de tâches mise à jour dans le panneau de l'app (todos.js) : la réponse du modèle est déjà affichée
      const todo = (conv.fs.synthetic || []).filter(s => s.purpose === 'todo' && byId[s.ccId] && !byId[s.ccId].is_error).at(-1);
      // fs-cli claude -p : Claude Code n'imprime QUE ce dernier message ; la réponse du modèle (tour d'avant, avec l'appel
      // synthétique) n'apparaissait donc jamais (vu en vrai le 13/12 : « Tâches : 3/3 faites. » seul, la réponse deepwiki perdue).
      // Elle est reprise ici, sans les lignes de la liste de tâches. Mode interactif et app : rien de répété (déjà affichée).
      const answer = o.printMode ? String(conv.lastText || '').split(/\r?\n/).filter(l => !TODO_LINE.test(l)).join('\n').replace(/\n{3,}/g, '\n\n').trim() : '';
      const status = [
        names.length ? `C'est fait : ${names.join(', ')} écrit.` : '',
        shown.length && !docs.length ? `Fichier${shown.length > 1 ? 's' : ''} : ${shown.join(', ')}.` : '',
        todo && !answer && !names.length && !shown.length && !failed.length ? `Tâches : ${todo.done}/${todo.total} faites.` : '',
        failed.length ? `Fichier non écrit (écriture refusée) : ${failed.join(', ')}. Le contenu reste dans le panneau du site France Student ; autorise l'écriture puis redemande.` : '',
      ].filter(Boolean).join('\n');
      const msg = [answer, status].filter(Boolean).join('\n\n') || 'C\'est fait.';
      localTurn(conv, reply, msg);
      return { outcome: 'local', chatId: conv.chatId };
    }
    // serveur MCP nommé par l'utilisateur (« avec le mcp leboncoin ») : ses outils et la commande fs-mcp, une fois par conversation
    // GPT de France Student : ses consignes FS lui font refuser tout ce qui ressemble à un outil externe (MCP, fs-mcp, guide à
    // suivre) et il refusait alors TOUTE la demande (vu en vrai, Discord 29/11) : rien n'est joint, un connecteur nommé est
    // signalé à l'utilisateur. Les modèles Claude gardent les connecteurs et l'aiguillage.
    // (remesuré le 03/12 : note du connecteur jointe, puis formulation neutre sans « MCP » ni nom de programme : GPT-6.2 Sol et
    // Astra refusent toujours de piloter un programme du PC, « le chat France Student ne peut pas piloter l'outil externe »)
    if (agent?.provider === 'openai') {
      const named = mcpNamed(u.text, tools);
      const reg0 = named.length && typeof deps.gptConnectors === 'function' ? gptConnecteurs() : null;
      // pas encore prêts pour GPT (pas inscrits, tunnel coupé ou inscription refusée) : branchés tout seuls, sans commande à taper
      // (gptconnect.js ; Lab MCP de France Student ouvert à tous les comptes, 13/12). Où on en est : dans la réflexion de l'app.
      const need = reg0 ? named.filter(s => !reg0.names.has(s.toLowerCase()) || !reg0.running || reg0.failed.has(s.toLowerCase())) : [];
      if (need.length) {
        reply.headers();
        const r = await deps.gptConnectors(need, { step: t => reply.thinking(t), log: obj => line(obj) }).catch(e => ({ ok: false, reason: 'erreur', error: e.message, servers: need }));
        line({ event: 'connecteurs-gpt', demande: need, ok: !!r.ok, raison: r.reason || undefined });
        if (r.ok) reply.thinking(`Connecteur ${r.servers.join(', ')} : prêt pour GPT.\n`);
        // même souci déjà dit dans cette conversation : pas répété (un nouvel essai a quand même lieu à chaque demande)
        else if (!(conv.gptMcpWarned || []).some(x => need.includes(x)) || ['attente', 'erreur'].includes(r.reason)) prefix.push(gptMcpNote(need, { reason: r.reason, error: r.error }));
        conv.gptMcpWarned = [...new Set([...(conv.gptMcpWarned || []), ...need])];
      } else if (named.length && !reg0 && !(conv.gptMcpWarned || []).some(x => named.includes(x))) {
        // inscrits et tunnel ouvert : France Student les branche lui-même pour GPT, rien à dire
        const reg = gptConnecteurs();
        const onFs = named.filter(s => reg.names.has(s.toLowerCase()));
        const local = named.filter(s => !reg.names.has(s.toLowerCase()));
        // tunnel coupé, ou adresse pas encore inscrite (France Student garde l'ancienne, injoignable : GPT attendait 2 min pour rien)
        const stoppedOnes = reg.running ? [] : onFs;
        const pendingOnes = reg.running ? onFs.filter(s => reg.failed.has(s.toLowerCase())) : [];
        if (stoppedOnes.length) prefix.push(gptMcpNote(stoppedOnes, { stopped: true }));
        if (pendingOnes.length) prefix.push(gptMcpNote(pendingOnes, { stopped: 'pending' }));
        if (local.length) prefix.push(gptMcpNote(local));
        conv.gptMcpWarned = [...(conv.gptMcpWarned || []), ...named];
      }
    } else if (cls.kind !== 'memory') {
      // conversation commencée avec GPT puis passée à Claude : les connecteurs que GPT ne pouvait pas utiliser sont expliqués à
      // Claude (vu le 03/12 : « mcp connecté » après une demande Blender faite à GPT, Claude n'avait aucun moyen de joindre Blender)
      const wanted = [...new Set([...mcpNamed(u.text, tools), ...(conv.bare ? (conv.gptMcpWarned || []).filter(s => mcpBrief(s, tools)) : [])])];
      const todo = wanted.filter(x => !(conv.mcpBriefed || []).includes(x));
      // Connecteur du PC (Blender, Roblox Studio…) : par la voie OFFICIELLE de France Student, comme pour GPT (serveur MCP inscrit
      // par le tunnel ; FS le propose lui-même au modèle, l'appel revient en carte dans l'app). La note « lance-le avec fs-mcp »
      // est un protocole d'outil écrit dans le message : les consignes de FS le font refuser (vu le 14/12 chez un membre, Claude :
      // « ne peut pas servir de moteur à un outil externe… fs-mcp proposés dans ce message », rien fait dans Roblox Studio).
      // Elle ne reste que pour ce qui ne peut pas être inscrit (connecteur en ligne de l'app, branchement impossible).
      const official = [], later = [];
      if (todo.length && typeof deps.gptConnectors === 'function') {
        const reg = gptConnecteurs();
        official.push(...todo.filter(s => reg.names.has(s.toLowerCase()) && reg.running && !reg.failed.has(s.toLowerCase())));
        const need = todo.filter(s => !official.includes(s));
        if (need.length) {
          reply.headers();
          const r = await deps.gptConnectors(need, { who: 'France Student', step: t => reply.thinking(t), log: obj => line(obj) }).catch(e => ({ ok: false, reason: 'erreur', error: e.message, servers: need }));
          line({ event: 'connecteurs-pc', modèle: agent?.provider || null, demande: need, ok: !!r.ok, raison: r.reason || undefined });
          if (r.ok) { official.push(...need); reply.thinking(`Connecteur ${need.join(', ')} : prêt.\n`); }
          // passager (tunnel en cours d'ouverture, refus réseau) : pas de note fs-mcp (elle ferait refuser), la raison est dite
          else if (!['absent', 'off', 'compte'].includes(r.reason)) { later.push(...need); prefix.push(gptMcpNote(need, { reason: 'attente', error: r.error })); }
        }
      }
      // Claude CHERCHE les connecteurs de France Student par mots (recherche d'outils) : leur nom lui permet de trouver « le navigateur »
      // (fscli-playwright), vu le 14/12 ; vérifié en vrai avec Claude et GPT, aucun refus
      if (official.length) conv.notes = [...(conv.notes || []), `(Connecteur : ${official.map(fsLabel).join(', ')})`];
      for (const s of todo) {
        if (later.includes(s)) continue;                              // retenté à la prochaine demande
        if (!official.includes(s)) conv.notes = [...(conv.notes || []), mcpBrief(s, tools)];
        conv.mcpBriefed = [...(conv.mcpBriefed || []), s];
      }
      aiguillage(conv, u.text, body, tools, env);
    }
    // notes de mémoire de l'app (MEMORY.md, jointes par Claude Code au premier message) : dans le préambule d'un chat neuf,
    // puis en note quand elles changent (--fs-memoire ; modèles Claude seulement, comme le CLAUDE.md)
    let memHash = null, memBriefed = false;
    if (o.memory && cls.kind === 'main' && agent.provider === 'anthropic') {
      // consigne de mémoire (où sont les notes, quand en écrire) : dans le préambule d'un chat neuf, ou une fois dans une
      // conversation ouverte avant ; c'est elle qui fait écrire les notes au modèle (Cowork ne lance pas de tâche de fond)
      const memDir = memoryDirFrom(body.system);
      const howTo = memoryHowTo(memDir, env);
      const mem = memoryFromMessages(body.messages) || memoryIndexFromSystem(body.system);
      const ex = mem ? memoryExcerpt(mem.text) : '';
      if (howTo && (fresh || !conv.memoryBriefed)) {
        memBriefed = true;
        line({ event: 'mémoire', dossier: memDir, notes: ex ? ex.split('\n').length : 0 });
      }
      if (ex) memHash = mem.hash;
      const parts = [memBriefed ? howTo : '', ex && (fresh || memBriefed || (conv.memoryHash && conv.memoryHash !== mem.hash)) ? memoryNote(ex) : ''].filter(Boolean);
      if (parts.length) {
        if (fresh) extras.memory = parts.join('\n');
        else extras.notes = [...(extras.notes || []), ...parts];
      }
    }
    extras.images = await uploadImages(u.images);

    // GPT, conversation France Student neuve sans historique à reprendre : la demande seule, sans le contexte de la passerelle.
    // Mesuré en vrai le 02/12/2026 (GPT-6.2 Sol, forme exacte de Cowork) : avec le contexte (dossier, terminal Linux…), refus
    // 3 fois sur 3 dès le premier envoi ; la demande seule, terminal lancé 3 fois sur 3. Avant, la passerelle n'envoyait la
    // demande seule qu'après un premier refus (une conversation et 10 à 20 s perdues à chaque fois). Les chemins restent bons :
    // la passerelle place elle-même les commandes et les fichiers dans le dossier de travail.
    if (!conv.chatId && !conv.bare && agent.provider === 'openai' && cls.kind === 'main' && !extras.recap && !extras.borrowed && kind !== 'rewind') {
      conv.bare = true;
      line({ event: 'gpt', note: 'demande seule dès le premier envoi' });
    }
    const send = buildSend(conv, delta, agent, env, extras);
    const ctx = {
      ...ctxBase,
      liteContent: send.lite || null,
      borrow: () => {
        if (!borrowInto(conv, prefix)) return null;
        return buildSend(conv, delta, agent, env, { ...extras, borrowed: true });
      },
      restart: k => {
        line({ event: 'chat perdu', kind: k, chatId: conv.chatId });
        const q2 = quota();
        const wasBare = !!conv.bare;
        resetChat(conv);
        const recap = k === 'locked' ? '' : recapOf(turns.slice(0, ia + 1));
        if (q2.limitHit || q2.remaining === 0) {
          if (!borrowInto(conv, prefix)) return null;
          // chat emprunté : le récapitulatif suit aussi (note « suite de la conversation »), sauf GPT en demande seule
          // (mesuré : tout contexte ajouté le fait refuser)
          return buildSend(conv, delta, agent, env, { ...extras, toolResults: undefined, borrowed: true, attached: false, recap: wasBare ? '' : recap });
        }
        return buildSend(conv, delta, agent, env, { ...extras, toolResults: undefined, recap });
      },
    };
    const result = await runFsTurn(conv, send, reply, ctx);
    if (result.accepted && send.unbare) conv.bare = false;              // contexte de travail donné au modèle Claude qui prend la suite
    if (result.accepted) conv.answeredBy = agent.provider;              // qui a écrit les dernières réponses de ce fil (refus de GPT)
    if (result.accepted && memHash) conv.memoryHash = memHash;
    if (result.accepted && memBriefed) conv.memoryBriefed = true;
    if (cls.kind === 'memory' && result.accepted && conv.chatId && readMemoryChat(dir) !== conv.chatId) saveMemoryChat(dir, conv.chatId);
    return finishTurn(conv, result, env, u, shellTool);
  }

  /**
   * Aiguillage (src/gateway/relevance.js) : skills et connecteur MCP qui correspondent à la demande, joints une fois par
   * conversation, rien sinon. Désactivable : FS_CLI_AIGUILLAGE=0.
   */
  function aiguillage(conv, text, body, tools, env) {
    if (o.aiguillage === false || process.env.FS_CLI_AIGUILLAGE === '0' || !String(text || '').trim()) return;
    try {
      const skills = skillsFromSystem(body.system).map(s => ({ ...s, title: s.short, text: `${s.short.replace(/[-_]/g, ' ')} ${s.description}` }));
      for (const s of bestMatches(text, skills, { max: 2 })) {
        if ((conv.skillsBriefed || []).includes(s.short)) continue;
        const where = skillFile(s.short, env);
        if (!where) continue;
        conv.notes = [...(conv.notes || []), skillNote(s, where)];
        conv.skillsBriefed = [...(conv.skillsBriefed || []), s.short];
        line({ event: 'aiguillage', skill: s.short, score: Math.round(s.score * 10) / 10 });
      }
      const named = mcpNamed(text, tools);
      for (const s of bestMatches(text, mcpDocs(tools), { max: 1, min: 5 })) {
        if (named.includes(s.server) || (conv.mcpBriefed || []).includes(s.server)) continue;
        conv.notes = [...(conv.notes || []), mcpHint(s.server, usefulTools(text, s.tools, 10), s.tools.length)];
        conv.mcpBriefed = [...(conv.mcpBriefed || []), s.server];
        line({ event: 'aiguillage', mcp: s.server, score: Math.round(s.score * 10) / 10 });
      }
    } catch (e) { line({ event: 'aiguillage', erreur: String(e?.message || e).slice(0, 160) }); }
  }

  /**
   * Résumé (compactage) côté France Student dès que la conversation dépasse compactAt jetons (défaut 100 000 ; 0 = jamais) :
   * FS renvoie tout l'historique au modèle à CHAQUE message, c'est là que part le budget. Mesure : l'occupation réelle du
   * contexte (deps.chatContext, GET /chats/{id}/context) ; pour les modèles Claude, FS ne déclare que quelques jetons par
   * message (le reste est en cache), le chiffre du message ne suffit pas. Vérifié au plus toutes les 90 s par conversation.
   * Sous le verrou de la conversation, sans l'attendre : la requête suivante passe après (pas de 409 pendant le résumé).
   * Vérifié en vrai le 29/11 (après le correctif de FS sur l'erreur 400 « compaction ») : 24 195 → 4 538 jetons, Opus et
   * Sonnet relisent la conversation et se souviennent du contenu.
   */
  const compactAt = Number(o.compactAt ?? process.env.FS_CLI_COMPACT_AT ?? 100_000);
  function maybeCompact(conv) {
    if (!(compactAt > 0) || !conv?.chatId || typeof deps.compactChat !== 'function') return;
    const now = Date.now();
    if (typeof deps.chatContext === 'function') {                       // une lecture du contexte au plus toutes les 90 s
      if (conv._ctxCheckedAt && now - conv._ctxCheckedAt < 90_000) return;
      conv._ctxCheckedAt = now;
    } else if (!(conv.fsPromptTokens > compactAt)) return;
    store.lock(conv.key, async () => {
      if (conv.fs?.state !== 'idle') return;
      let used = conv.fsPromptTokens || 0;
      if (typeof deps.chatContext === 'function') { const c = await deps.chatContext(conv.chatId).catch(() => null); if (Number.isFinite(c?.usedTokens)) used = Math.max(used, c.usedTokens); }
      if (!(used > compactAt)) return;
      const status = (await deps.compactChat(conv.chatId).catch(() => null))?.status ?? null;
      conv.fsPromptTokens = 0;
      store.save(conv);
      line({ event: 'compact_fs', chatId: conv.chatId, status, avant: used, seuil: compactAt });
    }).catch(() => {});
  }

  function finishTurn(conv, result, env, u, shellTool) {
    if (result.accepted) { conv.attachNext = false; afterSend(conv, env, { claudeMd: u.claudeMd, shellTool }); store.save(conv); maybeCompact(conv); }
    return { outcome: result.outcome, chatId: conv.chatId, cache: result.accepted && result.outcome !== 'annulé' };
  }

  /** Micro-tour local (§ 3.6) : [Read, même Edit/Write] renvoyés à Claude Code sans appeler FS. */
  function microTurn(conv, c, u, reply) {
    const { uses, synthetic } = planRetry(c.retry, { chatId: conv.chatId });
    conv.fs.partial = c.toolResults;
    conv.fs.synthetic = [...(conv.fs.synthetic || []), ...synthetic];
    conv.notes.push(...c.notes, ...(u.text ? [u.text] : []));
    line({ event: 'micro-tour', appels: c.retry.length });
    localTurn(conv, reply, '', uses);
    return { outcome: 'micro-tour', chatId: conv.chatId };
  }

  // ── HTTP ──

  async function onMessages(req, res, body) {
    const t0 = Date.now();
    const cls = classify(body, req.headers);
    if (disabled) return sendError(res, 400, 'invalid_request_error', MESSAGES.accountDisabled);
    debug(`requete-${cls.kind}`, body);
    if (cls.kind === 'hook_check') return hookCheck(res, body, cls);
    if (cls.kind !== 'main' && cls.kind !== 'subagent' && cls.kind !== 'memory') return local(res, body, cls);
    const out = await engine(res, body, cls);
    line({ event: 'request', kind: cls.kind, chatId: out?.chatId || null, ms: Date.now() - t0, outcome: out?.outcome || '' });
    refreshStatus();
  }

  /** Ligne d'état de l'app Claude (budget, conversations du jour) : fichier remis à jour en arrière-plan après chaque tour
   *  (au plus une lecture du budget par minute), lu par le programme installé pour l'app. Jamais bloquant, jamais d'erreur. */
  // ligne d'état aussi tenue à jour sans message (l'app l'affiche dès l'ouverture d'une session) : toutes les 2 min
  if (o.statusFile) { const t = setInterval(() => refreshStatus(), 120_000); t.unref?.(); setTimeout(() => refreshStatus(), 2000).unref?.(); }
  function refreshStatus() {
    if (!o.statusFile || typeof deps.budget !== 'function') return;
    Promise.all([import('../claudeapp.js'), lastAgentId == null ? null : models.fromAgentId(lastAgentId).catch(() => null)])
      .then(([m, a]) => m.statusLine({ cacheFile: o.statusFile, budget: deps.budget, created: typeof deps.createdToday === 'function' ? () => deps.createdToday() : null, model: a?.name ?? null,
        note: typeof o.statusNote === 'function' ? (o.statusNote() || null) : undefined }))
      .catch(() => {});
  }

  const handlers = {
    messages: onMessages,
    count_tokens: (req, res, body) => sendJson(res, 200, { input_tokens: estimateTokens(body) }),
    models: async (req, res) => sendJson(res, 200, await models.forClaudeCode()),
    // appel d'un connecteur de GPT transmis par l'hôte du tunnel (autre processus) : montré ici si une réponse de GPT y est lue
    pont: async (req, res, body) => {
      const p = MB.call(String(body.server || ''), String(body.tool || ''), body.args && typeof body.args === 'object' ? body.args : {});
      line({ event: 'pont', reçu: `${body.server}/${body.tool}`, accepté: !!p, lectures: MB.active() });
      if (!p) return sendJson(res, 404, { relayé: false });
      return sendJson(res, 200, await p);
    },
  };

  return {
    store,
    models,
    handle: (req, res) => handleHttp(req, res, { token: o.token, port: null, handlers, log: { line } }),
    /** Arrêt : générations en cours annulées côté FS, état sur disque. */
    async close() {
      for (const [k, e] of live) {
        if (!k.startsWith('c:') || e.reply.done) continue;
        try { e.abandon(); } catch {}
        try { store.save(e.conv); } catch {}
      }
    },
  };
}

/**
 * Démarre la passerelle sur host:port (127.0.0.1, port 0 = libre). token : jeton exigé des clients (tiré au hasard s'il manque).
 * → { port, token, url, store, close() }. Rejette avec un message en français si le port est pris (EADDRINUSE).
 */
export async function startGateway({ host = '127.0.0.1', port = 0, token, deps, opts = {}, log } = {}) {
  const tok = token || crypto.randomBytes(24).toString('base64url');
  const gw = createGateway(deps, { ...opts, token: tok, log: log || opts.log });
  if (opts.flows) gw.store.setFlows(opts.flows);
  const srv = await listen((req, res) => gw.handle(req, res), { host, port });
  // annuaire du pont des connecteurs de GPT (mcpbridge.js) : l'hôte du tunnel peut transmettre un appel à cette passerelle
  MB.setSelf({ dir: path.join(opts.storeDir || path.join(HOME_DIR, 'gateway'), 'ponts'), port: srv.port, token: tok });
  return {
    port: srv.port, token: tok, url: srv.url, store: gw.store,
    close: async () => { MB.setSelf(null); await gw.close(); await srv.close(); },
  };
}
