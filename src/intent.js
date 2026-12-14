// Compréhension des demandes en langage naturel : l'utilisateur parle normalement,
// le CLI déclenche la bonne fonction (équipe d'agents, comparaison de modèles, mémoire, quota…)
// sans qu'il ait à connaître les commandes. Fonction pure : aucune action ici, seulement une décision.

import fs from 'node:fs';
import { connectorRequest } from './connectors.js';
import { installRequest } from './mcpcatalog.js';

/** Chemins du message (entre guillemets, ou non : « C:\…\test multi agent » est prolongé mot par mot tant que le dossier existe sur le disque),
 *  remplacés par `mark(chemin)` : un nom de dossier n'est jamais lu comme une demande (« multi agent » ≠ équipe d'agents). */
export function shieldPaths(text, mark) {
  const s = String(text || '').replace(/["«]\s*(?:[A-Za-z]:[\\/]|\\\\|~?\/)[^"»\n]*["»]/g, m => mark(m));
  const re = /(?:[A-Za-z]:)?(?:[\\/][^\\/\s"'»]+)+[\\/]?/g;
  let out = '', last = 0, m;
  while ((m = re.exec(s))) {
    let best = m[0], acc = m[0];
    const words = s.slice(m.index + m[0].length).match(/^(?: [^\s"'»]+){1,6}/)?.[0] || '';
    for (const w of words.match(/ [^ ]+/g) || []) {                    // le plus long chemin qui existe vraiment
      acc += w;
      try { if (fs.existsSync(acc)) best = acc; } catch {}
    }
    out += s.slice(last, m.index) + mark(best);
    last = m.index + best.length;
    re.lastIndex = last;
  }
  return out + s.slice(last);
}

const NUM = { un: 1, une: 1, deux: 2, trois: 3, quatre: 4, cinq: 5, six: 6, sept: 7, huit: 8 };
const NUM_RE = '(\\d+|un|une|deux|trois|quatre|cinq|six|sept|huit)';
const AGENT_RE = '(?:sous[- ]?agents?|subagents?|agents?|ia|bots?|workers?)';

// « agents » suivi d'un complément = des personnes du sujet (agents immobiliers, agents de sécurité…), pas des agents qui travaillent
const NOT_WORKERS = `(?!\\s+(?:immobili\\w*|commerci\\w*|secrets?|sp[ée]ciaux|de\\s+(?:s[ée]curit[ée]|voyages?|nettoyage|police|joueurs?|ma[iî]trise|change|service|accueil|entretien|terrain|circulation|la\\s|l['’])|d['’](?!ia\\b)|du\\s|des\\s))`;
// « avec plusieurs agents », « utilise 3 agents », « des sous-agents », « en équipe », « multi-agents »
const SUB_AGENTS = /\bsous[- ]?agents?\b/i;
// UN seul sous-agent (« lance un sous-agent pour… », « avec l'outil Agent ») : la passerelle de l'app en lance un vrai (vu le 12/12 au
// banc : « Rien à répartir entre plusieurs agents… » au lieu du sous-agent demandé). Le terminal, lui, le traite en /team à un agent.
const ONE_SUB_AGENT = /\b(?:un|1|le|ce|ton|mon|a|one)\s+sous[- ]?agent\b(?!s)|\boutil\s+agent\b/i;
export const isOneSubAgent = text => { const s = String(text || '').slice(0, 600); return ONE_SUB_AGENT.test(s) && !/\bsous[- ]?agents\b|\bagents\b/i.test(s); };
const TEAM_PATTERNS = [
  // pas « un agent » (souvent ce qu'on veut coder), ni « pour des agents immobiliers » : les agents doivent être l'outil du travail
  new RegExp(`\\b(?:avec|utilis\\w*|lance[rz]?|via|par|en|prends?|emploie[rz]?|gr[âa]ce\\s+[àa]|mets?)\\s+(plusieurs|des|quelques|\\d+|deux|trois|quatre|cinq|six|sept|huit)\\s+${AGENT_RE}\\b${NOT_WORKERS}`, 'i'),
  /\bmulti[- ]?agents?\b/i,
  // « délègue ça à des agents », « délègue la relecture à 3 agents », « répartis le travail entre plusieurs agents »
  new RegExp(`\\b(?:d[ée]l[èeé]gu\\w*|r[ée]parti\\w*|confie[rz]?|distribu\\w*)\\b[^.?!\\n]{0,80}?\\s(?:[àa]|aux|entre)\\s+(?:plusieurs|des|quelques|\\d+|deux|trois|quatre|cinq|six|sept|huit)\\s+${AGENT_RE}\\b${NOT_WORKERS}`, 'i'),
  // « en équipe », « avec une équipe (d'agents) », « une équipe d'agents » ; pas « ajoute une équipe dans le modèle de données »
  new RegExp(`\\ben\\s+équipe\\b|\\bavec\\s+(?:une|ton|ta|mon|ma)\\s+équipe(?:\\s+d['e]\\s*${AGENT_RE})?\\s*(?:[.!,;]|$)|\\b(?:une|ton|ta)\\s+équipe\\s+d['e]\\s*${AGENT_RE}\\b`, 'i'),
  SUB_AGENTS,
];
const NO_TEAM = /\b(sans|pas d['e]|aucun)\s*(sous[- ]?)?agents?\b|\bseul\b/i;
const PARALLEL = /\ben\s+parall[eè]le\b|\ben\s+même\s+temps\b|\bsimultan[ée]ment\b|\ble\s+plus\s+vite\b|\brapidement\b/i;
const SEQUENTIAL = /\b(à|a)\s+la\s+suite\b|\bl['’]un\s+après\s+l['’]autre\b|\bdans\s+(la\s+)?même\s+conv/i;
const REVIEW = /\b(relis|relire|relecture|review|fais\s+(une\s+)?revue|contr[ôo]le\s+qualit[ée])\b/i;

// connecteurs à retirer autour de la consigne « agents » pour garder une tâche propre
const CLAUSE = new RegExp(
  `[,;]?\\s*(?:et\\s+)?(?:en\\s+)?(?:utilis\\w*|prends?|lance[rz]?|avec|fais[- ]le\\s+avec|mets?|emploie[rz]?|grâce\\s+à|via|par|[àa]|aux|entre)?\\s*` +
  `(?:plusieurs|des|quelques|${NUM_RE.slice(1, -1)})?\\s*(?:${AGENT_RE}\\b${NOT_WORKERS}|multi[- ]?agents?|une\\s+équipe(?:\\s+d['e]\\s*${AGENT_RE})?|en\\s+équipe)` +
  `(?:\\s+(?:en\\s+parall[eè]le|en\\s+même\\s+temps|simultanément|à\\s+la\\s+suite))?` +
  `(?:\\s+pour\\s+(?:le|la|les|ça|cela)\\s+faire)?`, 'gi');                     // « lance 3 agents pour le faire »

function agentCount(text) {
  const m = text.match(new RegExp(`\\b${NUM_RE}\\s+${AGENT_RE}\\b${NOT_WORKERS}`, 'i'));
  if (!m) return null;
  const n = /^\d+$/.test(m[1]) ? parseInt(m[1], 10) : NUM[m[1].toLowerCase()];
  return n >= 2 && n <= 8 ? n : null;
}

const MODELS = /\b(gpt[- ]?\S*|claude\S*|gemini\S*|mistral\S*|deepseek\S*|grok\S*|llama\S*|qwen\S*)\b/gi;

// ── Garde-fous : une demande de développement ordinaire part au modèle, jamais détournée vers une commande ──
// (« combien de requêtes SQL fait getUsers ? » n'est pas /usage, « résume la session de debug dans notes.md » n'est pas /compact)
const FILE_NAME = /\b[\w-]+\.(?:m?js|cjs|jsx|tsx?|py|md|json|txt|html?|css|scss|less|java|go|rs|rb|php|c|cpp|h|hpp|cs|sh|ps1|bat|ya?ml|toml|ini|env|sql|vue|svelte|kt|swift|lua|xml|csv|lock|cfg|conf|log|ipynb|dart)\b/i;
// identifiant de code : `code`, camelCase, PascalCase composé, snake_case, appel(), CONSTANTE suivie de « reste / vaut / = »
const CODE_ID = /`[^`]+`|\b[a-z]+[A-Z][A-Za-z0-9]*\b|\b[A-Z][a-z0-9]+[A-Z][A-Za-z0-9]*\b|\b[A-Za-z][A-Za-z0-9]*_[A-Za-z0-9_]+\b|\b\w+\(\)|\b[A-Z][A-Z0-9]+\b(?=\s+(?:reste|vaut|est|=|doit))/;
// un 2e verbe d'action (« … et relance le serveur ») : la phrase demande aussi un travail
const SECOND_ACTION = /(?:\bet\b|\bpuis\b|\bensuite\b|\bapr[eè]s\b|[,;:])\s+(?:(?:tu|stp|svp|aussi|ensuite|puis)\s+)*(?:re)?(?:lance[rsz]?|d[ée]marre[rsz]?|fai[st]|faire|cr[ée]e[rsz]?|corrige[rsz]?|ajoute[rsz]?|modifie[rsz]?|mets?|mettre|installe[rsz]?|ex[ée]cute[rsz]?|teste[rsz]?|lis|lire|[ée]cri[st]|[ée]crire|supprime[rsz]?|efface[rsz]?|change[rsz]?|remplace[rsz]?|d[ée]ploie[rsz]?|compile[rsz]?|build|g[ée]n[èe]re[rsz]?|v[ée]rifie[rsz]?|ouvre[sz]?|ouvrir|applique[rsz]?|code[rsz]?|impl[ée]mente[rsz]?|commit\w*|pousse[rsz]?|push|nettoie[rsz]?|d[ée]place[rsz]?|renomme[rsz]?|copie[rsz]?|envoie[rsz]?|explique[rsz]?|montre[rsz]?|affiche[rsz]?|r[ée]pare[rsz]?|refactor\w*|optimise[rsz]?|update)\b/i;
/** la phrase parle de code (nom de fichier, identifiant) : à laisser au modèle */
function codey(head) { return FILE_NAME.test(head) || CODE_ID.test(head.replace(MODELS, ' ').replace(/chatgpt/gi, ' ')); }

/**
 * Décide si la phrase de l'utilisateur doit déclencher une fonction du CLI.
 * @returns {null | { cmd: string, arg: string, label: string, then?: string, duelModel?: string }}
 */
export function detectIntent(raw) {
  const text = String(raw || '').trim();
  if (!text || text.startsWith('/') || text.startsWith('!')) return null;
  // l'intention est dans la demande, pas dans un long collage ni dans un chemin (« C:\…\test multi agent » n'est pas une demande d'équipe)
  const head = shieldPaths(text.slice(0, 600), () => ' ');
  const isQuestion = /\?\s*$/.test(head.split('\n')[0]);

  // ── connecteur : « ajoute le connecteur https://mcp.notion.com/mcp » (même phrase que dans l'app Claude, src/connectors.js)
  const con = connectorRequest(text);
  if (con) return { cmd: '/connecteur', arg: `ajouter ${con.name} ${con.url}`, label: `ajouter le connecteur « ${con.name} » (terminal, VS Code et app Claude)` };
  // ── MCP par son nom : « installe le MCP de Roblox Studio » (src/mcpcatalog.js, même phrase que dans l'app Claude)
  const ins = installRequest(text);
  if (ins?.kind === 'local') return { cmd: '/connecteur', arg: `installer ${ins.entry.id}`, label: `installer ${ins.entry.label} (terminal, VS Code, app Claude et Claude Code)` };
  if (ins?.kind === 'remote') return { cmd: '/connecteur', arg: `ajouter ${ins.name} ${ins.url}`, label: `ajouter le connecteur « ${ins.label} » (connexion à ton compte si besoin)` };
  if (ins?.kind === 'inconnu') return { cmd: '/connecteur', arg: 'catalogue', label: 'MCP installables par une phrase' };

  // ── mémoire : « retiens que… », « souviens-toi que… », « n'oublie pas que… »
  const mem = head.match(/^(?:s['’]il te pla[iî]t,?\s*)?(?:retiens|m[ée]morise|souviens[- ]toi|rappelle[- ]toi|n['’]oublie\s+pas|note\s+bien)\s*(?:bien\s*)?(?:que|qu['’]|:|de|d['’])?\s*([\s\S]+)/i);
  if (mem && mem[1].trim().length >= 3 && !text.includes('\n') && head.length <= 200 && !SECOND_ACTION.test(mem[1])) {   // « retiens que … et relance le serveur » : un travail aussi → au modèle
    return { cmd: '/remember', arg: mem[1].trim().replace(/[.!]+$/, ''), label: 'je retiens cette information (mémoire du dossier)' };
  }

  // ── extension de l'éditeur : « installe l'extension vs code », « mets fs-cli dans cursor »
  if (head.length < 140 && /\b(install\w*|ajoute|mets?|active)\b/i.test(head) && /\b(extension|vs ?code|vscode|cursor|windsurf|antigravity)\b/i.test(head)
      && /\bfs-?cli\b|\bfrance\s*student\b|\bpanneau\b|\bl['’]extension\s+(?:vs ?code|vscode|cursor|windsurf|antigravity)\b|^\s*(?:installe|ajoute|mets?)\s+l['’]extension\s*$/i.test(head)
      && !/\b(npm|pip|package|paquet|librairie|biblioth[eè]que|prettier|eslint|python|copilot)\b/i.test(head)) {
    return { cmd: '/vscode', arg: '', label: 'installer l\'extension FS-CLI dans ton éditeur' };
  }

  // ── projet France Student : « travaille dans mon projet Marketing », « passe sur le projet X »
  const proj = head.match(/^(?:on\s+)?(?:travaille|bosse|parle|passe|va|mets[- ]toi|continue)\s+(?:dans|sur)\s+(?:le|mon)\s+projet\s+(?:fs\s+|france\s*student\s+)?[«"']?\s*([^«»"'\n]{2,60}?)\s*[»"']?\s*[.!]?$/i);
  if (proj && !text.includes('\n')) return { cmd: '/projet', arg: proj[1].trim(), label: `travailler dans ton projet France Student « ${proj[1].trim()} »` };

  // ── quota / conversations restantes
  if (/\b(combien|reste[- ]?t[- ]?il|il\s+me\s+reste|mon\s+quota|ma\s+limite|mon\s+budget|ma\s+consommation)\b/i.test(head)
      && /\b(conv\w*|chats?|messages?|requ[êe]tes?|quota|limite|budget|cr[ée]dits?|consomm\w*)\b/i.test(head) && head.length < 160
      && !codey(head) && !SECOND_ACTION.test(head)
      && !/\b(sql|http|api|bdd|base\s+de\s+donn[ée]es|serveur|fonction|m[ée]thode|endpoint|route|table|composant|classe|requ[êe]tes?\s+(?:faites|envoy[ée]es)\s+par)\b/i.test(head)) {
    return /\bconv\w*|chats?\b/i.test(head)
      ? { cmd: '/chats', arg: '', label: 'tes conversations du jour' }
      : { cmd: '/usage', arg: '', label: 'ta consommation' };
  }
  // ── contexte
  if (/\b(contexte|m[ée]moire\s+de\s+la\s+conv\w*)\b/i.test(head) && /\b(plein|rempli|o[ùu]\s+en\s+est|combien|taille|niveau|reste)\b/i.test(head) && head.length < 160 && !codey(head) && !SECOND_ACTION.test(head)) {
    return { cmd: '/context', arg: '', label: 'état du contexte' };
  }
  // ── jeton de l'extension Playwright collé tel quel : enregistré localement, JAMAIS envoyé au modèle
  if (/PLAYWRIGHT_MCP_EXTENSION_TOKEN\s*=\s*["']?[\w-]{16,}/.test(text) && text.length < 300) {
    return { cmd: '/navigateur', arg: `chrome ${text}`, label: 'jeton de l\'extension Chrome (gardé sur ton PC)' };
  }
  // ── retour en arrière : « reviens en arrière », « annule tout ce que tu as fait »
  if (head.length < 90 && /^(?:stp\s+|s['’]il te pla[iî]t\s+)?(?:reviens\s+en\s+arri[eè]re|retour\s+en\s+arri[eè]re|annule\s+(?:tout\s+)?(?:ce\s+que\s+tu\s+as\s+fait|tes\s+(?:derni[eè]res\s+)?modif\w*|les\s+modif\w*)|d[ée]fais\s+(?:tout|tes\s+modif\w*))(?:\s+(?:stp|svp|s['’]il\s+te\s+pla[iî]t))?\s*[.!]*$/i.test(head)) {
    return { cmd: '/rewind', arg: '', label: 'retour en arrière sur les fichiers' };
  }
  // ── nouvelle conversation / compactage
  if (head.length < 80 && /^(?:on\s+)?(?:ouvre\s+une\s+|commence\s+une\s+|d[ée]marre\s+une\s+)?nouvelle\s+(conv\w*|discussion|session)\s*[.!]?$|^(?:on\s+)?repar[st]\s+(?:de|à)\s+z[ée]ro\s*[.!]?$/i.test(head)) {
    return { cmd: '/new', arg: '', label: 'nouvelle conversation' };
  }
  // la phrase entière est la demande (« compacte la conversation ») : « résume la session de debug dans notes.md » part au modèle
  if (head.length < 120 && !isQuestion && /^(?:stp\s+|s['’]il te pla[iî]t,?\s+)?(?:compacte|r[ée]sume)\s+(?:la|cette|notre|ta|le)\s+(?:conv\w*|discussion|session|contexte)(?:\s+(?:actuelle|en\s+cours))?(?:\s+(?:stp|svp|s['’]il\s+te\s+pla[iî]t))?\s*[.!]*$/i.test(head)) {
    return { cmd: '/compact', arg: '', label: 'résumé de la conversation puis suite dans une nouvelle' };
  }

  // ── comparaison de modèles : « compare gpt et claude sur… », « demande à deux modèles… »
  const models = [...head.matchAll(MODELS)].map(m => m[1]);
  // sans nom de modèle d'IA, « modèles » doit clairement désigner des IA (« demande à deux modèles », « deux modèles d'IA ») :
  // « compare les deux modèles Django Article et Comment » est une question de code (et /compare ouvre 2 conversations)
  if (/\b(compare[rz]?|comparaison|deux\s+mod[eè]les|2\s+mod[eè]les|plusieurs\s+mod[eè]les|avis\s+de\s+deux)\b/i.test(head)
      && (models.length >= 1 || (/mod[eè]les/i.test(head) && /\b(?:ia|ai|llm|demande|pose|avis|r[ée]ponses?)\b|mod[eè]les\s+d['’]\s*(?:ia|intelligence)/i.test(head)))
      && !text.includes('\n') && head.length <= 300 && !codey(head)) {
    const question = text
      .replace(/^(?:compare[rz]?|fais\s+une\s+comparaison)\s+(?:les\s+r[ée]ponses\s+)?(?:de\s+|d['’]\s*|entre\s+)?/i, '')
      .replace(MODELS, '').replace(/^\s*(?:et|vs\.?|contre|,)?\s*(?:et|vs\.?|contre|,)?\s*/i, '')
      .replace(/^(?:sur|pour|à\s+propos\s+de|:)\s*/i, '')
      .replace(/\b(?:demande|pose)\s+(?:la\s+question\s+)?à\s+(?:deux|2|plusieurs)\s+mod[eè]les\s*:?\s*/i, '').trim();
    if (question.length >= 3) return { cmd: '/compare', arg: question, label: `comparaison de deux modèles${models[1] || models[0] ? ' (' + models.join(' / ') + ')' : ''}`, duelModel: models[models.length - 1] || null };
  }

  // ── équipe d'agents : « fais ce site avec plusieurs agents », « utilise 3 agents en parallèle »
  const team = detectTeam(text, { head });
  if (team) {
    const { agents: n, mode, review, task } = team;
    const arg = [n ? `-n ${n}` : '', mode === 'pool' ? '--pool' : mode === 'same' ? '--same' : '', review ? '--review' : '', task].filter(Boolean).join(' ');
    const label = `équipe ${n ? 'de ' + n + ' agents' : "d'agents"}${mode === 'pool' ? ' en parallèle' : mode === 'same' ? ' à la suite' : ''}${review ? ' + relecture' : ''}`;
    return { cmd: '/team', arg, label, team };   // team : options déjà lues (contexte de l'éditeur ajouté sans être relu comme options)
  }
  return null;
}

/**
 * Demande d'équipe d'agents dans une phrase (« fais ce site avec plusieurs agents », « lance 3 agents pour améliorer mon
 * site ») → { agents: n|null, mode: 'pool'|'same'|null, review, task } où task est la demande SANS la consigne d'agents
 * (« améliore mon site ») ; null sinon. Partagée par le CLI (/team) et la passerelle de l'app Claude.
 */
export function detectTeam(raw, { head = null } = {}) {
  const text = String(raw || '').trim();
  if (!text || text.startsWith('/') || text.startsWith('!')) return null;
  head ??= shieldPaths(text.slice(0, 600), () => ' ');
  if (/\?\s*$/.test(head.split('\n')[0]) || NO_TEAM.test(head) || !TEAM_PATTERNS.some(r => r.test(head))) return null;
  const kept = [];                                                      // chemins mis de côté : « multi agent » dans un nom de dossier n'est pas retiré
  const shield = shieldPaths(text, m => `\u0000${kept.push(m) - 1}\u0000`);
  const task = shield.replace(/\(\s*(?:avec\s+)?(?:l['’]\s*)?outil\s+(?:agent|task)\s*\)/gi, ' ').replace(CLAUSE, ' ').replace(/\s{2,}/g, ' ').replace(/\s+([,.;!])/g, '$1').replace(/^[\s,;.]+|[\s,;]+$/g, '').trim()
    // « délègue ça à 3 agents : refais le README » → « refais le README » ; « délègue la relecture du site à des agents » → « la relecture du site »
    .replace(/^(?:d[ée]l[èeé]gu\w*|r[ée]parti\w*|confie[rz]?|distribu\w*)\s+(?:(?:ça|cela|ce\s+travail|cette\s+t[âa]che|le\s+travail|la\s+t[âa]che)(?=[\s:,]|$)\s*)?[:,]?\s*/i, '')
    .replace(/^(?:pour|afin\s+d['’]?e?)\s+/i, '')                           // « lance 3 agents pour améliorer mon site » → « améliorer mon site »
    .replace(/\u0000(\d+)\u0000/g, (_, i) => kept[Number(i)]);
  if (task.length < 6) return null;
  return { agents: agentCount(head), mode: PARALLEL.test(head) ? 'pool' : SEQUENTIAL.test(head) ? 'same' : null, review: REVIEW.test(head), task };
}

/**
 * Message d'une ligne qui commence par « / » : commande du CLI, ou chemin absolu à traiter comme du texte
 * (Mac/Linux : « /Users/moi/app/server.js plante », dossier glissé dans le terminal) ? Windows : inchangé (chemins en C:\…).
 */
export function isSlashCommand(t, { win = process.platform === 'win32', exists = p => fs.existsSync(p), known = () => false } = {}) {
  const s = String(t || '');
  if (!s.startsWith('/') || s.includes('\n')) return false;
  if (win) return true;
  const first = s.split(/\s+/)[0];
  if (first.length < 2) return true;
  if (first.slice(1).includes('/')) return false;                     // aucune commande ne contient un 2e « / »
  if (known(first)) return true;
  try { return !exists(first); } catch { return true; }                // « /tmp » : un dossier qui existe → c'est un chemin
}

/** URL(s) http(s) citées dans la demande : leur contenu est joint automatiquement (le modèle n'a pas d'accès web direct). */
export function urlsIn(text) {
  return [...new Set((String(text || '').match(/https?:\/\/[^\s<>"')\]]+/gi) || []).map(u => u.replace(/[.,;:!?]+$/, '')))].slice(0, 2);
}
