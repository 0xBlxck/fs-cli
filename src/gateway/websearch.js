// Recherche web de l'app Claude en mode fournisseur tiers.
// Par défaut, c'est France Student qui cherche : la passerelle envoie chaque message avec sa recherche web autorisée (comme le
// globe du site), le modèle cherche quand il en a besoin, aucun réglage d'app n'est nécessaire.
// En plus, l'app a son propre outil WebSearch, coupé en mode tiers tant qu'aucun « serveur de recherche intégré » n'est déclaré
// (réglage managedMcpServers, server « websearch ») : un fournisseur à clé, Brave, Tavily ou Exa, que l'app appelle elle-même.
// Un fournisseur « personnalisé » (la passerelle) n'est pas possible : l'app exige une adresse https (vu dans son journal :
// « customUrl: must use https »), ce qu'une adresse locale n'a pas.
export const PROVIDERS = Object.freeze({
  brave: { header: 'X-Subscription-Token', label: 'Brave Search' },
  tavily: { header: 'Authorization', prefix: 'Bearer ', label: 'Tavily' },
  exa: { header: 'x-api-key', label: 'Exa' },
});

/**
 * Entrée « serveur de recherche intégré » pour managedMcpServers : { provider:'brave'|'tavily'|'exa', key } → objet ;
 * 'fs' (défaut : France Student cherche dans la conversation) ou 'off' → null (aucune entrée).
 */
export function webSearchServer(choice) {
  if (!choice || typeof choice !== 'object') return null;
  const p = PROVIDERS[choice.provider];
  if (!p || !choice.key) return null;
  return { name: `Recherche web (${p.label})`, server: 'websearch', provider: choice.provider, headers: { [p.header]: `${p.prefix || ''}${choice.key}` } };
}

/** « fs » | « off » | « tavily:clé » … → choix ; null si incompris */
export function parseWebSearchChoice(text) {
  const t = String(text || '').trim();
  if (!t) return null;
  if (/^(fs|france[- ]?student|oui|on)$/i.test(t)) return 'fs';
  if (/^(off|non|aucune?)$/i.test(t)) return 'off';
  const m = /^(brave|tavily|exa)\s*[:=]\s*(\S+)$/i.exec(t);
  return m ? { provider: m[1].toLowerCase(), key: m[2] } : null;
}

/** texte pour l'utilisateur (fin de fs-cli app-install) */
export function webSearchSummary(choice) {
  if (choice && typeof choice === 'object' && PROVIDERS[choice.provider]) return `par France Student dans la conversation, et l'outil de recherche de l'app par ${PROVIDERS[choice.provider].label} (ta clé)`;
  return 'par France Student dans la conversation (comme le globe du site) ; pour l\'outil de recherche propre à l\'app : --recherche-web tavily:<clé>, brave:<clé> ou exa:<clé>';
}
