// Synchronisation automatique des conversations France Student avec la barre de gauche de l'app Claude (src/appsync.js).
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fscli-appsync-'));
process.env.FS_CLI_HOME = path.join(tmp, 'fshome');
const S = await import('../src/appsync.js');
const { uuidV5, readImports } = await import('../src/fsexport.js');

const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222', C = '33333333-3333-4333-8333-333333333333';   // scan-ignore
const D = '44444444-4444-4444-8444-444444444444', P = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';   // scan-ignore

function fakeApp() {
  const third = fs.mkdtempSync(path.join(tmp, 'Claude-3p-'));
  const dir = path.join(third, 'local-agent-mode-sessions', 'a1b2c3d4', '00000000');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'cowork_account_settings.json'), '{}');
  // session déjà importée par l'app (import officiel) : jamais touchée
  fs.writeFileSync(path.join(dir, `local_${uuidV5(C)}.json`), JSON.stringify({ sessionId: `local_${uuidV5(C)}`, cliSessionId: uuidV5(C), title: 'Importée à la main', importedFrom: 'claude-ai-chat' }));
  // session créée dans l'app
  fs.writeFileSync(path.join(dir, 'local_c11b2d8b-061b-4ba5-9a74-dcc0a28ec762.json'), JSON.stringify({ sessionId: 'local_c11b2d8b-061b-4ba5-9a74-dcc0a28ec762', cliSessionId: 'c0ffee00-1111-4222-8333-444455556666', title: 'Salut test' }));   // scan-ignore
  return { third, dir, home: fs.mkdtempSync(path.join(tmp, 'home-')), fsHome: fs.mkdtempSync(path.join(tmp, 'fs-')) };
}

function fakeFs() {
  const chats = {
    [A]: { meta: { id: A, title: '[ab12] Mon CV', projectId: P, createdAt: '2026-11-20T10:00:00Z', lastMessageAt: '2026-11-21T10:00:00Z' }, msgs: [{ id: 1, role: 'user', content: '[ab12] refais mon CV', createdAt: '2026-11-20T10:00:00Z' }, { id: 2, role: 'assistant', content: 'Voilà.', createdAt: '2026-11-20T10:00:05Z' }] },
    [B]: { meta: { id: B, title: 'Révisions', createdAt: '2026-11-22T10:00:00Z', lastMessageAt: '2026-11-22T10:00:00Z' }, msgs: [{ id: 3, role: 'user', content: 'quiz', createdAt: '2026-11-22T10:00:00Z' }, { id: 4, role: 'assistant', content: 'Question 1', createdAt: '2026-11-22T10:00:02Z' }] },
    [C]: { meta: { id: C, title: 'Déjà là', lastMessageAt: '2026-11-23T10:00:00Z' }, msgs: [{ role: 'user', content: 'x' }, { role: 'assistant', content: 'y' }] },
    [D]: { meta: { id: D, title: '[cd34·cc] Née dans l\'app', lastMessageAt: '2026-11-23T10:00:00Z' }, msgs: [{ role: 'user', content: 'x' }] },
  };
  const calls = [];
  return {
    chats, calls,
    deps: {
      listChats: async () => Object.values(chats).map(c => c.meta),
      listProjects: async () => [{ id: P, name: 'Cours: L3/Info', customInstructions: 'Réponds en français.' }],
      fetchChat: async id => { calls.push(id); return { chatMessages: chats[id].msgs }; },
    },
  };
}

