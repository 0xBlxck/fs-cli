// Passerelle Claude Code : un tour France Student robuste (spécification § 3.9 et § 3.12).
// POST du delta, puis : en-têtes HTTP envoyés à l'acceptation (2xx), texte relayé au fil de l'eau (retenu sur 400 caractères
// tant que GPT n'a jamais appelé d'outil, pour détecter un refus), rattachement après une coupure (I2 : un POST accepté
// n'est jamais renvoyé), vérification de l'état du chat (reconcile), boucle interne pour les appels traités localement,
// documents du site écrits par des Write synthétiques, puis émission des tool_use APRÈS la sauvegarde de l'état (I4).
// Ce module n'écrit rien sur le disque lui-même : tout passe par ctx.store, et le réseau par ctx.deps (injectables).
import { textCleaner, FIREWALL_NOTE } from '../native.js';
import { documentsOf, imagesOf, FIREWALL_NETWORK } from '../api.js';
import { firewallContentMessage, withholdRisky } from '../firewall.js';
import { tag } from '../chats.js';
import { CONTINUE_FR } from './context.js';
import { fpAssistant } from './transcript.js';
import { pushAnchor } from './store.js';
import { planToolUses, planDocuments, planImages, imagesDir, LOCAL, presentNewOutputs } from './toolmap.js';
import { todoUses } from './todos.js';
import { askUses } from './askuser.js';
import { localTitle } from './background.js';
import { synthId } from './ids.js';
import * as MB from './mcpbridge.js';
import { assertClean } from './outbound.js';
import { isRefusal, nextRefusalStep, switchAgentId, switchNote, modelKeptNote, errorKind, httpErrorFor, busyMessage, MESSAGES, CLARIFY } from './recover.js';

/** Texte de secours : jamais de réponse vide (même texte que anthropic.js). */
export const EMPTY_TEXT = '(France Student n\'a renvoyé aucune réponse. Renvoie ton message pour réessayer.)';
const MAX_INNER = 3;                                   // passages de la boucle interne (appels tous traités localement)
const DEFAULT_DELAYS = [1000, 3000, 8000];             // pauses avant chaque essai de rattachement
const RESULTS_TEXT_MAX = 8000;

const sleep = ms => (ms > 0 ? new Promise(r => { const t = setTimeout(r, ms); t.unref?.(); }) : Promise.resolve());
const one = (s, n) => { const t = String(s ?? '').trim(); return t.length > n ? t.slice(0, n) + '…' : t; };

/** Messages du chat (GET /chats/{id}) quelle que soit la forme de la réponse. */
const messagesOf = chat => (Array.isArray(chat?.chatMessages) ? chat.chatMessages : Array.isArray(chat?.messages) ? chat.messages : []);
const callIdOf = c => String(c?.callId ?? c?.call_id ?? c?.id ?? '');

/**
 * État réel du chat France Student (I6), lu avec GET /chats/{id} : le dernier message fait foi (client-tools.md).
 * → { state:'pending', callIds } (assistant avec toolCalls) | { state:'idle' } (assistant sans appel)
 *   | { state:'orphan_user' } (message utilisateur sans réponse) | { state:'unknown' } (lecture impossible).
 */
export async function reconcile(conv, deps) {
  let chat = null;
  if (conv?.chatId) { try { chat = await deps.fetchChat(conv.chatId); } catch { chat = null; } }
  const last = messagesOf(chat).at(-1);
  if (!last) return { state: 'unknown', callIds: [] };
  if (last.role === 'assistant') {
    const callIds = (Array.isArray(last.toolCalls) ? last.toolCalls : []).map(callIdOf).filter(Boolean);
    return { state: callIds.length ? 'pending' : 'idle', callIds, message: last };
  }
  if (last.role === 'user') return { state: 'orphan_user', callIds: [] };
  return { state: 'unknown', callIds: [] };
}

/** Résultats d'outils transformés en texte (quand FS ne les attend plus) : 8 000 caractères au plus, sans identifiant. */
export function resultsText(results) {
  const list = (results || []).filter(r => r && String(r.output ?? '').trim());
  if (!list.length) return '';
  let left = RESULTS_TEXT_MAX;
  const parts = [];
  for (const r of list) {
    if (left <= 0) break;
    const t = one(r.output, Math.min(left, 2000));
    parts.push(`- ${r.isError ? '(échec) ' : ''}${t}`);
    left -= t.length;
  }
  return `(Résultats des actions précédentes :\n${parts.join('\n')})`;
}

/**
 * Applique le résultat de reconcile à la conversation : appels en attente recoupés avec ceux que FS attend vraiment.
 * « unknown » (chat illisible : réseau, FS indisponible) : on ne sait rien, conv.fs n'est pas touché. Des appels en attente
 * marqués « incertains » au redémarrage (conv.fs.uncertainFrom) le redeviennent : leurs résultats partent en toolResults, et
 * si FS les refuse, beforeAccept relit le chat et recale l'envoi. (Avant : état mis à idle, résultats envoyés en texte,
 * l'appel restait en attente chez FS puis repartait « non exécuté ».)
 */
export function applyReconcile(conv, rec) {
  if (rec.state === 'unknown') {
    if (conv.fs.state === 'uncertain' && conv.fs.uncertainFrom === 'pending' && conv.fs.pending?.length) conv.fs.state = 'pending';
    delete conv.fs.uncertainFrom;
    return conv;
  }
  delete conv.fs.uncertainFrom;
  if (rec.state === 'pending') {
    const known = new Map((conv.fs.pending || []).map(p => [p.callId, p]));
    conv.fs.pending = rec.callIds.map(id => known.get(id)
      || { callId: id, ccId: null, fsName: '', path: null, local: { output: LOCAL.notRun, isError: true }, retried: 0 });
    conv.fs.state = 'pending';
  } else {
    conv.fs.pending = [];
    conv.fs.state = 'idle';
  }
  conv.fs.partial = null;
  return conv;
}

/** Envoi corrigé après reconcile : toolResults alignés sur ce que FS attend, le reste en texte (I3, I7). */
function fixSend(conv, send, rec) {
  // FS vient de refuser l'envoi et le chat reste illisible : les résultats partent en texte (repli d'avant)
  applyReconcile(conv, rec.state === 'unknown' ? { state: 'idle' } : rec);
  if (rec.state !== 'pending') return contentOnly(send);
  const byId = new Map((send.toolResults || []).map(r => [r.callId, r]));
  const toolResults = rec.callIds.map(id => byId.get(id) || { callId: id, output: LOCAL.notRun, isError: true });
  const extra = (send.toolResults || []).filter(r => !rec.callIds.includes(r.callId));
  const s = { ...send, toolResults };
  const text = [send.content, resultsText(extra)].filter(Boolean).join('\n\n');
  if (text) s.content = text;
  return s;
}

