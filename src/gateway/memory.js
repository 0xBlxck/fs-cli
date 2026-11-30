// Mémoire automatique de Claude Code et de l'app Claude avec France Student (option --fs-memoire ; active par défaut pour la
// passerelle de l'app). Claude Code lance en arrière-plan deux tâches avec outils : l'extraction (« You are now acting as the
// memory extraction subagent… » après quelques messages) et la consolidation (« # Dream: Memory Consolidation »). Sans réponse,
// l'app n'apprend rien d'une session à l'autre. Ici : ces tâches sont confiées à France Student dans UN fil « mémoire » partagé
// par toutes les sessions (une conversation du quota en tout), avec une consigne en français (jamais le prompt interne de Claude
// Code), le modèle écrit les notes avec les outils officiels ; et les notes (MEMORY.md) sont jointes au premier message des
// conversations, comme le CLAUDE.md. Coupé : rien ne part (fonctionnement d'avant).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { splitReminders } from './context.js';
import { recentTurnsText } from './recover.js';
import { hostPath } from './toolmap.js';
export { MEMORY_FORK, DREAM_FORK, memoryForkKind } from './classify.js';

export const MEMORY_MIN_MS = 10 * 60_000;      // au plus une extraction par session toutes les 10 min
const EXCERPT_MAX = 4000;
// lignes des notes jamais transmises : propres à Claude Code (le modèle FS n'a pas ces outils) ou qui feraient échouer assertClean
const DROP = /Claude Code|subagent|sous-agent|\bMCP\b|\b(TodoWrite|Task|Agent|WebFetch|NotebookEdit)\b|<system-reminder|x-anthropic/i;

const systemText = s => (Array.isArray(s) ? s.map(b => (typeof b === 'string' ? b : b?.text || '')).join('\n') : String(s || ''));

/** dossier de mémoire annoncé par Claude Code dans son system (« memory system at `…` ») ; null sinon */
export function memoryDirFrom(system) {
  const m = /memory system at `([^`\n]+)`/.exec(systemText(system));
  return m ? m[1].trim().replace(/[\\/]+$/, '') : null;
}

/** notes de mémoire (MEMORY.md) jointes par Claude Code au premier message (rappel de contexte) → { path, text, hash } | null */
export function memoryFromMessages(messages) {
  for (const m of Array.isArray(messages) ? messages : []) {
    if (!m || m.role !== 'user') continue;
    const blocks = typeof m.content === 'string' ? [m.content] : (Array.isArray(m.content) ? m.content.filter(b => b?.type === 'text').map(b => b.text) : []);
    for (const b of blocks) {
      for (const r of splitReminders(b).reminders) {
        // jusqu'au fichier suivant, à la section suivante (« # currentDate »), au rappel « IMPORTANT » ou à la fin (jamais une simple fin de ligne)
        const hit = /^Contents of (.+?) \((?:the )?user's auto-memory[^)\n]*\):[ \t]*\n([\s\S]*?)(?=\n[ \t]*Contents of .+? \([^)\n]+\):|\n# [a-zA-Z]+[ \t]*(?:\n|(?![\s\S]))|\n[ \t]*IMPORTANT: this context|(?![\s\S]))/m.exec(r);
        if (!hit) continue;
        const text = hit[2].trim();
        if (!text) return null;
        return { path: hit[1].trim(), text, hash: crypto.createHash('sha1').update(text).digest('hex') };
      }
    }
    break;                                                              // le rappel de contexte est dans le premier message user
  }
  return null;
}

/**
 * Index des notes donné par l'app dans son system (Cowork : « memory index snapshot » après sa consigne de mémoire) : les
 * lignes « - [Titre](fichier.md) … » qui suivent l'annonce du dossier → { text, hash } | null
 */
export function memoryIndexFromSystem(system) {
  const sys = systemText(system);
  const i = sys.search(/memory system at `/);
  if (i < 0) return null;
  const m = /(?:^|\n)((?:- \[[^\]\n]+\]\([^)\n]+\)[^\n]*(?:\n|$)){1,400})/.exec(sys.slice(i, i + 60000));
  if (!m) return null;
  const text = m[1].trim();
  return { path: null, text, hash: crypto.createHash('sha1').update(text).digest('hex') };
}

/**
 * Consigne de mémoire du modèle principal, en français (l'app la donne dans son system, que la passerelle ne transmet pas) :
 * où sont les notes et quand en écrire. Cowork : dossier du Linux isolé (mnt/.auto-memory) ; s'il n'est pas parmi les dossiers
 * montés connus, les notes s'écrivent avec run_command, sinon avec les outils de fichiers et le chemin du PC.
 */
