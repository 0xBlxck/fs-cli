// Équipe d'agents dans l'app Claude (src/gateway/team.js) : plan sans appel au modèle, blocs Agent de Claude Code, comptes rendus.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadFixture, validateAgainstSchema } from './gateway-helpers.mjs';   // pose FS_CLI_HOME avant tout import de src/

const T = await import('../src/gateway/team.js');
const { decodeId } = await import('../src/gateway/ids.js');

const TOOLS = loadFixture('req-03').body.tools;
const AGENT = TOOLS.find(t => t.name === 'Agent');
const env = { cwd: 'C:\\proj', platform: 'win32', pathMod: 'win32' };
const quota = { remaining: 40, limitHit: false };
/** faux dossier : { 'C:\\proj': [...], 'C:\\proj\\css': [...] } → readdir injectable */
const fakeDir = tree => abs => {
  const key = Object.keys(tree).find(k => k.toLowerCase() === String(abs).toLowerCase());
  if (!key) throw new Error('ENOENT');
  return tree[key].map(n => (n.endsWith('/') ? { name: n.slice(0, -1), dir: true, file: false } : { name: n, dir: false, file: true }));
};

test('pas d\'équipe demandée → null ; « agents immobiliers » ou question → null', () => {
  assert.equal(T.planTeam({ text: 'améliore mon site', env, tools: TOOLS, quota }), null);
  assert.equal(T.planTeam({ text: 'trouve des agents immobiliers à Lyon', env, tools: TOOLS, quota }), null);
  assert.equal(T.planTeam({ text: 'tu peux lancer 3 agents ?', env, tools: TOOLS, quota }), null);
});

test('fichiers cités → une part par fichier, consigne d\'agent retirée de la demande ; en-tête lisible pour l\'utilisateur', () => {
  const tp = T.planTeam({ text: 'améliore mon site avec 3 agents : index.html, style.css et script.js', env, tools: TOOLS, quota });
  assert.equal(tp.n, 3);
  assert.deepEqual(tp.parts.map(p => p.files), [['index.html'], ['style.css'], ['script.js']]);
  assert.doesNotMatch(tp.task, /agents/);
  assert.equal(tp.model, null, 'modèle Claude : les agents héritent du modèle de la session');
  assert.match(tp.header, /^Équipe : 3 agents en parallèle · index\.html · style\.css · script\.js/);
  assert.match(tp.header, /3 conversations France Student/);
});

test('projet existant sans fichier cité → une part par fichier de travail du dossier (dossiers techniques ignorés), au plus 4 agents sans nombre demandé', () => {
  const readdir = fakeDir({
    'C:\\proj': ['index.html', 'README.md', 'package.json', 'css/', 'js/', 'node_modules/', '.git/'],
    'C:\\proj\\css': ['style.css'], 'C:\\proj\\js': ['main.js', 'api.js'],
    'C:\\proj\\node_modules': ['x.js'], 'C:\\proj\\.git': ['y.js'],
  });
  assert.deepEqual(T.projectFiles('C:\\proj', { readdir, pathMod: 'win32' }), ['index.html', 'css\\style.css', 'js\\api.js', 'js\\main.js']);
  const posix = fakeDir({ '/home/bob/site': ['index.html', 'css/'], '/home/bob/site/css': ['style.css'] });
  assert.deepEqual(T.projectFiles('/home/bob/site', { readdir: posix, pathMod: 'posix' }), ['index.html', 'css/style.css'], 'chemins du PC de l\'utilisateur, pas de la machine des tests');
  const tp = T.planTeam({ text: 'lance 3 agents pour améliorer mon site stp', env, tools: TOOLS, quota, readdir });
  assert.equal(tp.mode, 'fichiers du projet');
  assert.equal(tp.n, 3);
  assert.deepEqual(tp.parts.map(p => p.files), [['index.html', 'js\\main.js'], ['css\\style.css'], ['js\\api.js']]);
  assert.match(tp.parts[1].consigne, /fais ta part de « améliorer mon site stp » sur css\\style\.css \(la mise en forme\)/);
  const auto = T.planTeam({ text: 'améliore mon site avec plusieurs agents', env, tools: TOOLS, quota, readdir, maxAgents: 8 });
  assert.equal(auto.n, 4, 'sans nombre : un agent par fichier, 4 au plus');
  assert.equal(T.planTeam({ text: 'améliore mon site avec plusieurs agents', env, tools: TOOLS, quota, readdir }).n, 3, 'réglage par défaut : 3 sous-agents');
});

