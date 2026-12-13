// Passerelle Claude Code : refus GPT, récapitulatif d'une conversation, quota de 50 nouvelles conversations par jour,
// et lecture des erreurs de France Student (spécification § 3.12). Fonctions pures ou presque : fsturn.js décide quoi faire.
import fs from 'node:fs';
import { looksLikeToolRefusal, TOOL_REFUSAL, CLARIFY, NO_CLARIFY_MODELS, normQuotes } from '../native.js';
import { isBrokenHistory, isLockedChat, isForeignHistory, isUpstreamLimit, UPSTREAM_LIMIT } from '../api.js';
export { isForeignHistory };
import { createdToday, lastReset, localTime, DAILY_LIMIT } from '../chats.js';
import { cfg, FILES } from '../config.js';

export { CLARIFY };

const DAY = 86400000;

// ── Textes visibles (repris tels quels par fsturn.js et index.js) ──
export const MESSAGES = Object.freeze({
  imageLost: '(France Student a généré une image, mais elle n\'a pas pu être récupérée : elle est visible dans la conversation sur le site.)',
  borrow: '(Limite de 50 nouvelles conversations atteinte : je continue dans une conversation existante.)',
  newTask: '[Nouvelle tâche, sans rapport avec ce qui précède.]',
  busy: 'France Student est occupé, nouvel essai…',
  upstreamLimit: UPSTREAM_LIMIT,
  upstreamLimitCut: `\n\n[FS-CLI] Réponse interrompue. ${UPSTREAM_LIMIT}`,
  continueLimit: 'Continue : réponds à mon message précédent, resté sans réponse parce que le fournisseur du modèle était saturé.',
  upstreamGiveUp: (who, where) => `${who} reste saturé chez ${where} (trop de demandes en même temps, tous comptes confondus ; ce n'est pas ton quota). Ton message n'a pas été envoyé : renvoie-le dans une minute, ou choisis un modèle d'une autre famille en attendant (Claude si c'est GPT, GPT si c'est Claude).`,
  expired: 'Session France Student expirée : lance « fs-cli --login » dans un autre terminal, puis renvoie ton message.',
  nativeOff: '(Ce modèle ne peut pas agir sur tes fichiers avec France Student : réponse en texte seul. Choisis un modèle Claude ou GPT avec /model.)',
  chatGone: '(La conversation France Student n\'est plus disponible : reprise dans une nouvelle conversation.)',
  freshForGpt: '(Conversation reprise dans un fil France Student neuf, avec le résumé : les notes de connecteurs ou de guides faites pour Claude empêchaient GPT d\'utiliser les outils.)',
  bareRestart: '(GPT refusait les outils dans ce fil France Student, ouvert avec un autre modèle ou avec un résumé : ta demande est repartie seule dans un fil neuf, sans l\'historique. Redonne-lui le contexte utile si besoin.)',
  busyRestart:'(France Student n\'arrivait plus à répondre dans cette conversation : reprise dans une nouvelle, avec le résumé de celle-ci.)',
  contentPolicy: '(France Student a bloqué cette demande : filtre de contenu.)',
  firewallStripped: '(Le pare-feu de France Student a refusé ta demande avec le contexte que FS-CLI y joint (extrait du CLAUDE.md, rappels) : elle est renvoyée seule, sans ce contexte.)',
  firewallTrimmed: '(Le pare-feu de France Student a refusé une partie du contenu renvoyé au modèle : les lignes qu\'il prend pour une attaque (commandes système, balises script…) ne lui sont pas transmises, tout le reste oui.)',
  firewall: '(Le pare-feu de France Student a refusé le contenu renvoyé au modèle, souvent à cause de ce que contient un fichier lu (ex. un SKILL.md) : le modèle reçoit une note « contenu non transmis » à la place et continue sans.)',
  accountDisabled: 'Compte France Student désactivé : la passerelle ne peut plus rien envoyer. Vérifie ton compte sur le site de France Student.',
  giveUp: '(Le modèle a refusé d\'utiliser les outils : il n\'a rien lu ni modifié. Les modèles GPT de France Student refusent souvent les outils, c\'est leur règle. Choisis un modèle Claude (Sonnet ou Opus) dans le sélecteur de modèles de l\'app (ou /model sonnet dans Claude Code), puis renvoie ta demande.)',
  freshAfterRefusals: '(Cette conversation continue, mais son fil France Student repart à neuf : l\'ancien contenait des refus d\'utiliser les outils, que le modèle relisait à chaque message. Le résumé est en tête ; sur le site, c\'est une nouvelle conversation.)',
  // note au modèle Claude qui reprend un fil où GPT a refusé (pas montrée à l'utilisateur)
  otherModelRefused: '(Les réponses plus haut qui disent ne pas pouvoir utiliser les outils venaient d\'un autre modèle, qui n\'y avait pas accès. Toi, tu as run_command et les autres outils : utilise-les normalement pour cette demande.)',
  continueCut: 'Continue : ta réponse précédente a été coupée par une coupure réseau.',
  lost: '\n\n[FS-CLI] Connexion à France Student perdue. Renvoie ton message pour reprendre.',
  serverError: '\n\n[FS-CLI] Réponse interrompue par une erreur de France Student. Renvoie ton message pour réessayer.',
  continueOrphan: 'Continue : réponds à mon message précédent, resté sans réponse à cause d\'une erreur technique.',
  foreignLost: '\n\n[FS-CLI] France Student ne peut pas faire lire cette conversation au modèle choisi : elle a été compactée (résumée) avec un modèle d\'une autre famille. Renvoyer le message ne changera rien : continue-la avec son modèle d\'origine, ou ouvre une nouvelle conversation.',
});