/** Même envoi sans toolResults : les résultats passent en texte (I7, un content est toujours accepté). */
function contentOnly(send) {
  const s = { ...send };
  delete s.toolResults;
  s.content = [send.content, resultsText(send.toolResults)].filter(Boolean).join('\n\n') || CONTINUE_FR;
  return s;
}

const MAX_FS_RESULTS = 32;                              // « Too many toolResults (at most 32) » (vu en vrai)
const OVERFLOW_MAX = 110000;                            // sous la limite FS de 120 000 caractères par envoi

/** Plus de 32 résultats : même envoi en message normal, résultats en texte (parts équitables, rien d'inventé). */
export function overflowSend(send) {
  const rs = send.toolResults || [];
  const per = Math.max(500, Math.floor((OVERFLOW_MAX - 600) / Math.max(1, rs.length)) - 40);
  const body = rs.map((r, i) => `### ${i + 1}${r.isError ? ' (échec)' : ''}\n${one(typeof r.output === 'string' ? r.output : JSON.stringify(r.output), per)}`).join('\n\n');
  const head = `[Info : ce message n'est pas écrit par l'utilisateur. Les ${rs.length} appels d'outils du tour précédent ont reçu leurs résultats ci-dessous, dans l'ordre. `
    + `France Student n'accepte que ${MAX_FS_RESULTS} résultats d'outils par envoi : ils sont donc transmis en texte, et la plateforme te les signale `
    + `« non exécutés » pour cette seule raison. Utilise-les sans refaire les appels réussis, et fais au plus ${MAX_FS_RESULTS} appels par tour.]`;
  const s = { ...send };
  delete s.toolResults;
  s.content = [send.content, head + '\n\n' + body].filter(Boolean).join('\n\n');
  return s;
}

/** Chat créé dont l'id n'est pas arrivé : on le retrouve par l'étiquette [sid·cc] du titre (GET /chats/search). */
async function findByTag(sid, deps) {
  try {
    const list = await deps.searchChats?.(tag(sid, 'cc').trim(), 5);
    return (Array.isArray(list) ? list : []).map(c => c?.id).find(Boolean) || null;
  } catch { return null; }
}

// ── État d'un flux (un POST ou un rattachement) ──────────────────────────────────────────────────────────────────────

function newStream(conv, ctx) {
  return { accepted: false, received: '', held: '', cleaner: textCleaner(), guard: ctx.agent?.provider === 'openai' && !conv.refusal?.toolsSeen };
}

/** Texte nettoyé → Reply, ou retenu tant que la garde anti-refus est active (400 premiers caractères de GPT). */
function emit(st, reply, t) {
  if (!t) return;
  if (!st.guard) return reply.text(t);
  st.held += t;
  if (st.held.length >= 400 && !isRefusal(st.held)) { st.guard = false; reply.text(st.held); st.held = ''; }
}

/** Fin du flux : la garde tombe, le texte retenu et la fin du nettoyeur partent. */
function releaseText(st, reply) {
  st.guard = false;
  const t = st.held + st.cleaner.flush();
  st.held = '';
  if (t) reply.text(t);
}

function flushPrefix(reply, ctx) {
  if (!ctx.prefix?.length) return;
  reply.text((reply.emittedText ? '\n\n' : '') + ctx.prefix.join('\n') + '\n\n');
  ctx.prefix.length = 0;
}

/** Résultat d'un tour dont la suite est perdue : texte de fin (MESSAGES.lost par défaut), état vérifié au prochain envoi. */
const lostResult = (lostText = null) => ({ text: '', toolCalls: [], usage: null, documents: [], lost: true, ...(lostText ? { lostText } : {}) });
const LOST = Symbol('perdu');

/** Erreur rendue par le serveur dans le flux (événement SSE « error ») et non coupure réseau : se rattacher ne sert à rien. */
const fromServer = e => e?.serverError === true || /^Erreur du serveur:/.test(String(e?.message || ''));

function handlersFor(conv, reply, ctx, st) {
  return {
    onAccepted: () => {
      if (st.accepted) return;
      st.accepted = true;
      ctx.acceptedOnce = true;                           // un POST de ce tour est enregistré : plus jamais d'erreur réessayable
      conv.fs.state = 'inflight';
      ctx.store.save(conv);
      reply.headers();
      flushPrefix(reply, ctx);
    },
    onEventId: id => { if (id != null) conv.fs.lastEventId = String(id); },
    onUserMessageId: id => { conv.pendingUserMessageId = id ?? null; },
    onChat: id => { if (id && !conv.chatId) { conv.chatId = String(id); ctx.store.save(conv); } },
    onText: d => { const s = String(d ?? ''); st.received += s; emit(st, reply, st.cleaner.push(s)); },
    // résumé de raisonnement (GPT) : montré replié dans Claude Code, jamais retenu par le garde-fou des refus
    onReasoning: d => { if (!st.guard) reply.thinking(d); },
    // recherche web faite par France Student (globe du site, autorisée par la passerelle) : visible dans le bloc replié
    onEvent: (type, d) => {
      // connecteur inscrit sur France Student (fs-cli connecteurs-gpt) appelé par le site lui-même : visible dans la réflexion de l'app
      if (type === 'response.output_item.done' && d?.item?.type === 'mcp_call') {
        const server = String(d.item.server_label || '').replace(/^fscli-/, '') || 'connecteur';
        if (ctx.bridging && MB.appToolFor(ctx.toolCtx?.tools, server, String(d.item.name || ''))) return;   // déjà montré en carte dans l'app (pont)
        const failed = d.item.status && d.item.status !== 'completed';
        reply.thinking(`Connecteur ${server} : ${String(d.item.name || '?').slice(0, 80)}${failed ? ' (échec)' : ''}\n`);
        return;
      }
      if (type !== 'response.output_item.done' || d?.item?.type !== 'web_search_call') return;
      const a = d.item.action || {};
      const q = a.query || (Array.isArray(a.queries) ? a.queries[0] : '') || '';
      const n = Array.isArray(a.sources) ? a.sources.length : 0;
      if (q || n) reply.thinking(`Recherche web${q ? ` : « ${String(q).slice(0, 120)} »` : ''}${n ? ` (${n} source${n > 1 ? 's' : ''})` : ''}\n`);
    },
  };
}

// ── Erreurs ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Nouveau chat après un chat perdu (supprimé, verrouillé, historique cassé), une fois par tour. → send | null */
function restartSend(kind, ctx, note = MESSAGES.chatGone) {
  if (ctx.restarted || typeof ctx.restart !== 'function') return null;
  ctx.restarted = true;
  const s = ctx.restart(kind);
  if (s) ctx.prefix.push(note);
  return s;
}

/** attentes avant chaque nouvel essai quand France Student est occupé ou injoignable (avant acceptation : rien n'est enregistré) */
export const BUSY_DELAYS = [2000, 6000, 15000];
export const UPSTREAM_DELAYS = [20000, 40000];
const PROVIDER_NAMES = { openai: 'OpenAI', anthropic: 'Anthropic', mistral: 'Mistral', google: 'Google' };          // fournisseur saturé après acceptation : « Continue » dans le même chat