export function memoryHowTo(dir, env) {
  if (!dir) return '';
  const host = env?.sandbox ? hostPath(dir, env) : null;
  const at = host || dir;
  const how = env?.sandbox && !host ? `avec run_command (le dossier ${dir} est dans le Linux isolé)` : `avec write_file et edit_file dans ${at}`;
  return `[Notes de mémoire : l'utilisateur garde des notes d'une conversation à l'autre dans ${at} (un fichier .md par note, et l'index MEMORY.md : une ligne par note, « - [Titre](fichier.md) — résumé »). `
    + `Quand il te demande de retenir quelque chose, ou que tu apprends une préférence, une consigne ou un fait durable sur lui ou sur son projet, enregistre-le ${how}, sans le lui demander ni en faire un sujet. `
    + 'Relis l\'index avant d\'écrire, pas de doublon, rien de sensible (mots de passe, clés, adresses).]';
}

/** extrait des notes pour le préambule : lignes propres à Claude Code retirées, borné */
export function memoryExcerpt(text, max = EXCERPT_MAX) {
  const kept = String(text || '').split(/\r?\n/).filter(l => !DROP.test(l)).join('\n').trim();
  if (kept.length <= max) return kept;
  const cut = kept.slice(0, max);
  const nl = cut.lastIndexOf('\n');
  return (nl > max / 2 ? cut.slice(0, nl) : cut).trimEnd() + '\n[…]';
}

/** ligne du préambule et des notes de changement */
export const memoryNote = excerpt => `[Notes de mémoire de l'utilisateur (gardées par l'app d'une conversation à l'autre ; à suivre, sans les recopier) :\n${excerpt}]`;

const FORMAT = [
  'Format : un fichier MEMORY.md qui sert d\'index (une ligne par note : « - [Titre](fichier.md) — ce qu\'elle contient », 200 lignes au plus, jamais le contenu lui-même),',
  'et un fichier .md par note, en français, court, qui commence par :',
  '---',
  'name: nom-court-en-minuscules',
  'description: une ligne précise, pour savoir quand la relire',
  'metadata:',
  '  type: user | feedback | project | reference',
  '---',
  'puis le contenu (pour feedback et project : la règle ou le fait, une ligne **Why:** et une ligne **How to apply:**).',
].join('\n');

/**
 * Consigne en français pour la tâche de mémoire : une demande normale faite avec les outils officiels (lire, écrire, modifier),
 * jamais le prompt interne de Claude Code. recent : les derniers échanges (recentTurnsText).
 */
export function memoryInstruction({ kind, memDir, recent }) {
  const dir = memDir || 'le dossier de mémoire';
  if (kind === 'dream') {
    return `(Tâche de fond, sans réponse à l'utilisateur : consolidation des notes de mémoire.)\n`
      + `Relis MEMORY.md et toutes les notes du dossier ${dir}. Fusionne les doublons, retire ce qui est périmé ou contredit par une note plus récente, `
      + `corrige les descriptions imprécises, et remets l'index MEMORY.md à jour (une ligne par note existante, rien d'autre). Ne crée pas de nouvelle note. `
      + `${FORMAT}\nQuand c'est fait, réponds par une phrase de bilan.`;
  }
  return `(Tâche de fond, sans réponse à l'utilisateur : mise à jour des notes de mémoire.)\n`
    + `Les notes de mémoire du dossier de travail sont dans ${dir}. ${FORMAT}\n`
    + `À partir des derniers échanges ci-dessous : lis MEMORY.md s'il existe, puis ajoute ou mets à jour ce qui mérite d'être retenu d'une conversation à l'autre : `
    + `le rôle et les préférences de l'utilisateur, les consignes qu'il a données (corrections comme confirmations, avec leur raison), les décisions et le contexte du projet, où trouver des informations ailleurs. `
    + `Ne note pas ce qui se lit dans le code, ni l'historique git, ni les détails passagers de la tâche en cours, ni d'information personnelle sensible (mots de passe, clés, adresses). `
    + `Relis une note avant de la modifier, pas de doublon, pas de jugement sur l'utilisateur. S'il n'y a rien à retenir, n'écris rien et réponds « rien à retenir ».\n\n`
    + `Derniers échanges :\n${recent || '(aucun)'}`;
}

/** les derniers échanges d'une transcription, en texte (sans le message de la tâche elle-même) */
export function recentExchanges(turns) {
  return recentTurnsText(turns, { maxTurns: 10, maxChars: 7000 });
}

// ── fil « mémoire » partagé (une conversation France Student pour toutes les sessions) ──
const file = dir => path.join(dir, 'memory.json');
export function readMemoryChat(dir) {
  try { const j = JSON.parse(fs.readFileSync(file(dir), 'utf8')); return typeof j?.chatId === 'string' && j.chatId ? j.chatId : null; } catch { return null; }
}
export function saveMemoryChat(dir, chatId) {
  try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(file(dir), JSON.stringify({ chatId, at: new Date().toISOString() }) + '\n'); } catch {}
}
export function forgetMemoryChat(dir) { try { fs.rmSync(file(dir), { force: true }); } catch {} }
