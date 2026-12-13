// Liste de tâches de l'app Claude (panneau des tâches de Cowork et de Claude Code). Le modèle France Student écrit sa liste en
// Markdown (« - [ ] étape », préférence de forme jointe au préambule, la même que dans le terminal) ; la passerelle la tient à
// jour (src/todos.js : il n'écrit ensuite que les lignes qui changent) et en fait un VRAI appel TodoWrite de l'app, ajouté aux
// appels du tour. Le modèle ne voit jamais le nom de l'outil (citer les outils de l'app faisait refuser même Sonnet, 3.54.0).
// Le résultat de l'app (« Todos have been modified… ») ne lui est pas renvoyé (identifiant synthétique, toolmap.sideNotes).
import { mergeTodos } from '../todos.js';
import { synthId } from './ids.js';

export const TODO_TOOL = 'TodoWrite';
const ITEM = /^\s*[-*] \[([ xX~])\] (.+)$/;

/** préférence de forme du préambule (modèles Claude, app qui a le panneau des tâches) : aucun nom d'outil */
// « format de cette session », pas « préférence de l'utilisateur » : vu le 13/12 avec Claude Code, le modèle l'enregistrait dans la
// mémoire de l'app (preference_liste_taches.md) comme une préférence durable
export const TODO_PREF = 'Format de suivi dans cette session : pour une tâche en 3 étapes ou plus, écris d\'abord ta liste de tâches en Markdown '
  + '(« - [ ] étape », une ligne par étape) ; ensuite, n\'écris que les lignes qui changent, avec le même intitulé (« - [~] étape » en cours, '
  + '« - [x] étape » faite) : la liste complète s\'affiche à jour de mon côté.';

/** blocs de lignes de liste consécutives d'un texte */
function blocks(text) {
  const out = [];
  let cur = [];
  for (const l of String(text || '').split(/\r?\n/)) {
    if (ITEM.test(l)) cur.push(l.trimStart());
    else if (cur.length) { out.push(cur); cur = []; }
  }
  if (cur.length) out.push(cur);
  return out;
}

/** garde seulement les champs d'un élément que le schéma de l'outil connaît (jamais de champ inconnu vers l'app) */
function fitItem(item, tool) {
  const props = tool?.input_schema?.properties?.todos?.items?.properties;
  return props ? Object.fromEntries(Object.entries(item).filter(([k]) => Object.hasOwn(props, k))) : item;
}

/**
 * Liste de tâches du texte de ce tour → { uses, synthetic } : un appel TodoWrite quand la liste a changé, rien sinon.
 * conv.todoState garde la liste complète (fusion des lignes qui changent), conv.todoSig la dernière envoyée à l'app.
 */
export function todoUses(conv, text, tools) {
  const none = { uses: [], synthetic: [] };
  const tool = (Array.isArray(tools) ? tools : []).find(t => t?.name === TODO_TOOL);
  if (!tool || !tool.input_schema?.properties?.todos) return none;
  const bs = blocks(text);
  if (!bs.length) return none;
  conv.todoState ||= {};
  for (const b of bs) mergeTodos(conv.todoState, b);
  const list = conv.todoState.todos || [];
  if (list.length < 2) return none;                                    // une case seule : pas une liste de tâches
  const todos = list.map(t => {
    const content = String(t.text).replace(/[*_`]/g, '').trim();
    return fitItem({ content, status: t.mark === 'x' ? 'completed' : t.mark === '~' ? 'in_progress' : 'pending', activeForm: content }, tool);
  });
  const sig = JSON.stringify(todos);
  if (sig === conv.todoSig) return none;
  conv.todoSig = sig;
  const id = synthId('todo');
  const done = list.filter(t => t.mark === 'x').length;
  return { uses: [{ id, name: TODO_TOOL, input: { todos } }], synthetic: [{ ccId: id, purpose: 'todo', done, total: list.length }] };
}