/**
 * Historique refusé par le fournisseur du modèle choisi (conversation compactée avec une autre famille de modèle, vu en vrai) :
 * la conversation continue avec SON modèle, le dernier d'une autre famille à y avoir répondu. Une fois par tour.
 * orphan : le message de l'utilisateur est déjà enregistré dans le chat (erreur après acceptation) → on ne le renvoie pas (I2),
 * on demande au modèle d'y répondre. → send | null (aucun autre modèle trouvé dans le chat).
 */
async function foreignSend(conv, send, ctx, { orphan }) {
  if (ctx.foreignTried || !conv.chatId || typeof ctx.models?.fromAgentId !== 'function') return null;
  ctx.foreignTried = true;
  let chat = null;
  try { chat = await ctx.deps.fetchChat(conv.chatId); } catch {}
  const current = ctx.agent?.provider || conv.provider || null;
  let agent = null;
  const seen = new Set([Number(send.agentId)]);
  for (const m of messagesOf(chat).slice().reverse()) {
    const id = Number(m?.agentId);
    if (m?.role !== 'assistant' || !Number.isFinite(id) || seen.has(id)) continue;
    seen.add(id);
    const a = await ctx.models.fromAgentId(id).catch(() => null);
    if (a && a.provider && a.provider !== current) { agent = a; break; }
  }
  if (!agent) return null;
  conv.foreign = { chatId: conv.chatId, provider: current };            // ce fournisseur ne relit pas CE chat : gardé (agentFor)
  conv.agentId = agent.agentId;
  conv.provider = agent.provider;
  conv.native = !!agent.native;
  conv.refusal = { stage: 0, toolsSeen: false };
  ctx.agent = agent;
  ctx.prefix.push(modelKeptNote(agent.name));
  ctx.log?.({ event: 'modèle', note: 'historique refusé : modèle de la conversation gardé', agentId: agent.agentId });
  const tools = agent.native && send.clientTools ? { clientTools: send.clientTools } : {};
  if (orphan || send.toolResults) { applyReconcile(conv, { state: 'idle' }); return { agentId: agent.agentId, chatId: conv.chatId, webSearch: !!send.webSearch, content: MESSAGES.continueOrphan, ...tools }; }
  const { clientTools, ...rest } = send;
  return { ...rest, agentId: agent.agentId, ...tools };
}

/**
 * Erreur AVANT acceptation (rien n'est enregistré chez FS pour CE POST) : nouvel envoi corrigé, ou erreur HTTP Anthropic.
 * → send | null | LOST. LOST : un POST précédent du même tour a été accepté (boucle interne, refus GPT) ; une erreur
 * réessayable ferait renvoyer par Claude Code la même requête, donc la demande de l'utilisateur une 2e fois (I2).
 */
