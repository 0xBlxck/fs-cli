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

test('conversation supprimée dans l\'app : plus jamais recréée (synchro comme import officiel) ; disparues en masse : elles reviennent', async () => {
  const app = fakeApp(), F = fakeFs();
  const opts = n => ({ thirdParty: app.third, fsHome: app.fsHome, home: app.home, now: new Date(`2026-11-29T12:0${n}:00Z`) });
  await S.syncOnce(F.deps, opts(0));
  // l'utilisateur supprime « Mon CV » (synchronisée) et « Déjà là » (import officiel) dans l'app
  fs.rmSync(path.join(app.dir, `local_${uuidV5(A)}.json`));
  fs.rmSync(path.join(app.dir, `local_${uuidV5(C)}.json`));
  const r = await S.syncOnce(F.deps, opts(1));
  assert.deepEqual(r.added, [], 'rien n\'est recréé');
  assert.deepEqual(r.removed.map(x => x.chatId).sort(), [A, C].sort());
  assert.equal(r.removed.find(x => x.chatId === A).title, 'Mon CV');
  assert.equal(fs.existsSync(path.join(app.dir, `local_${uuidV5(A)}.json`)), false);
  const r2 = await S.syncOnce(F.deps, opts(2));
  assert.deepEqual([r2.added, r2.removed], [[], []], 'notée une fois, toujours pas recréée');
  // dossier de l'app vidé (réinstallation) : ce n'est pas l'utilisateur, tout revient
  const app2 = fakeApp();
  await S.syncOnce(F.deps, { ...opts(3), thirdParty: app2.third, fsHome: app2.fsHome });
  for (const f of fs.readdirSync(app2.dir)) if (/^local_/.test(f)) fs.rmSync(path.join(app2.dir, f));
  const r3 = await S.syncOnce(F.deps, { ...opts(4), thirdParty: app2.third, fsHome: app2.fsHome });
  assert.deepEqual(r3.removed, []);
  assert.equal(r3.wiped, true);
  assert.deepEqual(r3.added.sort(), ['Déjà là', 'Mon CV', 'Révisions'].sort(), 'tout est recréé');
});

test('supprimer aussi sur le site (réglage) : copie locale puis suppression ; conversation née dans l\'app via l\'index de la passerelle ; chat prêté ou repris : jamais', async () => {
  const app = fakeApp(), F = fakeFs();
  const X = '55555555-5555-4555-8555-555555555555', Y = '66666666-6666-4666-8666-666666666666';   // scan-ignore
  const CLI = 'c0ffee00-1111-4222-8333-444455556666';   // scan-ignore
  // index de la passerelle : la session née dans l'app (CLI) possède le chat X ; une autre conversation a prêté Y à « cv-pret »
  fs.mkdirSync(path.join(app.fsHome, 'gateway', 'conv'), { recursive: true });
  fs.writeFileSync(path.join(app.fsHome, 'gateway', 'index.json'), JSON.stringify({ sessions: { [`${CLI}|main`]: 'cv1' }, chats: { [X]: 'cv1' } }));
  fs.writeFileSync(path.join(app.fsHome, 'gateway', 'conv', 'cv1.json'), JSON.stringify({ id: 'cv1', chatId: X }));
  const deleted = [];
  const deps = { ...F.deps,
    fetchChat: async id => (id === X ? { chatMessages: [{ role: 'user', content: 'née dans l\'app' }] } : F.deps.fetchChat(id)),
    deleteChat: async id => { deleted.push(id); return true; } };
  const opts = n => ({ thirdParty: app.third, fsHome: app.fsHome, home: app.home, now: new Date(`2026-11-29T13:0${n}:00Z`) });
  await S.syncOnce(deps, opts(0));
  assert.deepEqual(deleted, [], 'rien tant que le réglage est coupé');
  // réglage coupé au moment de la suppression : jamais rattrapé ensuite
  fs.rmSync(path.join(app.dir, `local_${uuidV5(B)}.json`));
  await S.syncOnce(deps, opts(1));
  S.setDeleteOnSite(app.fsHome, true);
  await S.syncOnce(deps, opts(2));
  assert.deepEqual(deleted, [], 'supprimée avant l\'activation : le site n\'est pas touché');
  // réglage activé : « Mon CV » (du site) et la session née dans l'app
  fs.rmSync(path.join(app.dir, `local_${uuidV5(A)}.json`));
  fs.rmSync(path.join(app.dir, 'local_c11b2d8b-061b-4ba5-9a74-dcc0a28ec762.json'));
  const r = await S.syncOnce(deps, opts(3));
  assert.deepEqual(deleted.sort(), [A, X].sort());
  assert.equal(r.siteDeleted.length, 2);
  const corbeille = fs.readdirSync(path.join(app.fsHome, 'claude-app', 'corbeille'));
  assert.equal(corbeille.length, 2, 'une copie par conversation supprimée');
  const copie = JSON.parse(fs.readFileSync(path.join(app.fsHome, 'claude-app', 'corbeille', corbeille.find(f => f.includes('Mon-CV'))), 'utf8'));
  assert.equal(copie.chatId, A);
  assert.equal(copie.chat.chatMessages[1].content, 'Voilà.');
  await S.syncOnce(deps, opts(4));
  assert.equal(deleted.length, 2, 'une seule fois');

  // chat prêté à une autre conversation (emprunt) ou repris : jamais supprimé ; suppression refusée : copie retirée, 3 essais
  const app2 = fakeApp(), F2 = fakeFs();
  fs.mkdirSync(path.join(app2.fsHome, 'gateway', 'conv'), { recursive: true });
  fs.writeFileSync(path.join(app2.fsHome, 'gateway', 'index.json'), JSON.stringify({ sessions: { [`${CLI}|main`]: 'cv1' }, chats: { [Y]: 'cv1' } }));
  fs.writeFileSync(path.join(app2.fsHome, 'gateway', 'conv', 'cv1.json'), JSON.stringify({ id: 'cv1', chatId: Y }));
  fs.writeFileSync(path.join(app2.fsHome, 'gateway', 'conv', 'cv0.json'), JSON.stringify({ id: 'cv0', chatId: null, borrowedBy: 'cv1' }));
  const tried = [];
  const deps2 = { ...F2.deps, deleteChat: async id => { tried.push(id); return false; } };
  const o2 = n => ({ thirdParty: app2.third, fsHome: app2.fsHome, home: app2.home, now: new Date(`2026-11-29T14:0${n}:00Z`), deleteOnSite: true });
  await S.syncOnce(deps2, o2(0));
  fs.rmSync(path.join(app2.dir, 'local_c11b2d8b-061b-4ba5-9a74-dcc0a28ec762.json'));
  fs.rmSync(path.join(app2.dir, `local_${uuidV5(B)}.json`));
  for (let i = 1; i <= 4; i++) await S.syncOnce(deps2, o2(i));
  assert.ok(!tried.includes(Y), 'chat prêté par une autre conversation : jamais supprimé');
  assert.deepEqual(tried, [B, B, B], 'refusée : 3 essais puis abandon');
  assert.equal(fs.existsSync(path.join(app2.fsHome, 'claude-app', 'corbeille')) ? fs.readdirSync(path.join(app2.fsHome, 'claude-app', 'corbeille')).length : 0, 0, 'pas de copie laissée pour une suppression ratée');
  const st = JSON.parse(fs.readFileSync(S.stateFile(app2.fsHome), 'utf8'));
  assert.equal(st.removed[uuidV5(B)].site, 'refusée');
  assert.equal(st.removed['c0ffee00-1111-4222-8333-444455556666'].site, 'chat partagé');   // scan-ignore
});