test('app ouverte (lockfile tenu) : rien n\'est écrit ; fermée : les conversations du site deviennent des sessions de la barre de gauche', async () => {
  const app = fakeApp(), F = fakeFs();
  const lock = path.join(app.third, 'lockfile');
  fs.writeFileSync(lock, '');
  assert.equal(S.appRunning(app.third), false, 'fichier présent mais pas tenu : app fermée');
  assert.equal(S.sessionsDir(app.third), app.dir);
  const r = await S.syncOnce(F.deps, { thirdParty: app.third, fsHome: app.fsHome, home: app.home, now: new Date('2026-11-29T12:00:00Z') });
  assert.equal(r.ok, true);
  assert.deepEqual(r.added.sort(), ['Mon CV', 'Révisions']);
  assert.equal(r.kept, 1, 'la session importée à la main n\'est pas touchée');
  assert.deepEqual(F.calls.sort(), [A, B], 'la conversation née dans l\'app (·cc) et celle déjà importée ne sont pas relues');
  const sid = uuidV5(A);
  const rec = JSON.parse(fs.readFileSync(path.join(app.dir, `local_${sid}.json`), 'utf8'));
  assert.equal(rec.sessionId, `local_${sid}`);
  assert.equal(rec.cliSessionId, sid);
  assert.equal(rec.sessionType, 'chat');
  assert.equal(rec.importedFrom, 'claude-ai-chat');
  assert.equal(rec.title, 'Mon CV');
  assert.equal(rec.cwd, path.join(app.dir, sid.slice(0, 8), 'outputs'));
  assert.ok(fs.existsSync(rec.cwd));
  assert.match(rec.processName, /^[a-z]+-[a-z]+-[a-z]+$/);
  // projet France Student → projet de l'app (spaces.json) avec son dossier et ses consignes
  const spaces = JSON.parse(fs.readFileSync(path.join(app.dir, 'spaces.json'), 'utf8')).spaces;
  assert.equal(spaces.length, 1);
  assert.equal(spaces[0].name, 'Cours: L3/Info');
  assert.equal(rec.spaceId, spaces[0].id);
  assert.equal(path.basename(spaces[0].folders[0].path), 'Cours_ L3_Info', 'nom de dossier Windows valide');
  assert.equal(fs.readFileSync(path.join(spaces[0].folders[0].path, 'project-instructions.md'), 'utf8'), 'Réponds en français.');
  // historique au format de l'import de l'app
  const lines = fs.readFileSync(path.join(app.dir, sid.slice(0, 8), '.claude', 'projects', 'session', `${sid}.jsonl`), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.deepEqual(lines.map(l => [l.type, l.message.role]), [['user', 'user'], ['assistant', 'assistant']]);
  assert.equal(lines[0].message.content, 'refais mon CV');
  assert.equal(lines[1].message.content[0].text, 'Voilà.');
  assert.equal(lines[1].parentUuid, lines[0].uuid);
  assert.ok(lines.every(l => l.sessionId === sid && l.version === 'claude-export-import'));
  // la passerelle saura continuer dans le bon chat France Student
  assert.equal(readImports(app.fsHome)[sid].chatId, A);

  // 2e passage sans rien de nouveau : rien n'est relu ni réécrit
  F.calls.length = 0;
  const r2 = await S.syncOnce(F.deps, { thirdParty: app.third, fsHome: app.fsHome, home: app.home });
  assert.deepEqual([r2.added, r2.updated, F.calls], [[], [], []]);

  // suite écrite sur le site : session mise à jour (historique réécrit, nom du processus gardé)
  F.chats[B].meta.lastMessageAt = '2026-11-29T13:00:00Z';
  F.chats[B].msgs.push({ id: 5, role: 'user', content: 'suite', createdAt: '2026-11-29T13:00:00Z' });
  const before = JSON.parse(fs.readFileSync(path.join(app.dir, `local_${uuidV5(B)}.json`), 'utf8'));
  const r3 = await S.syncOnce(F.deps, { thirdParty: app.third, fsHome: app.fsHome, home: app.home });
  assert.deepEqual(r3.updated, ['Révisions']);
  const after = JSON.parse(fs.readFileSync(path.join(app.dir, `local_${uuidV5(B)}.json`), 'utf8'));
  assert.equal(after.processName, before.processName);
  assert.match(fs.readFileSync(path.join(app.dir, uuidV5(B).slice(0, 8), '.claude', 'projects', 'session', `${uuidV5(B)}.jsonl`), 'utf8'), /"suite"/);

  // session continuée dans l'app (historique modifié) puis nouvelle suite sur le site : on n'y touche plus
  const jb = path.join(app.dir, uuidV5(B).slice(0, 8), '.claude', 'projects', 'session', `${uuidV5(B)}.jsonl`);
  fs.appendFileSync(jb, '{"type":"user"}\n');
  F.chats[B].meta.lastMessageAt = '2026-11-29T14:00:00Z';
  const r4 = await S.syncOnce(F.deps, { thirdParty: app.third, fsHome: app.fsHome, home: app.home });
  assert.deepEqual(r4.updated, []);
  assert.match(fs.readFileSync(jb, 'utf8'), /\{"type":"user"\}\n$/, 'la suite écrite dans l\'app est intacte');
});

test('option onlyWhenClosed : app ouverte → aucune écriture (par défaut, la synchro écrit même app ouverte)', async t => {
  const app = fakeApp(), F = fakeFs();
  // fichier verrou tenu par un autre processus : simulé par appRunning
  const r = await S.syncOnce(F.deps, { thirdParty: app.third, fsHome: app.fsHome, home: app.home, force: false, ...{} });
  assert.equal(r.ok, true, 'sans lockfile : fermée');
  t.mock.method(fs, 'openSync', () => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }); });
  assert.equal(S.appRunning(app.third), true);
  const r2 = await S.syncOnce(F.deps, { thirdParty: app.third, fsHome: app.fsHome, home: app.home, onlyWhenClosed: true });
  assert.deepEqual(r2, { ok: false, reason: 'app ouverte' });
});