test('équipe impossible ici → repli : la demande part seule, SANS la consigne d\'agents, avec une note', () => {
  const noAgent = T.planTeam({ text: 'améliore mon site avec 3 agents : a.html, b.css', env, tools: TOOLS.filter(t => t.name !== 'Agent'), quota });
  assert.match(noAgent.fallback, /Pas de sous-agents dans cette session/);
  assert.equal(noAgent.task, 'améliore mon site : a.html, b.css');
  const low = T.planTeam({ text: 'améliore mon site avec 3 agents : a.html, b.css', env, tools: TOOLS, quota: { remaining: 12, limitHit: false } });
  assert.match(low.fallback, /il reste 12 conversations France Student/);
  const cap = T.planTeam({ text: 'améliore mon site avec 3 agents : a.html, b.css', env, tools: TOOLS, quota, maxAgents: 1 });
  assert.match(cap.fallback, /1 sous-agent au plus par session/);
  const busy = T.planTeam({ text: 'améliore mon site avec 3 agents : a.html, b.css', env, tools: TOOLS, quota, maxAgents: 3, active: 2 });
  assert.match(busy.fallback, /sous-agents au plus/);
  const one = T.planTeam({ text: 'corrige le bug du login avec 3 agents', env: { ...env, cwd: 'C:\\nulle-part' }, tools: TOOLS, quota });
  assert.match(one.fallback, /Rien à répartir/);
  assert.equal(one.task, 'corrige le bug du login');
});