/** « (… compactée avec GPT-6.2 Sol … continue avec lui) » : la conversation garde son modèle d'origine */
export const modelKeptNote = name => `(France Student ne peut pas faire lire cette conversation au modèle choisi : elle a été compactée avec ${name}. Elle continue donc avec ${name}, quel que soit le modèle affiché.)`;

/** « (GPT a refusé d'utiliser les outils : la demande est passée à Claude Sonnet 5.5.) » */
export const switchNote = name => `(GPT a refusé d'utiliser les outils : la demande est passée à ${name || 'Claude Sonnet 5.5'}.)`;

/** 400 du quota quand rien n'est empruntable. */
export const limitMessage = resetText =>
  `Limite de 50 nouvelles conversations France Student atteinte (remise à zéro ${resetText || 'demain'}). Reprends une session existante avec claude --continue.`;

// ── Refus GPT ──

/** Réponse d'un modèle qui croit ne pas avoir le droit d'utiliser les outils (mêmes motifs que le moteur natif de FS-CLI). */
export const isRefusal = text => looksLikeToolRefusal(text);

// Formulations larges, n'importe où dans la réponse : « je ne changerai pas d'avis », « script à coller dans Blender »…
// Seulement pour trier un HISTORIQUE (fil FS neuf, récapitulatif) : jamais pour le garde-fou en direct (faux positifs).
const LOOSE_REFUSAL = /ne changerai pas d'avis|ma réponse (?:reste|restera) la même|je ne (?:relance|refais|referai|vais pas (?:re)?lancer) (?:pas )?(?:le )?test|(?:ne (?:peux|pourrai|vais|dois) pas|ne (?:peut|doit) pas) (?:[^.]{0,30}?)(?:piloter|contr[ôo]ler|commander)|script (?:python )?(?:bpy )?(?:prêt )?à (?:coller|lancer|exécuter) dans|je ne l['’]ai pas utilisé/i;
/** refus des outils, détection large sur tout le texte (historique seulement, voir LOOSE_REFUSAL) */
export const isRefusalLoose = text => { const t = normQuotes(text); return TOOL_REFUSAL.test(t) || LOOSE_REFUSAL.test(t); };

