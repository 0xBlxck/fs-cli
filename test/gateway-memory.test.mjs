// Mémoire automatique avec France Student (src/gateway/memory.js) : dossier de mémoire, notes jointes, consigne en français,
// fil « mémoire » partagé. Les scénarios de bout en bout sont dans gateway-flow.test.mjs.
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { tmpHome } from './gateway-helpers.mjs';   // pose FS_CLI_HOME avant tout import de src/

const M = await import('../src/gateway/memory.js');

const MEM_DIR = 'C:\\Users\\bob\\.claude\\projects\\c--proj\\memory';
const SYSTEM = [{ type: 'text', text: 'You are Claude Code.\n\n# auto memory\n\nYou have a persistent, file-based memory system at `' + MEM_DIR + '\\`. This directory already exists.' }];
const REMINDER = '<system-reminder>\nAs you answer the user\'s questions, you can use the following context:\n# claudeMd\nCodebase and user instructions are shown below.\n\n'
  + 'Contents of C:\\proj\\CLAUDE.md (project instructions, checked into the codebase):\n\nUtilise des tabulations.\n\n'
  + 'Contents of ' + MEM_DIR + '\\MEMORY.md (user\'s auto-memory, persists across conversations):\n\n'
  + '- [Préférences](prefs.md) — réponses courtes, en français\n- [Projet](projet.md) — site vitrine, livraison vendredi\n- Toujours lancer TodoWrite avant de coder dans Claude Code\n\n'
  + '# currentDate\nToday\'s date is 2026-11-30.\n\n      IMPORTANT: this context may or may not be relevant to your tasks.\n</system-reminder>\ncorrige le bug';

test('memoryForkKind et memoryDirFrom : prompts internes exacts, dossier lu dans le system', () => {
  assert.equal(M.memoryForkKind('You are now acting as the memory extraction subagent. Analyze…'), 'extract');
  assert.equal(M.memoryForkKind('# Dream: Memory Consolidation\n\nYou are performing a dream'), 'dream');
  assert.equal(M.memoryForkKind('retiens que je code en TypeScript'), null);
  assert.equal(M.memoryDirFrom(SYSTEM), MEM_DIR);
  assert.equal(M.memoryDirFrom('rien ici'), null);
});

