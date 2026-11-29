// Export des conversations France Student au format de claude.ai, importé par l'app Claude (src/fsexport.js).
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import test from 'node:test';
import assert from 'node:assert/strict';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fscli-export-'));
process.env.FS_CLI_HOME = path.join(tmp, 'home');
const X = await import('../src/fsexport.js');

/** lecteur de zip minimal (répertoire central + inflate) : vérifie aussi le CRC de chaque fichier */
function unzip(buf) {
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.ok(end >= 0, 'fin de répertoire central');
  const count = buf.readUInt16LE(end + 10), cdOff = buf.readUInt32LE(end + 16);
  const out = {};
  for (let i = 0, p = cdOff; i < count; i++) {
    assert.equal(buf.readUInt32LE(p), 0x02014b50);
    const method = buf.readUInt16LE(p + 10), crc = buf.readUInt32LE(p + 16), csize = buf.readUInt32LE(p + 20), size = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32), loc = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nlen).toString('utf8');
    const lnlen = buf.readUInt16LE(loc + 26), lxlen = buf.readUInt16LE(loc + 28);
    const raw = buf.subarray(loc + 30 + lnlen + lxlen, loc + 30 + lnlen + lxlen + csize);
    const data = method === 8 ? zlib.inflateRawSync(raw) : raw;
    assert.equal(data.length, size, name);
    assert.equal(zlib.crc32(data) >>> 0, crc, `CRC de ${name}`);
    out[name] = data.toString('utf8');
    p += 46 + nlen + xlen + clen;
  }
  return out;
}

test('UUID v5 (vecteur de la RFC 4122) ; identifiant de session de l\'import = v5 de l\'identifiant de conversation', () => {
  assert.equal(X.uuidV5('www.example.com', '6ba7b810-9dad-11d1-80b4-00c04fd430c8'), '2ed6657d-e927-568b-95e1-2665a8aea6a2');   // scan-ignore
  assert.match(X.uuidV5('abcdef01-2345-4678-89ab-cdef01234567'), /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);   // scan-ignore
});

test('messages nettoyés : étiquette, préambule de la passerelle (avec consignes CLAUDE.md), notes de FS-CLI et reprises techniques retirés', () => {
  const pre = '[9108·cc] Contexte : dossier de travail C:\\x (Windows 11 Pro, pas de dépôt git). Les chemins relatifs partent de ce dossier.\nLes commandes de run_command s\'exécutent dans PowerShell.\nDate : 29/11/2026.\n[Consignes du projet (CLAUDE.md, extrait) :\n# Projet\n\nRègle 1\n\nRègle 2]\n\nfais le README';
  assert.equal(X.cleanMessage('user', pre), 'fais le README');
  assert.equal(X.cleanMessage('user', '[Suite de cette conversation : l\'utilisateur la continue maintenant depuis son dossier de travail (ci-dessous). Ce qui précède reste valable.]\n[9108·cc] Contexte : dossier de travail C:\\x (Windows, pas de dépôt git). Les chemins relatifs partent de ce dossier.\nDate : 29/11/2026.\n\ntest'), 'test');
  assert.equal(X.cleanMessage('user', '[7f3a] salut\n\n[Info de FS-CLI : fichier joint]'), 'salut');
  assert.equal(X.cleanMessage('user', '(L\'utilisateur a interrompu l\'action précédente.)\nreprends'), 'reprends');
  assert.equal(X.cleanMessage('user', 'Continue : ta réponse précédente a été coupée par une coupure réseau.'), '');
  assert.equal(X.cleanMessage('user', null), '');
  assert.equal(X.cleanMessage('assistant', '  [abcd] réponse  '), '[abcd] réponse', 'les réponses du modèle ne sont pas touchées');
  assert.equal(X.cleanTitle('[2c45] t\'es dans...'), 't\'es dans...');
});

