// Questions à choix de l'app Claude (menu à options cliquables). Le modèle France Student ne voit jamais l'outil de l'app (citer
// les outils de l'app faisait refuser même Sonnet, 3.54.0) : il termine sa réponse par une question suivie de 2 à 4 options en
// liste (préférence de forme jointe au préambule pour Claude ; GPT le fait aussi de lui-même), et la passerelle en fait un VRAI
// appel AskUserQuestion. Le choix de l'utilisateur repart ensuite vers France Student comme son message (index.js).
import { synthId } from './ids.js';

export const ASK_TOOL = 'AskUserQuestion';

/** préférence de forme du préambule (modèles Claude, app qui a le menu à choix) : aucun nom d'outil */
export const ASK_PREF = 'Format des questions dans cette session : quand tu as besoin que je choisisse entre quelques options avant de continuer, termine ta '
  + 'réponse par la question sur une ligne, puis 2 à 4 options en liste numérotée (« 1. Option : précision ») : je choisis d\'un clic.';

const OPTION = /^\s*(?:\d{1,2}[.)]|[-*•])\s+(?!\[[ xX~]\])(.+)$/;
const clean = s => String(s || '').replace(/\*\*|__|`/g, '').replace(/^\s*[*_]+|[*_]+\s*$/g, '').trim();

/** « **PDF** : mise en page figée » → { label: 'PDF', description: 'mise en page figée' } ; null si ce n'est pas une option courte */
function option(raw) {
  const t = clean(raw);
  const m = /^(.{1,50}?)\s*(?::|—|–|\s-\s)\s+(.+)$/.exec(t);
  const label = (m ? m[1] : t).replace(/[\s.:;,]+$/, '').trim();
  if (!label || label.length > 50) return null;
  return { label, description: m ? m[2].trim().slice(0, 200) : '' };
}

/**
 * Fin de réponse « question ? » + 2 à 4 options (au plus une courte phrase après) → { question, options } ; null sinon.
 * Jamais pour une liste de tâches (« - [ ] »), plus de 4 options, ou des options longues (ce n'est alors pas un choix à cliquer).
 */
export function parseChoice(text) {
  const lines = String(text || '').replace(/\r/g, '').split('\n').map(l => l.trimEnd());
  while (lines.length && !lines.at(-1).trim()) lines.pop();
  let end = lines.length;
  if (end && !OPTION.test(lines[end - 1]) && lines[end - 1].length <= 160 && !/\?\s*\**$/.test(lines[end - 1])) {
    end--;                                                              // « Dis-moi ton choix. » après les options
    while (end && !lines[end - 1].trim()) end--;
  }
  const opts = [];
  let i = end - 1;
  for (; i >= 0 && OPTION.test(lines[i]); i--) opts.unshift(OPTION.exec(lines[i])[1]);
  if (opts.length < 2 || opts.length > 4) return null;
  while (i >= 0 && !lines[i].trim()) i--;
  if (i < 0) return null;
  const q = clean(lines[i]).replace(/^#+\s*/, '');
  if (!/\?\s*:?$/.test(q) || q.length > 300) return null;
  const options = opts.map(option);
  if (options.some(o => !o) || new Set(options.map(o => o.label.toLowerCase())).size !== options.length) return null;
  return { question: q.replace(/\s*:$/, ''), options };
}

/** dernier tour sans action : question à choix → { uses, synthetic } (un appel AskUserQuestion) et conv.ask ; rien sinon */
export function askUses(conv, text, tools) {
  const none = { uses: [], synthetic: [] };
  const tool = (Array.isArray(tools) ? tools : []).find(t => t?.name === ASK_TOOL);
  if (!tool || !tool.input_schema?.properties?.questions) return none;
  const c = parseChoice(text);
  if (!c) return none;
  const id = synthId('ask');
  conv.ask = { ccId: id, question: c.question, labels: c.options.map(o => o.label) };
  return {
    uses: [{ id, name: ASK_TOOL, input: { questions: [{ question: c.question, header: 'Choix', multiSelect: false, options: c.options }] } }],
    synthetic: [{ ccId: id, purpose: 'ask' }],
  };
}