test('dossier des sessions (vu en vrai, PC neuf) : celui du journal de l\'app, sinon celui qui sert, sinon le dossier de compte vide ; introuvable → explication claire', async () => {
  const third = fs.mkdtempSync(path.join(tmp, 'Claude-3p-'));
  assert.match(S.sessionsDirProblem(path.join(third, 'absent')), /fs-cli app-install/);
  assert.equal(S.sessionsDir(third), null);
  assert.match(S.sessionsDirProblem(third), /ouvre-la une fois/);
  // app ouverte une fois, aucune conversation, pas de réglages Cowork : le dossier de compte vide suffit (avant : jamais trouvé)
  const d = path.join(third, 'local-agent-mode-sessions', 'compte', 'org');
  fs.mkdirSync(d, { recursive: true });
  fs.mkdirSync(path.join(third, 'local-agent-mode-sessions', 'compte', '.cowork-mkt-x'), { recursive: true });
  assert.equal(S.sessionsDir(third), d, 'dossier de compte vide accepté, dossiers cachés ignorés');
  // un autre compte, plus récent mais vide, ne passe pas devant celui qui a des conversations
  const d2 = path.join(third, 'local-agent-mode-sessions', 'autre', 'org2');
  fs.writeFileSync(path.join(d, 'local_abc.json'), '{}');
  fs.mkdirSync(d2, { recursive: true });
  assert.equal(S.sessionsDir(third), d, 'le dossier qui a des conversations d\'abord');
  // le journal de l'app dit lequel elle a chargé : il gagne (lignes Windows en CRLF)
  fs.mkdirSync(path.join(third, 'logs'), { recursive: true });
  fs.writeFileSync(path.join(third, 'logs', 'main.log'), `2026-11-29 14:27:48 [info] Loaded 0 persisted sessions from ${d}\r\n2026-11-30 09:00:00 [info] Loaded 0 persisted sessions from ${d2}\r\nautre ligne\r\n`);
  assert.equal(S.sessionsDir(third), d2, 'le dernier chargé par l\'app');
  fs.appendFileSync(path.join(third, 'logs', 'main.log'), '2026-11-30 10:00:00 [info] Loaded 3 persisted sessions from C:\\ailleurs\\x\r\n');
  assert.equal(S.sessionsDirFromLog(third), null, 'jamais un dossier hors de local-agent-mode-sessions');
  const r = await S.syncOnce(fakeFs().deps, { thirdParty: path.join(third, 'absent'), fsHome: fs.mkdtempSync(path.join(tmp, 'fs-')) });
  assert.equal(r.ok, false);
  assert.match(r.reason, /fs-cli app-install/);
});