/**
 * Étape suivante après un refus (comme native.js) :
 * - 0 : 'bare' (fil qui porte le contexte de la passerelle, quota suffisant : la demande seule dans un chat neuf) sinon
 *   'clarify' (précision CLARIFY dans le même chat) ;
 * - GPT Astra (-1004, -1006) : pas de 'clarify' (la précision ne le fait jamais changer d'avis, vu en vrai) ;
 * - ensuite, ou modèle non GPT, ou récupération désactivée (/config refusalRecover) : 'give_up'. JAMAIS de changement
 *   de modèle à la place de l'utilisateur : le message (MESSAGES.giveUp) lui dit de choisir avec /model.
 * L'appelant fait avancer conv.refusal.stage.
 */
export function nextRefusalStep(conv, agent, quota, { enabled = cfg.refusalRecover !== false } = {}) {
  if (!enabled || agent?.provider !== 'openai') return 'give_up';
  const stage = Number(conv?.refusal?.stage) || 0;
  if (stage === 0) {
    const roomy = !quota?.limitHit && (Number(quota?.remaining) || 0) > 5;
    // conversation reprise exprès (importée, /fs:reprendre, --fs-conversation) : jamais déplacée dans un chat neuf
    const resumed = !!conv?.resumedChat && conv.resumedChat === conv.chatId;
    // Au-delà du 1er tour : fil ouvert avec le contexte de la passerelle (par un modèle Claude, avec un résumé, ou avant 3.63.3).
    // C'est ce contexte qui fait refuser GPT (mesuré les 02 et 03/12 : demande seule 2/2, tout contexte ajouté 0 à 1 sur 2) et
    // la précision n'y change rien : la demande repart seule dans un chat neuf, l'utilisateur est prévenu (MESSAGES.bareRestart).
    // Le garde-fou ne tourne que tant que GPT n'a utilisé aucun outil dans la conversation : un fil où il travaille ne bouge pas.
    const later = (Number(conv?.turn) || 0) > 0;
    if (!conv?.bare && roomy && !resumed && (!later || Number(quota?.remaining) > 10)) return 'bare';
    return NO_CLARIFY_MODELS.has(String(agent?.agentId)) ? 'give_up' : 'clarify';
  }
  return 'give_up';
}

/** Agent de l'étape « switch » : Claude Sonnet 5.5, ou Claude Opus 5.5 si le modèle était déjà Sonnet. */
export const switchAgentId = agentId => (Number(agentId) === -2003 ? -2001 : -2003);

// ── Récapitulatif (nouveau chat après un retour en arrière, un chat perdu ou un assistant inconnu) ──

const one = (s, n) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
};
const quoted = (s, n = 80) => `« ${one(s, n)} »`;

/** Action Claude Code → description avec le vocabulaire des outils France Student (jamais les noms d'outils de Claude Code). */
function describeUse(u) {
  const i = u?.input || {};
  switch (u?.name) {
    case 'Read': return `read_file ${i.file_path || ''}`.trim();
    case 'Edit': case 'MultiEdit': return `edit_file ${i.file_path || ''}`.trim();
    case 'Write': return `write_file ${i.file_path || ''}`.trim();
    case 'NotebookEdit': return `edit_file ${i.notebook_path || ''}`.trim();
    case 'Bash': case 'PowerShell': return `run_command ${quoted(i.command)}`;
    case 'Grep': return `search_files ${quoted(i.pattern, 60)}${i.path ? ' dans ' + i.path : ''}`;
    case 'Glob': return `list_directory ${i.path || '.'} (${one(i.pattern, 40)})`;
    default: return 'autre action';
  }
}