async function beforeAccept(conv, e, send, reply, ctx) {
  const kind = errorKind(e);
  ctx.log?.({ event: 'fs_error', phase: 'avant', kind, status: e?.status ?? null, code: e?.code ?? null, message: one(e?.message, 300) });
  switch (kind) {
    case 'aborted': return null;
    case 'auth':
      if (!ctx.authRetried && typeof ctx.deps.reloadToken === 'function') {
        ctx.authRetried = true;
        try { if (await ctx.deps.reloadToken()) return send; } catch {}
      }
      break;
    case 'native': {
      if (!send.clientTools && !send.toolResults) break;
      // pas de conv.native = false sur disque : un 403 passager ne doit pas couper les outils pour toujours (models réessaie)
      ctx.models?.markNativeOff?.(send.agentId);
      applyReconcile(conv, { state: 'idle' });
      ctx.prefix.push(MESSAGES.nativeOff);
      const s = contentOnly(send);
      delete s.clientTools;
      return s;
    }
    case 'reconcile':
      if (!ctx.reconciled) { ctx.reconciled = true; return fixSend(conv, send, await reconcile(conv, ctx.deps)); }
      if (send.toolResults) { applyReconcile(conv, { state: 'idle' }); return contentOnly(send); }
      break;
    case 'daily':
      if (send.register && typeof ctx.borrow === 'function') { const s = ctx.borrow(); if (s) { ctx.borrowedChat = true; return s; } }
      break;
    case 'upstream': {
      // Fournisseur du modèle saturé AVANT acceptation (rien d'enregistré). Avant : erreur « surcharge » → l'app réessayait en
      // silence (« Réflexion toujours en cours », sans rien dire, et une conversation France Student de plus à chaque essai, vu le
      // 13/12). Maintenant : dit tout de suite dans la réflexion de l'app, deux essais espacés ici, puis une réponse claire.
      if (ctx.acceptedOnce) break;
      const waits = ctx.timing?.upstreamDelays || UPSTREAM_DELAYS;
      ctx.upTries = (ctx.upTries || 0) + 1;
      if (send.register) ctx.upNewChat = true;
      const who = ctx.agent?.name || 'Ce modèle', where = PROVIDER_NAMES[ctx.agent?.provider] || 'son fournisseur';
      reply.headers();
      if (ctx.upTries <= waits.length) {
        reply.thinking(`${who} est saturé chez ${where} en ce moment (ce n'est pas ton quota) : nouvel essai dans ${Math.round(waits[ctx.upTries - 1] / 1000)} s…\n`);
        ctx.log?.({ event: 'fs_saturé', phase: 'avant', essai: ctx.upTries });
        await sleep(waits[ctx.upTries - 1]);
        if (conv._abort?.signal?.aborted) return null;
        // France Student a déjà créé la conversation (message « Non remis ») : le nouvel essai y repart, jamais une de plus
        if (!send.chatId && conv.chatId) { const s = { ...send, chatId: conv.chatId }; delete s.register; return s; }
        return send;
      }
      if (ctx.upNewChat && conv.chatId) conv.attachNext = true;       // conversation créée sans message remis : le contexte repartira
      return { giveUp: MESSAGES.upstreamGiveUp(who, where) };
    }
    case 'gone': case 'locked': case 'broken': {
      const s = restartSend(kind, ctx);
      if (s) return s;
      break;
    }
    case 'foreign': {
      const s = await foreignSend(conv, send, ctx, { orphan: false });
      if (s) return s;
      break;
    }
    case 'firewall': {
      // pare-feu de France Student (comme le moteur du CLI) : un nouvel essai 3 s plus tard (blocage passager) ; s'il bloque encore
      // des résultats d'outils, c'est leur CONTENU qui est refusé : on ne le déguise pas, le modèle reçoit une note à la place
      if (!ctx.fwRetried) { ctx.fwRetried = true; await new Promise(r => setTimeout(r, ctx.deps?.firewallDelayMs ?? 3000)); return send; }
      // d'abord les mêmes résultats sans les lignes que le pare-feu prend pour une attaque (non envoyées, et c'est dit)
      if (send.toolResults?.length && !ctx.fwTrimmed && !ctx.fwNoted) {
        ctx.fwTrimmed = true;
        const kept = withholdRisky(send.toolResults);
        if (kept.withheld) { ctx.prefix.push(MESSAGES.firewallTrimmed); return { ...send, toolResults: kept.results }; }
      }
      if (send.toolResults?.length && !ctx.fwNoted) {
        const i = ctx.prefix.indexOf(MESSAGES.firewallTrimmed);
        if (i >= 0) ctx.prefix.splice(i, 1);                               // l'essai sans les lignes refusées n'est pas passé non plus
        ctx.fwNoted = true; ctx.prefix.push(MESSAGES.firewall);
        return { ...send, toolResults: send.toolResults.map(r => ({ callId: r.callId, output: FIREWALL_NOTE, isError: true })) };
      }
      // la demande elle-même est bloquée : réseau ou contenu ? une petite requête sans contenu tranche (vu sur Discord :
      // l'erreur revenait en boucle sans que l'utilisateur sache quoi changer)
      if (!ctx.fwProbed && typeof ctx.deps?.probe === 'function') {
        ctx.fwProbed = true;
        const net = await ctx.deps.probe().catch(() => null);
        ctx.fwCause = net === 'ok' ? 'content' : net === 'blocked' ? 'network' : null;
      }
      // contenu refusé : souvent ce que la passerelle joint (résumé d'une conversation reprise, notes, extrait du CLAUDE.md).
      // 1) le contexte de travail seul (dossier, terminal Linux isolé de Cowork…) + la demande : sans lui, le modèle croit n'avoir
      //    aucun terminal (vu en vrai le 02/12 : « je n'ai pas de terminal ») ; 2) en dernier recours, la demande seule.
      if (ctx.fwCause === 'content' && !send.toolResults?.length) {
        const cur = String(send.content || '').trim();
        const mark = () => { if (!ctx.prefix.includes(MESSAGES.firewallStripped)) ctx.prefix.push(MESSAGES.firewallStripped); };
        if (ctx.liteContent && !ctx.fwLite && cur !== ctx.liteContent.trim()) { ctx.fwLite = true; mark(); return { ...send, content: ctx.liteContent }; }
        if (ctx.userText && !ctx.fwBare && cur !== ctx.userText.trim()) { ctx.fwBare = true; mark(); return { ...send, content: ctx.userText }; }
      }
      // contenu : on cite la ligne en cause quand on la trouve (cherchée dans la demande de l'utilisateur, skill compris)
      if (ctx.fwCause && e) e.message = ctx.fwCause === 'content' ? firewallContentMessage(ctx.userText || send.content || '') : FIREWALL_NETWORK;
      break;
    }
    case 'disabled': ctx.onDisabled?.(); break;
    case 'busy': {
      // Réseau coupé, délai dépassé, erreur 5xx ou 429 de France Student, AVANT acceptation : rien n'a été enregistré, la même
      // demande repart (vu sur Discord : « France Student est occupé » renvoyé tout de suite, en boucle, jusqu'à l'abandon de l'app).
      // 1) nouveaux essais espacés, sans rien changer (l'app reçoit des signaux de vie pendant l'attente) ;
      // 2) toujours en panne sur une conversation qui a un historique : c'est peut-être CETTE conversation que France Student
      //    n'arrive plus à traiter → une conversation neuve avec le résumé, une fois (coûte 1 conversation du quota) ;
      // 3) sinon : erreur « surcharge » avec la cause réelle, l'app réessaie d'elle-même.
      if (ctx.acceptedOnce) break;
      const delays = ctx.timing?.busyDelays || BUSY_DELAYS;
      ctx.busyTries = (ctx.busyTries || 0) + 1;
      if (ctx.busyTries <= delays.length) {
        ctx.log?.({ event: 'fs_occupé', essai: ctx.busyTries, dans_ms: delays[ctx.busyTries - 1] });
        await sleep(delays[ctx.busyTries - 1]);
        if (conv._abort?.signal?.aborted) return null;
        return send;
      }
      if (conv.chatId && (Number(e?.status) >= 500 || e?.serverError) && !ctx.busyRestarted) {
        ctx.busyRestarted = true;
        const s = restartSend('busy', ctx, MESSAGES.busyRestart);
        if (s) { ctx.busyTries = delays.length; return s; }           // un dernier essai dans la conversation neuve
      }
      break;
    }
    default: break;
  }
  if (ctx.acceptedOnce) return LOST;
  // 409 qui persiste après reconcile (chat occupé : compactage, autre génération) : Claude Code réessaiera plus tard
  const k = kind === 'reconcile' && Number(e?.status) === 409 ? 'busy' : kind;
  const err = k === 'policy' ? { status: 400, type: 'invalid_request_error', message: MESSAGES.contentPolicy, headers: {} }
    : httpErrorFor(k, ctx.quota?.(), e) || httpErrorFor('other', null, e);
  reply.fail(err.type, err.message, { status: err.status, headers: err.headers });
  return null;
}

/**
 * Rattachement après une coupure (I2) : GET /chats/{id}/stream avec Last-Event-ID (3 essais), sinon relecture du chat
 * (assistant → on reconstruit le résultat ; user orphelin → « Continue » une fois), sinon connexion perdue.
 */
export async function reattach(conv, h, st, send, ctx) {
  const signal = conv._abort?.signal;
  for (const ms of ctx.timing?.reattachDelays || DEFAULT_DELAYS) {
    await sleep(ms);
    if (signal?.aborted) throw Object.assign(new Error('annulé'), { name: 'AbortError', accepted: true });
    try { return await ctx.deps.resume(conv.chatId, conv.fs.lastEventId, { ...h, signal, detach: ctx.detach?.signal }); }
    catch (e) { if (e?.name === 'AbortError' || e?.detached) throw e; ctx.log?.({ event: 'reattach', ok: false, message: one(e?.message, 120) }); }
  }
  const { last, result } = await readBack(conv, h, st, ctx);
  if (result) return result;
  if (last?.role === 'user' && !ctx.continued) {
    ctx.continued = true;
    conv.fs.state = 'orphan_user';
    const s = { agentId: send.agentId, chatId: conv.chatId, webSearch: !!send.webSearch, content: MESSAGES.continueCut, ...(send.clientTools ? { clientTools: send.clientTools } : {}) };
    try { return await ctx.deps.stream({ ...s, signal, ...h }); }
    catch (e) { if (e?.name === 'AbortError') throw e; }
  }
  return lostResult();
}

/**
 * Relecture du chat (GET /chats/{id}) après une coupure ou une erreur : si le dernier message est la réponse de
 * l'assistant à CE tour, on la reconstruit (seul le suffixe de texte manquant est émis).
 * → { last (dernier message, ou undefined), result (FsResult | null) }
 */