test('titres coupés par le site (« Combien de... ») : remplacés par le début de la 1re question ; titre renommé dans l\'app gardé', async () => {
  const app = fakeApp(), F = fakeFs();
  const { saveImports } = await import('../src/fsexport.js');
  // conversation importée à la main (import officiel) depuis un export de FS-CLI, avec le titre coupé du site
  F.chats[C].meta.title = '[ab12] Déjà...';
  F.chats[C].msgs = [{ role: 'user', content: 'Déjà vu ce film ? Raconte-moi la fin' }, { role: 'assistant', content: 'Oui.' }];
  const recC = path.join(app.dir, `local_${uuidV5(C)}.json`);
  fs.writeFileSync(recC, JSON.stringify({ sessionId: `local_${uuidV5(C)}`, cliSessionId: uuidV5(C), title: 'Déjà...', importedFrom: 'claude-ai-chat', processName: 'calm-brave-curie' }));
  saveImports(app.fsHome, { [uuidV5(C)]: { chatId: C, title: 'Déjà...' } });
  F.chats[B].meta.title = 'Révisions...';
  const r = await S.syncOnce(F.deps, { thirdParty: app.third, fsHome: app.fsHome, home: app.home });
  assert.ok(r.added.includes('quiz'), 'titre de B : la 1re question');
  assert.deepEqual(r.retitled, ['Déjà vu ce film ? Raconte-moi la fin']);
  const c = JSON.parse(fs.readFileSync(recC, 'utf8'));
  assert.equal(c.title, 'Déjà vu ce film ? Raconte-moi la fin');
  assert.equal(c.processName, 'calm-brave-curie', 'le reste de la fiche est intact');
  // renommée ensuite dans l'app, puis suite sur le site : le nom choisi est gardé
  const recB = path.join(app.dir, `local_${uuidV5(B)}.json`);
  fs.writeFileSync(recB, JSON.stringify({ ...JSON.parse(fs.readFileSync(recB, 'utf8')), title: 'Mon quiz de bio' }, null, 2));
  F.chats[B].meta.lastMessageAt = '2026-11-30T10:00:00Z';
  const r2 = await S.syncOnce(F.deps, { thirdParty: app.third, fsHome: app.fsHome, home: app.home });
  assert.deepEqual(r2.updated, ['Mon quiz de bio']);
  assert.equal(JSON.parse(fs.readFileSync(recB, 'utf8')).title, 'Mon quiz de bio');
  assert.deepEqual(r2.retitled, [], 'déjà corrigé : plus touché');
});