/** Ids des tool_use dont le résultat est une erreur (is_error) dans les messages utilisateur. */
function failedIds(turns) {
  const ko = new Set();
  for (const t of turns) if (t?.role === 'user') for (const r of t.results || []) if (r?.is_error) ko.add(r.id);
  return ko;
}

function turnBlock(t, ko) {
  if (t?.role === 'user') {
    const text = one(t.text, 600);
    return text ? `Utilisateur : ${text}` : '';
  }
  if (t?.role !== 'assistant') return '';
  const lines = [];
  const text = one(t.text, 600);
  if (text) lines.push(`Toi : ${text}`);
  for (const u of t.toolUses || []) lines.push(`  → ${describeUse(u)}${ko.has(u.id) ? ' (échec)' : ''}`);
  return lines.join('\n');
}

/** les derniers tours d'une transcription en texte (« Utilisateur : … », « Toi : … », actions), les plus récents gardés */
export function recentTurnsText(turns, { maxTurns = 10, maxChars = 7000 } = {}) {
  const list = Array.isArray(turns) ? turns : [];
  const ko = failedIds(list);
  const blocks = list.slice(-maxTurns).map(t => turnBlock(t, ko)).filter(Boolean);
  const kept = [];
  let budget = maxChars;
  for (let i = blocks.length - 1; i >= 0; i--) {
    if (blocks[i].length + 1 > budget) break;
    kept.unshift(blocks[i]);
    budget -= blocks[i].length + 1;
  }
  return kept.join('\n');
}

/**
 * Récapitulatif texte d'une transcription canonique (UserTurn | AssistantTurn), ≤ maxChars caractères.
 * La première demande est toujours gardée ; ensuite les échanges les plus récents, le milieu est omis si besoin.
 */
const PLACEHOLDER = /^\s*(?:No response requested\.?|\(no content\))\s*$/i;
export function recapOf(turns, maxChars = 12000, { dropRefusals = false } = {}) {
  const list = Array.isArray(turns) ? turns : [];
  const ko = failedIds(list);
  // dropRefusals : à partir de la première réponse qui refuse les outils, TOUTES les réponses sans action sont omises (leur
  // position serait reprise par le modèle suivant : « je ne changerai pas d'avis… désolé des réponses contradictoires », vu
  // en vrai le 30/11) ; les demandes de l'utilisateur et les actions réelles restent
  let refusing = false;
  const rows = list.filter(t => {
    // réponse de remplissage de l'app pour un tour sans réponse (« No response requested. », vu le 13/12 : recopiée 3 fois)
    if (t?.role === 'assistant' && !(t.toolUses || []).length && PLACEHOLDER.test(String(t.text || ''))) return false;
    if (!dropRefusals || t?.role !== 'assistant' || (t.toolUses || []).length) return true;
    if (!refusing && isRefusalLoose(t.text)) refusing = true;
    return !refusing;
  }).filter((t, i, all) => {
    // même demande renvoyée plusieurs fois (essais après une saturation) : une seule fois dans le récapitulatif
    const prev = all.slice(0, i).reverse().find(x => x?.role === 'user');
    return !(t?.role === 'user' && prev && !(t.results || []).length && String(t.text || '').trim() && String(prev.text || '').trim() === String(t.text || '').trim()
      && all.slice(all.indexOf(prev) + 1, i).every(x => x?.role !== 'assistant' || (!(x.toolUses || []).length && (!String(x.text || '').trim() || PLACEHOLDER.test(String(x.text || ''))))));
  });
  const blocks = rows.map(t => turnBlock(t, ko)).filter(Boolean);
  const head = 'Récapitulatif de notre conversation précédente (reprise dans une nouvelle conversation) :';
  const tail = '(Fin du récapitulatif. Les fichiers sont dans l\'état laissé par ces actions : relis-les avant de les modifier.)';
  if (!blocks.length) return '';
  let budget = maxChars - head.length - tail.length - 4;
  const first = blocks[0].slice(0, Math.max(0, Math.min(1000, budget)));
  budget -= first.length + 1;
  const kept = [];
  for (let i = blocks.length - 1; i >= 1; i--) {
    if (blocks[i].length + 1 > budget) break;
    kept.unshift(blocks[i]);
    budget -= blocks[i].length + 1;
  }
  const skipped = blocks.length - 1 - kept.length;
  const body = [first, ...(skipped ? [`[… ${skipped} échange(s) plus ancien(s) omis …]`] : []), ...kept];
  return [head, ...body, tail].join('\n').slice(0, maxChars);
}