async function readBack(conv, h, st, ctx) {
  let chat = null;
  try { chat = await ctx.deps.fetchChat(conv.chatId); } catch {}
  const msgs = messagesOf(chat);
  const last = msgs.at(-1);
  if (last?.role !== 'assistant') return { last, result: null };
  // la réponse d'un tour précédent n'est pas celle de ce tour (message utilisateur de ce POST connu et absent avant elle)
  const mine = conv.pendingUserMessageId != null ? msgs.findIndex(m => String(m?.id) === String(conv.pendingUserMessageId)) : -1;
  if (conv.pendingUserMessageId != null && mine < 0 && msgs.some(m => m?.id != null)) return { last, result: null };
  const content = String(last.content ?? '');
  const missing = content.startsWith(st.received) ? content.slice(st.received.length) : (st.received ? '' : content);
  if (missing) h.onText(missing);
  return { last, result: { text: content, toolCalls: Array.isArray(last.toolCalls) ? last.toolCalls : [], usage: last.tokenUsage || null, documents: documentsOf(last.parts), images: imagesOf(last.parts) } };
}

/**
 * Erreur APRÈS acceptation : jamais de nouveau POST du même message dans le même chat (I2).
 * Coupure réseau → rattachement. Erreur rendue par le serveur (événement SSE « error ») → chat perdu : nouveau chat
 * (une fois) ; échec définitif : relecture du chat, sinon note claire (ni rattachement ni « Continue », le serveur
 * rejouerait la même erreur). → résultat (éventuellement { note }, { lost }) ou { restart: send } (nouveau chat).
 */
async function afterAccept(conv, e, h, st, send, ctx) {
  const kind = errorKind(e);
  ctx.log?.({ event: 'fs_error', phase: 'après', kind, status: e?.status ?? null, code: e?.code ?? null, message: one(e?.message, 300) });
  if (kind === 'aborted') throw e;
  if (kind === 'policy') return { text: '', toolCalls: [], usage: null, documents: [], note: MESSAGES.contentPolicy };
  if (kind === 'disabled') { ctx.onDisabled?.(); return { text: '', toolCalls: [], usage: null, documents: [], note: MESSAGES.accountDisabled }; }
  if (!fromServer(e) || ['reattach', 'retry_continue', 'busy'].includes(kind)) return reattach(conv, h, st, send, ctx);
  if (['gone', 'locked', 'broken'].includes(kind)) {
    const s = restartSend(kind, ctx);
    return s ? { restart: s } : lostResult(MESSAGES.chatGone);
  }
  if (kind === 'foreign') {                                              // même chat, modèle d'origine : jamais le même message (I2)
    const s = await foreignSend(conv, send, ctx, { orphan: true });
    return s ? { restart: s } : lostResult(MESSAGES.foreignLost);
  }
  if (kind === 'upstream') return upstreamAfter(conv, h, st, send, ctx);
  return (await readBack(conv, h, st, ctx)).result || lostResult(MESSAGES.serverError);
}

/**
 * Fournisseur du modèle saturé APRÈS acceptation : le chat FS reste valable, seul le modèle n'a pas répondu. Avant, la réponse
 * finissait en « Réponse interrompue » et l'app renvoyait la demande dans une conversation neuve (une du quota par essai, audit
 * du 12/12). Comme le terminal : relecture, puis attente et « Continue » dans le MÊME chat (jamais le même message, I2).
 */
async function upstreamAfter(conv, h, st, send, ctx) {
  const back = await readBack(conv, h, st, ctx);
  if (back.result) return back.result;
  const waits = ctx.timing?.upstreamDelays || UPSTREAM_DELAYS;
  const n = ctx.upstreamTries = (ctx.upstreamTries || 0) + 1;
  if (!conv.chatId || n > waits.length) return lostResult(MESSAGES.upstreamLimitCut);
  ctx.log?.({ event: 'fs_saturé', essai: n, dans_ms: waits[n - 1], même_chat: true });
  ctx._reply?.thinking(`${ctx.agent?.name || 'Ce modèle'} est saturé chez ${PROVIDER_NAMES[ctx.agent?.provider] || 'son fournisseur'} en ce moment (ce n'est pas ton quota) : je reprends dans ${Math.round(waits[n - 1] / 1000)} s, dans la même conversation…\n`);
  await sleep(waits[n - 1]);                                             // l'app reçoit des pings pendant l'attente
  if (conv._abort?.signal?.aborted) throw Object.assign(new Error('annulé'), { name: 'AbortError', accepted: true });
  return { restart: { agentId: send.agentId, chatId: conv.chatId, webSearch: !!send.webSearch, content: MESSAGES.continueLimit, ...(send.clientTools ? { clientTools: send.clientTools } : {}) } };
}

/**
 * Un POST (avec ses corrections avant acceptation). → { r, st } | { aborted, st } | null (réponse d'erreur déjà envoyée).
 * Si un POST de ce tour a déjà été accepté (ctx.acceptedOnce), un échec se termine en { r: lostResult() } : fin propre.
 */
async function post(conv, send, reply, ctx) {
  ctx._reply = reply;                                                    // messages d'attente dans la réflexion de l'app
  // Vu en vrai : plus de 32 appels en attente → FS refuse > 32 toolResults ET exige une réponse à chacun. Seule sortie
  // (client-tools.md) : un message normal, qui porte les résultats en texte ; les appels sont rejoués « non exécutés ».
  if (send.toolResults?.length > MAX_FS_RESULTS) { applyReconcile(conv, { state: 'idle' }); send = overflowSend(send); }
  for (let attempt = 0; attempt < 6; attempt++) {
    const st = newStream(conv, ctx);
    if (conv._abort?.signal?.aborted) return { aborted: true, st };       // abandon (Échap) avant ce POST : rien ne part
    const h = handlersFor(conv, reply, ctx, st);
    const leaks = assertClean(send, { pending: send.toolResults ? conv.fs.pending : null });
    if (leaks.length) ctx.log?.({ event: 'fuite', leaks });
    ctx.debug?.('fs-envoi', send);
    const onceBefore = !!ctx.acceptedOnce;
    try {
      const r = await ctx.deps.stream({ ...send, signal: conv._abort?.signal, detach: ctx.detach?.signal, ...h });
      return { r: r || {}, st };
    } catch (e) {
      // appel d'un connecteur relayé dans l'app (pont) : on a cessé de lire, la génération attend son résultat chez France Student
      if (e?.detached && ctx.bridgeCall) return { r: { bridged: true }, st };
      // 200 puis refus dans le flux (409 / 400 « pending… », vu en vrai) : rien d'enregistré → traité comme avant acceptation
      if (e?.rejected) { st.accepted = false; ctx.acceptedOnce = onceBefore; }
      else if (st.accepted || e?.accepted) {
        let r;
        try { r = await afterAccept(conv, e, h, st, send, ctx); }
        catch (e2) {
          if (e2?.detached && ctx.bridgeCall) return { r: { bridged: true }, st };
          if (e2?.name === 'AbortError') return { aborted: true, st };
          throw e2;
        }
        if (!r?.restart) return { r, st };
        send = r.restart;                                // nouveau chat, ou « Continue » après saturation : jamais le même message (I2)
        continue;
      }
      ctx.lastError = e;
      const next = await beforeAccept(conv, e, send, reply, ctx);
      if (next === LOST) return { r: lostResult(), st };
      if (next?.giveUp) return { r: { text: '', toolCalls: [], usage: null, documents: [], note: next.giveUp }, st };
      if (!next) return e?.name === 'AbortError' || conv._abort?.signal?.aborted ? { aborted: true, st } : null;
      send = next;
    }
  }
  if (ctx.acceptedOnce) return { r: lostResult(), st: newStream(conv, ctx) };
  reply.fail('overloaded_error', busyMessage(ctx.lastError));
  return null;
}