test('plafond et quota : les parts sont regroupées ; GPT → agents avec Claude Sonnet (la conversation garde GPT)', () => {
  const five = T.planTeam({ text: 'avec 5 agents : a.html, b.css, c.js, d.py, e.lua', env, tools: TOOLS, quota, maxAgents: 3 });
  assert.equal(five.n, 3);
  assert.deepEqual(five.parts.map(p => p.files), [['a.html', 'd.py'], ['b.css', 'e.lua'], ['c.js']]);
  assert.match(five.note, /3 agents au plus ici \(réglage --fs-sous-agents\)/);
  const q = T.planTeam({ text: 'avec 5 agents : a.html, b.css, c.js, d.py, e.lua', env, tools: TOOLS, quota: { remaining: 13, limitHit: false }, maxAgents: 8 });
  assert.equal(q.n, 2, '13 restantes : 10 de marge, 1 pour la conversation principale → 2 agents');
  assert.match(q.note, /quota de conversations/);
  const gpt = T.planTeam({ text: 'avec 2 agents : a.html, b.css', env, tools: TOOLS, quota, provider: 'openai' });
  assert.equal(gpt.model, 'sonnet');
  assert.match(gpt.header, /GPT refusant les tâches d'une équipe, les agents travaillent avec Claude Sonnet, ta conversation garde GPT/);
});

test('blocs Agent : un par part, valides pour le schéma de Claude Code, synchrones, ids synthétiques « team » ; consigne = demande normale', () => {
  const tp = T.planTeam({ text: 'crée un site de café avec 3 agents : index.html, style.css et script.js', env, tools: TOOLS, quota, provider: 'openai' });
  const { uses, team } = T.teamUses(tp, TOOLS);
  assert.equal(uses.length, 3);
  for (const u of uses) {
    assert.equal(u.name, 'Agent');
    assert.deepEqual(validateAgainstSchema(u.input, AGENT.input_schema), []);
    assert.equal(u.input.run_in_background, false, 'les comptes rendus doivent revenir avec la requête suivante');
    assert.equal(u.input.model, 'sonnet');
    assert.deepEqual(decodeId(u.id).kind, 's');
    assert.equal(decodeId(u.id).purpose, 'team');
  }
  assert.equal(uses[0].input.description, 'Agent 1/3 : index.html');
  const p = uses[1].input.prompt;
  assert.match(p, /^Écris style\.css \(/);
  assert.match(p, /\(dossier : C:\\proj\)/);
  assert.match(p, /partie d'un travail plus large : « crée un site de café : index\.html, style\.css et script\.js »/);
  assert.match(p, /Les autres parties \(index\.html, script\.js\) sont faites en même temps/);
  assert.match(p, /crée ou modifie uniquement : style\.css/);
  assert.match(p, /court compte rendu/);
  assert.doesNotMatch(p, /agent|équipe|FS-CLI|Claude Code/i, 'jamais de jeu de rôle ni de protocole : France Student refuserait');
  assert.deepEqual(team.ids, uses.map(u => u.id));
  assert.deepEqual(team.parts.map(x => x.titre), ['index.html', 'style.css', 'script.js']);
  // schéma sans run_in_background ni model (autre version de l'app) : champs inconnus jamais envoyés
  const old = TOOLS.map(t => (t.name !== 'Agent' ? t : { ...t, input_schema: { type: 'object', properties: { description: { type: 'string' }, prompt: { type: 'string' } }, required: ['description', 'prompt'] } }));
  const { uses: u2 } = T.teamUses(tp, old);
  assert.deepEqual(Object.keys(u2[0].input).sort(), ['description', 'prompt']);
});

test('comptes rendus : null tant que rien n\'est revenu ; note = demande normale de relecture, parts en échec ou manquantes signalées', () => {
  const tp = T.planTeam({ text: 'avec 3 agents : index.html, style.css, script.js', env, tools: TOOLS, quota });
  const { uses, team } = T.teamUses(tp, TOOLS);
  assert.equal(T.teamReport(team, {}), null);
  assert.equal(T.teamReport(team, { autre: { content: 'x' } }), null);
  const byId = {
    [uses[0].id]: { id: uses[0].id, content: 'Page refaite : ids #hero, #menu.', is_error: false },
    [uses[1].id]: { id: uses[1].id, content: [{ type: 'text', text: 'Interrupted by user' }], is_error: true },
  };
  const r = T.teamReport(team, byId);
  assert.equal(r.done, 1);
  assert.equal(r.failed, 2);
  assert.match(r.note, /^\(Ta demande « .+ » a été traitée en 3 parties en parallèle, chacune dans une conversation séparée, dans C:\\proj\. Comptes rendus :/);
  assert.match(r.note, /### 1\. index\.html\nPage refaite : ids #hero, #menu\./);
  assert.match(r.note, /### 2\. style\.css — interrompu ou en échec\nInterrupted by user/);
  assert.match(r.note, /### 3\. script\.js — pas de compte rendu/);
  assert.match(r.note, /Relis index\.html, style\.css, script\.js dans C:\\proj : ils forment un seul projet, vérifie la cohérence entre eux/);
  assert.match(r.note, /termine ce qui manque \(2 parties sans compte rendu\)/);
  assert.match(r.note, /court bilan/);
  assert.doesNotMatch(r.note, /\bagents?\b|FS-CLI|Claude Code/i);
  const long = T.teamReport(team, { [uses[0].id]: { content: 'x'.repeat(9000) }, [uses[1].id]: { content: 'ok' }, [uses[2].id]: { content: 'ok' } });
  assert.ok(long.note.length < 6000, 'compte rendu borné');
});

test('(banc 12/12) « lance un sous-agent pour… » → UN vrai sous-agent de l\'app (pas « Rien à répartir »), compte rendu relu par la conversation', () => {
  const text = 'Lance un sous-agent (outil Agent) pour rédiger trois idées de noms pour une boulangerie, puis donne-moi sa réponse.';
  const tp = T.planTeam({ text, env, tools: TOOLS, quota });
  assert.ok(tp.single && tp.parts.length === 1, 'un seul sous-agent');
  assert.equal(tp.task, 'rédiger trois idées de noms pour une boulangerie, puis donne-moi sa réponse.', '« (outil Agent) » retiré');
  assert.match(tp.header, /^Sous-agent lancé : rédiger trois idées/);
  const { uses, team } = T.teamUses(tp, TOOLS);
  assert.equal(uses.length, 1);
  assert.equal(uses[0].name, 'Agent');
  assert.match(uses[0].input.description, /^Sous-agent : rédiger/);
  assert.doesNotMatch(uses[0].input.prompt, /partie d'un travail plus large/);
  assert.match(uses[0].input.prompt, /^Rédiger trois idées de noms pour une boulangerie \(dossier :/, '« puis donne-moi sa réponse » gardé pour la conversation principale');
  assert.deepEqual(validateAgainstSchema(uses[0].input, AGENT.input_schema), []);
  const ok = T.teamReport(team, { [uses[0].id]: { content: 'Pain Doré, Mie Câline, Fournil d\'Or' } });
  assert.match(ok.note, /confiée à un sous-agent[\s\S]*Pain Doré[\s\S]*Réponds-moi à partir de ce compte rendu\.$/);
  assert.doesNotMatch(ok.note, /vérifie avec tes outils/, 'pas de vérification inutile (un ls lancé au banc)');
  const ko = T.teamReport(team, { [uses[0].id]: { content: 'interrompu', is_error: true } });
  assert.match(ko.note, /s'est interrompu[\s\S]*Fais toi-même ce travail/);
  assert.equal(T.planTeam({ text, env, tools: TOOLS, quota: { remaining: 5 } }).fallback.startsWith('(Pas de sous-agent cette fois : il reste 5 conversations'), true, 'quota bas : pas de sous-agent, la demande part seule');
  assert.equal(T.planTeam({ text: 'lance des sous-agents pour corriger le bug du login', env: { ...env, cwd: 'C:\\nulle-part' }, tools: TOOLS, quota }).single, undefined, 'des sous-agents : toujours une équipe');
});