test('conversation France Student → format de claude.ai : appels d\'outils sautés, même côté réuni, chaîne de messages, projet gardé', () => {
  const meta = { id: 'ABCDEF01-2345-4678-89AB-CDEF01234567', title: '[ab12] Mon CV', projectId: 'p1', createdAt: '2026-11-20T10:00:00Z', lastMessageAt: '2026-11-21T10:00:00Z' };   // scan-ignore
  const chat = { chatMessages: [
    { id: 1, role: 'user', content: '[ab12] refais mon CV', createdAt: '2026-11-20T10:00:00Z' },
    { id: 2, role: 'assistant', content: '', toolCalls: [{ name: 'read_file' }], createdAt: '2026-11-20T10:00:01Z' },
    { id: 3, role: 'user', content: null, createdAt: '2026-11-20T10:00:02Z' },
    { id: 4, role: 'assistant', content: 'Je lis le fichier.', createdAt: '2026-11-20T10:00:03Z' },
    { id: 5, role: 'assistant', content: 'Voilà ton CV.', createdAt: '2026-11-20T10:00:04Z' },
    { id: 6, role: 'user', content: 'merci', createdAt: '2026-11-20T10:01:00Z' },
    { id: 7, role: 'system', content: 'x' },
  ] };
  const c = X.toClaudeAiConversation(meta, chat);
  assert.equal(c.uuid, 'abcdef01-2345-4678-89ab-cdef01234567');   // scan-ignore
  assert.equal(c.name, 'Mon CV');
  assert.equal(c.project_uuid, 'p1');
  assert.deepEqual(c.chat_messages.map(m => [m.sender, m.text]), [['human', 'refais mon CV'], ['assistant', 'Je lis le fichier.\n\nVoilà ton CV.'], ['human', 'merci']]);
  assert.equal(c.chat_messages[0].parent_message_uuid, null);
  assert.equal(c.chat_messages[1].parent_message_uuid, c.chat_messages[0].uuid);
  assert.equal(c.chat_messages[1].content[0].text, 'Je lis le fichier.\n\nVoilà ton CV.');
  assert.equal(new Set(c.chat_messages.map(m => m.uuid)).size, 3);
  assert.equal(X.toClaudeAiConversation({ id: 'x' }, { chatMessages: [{ role: 'user', content: null }] }), null, 'rien de lisible');
});

test('export complet : zip lisible (conversations.json + projects.json), projets utilisés seulement, sessions notées pour la passerelle', async () => {
  const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222', C = '33333333-3333-4333-8333-333333333333';   // scan-ignore
  const P = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', Q = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';   // scan-ignore
  const chats = { [A]: [{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }], [B]: [{ role: 'user', content: null }], [C]: null };
  const deps = {
    listChats: async () => [{ id: A, title: 'Alpha', projectId: P, lastMessageAt: '2026-11-02' }, { id: B, title: 'Vide' }, { id: C, title: 'Cassée' }, { id: 'pas-un-uuid' }, { id: '44444444-4444-4444-8444-444444444444', title: '[ab12·cc] Née dans l\'app' }],   // scan-ignore
    listProjects: async () => [{ id: P, name: 'Cours', customInstructions: 'Réponds en français', createdAt: '2026-11-01' }, { id: Q, name: 'Inutilisé' }],
    fetchChat: async id => (chats[id] ? { chatMessages: chats[id] } : null),
  };
  const r = await X.buildFsExport(deps, { now: new Date('2026-11-29T12:00:00Z') });
  assert.equal(r.conversations, 1);
  assert.equal(r.projects, 1);
  assert.equal(r.claudeSide, 1, 'conversation née dans l\'app ou fs-cli claude : déjà côté Claude, pas exportée (sinon doublon)');
  assert.deepEqual(r.skipped.map(s => [s.id, s.why]).sort(), [[B, 'vide'], [C, 'illisible']]);
  const files = unzip(r.zip);
  assert.deepEqual(Object.keys(files).sort(), ['conversations.json', 'projects.json']);
  const conv = JSON.parse(files['conversations.json']), proj = JSON.parse(files['projects.json']);
  assert.equal(conv[0].uuid, A);
  assert.equal(conv[0].project_uuid, P);
  assert.deepEqual(proj.map(p => [p.uuid, p.name, p.prompt_template]), [[P, 'Cours', 'Réponds en français']]);
  assert.deepEqual(r.sessions, { [X.uuidV5(A)]: { chatId: A, title: 'Alpha' } });
  const only = await X.buildFsExport(deps, { ids: [B.toUpperCase()] });
  assert.equal(only.conversations, 0);
  const home = path.join(tmp, 'h');
  X.saveImports(home, r.sessions, new Date('2026-11-29T12:00:00Z'));
  X.saveImports(home, { 'autre': { chatId: B, title: 'Vide' } });
  assert.deepEqual(Object.keys(X.readImports(home)).sort(), [X.uuidV5(A), 'autre'].sort(), 'fusion avec les imports précédents');
  assert.deepEqual(X.readImports(path.join(tmp, 'rien')), {});
});