/** Rattachement seul (génération acceptée par un processus précédent, requête identique) : aucun POST. */
async function resumeOnly(conv, reply, ctx) {
  const st = newStream(conv, ctx);
  st.accepted = true;
  ctx.acceptedOnce = true;
  const h = handlersFor(conv, reply, ctx, st);
  reply.headers();
  try { return { r: await reattach(conv, h, st, { agentId: conv.agentId, chatId: conv.chatId }, ctx), st }; }
  catch (e) {
    if (e?.detached && ctx.bridgeCall) return { r: { bridged: true }, st };        // nouvel appel de connecteur relayé (pont)
    if (e?.name === 'AbortError') return { aborted: true, st };
    throw e;
  }
}

// ── Refus GPT ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Envoi de l'étape de récupération (bare, clarify, switch) ; null si impossible. */
async function refusalSend(step, conv, send, ctx) {
  const base = { webSearch: !!send.webSearch, ...(send.clientTools ? { clientTools: send.clientTools } : {}) };
  if (step === 'bare' && ctx.userText) {
    // fil déjà entamé (ouvert par un modèle Claude ou avec un résumé) : l'historique ne suit pas, l'utilisateur est prévenu
    if ((Number(conv.turn) || 0) > 0) {
      if (!ctx.prefix.includes(MESSAGES.bareRestart)) ctx.prefix.push(MESSAGES.bareRestart);
      conv.readSet = { sessionId: conv.readSet?.sessionId ?? null, paths: {} };   // le fil neuf n'a rien lu
      conv.lastReplies = [];
    }
    conv.refusal.stage = 1;
    conv.bare = true;
    conv.chatId = null;
    applyReconcile(conv, { state: 'idle' });
    conv.preambleSent = false;
    return { ...base, agentId: send.agentId, chatId: null, content: tag(conv.sid, 'cc') + ctx.userText, register: { sid: conv.sid, role: 'cc' } };
  }
  if (step === 'bare' || step === 'clarify') {
    conv.refusal.stage = 1;
    return { ...base, agentId: send.agentId, chatId: conv.chatId, content: CLARIFY };
  }
  if (step === 'switch') {
    conv.refusal.stage = 2;
    const id = switchAgentId(send.agentId);
    const agent = (await ctx.models?.fromAgentId?.(id)) || { agentId: id, name: 'Claude Sonnet 5.5', provider: 'anthropic', native: true, contextWindow: 200000 };
    conv.agentId = agent.agentId;
    conv.provider = agent.provider;
    ctx.agent = agent;
    ctx.prefix.push(switchNote(agent.name));
    return { ...base, agentId: agent.agentId, chatId: conv.chatId, content: ctx.userText || CONTINUE_FR };
  }
  return null;
}

// ── Tour complet ─────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Un tour France Student pour une requête de Claude Code : envoi, relais du texte, appels d'outils → tool_use.
 * ctx = { deps, store, agent, models?, key, est, prefix:string[], userText, toolCtx, timing?, log?, debug?, quota(),
 *         borrow?(), restart?(kind), onDisabled?() }.
 * send = null : rattachement seul (aucun POST). Renvoie { toolCalls, documents, usage, text, outcome, accepted }.
 */
export async function runFsTurn(conv, send, reply, ctx) {
  ctx.prefix ||= [];
  // ctx.abort : créé par l'appelant dès le début du traitement de la requête. Un abandon (Échap) pendant la vérification du
  // chat, le téléversement des images ou l'attente d'un flux empêche l'envoi (avant : le POST partait quand même).
  const abort = ctx.abort || new AbortController();
  conv._abort = abort;
  let release;
  try {
    if (abort.signal.aborted) throw Object.assign(new Error('annulé'), { name: 'AbortError' });
    release = await ctx.store.acquireFlow(() => reply.headersIfWaiting(), { signal: abort.signal });
  } catch (e) {
    if (e?.name !== 'AbortError') throw e;
    ctx.log?.({ event: 'abandon', avant: 'envoi' });
    return abandoned(conv, null, reply, ctx);
  }
  conv.fs.inflightKey = ctx.key ?? null;
  const closeBridge = openBridge(conv, ctx);
  try {
    return await turn(conv, send, reply, ctx);
  } finally {
    closeBridge();
    conv.fs.inflightKey = null;
    release();
  }
}

/**
 * Pont des connecteurs inscrits sur France Student (mcpbridge.js) : pendant la lecture d'une réponse, un appel de connecteur reçu par le tunnel
 * dont l'app a l'outil devient un vrai appel d'outil dans l'app. On cesse de lire (détachement, génération NON annulée), la
 * réponse se termine par cet appel ; le tour suivant rend son résultat et se rattache à la suite. → fermeture()
 * Tous les modèles, pas seulement GPT : France Student propose aussi les connecteurs inscrits aux modèles Claude (vu le 13/12 :
 * Sonnet a appelé deepwiki par le tunnel dans fs-cli claude, sans carte dans Claude Code tant que le pont était réservé à GPT).
 */
function openBridge(conv, ctx) {
  const tools = ctx.toolCtx?.tools;
  if (!(Array.isArray(tools) && tools.some(t => /^mcp__/.test(String(t?.name || ''))))) return () => {};
  ctx.detach = new AbortController();
  ctx.bridging = true;
  return MB.open({
    onCall(server, tool, args) {
      if (ctx.bridgeCall || ctx.detach.signal.aborted) { ctx.log?.({ event: 'pont', refusé: `${server}/${tool}`, raison: 'un appel déjà relayé' }); return null; }   // les autres : exécutés par FS-CLI
      const name = MB.appToolFor(tools, server, tool);
      if (!name) {
        const mcp = tools.map(t => String(t?.name || '')).filter(n => n.startsWith('mcp__'));
        ctx.log?.({ event: 'pont', refusé: `${server}/${tool}`, raison: 'outil absent de l\'app', outils_mcp: mcp.length, du_serveur: mcp.filter(n => n.toLowerCase().includes(String(server).toLowerCase())).length });
        return null;
      }
      const ccId = synthId('mcp');
      ctx.bridgeCall = { ccId, name, input: args && typeof args === 'object' ? args : {}, server, tool };
      const p = MB.wait(ccId, { server, tool });
      ctx.log?.({ event: 'pont', server, tool, outil: name });
      ctx.detach.abort();
      return p;
    },
  });
}

