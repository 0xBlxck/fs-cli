// Recherche web de France Student : proposée à GPT seulement quand la demande en a besoin.
// Mesuré sur les tests du 02/12/2026 : GPT 6.2 Sol lançait une recherche web dans 58 réponses sur 97 alors qu'aucune
// demande n'en avait besoin (« node --version »…), ce qui multipliait la sortie par 2 à 7 (180 à 717 tokens contre 82 à 111)
// et rallongeait l'attente. Claude n'en a lancé aucune sur 25 : il garde la recherche web telle quelle.
// Rien n'est caché ni contourné : c'est le même interrupteur que le globe du site, posé demande par demande.

// \b de JavaScript ne connaît pas les lettres accentuées (« actualité » ne finirait jamais un mot) : limite de mot Unicode
const L = String.raw`[\p{L}\p{N}_]`;
const BOUND = `(?:(?<=${L})(?!${L})|(?<!${L})(?=${L}))`;
const uni = re => new RegExp(re.source.replace(/\\b/g, BOUND), 'iu');

// demande explicite de ne pas chercher : prime sur tout le reste
const NO_WEB = [
  /\bsans\s+(?:faire\s+(?:de\s+|une\s+)?|aucune\s+)?(?:recherches?|chercher|internet|(?:le\s+)?web)\b/,
  /\b(?:pas|aucune?|ni)\s+(?:de\s+)?recherches?\s+(?:sur\s+)?(?:(?:le|l['’])\s*)?(?:web|internet|en ligne)\b/,
  /\bne\s+(?:cherche|va|regarde)\s+pas\s+(?:sur\s+)?(?:(?:le|l['’])\s*)?(?:web|internet|google|en ligne)\b/,
  /\bwithout\s+(?:a\s+|any\s+)?(?:web\s+|internet\s+|online\s+)?(?:search(?:ing)?|browsing|looking\s+(?:it\s+)?up)\b/,
  /\b(?:don['’]?t|do\s+not|no)\s+(?:web\s+|internet\s+|online\s+)?(?:search(?:ing)?|browsing|browse|look\s+it\s+up)\b/,
].map(uni);

// adresse web publique (pas une adresse locale) : le modèle peut avoir besoin de la lire
const PUBLIC_URL = uni(/\bhttps?:\/\/(?!(?:localhost|127\.|0\.0\.0\.0|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|\[::1\]))[^\s)>\]]+|\bwww\.[a-z0-9-]+\.[a-z]{2,}/);

const NEEDS_WEB = [
  // demande explicite
  /\b(?:sur|via|dans)\s+(?:(?:le|l['’])\s*)?(?:web|internet|net)\b/,
  /\brecherches?\s+(?:sur\s+(?:(?:le|l['’])\s*)?)?(?:web|internet)\b/,
  /\b(?:cherch|trouv|regard|vérifi|verifi|consult|renseign)\w*[^.?!\n]{0,40}\ben\s+ligne\b(?!\s+(?:de\s+commande|\d))/,
  /\b(?:cherch|recherch|regard|tap|vérifi|verifi|search|look)\w*[^.?!\n]{0,30}\b(?:sur|on|in|with)\s+(?:google|bing|duckduckgo|github|npm|pypi|stack\s?overflow|reddit|wikip[ée]dia|le\s+site|la\s+doc(?:umentation)?)\b/,
  /\bgoogl(?:e[- ]le|e\s+it|er|ise|ize)\b/,
  /\bweb\s?search\b|\bsearch\s+(?:the\s+)?(?:web|internet|online)\b|\bbrowse\s+the\s+(?:web|internet)\b|\blook\s+(?:it\s+|this\s+)?up\s+online\b/,
  // fraîcheur : ce que le modèle ne peut pas savoir de lui-même
  /\b(?:dernières?|nouvelle|latest|newest)\s+(?:versions?|releases?|mises?\s+à\s+jour|sorties?)\b/,
  /\bversions?\s+(?:la\s+plus\s+récente|actuelle|stable\s+actuelle)\b|\bcurrent\s+(?:stable\s+)?version\s+of\b/,
  /\b(?:date\s+de\s+sortie|quand\s+sort|est(?:-il|-elle)?\s+sortie?s?|vient\s+de\s+sortir|release\s+date)\b/,
  /\b(?:actualités?|actus?|news|dernières\s+nouvelles|infos?\s+du\s+jour)\b/,
  /\b(?:aujourd['’]hui|cette\s+semaine|ce\s+mois-ci|today|this\s+week|right\s+now)\b/,
  /\b(?:en|depuis|de|pour|in|since|for|of)\s+202[5-9]\b/,
  /\b(?:quel|quelle|combien|c['’]est\s+quoi)\b[^.?!\n]{0,30}\b(?:prix|tarifs?|co[uû]te?)\b|\b(?:prix|tarifs?|pricing)\s+(?:actuels?|du\s+jour|aujourd)|\bhow\s+much\s+(?:does|is|do)\b|\bcurrent\s+price\b/,
  /\bcours\s+(?:du|de\s+la|de\s+l['’]|des)\s*(?:bitcoin|btc|eth(?:ereum)?|bourse|actions?|euro|dollar|or)\b|\bbourse\b|\bstock\s+price\b/,
  /\b(?:météo|meteo|weather|forecast)\b/,
  /\b(?:scores?|résultats?)\s+(?:du|de\s+la|des)\s+(?:match|matchs|finale|élections?|elections?)\b/,
  /\b(?:doc(?:umentation)?s?\s+officielles?|official\s+(?:docs|documentation))\b/,
  /\b(?:avec|cite|cites|citer|donne|mets|ajoute)\s+(?:\S+\s+){0,2}sources\b|\bwith\s+sources\b/,
].map(uni);

/** La demande a-t-elle besoin du web ? (texte tapé par l'utilisateur, sans le contexte joint par FS-CLI) */
export function needsWeb(text) {
  const s = String(text ?? '');
  if (!s.trim()) return false;
  if (NO_WEB.some(re => re.test(s))) return false;
  return PUBLIC_URL.test(s) || NEEDS_WEB.some(re => re.test(s));
}

/**
 * Recherche web autorisée pour CETTE demande ?
 * on : réglage « recherche web » (cfg.webSearch, --fs-web) ; auto : pour GPT, seulement si la demande en a besoin
 * (cfg.webAuto, actif par défaut) ; openai : le modèle est un GPT ; need : needsWeb(demande).
 */
export function webFor(on, { auto = true, openai = false, need = false } = {}) {
  if (!on) return false;
  if (auto === false || !openai) return true;
  return !!need;
}