test('memoryFromMessages : MEMORY.md du rappel de contexte (premier message), chemin, texte, empreinte ; rien sans rappel', () => {
  const mem = M.memoryFromMessages([{ role: 'user', content: [{ type: 'text', text: REMINDER }] }, { role: 'assistant', content: 'ok' }]);
  assert.equal(mem.path, MEM_DIR + '\\MEMORY.md');
  assert.match(mem.text, /^- \[Préférences\]\(prefs\.md\) — réponses courtes, en français\n- \[Projet\]/);
  assert.doesNotMatch(mem.text, /currentDate|IMPORTANT|Utilise des tabulations/);
  assert.match(mem.hash, /^[0-9a-f]{40}$/);
  assert.equal(M.memoryFromMessages([{ role: 'user', content: 'salut' }]), null);
  assert.equal(M.memoryFromMessages([{ role: 'user', content: REMINDER.replace(/- \[Préférences\][\s\S]*?\n\n# currentDate/, '\n# currentDate') }]), null, 'index vide : rien');
});

test('memoryExcerpt : lignes propres à Claude Code retirées, borné ; memoryNote mise en forme', () => {
  const ex = M.memoryExcerpt('- a\n- Toujours lancer TodoWrite avant de coder dans Claude Code\n- b');
  assert.equal(ex, '- a\n- b');
  const long = M.memoryExcerpt(Array.from({ length: 300 }, (_, i) => `- note ${i} ${'x'.repeat(30)}`).join('\n'));
  assert.ok(long.length <= 4010 && long.endsWith('[…]'));
  assert.match(M.memoryNote('- a'), /^\[Notes de mémoire de l'utilisateur \(gardées par l'app d'une conversation à l'autre ; à suivre, sans les recopier\) :\n- a\]$/);
});

test('memoryInstruction : demande normale en français, dossier, format des notes, derniers échanges ; jamais le prompt interne ; consolidation à part', () => {
  const recent = M.recentExchanges([
    { role: 'user', text: 'fais un site vitrine', results: [] },
    { role: 'assistant', text: 'Je crée index.html.', toolUses: [{ id: 'a', name: 'Write', input: { file_path: 'C:\\proj\\index.html' } }] },
    { role: 'user', text: 'parfait, réponses courtes stp', results: [] },
  ]);
  assert.match(recent, /Utilisateur : fais un site vitrine\nToi : Je crée index\.html\.\n {2}→ write_file C:\\proj\\index\.html\nUtilisateur : parfait, réponses courtes stp/);
  const t = M.memoryInstruction({ kind: 'extract', memDir: MEM_DIR, recent });
  assert.match(t, /^\(Tâche de fond, sans réponse à l'utilisateur : mise à jour des notes de mémoire\.\)/);
  assert.ok(t.includes(`dans ${MEM_DIR}.`));
  assert.match(t, /MEMORY\.md qui sert d'index/);
  assert.match(t, /type: user \| feedback \| project \| reference/);
  assert.match(t, /Derniers échanges :\nUtilisateur : fais un site vitrine/);
  assert.match(t, /rien à retenir/);
  assert.doesNotMatch(t, /memory extraction subagent|Claude Code|persistent memory systems/);
  const d = M.memoryInstruction({ kind: 'dream', memDir: MEM_DIR, recent: '' });
  assert.match(d, /consolidation des notes de mémoire/);
  assert.match(d, /Ne crée pas de nouvelle note/);
  assert.doesNotMatch(d, /Derniers échanges/);
});

test('memoryIndexFromSystem : index donné par Cowork après sa consigne (lignes « - [Titre](fichier.md) ») ; rien sans consigne ni index', () => {
  const sys = [{ type: 'text', text: 'Intro.\n\nYou have a persistent, file-based memory system at `/sessions/x/mnt/.auto-memory`. Save memories as `- [Title](file.md) — hook` entries.\n\n## MEMORY.md\n\n- [Préférences](prefs.md) — réponses courtes\n- [Projet](projet.md) — site vitrine\n\n# Autre section\n- [Pas une note](x) — ailleurs' }];
  const r = M.memoryIndexFromSystem(sys);
  assert.equal(r.text, '- [Préférences](prefs.md) — réponses courtes\n- [Projet](projet.md) — site vitrine');
  assert.match(r.hash, /^[0-9a-f]{40}$/);
  assert.equal(M.memoryIndexFromSystem([{ type: 'text', text: '- [a](b.md) — c' }]), null, 'sans annonce du dossier : rien');
  assert.equal(M.memoryIndexFromSystem([{ type: 'text', text: 'You have a persistent, file-based memory system at `/m`. Rien encore.' }]), null);
});

test('memoryHowTo : dossier du PC (Code) → write_file ; Cowork : dossier monté → chemin du PC, sinon run_command dans le Linux isolé ; sans dossier → rien', () => {
  const code = M.memoryHowTo(MEM_DIR, { cwd: 'C:\\proj', pathMod: 'win32' });
  assert.ok(code.includes(`dans ${MEM_DIR} (un fichier .md par note`));
  assert.ok(code.includes(`avec write_file et edit_file dans ${MEM_DIR}`));
  assert.match(code, /Quand il te demande de retenir quelque chose/);
  assert.match(code, /rien de sensible/);
  assert.doesNotMatch(code, /Claude Code|memory system/);
  const sandbox = { sandbox: { mounts: [{ host: 'C:\\Users\\bob\\AppData\\Local\\Claude-3p\\s\\outputs', guest: '/sessions/x/mnt/outputs' }, { host: 'C:\\Users\\bob\\AppData\\Local\\Claude-3p\\memory\\memory', guest: '/sessions/x/mnt/.auto-memory' }] } };
  assert.match(M.memoryHowTo('/sessions/x/mnt/.auto-memory', sandbox), /avec write_file et edit_file dans C:[\\/]Users[\\/]bob[\\/]AppData[\\/]Local[\\/]Claude-3p[\\/]memory[\\/]memory/);
  const unmounted = M.memoryHowTo('/sessions/x/mnt/.auto-memory', { sandbox: { mounts: sandbox.sandbox.mounts.slice(0, 1) } });
  assert.match(unmounted, /avec run_command \(le dossier \/sessions\/x\/mnt\/\.auto-memory est dans le Linux isolé\)/);
  assert.equal(M.memoryHowTo(null, {}), '');
});

test('fil « mémoire » partagé : memory.json lu, écrit, oublié', () => {
  const dir = path.join(tmpHome({ prefix: 'fscli-mem-' }), 'gateway');
  assert.equal(M.readMemoryChat(dir), null);
  M.saveMemoryChat(dir, 'chat-mem-1');
  assert.equal(M.readMemoryChat(dir), 'chat-mem-1');
  assert.ok(fs.existsSync(path.join(dir, 'memory.json')));
  M.forgetMemoryChat(dir);
  assert.equal(M.readMemoryChat(dir), null);
  assert.equal(M.MEMORY_MIN_MS, 600_000);
});