/** Réponse terminée par l'appel de connecteur relayé (pont) : carte dans l'app, génération en attente chez France Student. */
function bridgedFinish(conv, st, reply, ctx) {
  const b = ctx.bridgeCall;
  releaseText(st, reply);
  const uses = [{ id: b.ccId, name: b.name, input: b.input }];
  conv.refusal.toolsSeen = true;
  conv.fs.state = 'bridged';
  conv.fs.bridge = { ccId: b.ccId, name: b.name, server: b.server, tool: b.tool };
  conv.fs.pending = [];
  conv.fs.synthetic = [{ ccId: b.ccId, purpose: 'bridge' }];
  conv.fs.partial = null;
  conv.turn = (conv.turn || 0) + 1;
  conv.undelivered = null;
  conv.lastText = reply.canonicalText;
  conv.lastFp = fpAssistant({ text: reply.canonicalText, toolUses: uses });
  pushAnchor(conv);
  ctx.store.save(conv);                                                    // I4 : état sur disque avant les octets du tool_use
  for (const u of uses) reply.toolUse(u.id, u.name, u.input);
  reply.finish('tool_use', null);
  return { toolCalls: [], documents: [], usage: null, text: '', accepted: true, outcome: 'connecteur relayé dans l\'app' };
}

async function turn(conv, send, reply, ctx) {
  const got = send ? await post(conv, send, reply, ctx) : await resumeOnly(conv, reply, ctx);
  if (!got) return { outcome: 'erreur', accepted: false, toolCalls: [], documents: [], usage: null, text: '' };
  if (got.aborted) return abandoned(conv, got.st, reply, ctx);
  let { r, st } = got;
  if (r?.bridged) return bridgedFinish(conv, st, reply, ctx);
  if (send?.register && st.accepted && !conv.chatId) conv.chatId = await findByTag(conv.sid, ctx.deps);
  // titre sur le site France Student : il prend les premiers mots du 1er message, donc « Contexte :... » (le préambule) pour
  // toutes les conversations de l'app et de Claude Code (vu le 13/12) ; il devient celui de la demande. Jamais bloquant.
  // (chat emprunté quand la limite du jour est atteinte : il garde son titre)
  if (send?.register && st.accepted && !ctx.borrowedChat && conv.chatId && conv.fsTitled !== conv.chatId && ctx.userText && typeof ctx.deps.renameChat === 'function') {
    const id = conv.chatId, title = localTitle(ctx.userText);
    conv.fsTitled = id;
    if (title && title !== 'Nouvelle session') Promise.resolve().then(() => ctx.deps.renameChat(id, title)).catch(() => {});
  }

  // refus GPT : le texte retenu n'est jamais transmis à Claude Code
  if (st.guard && !r.lost && !(r.toolCalls?.length) && !(r.documents?.length) && isRefusal(st.received || r.text || '')) {
    const step = nextRefusalStep(conv, ctx.agent, ctx.quota?.() || {});
    ctx.log?.({ event: 'refus', step, stage: conv.refusal.stage });
    const s = step !== 'give_up' ? await refusalSend(step, conv, send || {}, ctx) : null;
    if (s) return turn(conv, s, reply, ctx);
    reply.text(MESSAGES.giveUp + '\n\n');
  }
  releaseText(st, reply);
  if (r.note) reply.text((reply.emittedText ? '\n\n' : '') + r.note);

  let calls = r.toolCalls || [];
  let plan = planToolUses(calls, toolCtx(conv, ctx));
  let docs = planDocuments(r.documents || [], { ...toolCtx(conv, ctx), text: st?.received || r.text || '', userText: ctx.userText || '' });   // text : chemin cité par GPT
  // boucle interne : tous les appels sont traités localement (outil absent, argument manquant…) → retour direct à FS
  for (let n = 0; n < MAX_INNER && !r.lost && plan.pending.length && !plan.uses.length && !docs.uses.length && plan.pending.every(p => p.local); n++) {
    conv.fs.pending = plan.pending;
    conv.fs.state = 'pending';
    const s = { agentId: conv.agentId, chatId: conv.chatId, webSearch: !!send?.webSearch, ...(send?.clientTools ? { clientTools: send.clientTools } : {}),
      toolResults: plan.pending.map(p => ({ callId: p.callId, output: p.local.output, isError: !!p.local.isError })) };
    const g = await post(conv, s, reply, ctx);
    if (!g) return { outcome: 'erreur', accepted: true, toolCalls: [], documents: [], usage: null, text: '' };
    if (g.aborted) return abandoned(conv, g.st, reply, ctx);
    ({ r, st } = g);
    if (r?.bridged) return bridgedFinish(conv, st, reply, ctx);
    releaseText(st, reply);
    if (r.note) reply.text((reply.emittedText ? '\n\n' : '') + r.note);
    calls = r.toolCalls || [];
    plan = planToolUses(calls, toolCtx(conv, ctx));
    docs = planDocuments(r.documents || [], { ...toolCtx(conv, ctx), text: st?.received || r.text || '', userText: ctx.userText || '' });
  }
  if (calls.length) conv.refusal.toolsSeen = true;
  if (docs.text) reply.text((reply.emittedText ? '\n\n' : '') + docs.text);
  if (r.lost) reply.text((reply.emittedText ? '\n\n' : '') + String(r.lostText || MESSAGES.lost).replace(/^\n+/, ''));
  const imgs = await takeImages(conv, r, ctx);
  if (imgs?.text) reply.text((reply.emittedText ? '\n\n' : '') + imgs.text);

  // Cowork : fichiers déjà montrés en carte (write_file) ; réponse finale : ceux créés par une commande pendant le tour
  conv.outputsSeen ||= {};
  for (const u of plan.uses) if (u.name === 'mcp__cowork__present_files') for (const x of u.input?.files || []) conv.outputsSeen[x.file_path] = true;
  let outs = { uses: [], synthetic: [] };
  if (!r.lost && !calls.length) {
    outs = presentNewOutputs(toolCtx(conv, ctx), conv.outputsSince ?? (typeof conv.createdAt === 'number' ? conv.createdAt : Date.parse(conv.createdAt || '')), conv.outputsSeen);
    for (const x of outs.files || []) conv.outputsSeen[x.full] = x.mtime;
    conv.outputsSince = Date.now();
  }
  // liste « - [ ] » écrite par le modèle dans ce tour → panneau des tâches de l'app (en premier : le plan avant les actions)
  const todo = r.lost ? { uses: [], synthetic: [] } : todoUses(conv, st?.received || r.text || '', ctx.toolCtx?.tools);
  let uses = r.lost ? [] : [...todo.uses, ...plan.uses, ...docs.uses, ...(imgs?.uses || []), ...outs.uses];
  // réponse finale terminée par une question à choix → menu de l'app (seul appel du tour, réponse attendue de l'utilisateur)
  const ask = !r.lost && !uses.length && ctx.askOk ? askUses(conv, st?.received || r.text || '', ctx.toolCtx?.tools) : { uses: [], synthetic: [] };
  if (ask.uses.length) uses = ask.uses;
  // « sleep 16; fs-mcp call … » (attendre la fin d'une tâche d'un connecteur) : la pause est faite ici, plafonnée à 30 s,
  // avant de rendre l'appel à l'app (le shell n'est jamais lancé pour ces commandes)
  const pause = Math.min(plan.waitMs || 0, ctx.timing?.maxToolWait ?? 30_000);
  if (pause > 0 && uses.length && !r.lost && reply.listeners !== 0) {
    reply.thinking(`Pause de ${Math.ceil(pause / 1000)} s demandée par le modèle avant l'appel…\n`);
    await sleep(pause);
  }
  if (!uses.length && !reply.hasContent) reply.text(EMPTY_TEXT);
  conv.fs.pending = r.lost ? [] : plan.pending;
  conv.fs.state = r.lost ? 'uncertain' : plan.pending.length ? 'pending' : 'idle';
  conv.fs.synthetic = r.lost ? [] : [...ask.synthetic, ...todo.synthetic, ...plan.synthetic, ...docs.synthetic, ...(imgs?.synthetic || []), ...outs.synthetic];
  conv.fs.partial = null;
  conv.fs.inflightKey = null;
  if (Number.isFinite(r.usage?.promptTokenCount)) conv.fsPromptTokens = r.usage.promptTokenCount;
  conv.turn = (conv.turn || 0) + 1;
  // plus personne n'écoute (Échap, client parti) : Claude Code n'aura jamais cette réponse, son prochain historique
  // s'arrêtera à la précédente, ce qui ne doit pas passer pour un retour en arrière
  if (reply.listeners === 0) markUndelivered(conv, conv.lastFp, ctx, reply.canonicalText);
  else conv.undelivered = null;
  // texte canonique (blocs texte joints par « \n », comme Claude Code les renverra) : une réflexion au milieu du texte
  // ouvre un 2e bloc, et l'empreinte du texte collé ne correspondait plus (delta « unknown », chat perdu)
  conv.lastText = reply.canonicalText;
  conv.lastFp = fpAssistant({ text: reply.canonicalText, toolUses: uses });
  pushAnchor(conv);
  ctx.store.save(conv);                                                    // I4 : état sur disque avant les octets des tool_use
  for (const u of uses) reply.toolUse(u.id, u.name, u.input);
  reply.finish(uses.length ? 'tool_use' : 'end_turn', r.usage || null);
  return { toolCalls: calls, documents: r.documents || [], usage: r.usage || null, text: r.text || '', accepted: true,
    outcome: r.lost ? 'perdu' : uses.length ? `${uses.length} outil(s)` : 'ok' };
}

