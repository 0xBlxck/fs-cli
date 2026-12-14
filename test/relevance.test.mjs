// Aiguillage (src/gateway/relevance.js) : seuls les skills et le connecteur qui correspondent à la demande sont joints.
import test from 'node:test';
import assert from 'node:assert/strict';

const R = await import('../src/gateway/relevance.js');

const SYS = [{ type: 'text', text: `<available_skills>
<skill>
<name>anthropic-skills:docx</name>
<description>Create, read and edit Word documents (.docx): reports, memos, letters.</description>
<invoke_with>Skill tool</invoke_with>
</skill>
<skill><name>pptx</name><description>Build slide decks and presentations (.pptx) with layouts and speaker notes.</description><invoke_with>Skill tool</invoke_with></skill>
<skill><name>python-pro</name><description>Write, debug and fix Python code, tests and packaging.</description><invoke_with>Skill tool</invoke_with></skill>
<skill><name>roblox-characters</name><description>Roblox characters: avatars, humanoid movement, jump power, animations.</description><invoke_with>Skill tool</invoke_with></skill>
<skill><name>sql-pro</name><description>SQL queries, joins, indexes and database tuning.</description><invoke_with>Skill tool</invoke_with></skill>
</available_skills>` }];
const docs = () => R.skillsFromSystem(SYS).map(s => ({ ...s, title: s.short, text: `${s.short.replace(/-/g, ' ')} ${s.description}` }));

test('skills lus dans les instructions de l\'app (nom court sans le préfixe du plug-in)', () => {
  const s = R.skillsFromSystem(SYS);
  assert.equal(s.length, 5);
  assert.deepEqual([s[0].name, s[0].short], ['anthropic-skills:docx', 'docx']);
  assert.match(s[0].description, /^Create, read and edit Word/);
  assert.deepEqual(R.skillsFromSystem('rien'), []);
});

test('demande en français → le bon skill (mots anglais des descriptions) ; message banal → rien', () => {
  const pick = q => R.bestMatches(q, docs()).map(d => d.short);
  assert.deepEqual(pick('crée un document word avec le compte rendu'), ['docx']);
  assert.deepEqual(pick('fais une présentation powerpoint sur la photosynthèse'), ['pptx']);
  assert.deepEqual(pick('corrige le bug dans mon code python'), ['python-pro']);
  assert.deepEqual(pick('ajoute un saut au personnage de mon jeu roblox'), ['roblox-characters']);
  assert.deepEqual(pick('salut, ça va ?'), []);
  assert.deepEqual(pick('explique-moi les intégrales'), []);
});

test('où lire le skill : dans Cowork le dossier monté (cat dans le Linux isolé), sinon ~/.claude/skills (read_file)', () => {
  const env = { sandbox: { mounts: [{ host: 'C:\\app\\skills', guest: '/sessions/x/mnt/.claude/skills' }, { host: 'C:\\out', guest: '/sessions/x/mnt/outputs' }] } };
  const w = R.skillFile('docx', env, { home: 'C:\\Users\\u', exists: f => f === 'C:\\app\\skills\\docx\\SKILL.md' || f.endsWith('docx/SKILL.md') });   // scan-ignore
  assert.equal(w.guest, '/sessions/x/mnt/.claude/skills/docx/SKILL.md');
  assert.match(R.skillNote({ short: 'docx', description: 'Word' }, w), /Lis-le d'abord avec run_command : cat '\/sessions\/x\/mnt\/\.claude\/skills\/docx\/SKILL\.md'/);
  const home = R.skillFile('sql-pro', {}, { home: '/home/u', exists: f => /sql-pro[\\/]SKILL\.md$/.test(f) });   // scan-ignore
  assert.deepEqual(Object.keys(home), ['file']);
  assert.match(R.skillNote({ short: 'sql-pro', description: 'x'.repeat(400) }, home), /avec read_file .*sql-pro.SKILL\.md/);
  assert.ok(R.skillNote({ short: 'a', description: 'x'.repeat(400) }, home).length < 520, 'description coupée');
  assert.equal(R.skillFile('inconnu', {}, { exists: () => false }), null);
});

test('onglet Code de l\'app : ccd_turn et compagnie ne sont jamais proposés comme connecteurs (refus vu le 14/12)', () => {
  const tools = [
    { name: 'mcp__ccd_turn__update_plan', description: 'Keep the task list: plan, steps, map out the work, in_progress, pending' },
    { name: 'mcp__ccd_session__start_session', description: 'Start a session for a task of its own' },
    { name: 'mcp__Claude_Browser__navigate', description: 'Navigate the Browser pane to a URL' },
    { name: 'mcp__visualize__show_widget', description: 'Show a diagram or map' },
    { name: 'mcp__robloxstudio__execute_luau', description: 'Run Luau code in Roblox Studio to edit the map and parts' },
  ];
  const d = R.mcpDocs(tools);
  assert.deepEqual(d.map(x => x.server), ['robloxstudio']);
  assert.deepEqual(R.bestMatches('ajoute un plan de travail et une tour sur ma map', d, { max: 1, min: 0 }).map(h => h.server), ['robloxstudio']);
});

test('connecteurs : outils de l\'app elle-même exclus ; le serveur pertinent avec ses outils utiles seulement', () => {
  const tools = [
    { name: 'mcp__cowork__create_artifact', description: 'artifact' },
    { name: 'mcp__leboncoin__query_real_estate', description: 'Search real estate listings (apartment, house) with price and surface' },
    { name: 'mcp__leboncoin__query_vehicles', description: 'Search car and motorbike listings' },
    { name: 'mcp__blender__render_viewport_to_path', description: 'Render the 3D viewport to an image file' },
    ...Array.from({ length: 20 }, (_, i) => ({ name: `mcp__blender__tool_${i}`, description: `misc blender helper ${i}` })),
    // autres connecteurs (comme sur un vrai PC : une dizaine)
    ...['notion', 'gmail', 'figma', 'github', 'slack', 'jira', 'stripe', 'spotify', 'calendar', 'drive'].map(s => ({ name: `mcp__${s}__search`, description: `Search ${s} items and records` })),
  ];
  const d = R.mcpDocs(tools);
  assert.equal(d.length, 12);
  assert.ok(!d.some(x => x.server === 'cowork'), 'outils de l\'app exclus');
  const hit = R.bestMatches('trouve un appartement à Lyon sous 800 euros', d, { max: 1, min: 5 });
  assert.deepEqual(hit.map(h => h.server), ['leboncoin']);
  assert.equal(R.usefulTools('fais un rendu de la scène', d.find(x => x.server === 'blender').tools, 3)[0].name, 'mcp__blender__render_viewport_to_path');
  const note = R.mcpHint('blender', d.find(x => x.server === 'blender').tools.slice(0, 2), 21);
  assert.match(note, /peut servir pour cette demande/);
  assert.match(note, /19 autres outils : fs-mcp tools blender/);
});
