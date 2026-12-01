// Pare-feu de France Student (Cloudflare) : il refuse un message entier dès qu'UNE ligne ressemble à une attaque.
// Vérifié en vrai le 27/11/2026 avec 22 skills envoyés comme le fait « /nom-du-skill » : 20 passent, 2 sont refusés
// (page « Sorry, you have been blocked »), chacun pour une seule ligne :
//   - un exemple d'injection SQL et de balise script cité dans le texte ;
//   - « cat js_files.txt | xargs -I{} sh -c 'curl -s {} | linkfinder -i - »' (commande qui en lance une autre téléchargée).
// Ce module ne déguise JAMAIS un contenu pour le faire passer (pas de contournement, pas d'encodage) : il aide à trouver la
// ligne en cause, et, pour un résultat d'outil refusé, il peut RETENIR les lignes refusées (elles ne sont pas envoyées, une
// note le dit à leur place) pour que le reste du fichier arrive quand même au modèle.

/** motifs que le pare-feu prend pour une attaque (d'après les refus observés et les règles habituelles de Cloudflare) */
const RISKY = [
  [/<\s*script\b|<\/\s*script\s*>|\bon(?:error|load|click)\s*=|javascript\s*:/i, 'balise ou code de page (script)'],
  [/'\s*or\s+\d+\s*=\s*\d+|\bunion\s+(?:all\s+)?select\b|\bdrop\s+table\b|;\s*--|\bor\s+1\s*=\s*1\b/i, 'exemple d\'injection SQL'],
  [/\|\s*(?:sudo\s+)?(?:ba|z|da)?sh\b|\b(?:ba|z)?sh\s+-c\s+['"]?\s*(?:curl|wget)\b|\b(?:curl|wget)\b[^|\n]*\|\s*(?:sudo\s+)?(?:\w+\s+)?(?:ba|z)?sh\b/i, 'commande téléchargée puis exécutée'],
  [/\|\s*iex\b|\binvoke-expression\b|-executionpolicy\s+bypass|downloadstring\s*\(/i, 'commande PowerShell téléchargée puis exécutée'],
  [/(?:\.\.[\\/]){2,}|\/etc\/(?:passwd|shadow)\b/i, 'chemin qui remonte les dossiers'],
  [/\beval\s*\(\s*(?:base64_decode|atob)\b|\bbase64\s+(?:-d|--decode)\b[^|\n]*\|/i, 'code décodé puis exécuté'],
];

/**
 * Lignes d'un texte que le pare-feu risque de refuser → [{ n, line, why }] (n = numéro de ligne, à partir de 1).
 * Une estimation faite sur le PC : la liste peut être incomplète, ou citer une ligne qui serait passée.
 */
export function riskyLines(text, max = 3) {
  const out = [];
  const lines = String(text ?? '').split('\n');
  for (let i = 0; i < lines.length && out.length < max; i++) {
    const hit = RISKY.find(([re]) => re.test(lines[i]));
    if (hit) out.push({ n: i + 1, line: lines[i].trim(), why: hit[1] });
  }
  return out;
}

// Lignes d'un fichier lu qu'un pare-feu applicatif prend pour une attaque (commandes système, chemins sensibles…). Liste plus
// large que RISKY, utilisée seulement pour RETENIR des lignes d'un résultat déjà refusé deux fois : une ligne retenue à tort
// coûte une ligne ; une ligne oubliée fait retomber sur la note « contenu non transmis » pour tout le résultat.
const SHELLISH = [
  [/\b(?:rm\s+-[a-z]*[rf][a-z]*(?:\s|$)|chmod\s+(?:[0-7]{3,4}|[ugoa]*[+=-][rwxs]+)(?:\s|$)|chown\s+\S+\s|mkfifo\s|dd\s+if=|nc\s+-[a-z]*[el]|ncat\s|socat\s)/i, 'commande système'],
  [/\/bin\/(?:ba|z|da)?sh\b|\/dev\/(?:tcp|udp)\/|\/etc\/(?:passwd|shadow|sudoers|hosts)\b|\/proc\/self\/|\/root\/\.ssh|~\/\.ssh\/|\bid_rsa\b/i, 'chemin système sensible'],
  [/\$\(\s*(?:cat|ls|id|whoami|uname|curl|wget|rm|echo|pwd|which|find|grep|sed|awk|hostname|printenv|env)\b[^)\n]*\)|`[^`\n]*\b(?:cat|id|whoami|uname|curl|wget|rm)\b[^`\n]*`/, 'commande insérée dans une autre'],
  [/\b(?:curl|wget)\s+[^\n|;]*https?:\/\/\S+[^\n]*[|;&]\s*\S/i, 'téléchargement enchaîné à une commande'],
  [/\b(?:python[23]?|perl|ruby|php|node)\s+-[ec]\s+['"]/i, 'code lancé en ligne de commande'],
  [/\b(?:cmd(?:\.exe)?\s+\/c|powershell(?:\.exe)?\s+-(?:enc|e|c|command|nop|w)\b|certutil\s+-urlcache|bitsadmin\s|vssadmin\s|wmic\s)/i, 'commande Windows'],
  [/\binformation_schema\b|\bsleep\s*\(\s*\d+\s*\)|\bbenchmark\s*\(|\bxp_cmdshell\b/i, 'requête SQL d\'attaque'],
  [/<\s*(?:iframe|object|embed|svg|img)\b[^>]*\bon\w+\s*=|document\.cookie/i, 'code de page'],
];

/** raison pour laquelle le pare-feu refuserait cette ligne (estimation), ou null */
export function riskOf(line) {
  const s = String(line ?? '');
  return (RISKY.find(([re]) => re.test(s)) || SHELLISH.find(([re]) => re.test(s)))?.[1] ?? null;
}

/**
 * Résultats d'outils refusés par le pare-feu → les mêmes SANS les lignes qui ressemblent à une attaque : chacune est remplacée
 * par une note (son numéro de ligne est gardé), et une note en fin de résultat dit combien manquent. Rien n'est déguisé ni
 * encodé : ces lignes ne sont simplement pas envoyées. → { results, withheld } (withheld = 0 : aucune ligne trouvée, rien changé)
 */
export function withholdRisky(results) {
  let withheld = 0;
  const out = (results || []).map(r => {
    const lines = String(r?.output ?? '').split('\n');
    let n = 0;
    for (let i = 0; i < lines.length; i++) {
      const why = riskOf(lines[i]);
      if (!why) continue;
      n++;
      const num = /^(\s*\d+\s*[│|:\t]\s?)/.exec(lines[i])?.[1] || '';     // numéro de ligne d'une lecture de fichier : gardé
      lines[i] = `${num}[ligne non transmise : le pare-feu de France Student la refuse (${why})]`;
    }
    if (!n) return r;
    withheld += n;
    return { ...r, output: `${lines.join('\n')}\n\n[${n} ligne${n > 1 ? 's' : ''} de ce résultat ${n > 1 ? 'ne sont pas transmises' : 'n\'est pas transmise'} : le pare-feu de France Student ${n > 1 ? 'les' : 'la'} refuse. Le reste est exact. Dis-le à l'utilisateur si ${n > 1 ? 'ces lignes comptent' : 'cette ligne compte'} pour la tâche.]` };
  });
  return { results: out, withheld };
}

/** « Base directory for this skill: C:\…\skills\nom » en tête du message : c'est un skill lancé par « /nom » */
export function skillOf(text) {
  const m = /^Base directory for this skill:\s*(.+?)\s*$/m.exec(String(text ?? '').slice(0, 2000));
  if (!m) return null;
  const dir = m[1].replace(/[\\/]+$/, '');
  return { dir, name: dir.split(/[\\/]/).pop() || 'skill' };
}

const cut = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

/**
 * Message affiché quand le CONTENU d'une demande est refusé (le réseau passe). Court, l'action d'abord : Claude Code
 * coupe les erreurs longues (vu : « Reformule ou retire ce pass… », le conseil avait disparu).
 */
export function firewallContentMessage(text) {
  const skill = skillOf(text);
  const hits = riskyLines(text, 2);
  const where = skill ? `dans le fichier SKILL.md du skill « ${skill.name} »` : 'dans ton message';
  const what = hits.length
    ? `Ligne${hits.length > 1 ? 's' : ''} à retirer ou reformuler ${where} : ${hits.map(h => `« ${cut(h.line, 90)} » (${h.why})`).join(' ; ')}.`
    : `Retire ou reformule ${where} la ligne qui ressemble à une attaque (commande du type « curl … | sh », balise script, exemple d'injection SQL).`;
  return `403 — le pare-feu de France Student refuse le CONTENU de cette demande (ta connexion n'est pas en cause). ${what} Une seule ligne suffit à tout bloquer ; FS-CLI ne peut pas la faire passer à ta place.`;
}