/** Contexte de toolmap pour ce chat (le chatId peut avoir changé : nouveau chat, emprunt, chat bare). */
// artifacts : pages déjà ouvertes en artefact dans l'app Claude (chemin → identifiant), pour les mettre à jour au lieu d'en recréer
const toolCtx = (conv, ctx) => ({ ...ctx.toolCtx, chatId: conv.chatId, readSet: conv.readSet, artifacts: (conv.artifacts ||= {}) });

/**
 * Images générées par France Student à ce tour (GPT « dessine… ») : enregistrées par deps.saveImage (livrables de Cowork,
 * sinon le dossier d'images de FS-CLI) puis montrées dans l'app. Avant, la réponse n'avait pas de texte : « aucune réponse ».
 * Le modèle apprend au tour suivant où est le fichier. → { uses, synthetic, text } | null
 */
async function takeImages(conv, r, ctx) {
  if (r.lost || (!r.sawImage && !r.images?.length) || typeof ctx.deps.saveImage !== 'function') return null;
  let list = r.images || [];
  if (!list.length && conv.chatId) {                                       // image encore en cours à la fin du flux : relue sur le site
    try { const last = messagesOf(await ctx.deps.fetchChat(conv.chatId)).at(-1); if (last?.role === 'assistant') list = imagesOf(last.parts); } catch {}
  }
  if (!list.length) return null;
  const tc = toolCtx(conv, ctx);
  const files = [];
  for (const im of list.slice(0, 4)) {
    try { const f = await ctx.deps.saveImage(im, imagesDir(tc)); if (f) files.push(f); }
    catch (e) { ctx.log?.({ event: 'image', erreur: String(e?.message || e).slice(0, 120) }); }
  }
  if (!files.length) return { uses: [], synthetic: [], text: MESSAGES.imageLost };
  conv.laterNotes = [...(conv.laterNotes || []), `(L'image générée a été enregistrée sur le PC de l'utilisateur : ${files.join(', ')}.)`];
  ctx.log?.({ event: 'image', n: files.length });
  return planImages(files, tc);
}

/**
 * Réponse que Claude Code n'a pas reçue en entier : on garde l'empreinte de la réponse d'AVANT (celle qui terminera son
 * prochain historique), le texte de la demande que FS a déjà (à ne pas renvoyer) et le texte partiel (gardé par le SDK).
 * Plusieurs abandons de suite sur la même réponse : les demandes s'ajoutent (Claude Code les fusionne de la même façon).
 */
function markUndelivered(conv, fp, ctx, partial) {
  const prev = conv.undelivered && conv.undelivered.fp === (fp ?? null) ? conv.undelivered.text : '';
  conv.undelivered = { fp: fp ?? null, text: [prev, ctx.userText].filter(Boolean).join('\n\n'), partial: String(partial || '') };
}

/**
 * Génération annulée (client parti, puis cancelStream) : état « incertain », vérifié au prochain envoi (I6).
 * conv.lastFp n'est PAS remplacé par le texte partiel : le terminal de Claude Code ne garde pas un bloc inachevé
 * (seul le SDK le fait), son prochain historique s'arrête donc à la dernière réponse complète.
 */
function abandoned(conv, st, reply, ctx) {
  if (st?.accepted || ctx.acceptedOnce) {
    conv.fs.state = 'uncertain';
    markUndelivered(conv, conv.lastFp, ctx, st?.received || reply.emittedText);
  }
  conv.fs.inflightKey = null;
  ctx.store.save(conv);
  if (!reply.done) reply.finish('end_turn');
  return { outcome: 'annulé', accepted: !!(st?.accepted || ctx.acceptedOnce), toolCalls: [], documents: [], usage: null, text: '' };
}