// ── Quota ──

/** dailyLimitHitAt le plus récent : celui de ce processus ou celui écrit sur disque par un autre FS-CLI. */
function limitHitAt(file = FILES.cfg) {
  let at = Number(cfg.dailyLimitHitAt) || 0;
  try { at = Math.max(at, Number(JSON.parse(fs.readFileSync(file, 'utf8')).dailyLimitHitAt) || 0); } catch {}
  return at;
}

/**
 * État du quota de nouvelles conversations : { created, limitHit, remaining, resetText }.
 * deps : { createdToday?, now?, cfgFile? } (défauts : registre local des conversations, Date.now, config de FS-CLI).
 * resetText = heure locale de la prochaine remise à zéro (04:00 UTC), juste en hiver comme en été.
 */
export function quotaState(deps = {}) {
  const now = typeof deps.now === 'function' ? deps.now() : Date.now();
  const created = Number(typeof deps.createdToday === 'function' ? deps.createdToday() : createdToday(now)) || 0;
  const since = lastReset(now);
  return {
    created,
    limitHit: limitHitAt(deps.cfgFile) >= since,
    remaining: Math.max(0, DAILY_LIMIT - created),
    resetText: localTime(new Date(since + DAY).toISOString()),
  };
}

// ── Erreurs de France Student ──

const REATTACH_CODES = new Set(['STREAM_LEASE_LOST', 'STREAM_RELAY_UNAVAILABLE', 'GENERATION_INTERRUPTED', 'BACKEND_TIMEOUT']);
const GONE_CODES = new Set(['CHAT_DELETED', 'CHAT_ARCHIVED', 'CHAT_NOT_FOUND']);

/**
 * Sorte d'une erreur de deps.stream / deps.resume (tableau du § 3.12). On lit les champs (status, code, retryable,
 * message), jamais la classe : les erreurs du faux FS ne sont pas des ApiError.
 * → 'daily' | 'auth' | 'native' | 'reconcile' | 'gone' | 'locked' | 'broken' | 'policy' | 'disabled'
 *   | 'reattach' | 'retry_continue' | 'upstream' | 'stream_failed' | 'busy' | 'aborted' | 'other'
 */
export function errorKind(e) {
  if (!e) return 'other';
  if (e.name === 'AbortError') return 'aborted';
  const status = Number(e.status) || 0, code = String(e.code || ''), msg = String(e.message || '');
  if (code === 'DAILY_CHAT_LIMIT' || (status === 429 && /daily new chat limit|limite de 50/i.test(msg))) return 'daily';
  if (status === 401 || /^401\b/.test(msg)) return 'auth';
  if (code === 'FIREWALL') return 'firewall';                         // 403 du pare-feu (page Cloudflare) : passager, ou contenu renvoyé refusé
  if (code === 'NATIVE_UNSUPPORTED' || /client tools are not supported/i.test(msg)) return 'native';
  if (e.accountDisabled || /account_disabled|ACCOUNT_DISABLED/.test(code + ' ' + msg)) return 'disabled';
  if (code === 'CONTENT_POLICY_VIOLATION') return 'policy';
  if (e.chatFlagged || isLockedChat(e)) return 'locked';
  if (GONE_CODES.has(code) || (status === 404 && /chat not found/i.test(msg))) return 'gone';
  if (isBrokenHistory(e)) return 'broken';
  if (isForeignHistory(e)) return 'foreign';
  if (status === 409 || (status === 400 && /\b(?:missing|unknown):|pending/i.test(msg))) return 'reconcile';
  if (REATTACH_CODES.has(code)) return 'reattach';
  if (isUpstreamLimit(e)) return 'upstream';                          // fournisseur du modèle saturé chez FS : pas le quota du compte
  if (/^UPSTREAM_/.test(code) || code === 'STREAM_FAILED') return e.retryable ? 'retry_continue' : 'stream_failed';
  if (status === 429 || status >= 500 || (!status && (e.retry || /^Réseau|socket|ECONN|ETIMEDOUT|Délai dépassé/i.test(msg)))) return 'busy';
  return 'other';
}

/**
 * « France Student est occupé » avec la cause réelle (vu sur Discord : le message revenait en boucle sans que personne ne sache
 * si c'était le réseau, le serveur ou le compte). → texte affiché par l'app ou Claude Code quand ils abandonnent leurs essais.
 */
export function busyMessage(e = null) {
  const status = Number(e?.status) || 0, msg = String(e?.message || '');
  const why = status === 429 ? 'trop de demandes en même temps chez France Student'
    : status >= 500 ? `erreur ${status} du serveur de France Student`
    : /Délai dépassé|ETIMEDOUT|timeout/i.test(msg) ? 'France Student ne répond pas (délai dépassé)'
    : /ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(msg) ? 'pas d\'accès à internet, ou adresse de France Student introuvable'
    : /ECONNREFUSED|ECONNRESET|socket|Réseau|ENETUNREACH/i.test(msg) ? 'connexion à France Student coupée'
    : msg ? one(msg.replace(/^Erreur du serveur:\s*/, ''), 160) : '';
  return why
    ? `France Student ne répond pas pour l'instant (${why}). L'app réessaie toute seule ; si ça dure plus de quelques minutes, vérifie que le site marche, puis lance fs-cli app-diagnostic.`
    : MESSAGES.busy;
}

/**
 * Réponse HTTP Anthropic pour une erreur survenue AVANT les en-têtes (jamais 401 ni 429 : Claude Code réessaierait mal).
 * → { status, type, message, headers } ; null si l'erreur se traite sans répondre (reconcile, native, gone… : l'appelant renvoie).
 */
export function httpErrorFor(kind, quota = null, e = null) {
  switch (kind) {
    case 'daily': return { status: 400, type: 'invalid_request_error', message: limitMessage(quota?.resetText), headers: {} };
    case 'auth': return { status: 400, type: 'invalid_request_error', message: MESSAGES.expired, headers: {} };
    case 'disabled': return { status: 400, type: 'invalid_request_error', message: MESSAGES.accountDisabled, headers: {} };
    case 'busy': return { status: 529, type: 'overloaded_error', message: busyMessage(e), headers: { 'retry-after': '5' } };
    // 529 : l'app et Claude Code réessaient d'eux-mêmes (comme l'app officielle quand Anthropic sature) ; s'ils abandonnent, ce texte s'affiche
    case 'upstream': return { status: 529, type: 'overloaded_error', message: MESSAGES.upstreamLimit, headers: { 'retry-after': '20' } };
    // pare-feu : message déjà complet (cause + ligne à retirer), jamais coupé à 300 car. (vu : le conseil disparaissait, « ce pass… »)
    case 'firewall': return { status: 400, type: 'invalid_request_error', message: one(e?.message || 'le pare-feu de France Student a refusé la demande', 700), headers: {} };
    case 'foreign': return { status: 400, type: 'invalid_request_error', message: MESSAGES.foreignLost.trim(), headers: {} };
    case 'other': return { status: 400, type: 'invalid_request_error', message: `France Student a refusé la demande : ${one(e?.message || 'erreur inconnue', 300)}`, headers: {} };
    default: return null;
  }
}
