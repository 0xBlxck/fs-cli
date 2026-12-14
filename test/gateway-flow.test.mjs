// Tests de bout en bout de la passerelle Claude Code (src/gateway/index.js + fsturn.js), scénarios (a) à (t) du § 5.1.
// Vrai serveur HTTP sur 127.0.0.1 port 0, requêtes de Claude Code construites à partir des captures réelles (req-03),
// faux France Student injecté (test/gateway-helpers.mjs) : aucun appel réseau externe.
// Chaque scénario se termine par assertClean strict sur tous les corps envoyés au faux FS (I1) et par la vérification d'I3.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { tmpHome, loadFixture, parseSse, fakeFs, deferred } from './gateway-helpers.mjs';   // pose FS_CLI_HOME avant tout import de src/

const { startGateway } = await import('../src/gateway/index.js');
const { assertClean } = await import('../src/gateway/outbound.js');
const { decodeId } = await import('../src/gateway/ids.js');
const { estimateTokens } = await import('../src/gateway/anthropic.js');
const { MESSAGES, limitMessage, CLARIFY } = await import('../src/gateway/recover.js');
const { SUBAGENT_REFUSAL, SUBAGENT_BUSY, WEB_SEARCH_OFF, SIDE_QUESTION_OFF } = await import('../src/gateway/background.js');
const { LOCAL } = await import('../src/gateway/toolmap.js');

const BASE = loadFixture('req-03');
const FIRST = BASE.body.messages[0];                                     // 1er message réel (rappel de contexte + demande)
const FAST = { pingMs: 30, headerWaitMs: 5000, idleMs: 60, reattachDelays: [0, 0, 0], busyDelays: [0, 0, 0], upstreamDelays: [0, 0], maxToolWait: 20 };
const HELLO = 'C:\\proj\\hello.txt';

// ── Aides ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

const user = text => ({ role: 'user', content: [{ type: 'text', text }] });
const asst = r => ({ role: 'assistant', content: r.sse ? r.sse.message.content : r.json.content });
const results = (...rs) => ({ role: 'user', content: rs.map(([id, content, isError]) => ({ type: 'tool_result', tool_use_id: id, content, ...(isError ? { is_error: true } : {}) })) });
const readCall = (callId, p = 'hello.txt') => ({ callId, name: 'read_file', arguments: { path: p } });

/** Requête Claude Code : system et tools de la capture req-03, messages fournis. */
function ccReq(messages, { session = 'sess-a', agentId = null, model = null, stream = true, body = {} } = {}) {
  const b = { ...structuredClone(BASE.body), messages, stream, ...(model ? { model } : {}), ...body };
  return { body: b, headers: { 'x-claude-code-session-id': session, ...(agentId ? { 'x-claude-code-agent-id': agentId } : {}) } };
}

/** Requête HTTP vers la passerelle ; → { status, headers, text, json, sse } (sse analysé strictement). */
function call(gw, r, { method = 'POST', path: p = '/v1/messages?beta=true' } = {}) {
  return new Promise((resolve, reject) => {
    const data = r?.body == null ? null : Buffer.from(JSON.stringify(r.body));
    const headers = { authorization: `Bearer ${gw.token}`, ...(data ? { 'content-type': 'application/json', 'content-length': data.length } : {}), ...(r?.headers || {}) };
    const req = http.request({ host: '127.0.0.1', port: gw.port, method, path: p, headers }, res => {
      const parts = [];
      res.on('data', c => parts.push(c));
      res.on('end', () => {
        const text = Buffer.concat(parts).toString('utf8');
        let json = null; try { json = JSON.parse(text); } catch {}
        const sse = /event-stream/.test(res.headers['content-type'] || '') ? parseSse(text) : null;
        resolve({ status: res.statusCode, headers: res.headers, text, json, sse });
      });
    });
    req.on('error', reject);
    req.end(data ?? undefined);
  });
}

/** Lit le flux jusqu'à ce que until(texte reçu) soit vrai, puis coupe la connexion (Échap dans Claude Code). → texte SSE reçu */
function callUntil(gw, r, until) {
  return new Promise((resolve, reject) => {
    const data = Buffer.from(JSON.stringify(r.body));
    const req = http.request({ host: '127.0.0.1', port: gw.port, method: 'POST', path: '/v1/messages?beta=true',
      headers: { authorization: `Bearer ${gw.token}`, 'content-type': 'application/json', 'content-length': data.length, ...r.headers } }, res => {
      let text = '';
      res.on('data', c => { text += c; if (until(text)) { req.destroy(); resolve(text); } });
      res.on('end', () => resolve(text));
      res.on('error', () => {});
    });
    req.on('error', e => { if (e.code !== 'ECONNRESET') reject(e); });
    req.end(data);
  });
}

const tick = ms => new Promise(r => setTimeout(r, ms));
async function until(cond, ms = 3000) {
  const end = Date.now() + ms;
  while (!cond()) { if (Date.now() > end) throw new Error('condition jamais atteinte'); await tick(5); }
}

/**
 * Passerelle de test sur un faux FS. Chaque appel stream mémorise les appels que FS attend VRAIMENT avant l'envoi
 * (dernier message assistant du chat avec toolCalls) : c'est la référence de la vérification d'I3.
 */
async function setup(t, script = {}, opts = {}, { fake = null, storeDir = null } = {}) {
  fake ||= fakeFs(script);
  if (!fake.expected) {
    fake.expected = [];
    const orig = fake.deps.stream;
    fake.deps.stream = o => {
      const last = o?.chatId ? fake.chats.get(o.chatId)?.messages.at(-1) : null;
      fake.expected.push(last?.role === 'assistant' ? (last.toolCalls || []).map(c => c.callId) : []);
      return orig(o);
    };
  }
  const dir = storeDir || tmpHome({ prefix: 'fscli-gwflow-' });
  const lines = [];
  const gw = await startGateway({
    port: 0, deps: fake.deps, log: { line: o => lines.push(o), debug() {} },
    opts: { storeDir: dir, agentsFile: path.join(dir, 'agents.json'), defaultAgentId: -2003, timing: FAST, cwd: 'C:\\proj', ...opts },
  });
  t.after(() => gw.close());
  return { fake, gw, dir, lines };
}

/** I1 (assertClean strict sur chaque corps envoyé) et I3 (chaque appel attendu reçoit exactement une réponse, rien d'autre). */
function checkInvariants(fake) {
  fake.sent.forEach((s, i) => {
    assertClean(structuredClone(s), { strict: true });
    if (!s.toolResults) return;
    const ids = s.toolResults.map(r => r.callId);
    assert.equal(new Set(ids).size, ids.length, `I3 : réponse en double dans l'envoi ${i}`);
    assert.deepEqual([...ids].sort(), [...fake.expected[i]].sort(), `I3 : envoi ${i}`);
    for (const id of ids) assert.equal(decodeId(id), null, `I3 : id synthétique ${id} dans l'envoi ${i}`);
  });
  assert.deepEqual(fake.errors, [], 'tours du faux FS épuisés');
}

// ── (a) à (c) : tours normaux, ordre, déduplication ───────────────────────────────────────────────────────────────────

test('(a) lecture → résultat → réponse finale : 2 POST, le 2e ne contient que toolResults', async t => {
  const { fake, gw } = await setup(t, {
    files: { [HELLO]: 'contenu de test\n' },
    turns: [{ text: 'Je lis le fichier. ', toolCalls: [readCall('call_1')] }, 'Le fichier contient « contenu de test ».'],
  });
  const r1 = await call(gw, ccReq([FIRST]));
  assert.equal(r1.status, 200);
  assert.equal(r1.sse.message.stop_reason, 'tool_use');
  assert.equal(r1.sse.text, 'Je lis le fichier. ');
  const [use] = r1.sse.toolUses;
  assert.equal(use.name, 'Read');
  assert.deepEqual(use.input, { file_path: HELLO });
  assert.deepEqual(decodeId(use.id), { kind: 'f', chatId: 'chat-1', callId: 'call_1' });
  assert.equal(r1.sse.message.usage.input_tokens, estimateTokens(ccReq([FIRST]).body));

  const req2 = ccReq([FIRST, asst(r1), results([use.id, '1\tcontenu de test\n2\t'])]);
  const r2 = await call(gw, req2);
  assert.equal(r2.sse.text, 'Le fichier contient « contenu de test ».');
  assert.equal(r2.sse.message.stop_reason, 'end_turn');

  assert.equal(fake.sent.length, 2);
  const [s1, s2] = fake.sent;
  assert.ok(s1.register && s1.chatId === null);
  assert.match(s1.content, /^\[[0-9a-f]{4}·cc\] Contexte : dossier de travail C:\\proj/);
  assert.match(s1.content, /lis hello\.txt et dis-moi ce qu'il contient$/);
  assert.equal(s2.chatId, 'chat-1');
  assert.equal(s2.content, undefined);
  assert.deepEqual(s2.toolResults, [{ callId: 'call_1', output: '1: contenu de test\n2: ', isError: false }]);
  checkInvariants(fake);
});

test('(b) 3 appels → 1 POST avec les 3 résultats dans l\'ordre des appels', async t => {
  const { fake, gw } = await setup(t, {
    files: { [HELLO]: 'x\n', 'C:\\proj\\a.txt': 'y\n' },
    turns: [{ text: 'Trois actions. ', toolCalls: [readCall('call_1'), { callId: 'call_2', name: 'search_files', arguments: { query: 'foo' } },
      { callId: 'call_3', name: 'run_command', arguments: { command: 'npm test' } }] }, 'Fini.'],
  });
  const r1 = await call(gw, ccReq([user('fais trois choses')]));
  assert.deepEqual(r1.sse.toolUses.map(u => u.name), ['Read', 'Grep', 'Bash']);
  const [a, b, c] = r1.sse.toolUses.map(u => u.id);
  // Claude Code renvoie les résultats dans un ordre quelconque : FS les reçoit dans l'ordre de ses appels
  await call(gw, ccReq([user('fais trois choses'), asst(r1), results([c, 'ok'], [a, '1\tx'], [b, 'No matches found'])]));
  assert.equal(fake.sent.length, 2);
  assert.deepEqual(fake.sent[1].toolResults.map(r => r.callId), ['call_1', 'call_2', 'call_3']);
  assert.equal(fake.sent[1].toolResults[1].output, 'Aucun résultat.');
  checkInvariants(fake);
});

test('(c) même requête en parallèle, puis à la suite, puis en stream:false → un seul POST', async t => {
  const hold = deferred();
  const { fake, gw } = await setup(t, { turns: [{ text: 'Bonjour à toi !', hold: hold.promise }] });
  const req = ccReq([user('salut')]);
  const p1 = call(gw, req);
  await until(() => fake.sent.length === 1);
  const p2 = call(gw, req);                                             // réessai pendant la génération : il la rejoint
  await tick(30);
  hold.open();
  const [r1, r2] = await Promise.all([p1, p2]);
  const r3 = await call(gw, req);                                       // réessai après la fin : rejoué depuis le cache
  const r4 = await call(gw, { ...req, body: { ...req.body, stream: false } });   // repli non-stream de Claude Code
  for (const r of [r1, r2, r3]) assert.equal(r.sse.text, 'Bonjour à toi !');
  assert.equal(r4.json.type, 'message');
  assert.equal(r4.json.content[0].text, 'Bonjour à toi !');
  assert.equal(r3.sse.message.id, r1.sse.message.id);
  assert.equal(fake.sent.length, 1);
  checkInvariants(fake);
});

// ── (d) à (g) : coupures, rattachement, vérification de l'état ───────────────────────────────────────────────────────

test('(d) coupure après acceptation → resume avec Last-Event-ID, jamais un 2e POST, texte non dupliqué', async t => {
  const { fake, gw } = await setup(t, { turns: [{ text: 'un deux trois quatre cinq six', cut: 2 }] });
  const r = await call(gw, ccReq([user('compte')]));
  assert.equal(r.sse.text, 'un deux trois quatre cinq six');
  assert.equal(fake.sent.length, 1);
  assert.equal(fake.calls.resume.length, 1);
  assert.deepEqual(fake.calls.resume[0], { chatId: 'chat-1', lastEventId: '2' });
  checkInvariants(fake);
});

test('(e) resume impossible, le chat montre un assistant avec toolCalls → tool_use émis (suffixe de texte seulement)', async t => {
  const { fake, gw } = await setup(t, {
    files: { [HELLO]: 'x\n' },
    resume: 'fail',
    turns: [{ text: 'Je regarde le fichier. ', toolCalls: [readCall('call_9')], cut: 1 }],
  });
  const r = await call(gw, ccReq([user('regarde hello')]));
  assert.equal(r.sse.text, 'Je regarde le fichier. ');
  assert.equal(r.sse.toolUses.length, 1);
  assert.deepEqual(decodeId(r.sse.toolUses[0].id), { kind: 'f', chatId: 'chat-1', callId: 'call_9' });
  assert.equal(fake.calls.resume.length, 3);
  assert.equal(fake.calls.fetchChat.length, 1);
  assert.equal(fake.sent.length, 1);
  checkInvariants(fake);
});

test('(f) le chat se termine par un message user orphelin → « Continue » une seule fois', async t => {
  const { fake, gw } = await setup(t, {
    turns: [{ text: '', sseError: { code: 'GENERATION_INTERRUPTED' } }, 'Suite et fin.'],
  });
  const r = await call(gw, ccReq([user('écris la suite')]));
  assert.equal(r.sse.text, 'Suite et fin.');
  assert.equal(fake.sent.length, 2);
  assert.equal(fake.sent[1].content, MESSAGES.continueCut);
  assert.equal(fake.sent[1].chatId, 'chat-1');
  assert.ok(fake.sent[1].clientTools?.length);
  checkInvariants(fake);
});

test('(g) 409 sur toolResults → reconcile → résultats envoyés en content', async t => {
  const { fake, gw } = await setup(t, {
    files: { [HELLO]: 'x\n' },
    turns: [{ text: 'Je lis. ', toolCalls: [readCall('call_1')] }, { fail: 409 }, 'Réponse finale.'],
    chats: { 'chat-1': { id: 'chat-1', chatMessages: [{ role: 'user', content: 'q' }, { role: 'assistant', content: 'déjà répondu' }] } },
  });
  const m1 = user('lis hello');
  const r1 = await call(gw, ccReq([m1]));
  const r2 = await call(gw, ccReq([m1, asst(r1), results([r1.sse.toolUses[0].id, '1\tcontenu de test'])]));
  assert.equal(r2.sse.text, 'Réponse finale.');
  assert.equal(fake.sent.length, 3);
  assert.ok(fake.sent[1].toolResults);
  assert.equal(fake.sent[2].toolResults, undefined);
  assert.match(fake.sent[2].content, /Résultats des actions précédentes[\s\S]*1: contenu de test/);
  assert.equal(fake.calls.fetchChat.length, 1);
  checkInvariants(fake);
});

// ── (h) à (k) : refus GPT, quota, session, mode texte ────────────────────────────────────────────────────────────────

const REFUSAL = 'Je ne peux pas accéder à tes fichiers ni exécuter de commandes sur ton PC.';

test('(h, mesuré en vrai le 02/12) GPT, conversation neuve → la demande seule dès le premier envoi (sans le contexte qui le faisait refuser)', async t => {
  const { fake, gw, lines } = await setup(t, { files: { [HELLO]: 'x\n' }, turns: [{ text: 'Je lis. ', toolCalls: [readCall('call_1')] }] });
  const r = await call(gw, ccReq([user('lis hello.txt')], { model: 'gpt-6-astra' }));
  assert.equal(r.sse.toolUses.length, 1);
  assert.equal(fake.sent.length, 1, 'un seul envoi, aucune conversation gaspillée');
  assert.match(fake.sent[0].content, /^\[[0-9a-f]{4}·cc\] lis hello\.txt$/, 'la demande seule, avec l\'étiquette de session');
  assert.equal(fake.sent[0].agentId, -1004);
  assert.ok(lines.some(l => l.event === 'gpt'));
  checkInvariants(fake);
});

test('(h) GPT refuse quand même au 1er tour → message clair qui renvoie au sélecteur de l\'app, jamais un autre modèle à sa place', async t => {
  const { fake, gw } = await setup(t, { turns: [REFUSAL] });
  const r = await call(gw, ccReq([user('lis hello.txt')], { model: 'gpt-6-astra' }));
  assert.equal(fake.sent.length, 1);
  assert.ok(r.sse.text.startsWith(MESSAGES.giveUp));
  assert.match(MESSAGES.giveUp, /sélecteur de modèles de l'app/);
  assert.ok(fake.sent.every(s => s.agentId === -1004), 'toujours le modèle choisi');
  checkInvariants(fake);
});

test('(h) refus GPT au 3e tour → CLARIFY dans le même chat (même modèle), puis abandon avec « /model » — jamais Sonnet tout seul', async t => {
  const { fake, gw } = await setup(t, {
    files: { [HELLO]: 'x\n' },
    turns: ['Bonjour, que veux-tu faire ?', 'D\'accord, dis-moi quel fichier.', REFUSAL, REFUSAL],
  });
  const opt = { model: 'gpt-6-luna' };
  const m = [user('salut')];
  const r1 = await call(gw, ccReq(m, opt));
  m.push(asst(r1), user('aide-moi'));
  const r2 = await call(gw, ccReq(m, opt));
  m.push(asst(r2), user('lis hello.txt'));
  const r3 = await call(gw, ccReq(m, opt));
  assert.equal(fake.sent.length, 4);
  assert.equal(fake.registered.length, 1);
  assert.equal(fake.sent[3].content, CLARIFY);
  assert.equal(fake.sent[3].chatId, 'chat-1');
  assert.ok(fake.sent.every(s => s.agentId === -1002), 'toujours le modèle choisi');
  assert.ok(r3.sse.text.startsWith(MESSAGES.giveUp));
  assert.match(MESSAGES.giveUp, /\/model/);
  assert.ok(r3.sse.text.includes('accéder à tes fichiers'), 'personne ne prend le relais : la réponse du modèle est montrée sous l\'avis');
  checkInvariants(fake);
});

test('(h2) refus de GPT Astra au 3e tour → abandon tout de suite (ni précision, ni autre modèle)', async t => {
  const { fake, gw } = await setup(t, { turns: ['Bonjour.', 'D\'accord.', REFUSAL] });
  const opt = { model: 'gpt-6-astra' };
  const m = [user('salut')];
  const r1 = await call(gw, ccReq(m, opt));
  m.push(asst(r1), user('aide-moi'));
  const r2 = await call(gw, ccReq(m, opt));
  m.push(asst(r2), user('lis hello.txt'));
  const r3 = await call(gw, ccReq(m, opt));
  assert.equal(fake.sent.length, 3);
  assert.ok(fake.sent.every(s => s.agentId === -1004));
  assert.ok(r3.sse.text.startsWith(MESSAGES.giveUp));
  checkInvariants(fake);
});

test('(i) limite du jour → emprunt d\'une conversation existante, avec avertissement', async t => {
  const { fake, gw } = await setup(t, { created: 49, turns: ['Réponse A.', 'Réponse B.'] });
  await call(gw, ccReq([user('tâche A')], { session: 'sess-a' }));
  fake.advance(11 * 60_000);                                            // A inactive depuis plus de 10 min : empruntable
  const r = await call(gw, ccReq([user('tâche B')], { session: 'sess-b' }));
  assert.equal(r.status, 200);
  assert.ok(r.sse.text.startsWith(MESSAGES.borrow));
  assert.equal(fake.sent.length, 2);
  assert.equal(fake.sent[1].chatId, 'chat-1');
  assert.equal(fake.sent[1].register, undefined);
  assert.match(fake.sent[1].content, /^\[Nouvelle tâche, sans rapport avec ce qui précède\.\]\n\[[0-9a-f]{4}·cc\] Contexte/);
  assert.match(fake.sent[1].content, /tâche B$/);
  checkInvariants(fake);
});

test('(i) limite du jour et rien d\'empruntable → 400 en français avec l\'heure de remise à zéro', async t => {
  const { fake, gw } = await setup(t, { created: 50, turns: [] });
  const r = await call(gw, ccReq([user('tâche')]));
  assert.equal(r.status, 400);
  assert.equal(r.json.error.type, 'invalid_request_error');
  assert.equal(r.json.error.message, limitMessage(fake.quota().resetText));
  assert.match(r.json.error.message, /remise à zéro .*\d/);
  assert.equal(fake.sent.length, 0);
  checkInvariants(fake);
});

test('(j) 401 de France Student → 400 « fs-cli --login » (jamais 401)', async t => {
  const { fake, gw } = await setup(t, { turns: [{ fail: 'auth' }] });
  const r = await call(gw, ccReq([user('bonjour')]));
  assert.equal(r.status, 400);
  assert.equal(r.json.error.type, 'invalid_request_error');
  assert.match(r.json.error.message, /fs-cli --login/);
  checkInvariants(fake);
});

test('(k) NATIVE_UNSUPPORTED → même envoi sans clientTools, réponse en texte seul avec la note', async t => {
  const { fake, gw } = await setup(t, { turns: [{ fail: 'native' }, 'Réponse en texte.'] });
  const r = await call(gw, ccReq([user('bonjour')]));
  assert.equal(fake.sent.length, 2);
  assert.ok(fake.sent[0].clientTools?.length);
  assert.equal(fake.sent[1].clientTools, undefined);
  assert.equal(fake.sent[1].toolResults, undefined);
  assert.equal(fake.sent[1].content, fake.sent[0].content);
  assert.ok(r.sse.text.startsWith(MESSAGES.nativeOff));
  assert.ok(r.sse.text.endsWith('Réponse en texte.'));
  checkInvariants(fake);
});

// ── (l) et (m) : documents et micro-tour local ───────────────────────────────────────────────────────────────────────

test('(l) createDocument → Write synthétique → fin locale sans FS → note au prochain envoi', async t => {
  const { fake, gw } = await setup(t, {
    turns: [{ text: 'Voici le document demandé.', documents: [{ title: 'notes.md', kind: 'text', content: '# Notes\n' }] }, 'Avec plaisir.'],
  });
  const opt = { model: 'gpt-6-astra' };
  const m = [user('écris des notes')];
  const r1 = await call(gw, ccReq(m, opt));
  const [w] = r1.sse.toolUses;
  assert.equal(w.name, 'Write');
  assert.deepEqual(w.input, { file_path: 'C:\\proj\\notes.md', content: '# Notes\n' });
  assert.equal(decodeId(w.id).kind, 's');
  m.push(asst(r1), results([w.id, 'File created successfully at: C:\\proj\\notes.md']));
  const r2 = await call(gw, ccReq(m, opt));
  assert.equal(r2.sse.text, 'C\'est fait : notes.md écrit.');
  assert.equal(fake.sent.length, 1);                                    // fin de tour locale : 0 appel FS
  m.push(asst(r2), user('merci'));
  await call(gw, ccReq(m, opt));
  assert.equal(fake.sent.length, 2);
  assert.equal(fake.sent[1].toolResults, undefined);
  assert.match(fake.sent[1].content, /Ton document « notes\.md » a été écrit dans notes\.md\.[\s\S]*merci$/);
  checkInvariants(fake);
});

test('(l2) site du panneau sans nom : écrit dans le dossier de la demande ; écriture refusée → jamais « C\'est fait »', async t => {
  const { fake, gw } = await setup(t, {
    turns: [{ text: 'J’ai créé le site dans le panneau.', documents: [{ title: 'Astra — Site de démonstration', kind: 'code', content: '<!DOCTYPE html><html></html>' }] }],
  });
  const opt = { model: 'gpt-6-astra' };
  const m = [user('ok vasy dans le dossier C:\\sites\\astra dev moi un site pour prouver que tu marche')];
  const r1 = await call(gw, ccReq(m, opt));
  const [w] = r1.sse.toolUses;
  assert.equal(w.input.file_path, 'C:\\sites\\astra\\index.html');
  m.push(asst(r1), results([w.id, 'Claude requested permissions to write to C:\\sites\\astra\\index.html, but you haven\'t granted it yet.', true]));
  const r2 = await call(gw, ccReq(m, opt));
  assert.doesNotMatch(r2.sse.text, /C'est fait/);
  assert.match(r2.sse.text, /Fichier non écrit \(écriture refusée\) : C:\\sites\\astra\\index\.html/);
  assert.equal(fake.sent.length, 1);
  checkInvariants(fake);
});

test('(m) « File has not been read yet » → micro-tour local [Read, Edit] → un seul résultat envoyé à FS', async t => {
  const { fake, gw } = await setup(t, {
    turns: [{ text: 'Je corrige. ', toolCalls: [{ callId: 'call_1', name: 'edit_file', arguments: { path: 'a.txt', old_text: 'x', new_text: 'y' } }] }, 'Corrigé.'],
  });
  const m = [user('corrige a.txt')];
  const r1 = await call(gw, ccReq(m));
  const [edit] = r1.sse.toolUses;
  assert.equal(edit.name, 'Edit');
  m.push(asst(r1), results([edit.id, '<tool_use_error>File has not been read yet. Read it first before writing to it.</tool_use_error>', true]));
  const r2 = await call(gw, ccReq(m));
  assert.equal(fake.sent.length, 1);                                    // micro-tour : aucun appel FS
  assert.deepEqual(r2.sse.toolUses.map(u => u.name), ['Read', 'Edit']);
  const [read, edit2] = r2.sse.toolUses;
  assert.equal(decodeId(read.id).kind, 's');
  assert.deepEqual(decodeId(edit2.id), { kind: 'r', chatId: 'chat-1', callId: 'call_1', n: 1 });
  assert.deepEqual(edit2.input, edit.input);
  m.push(asst(r2), results([read.id, '1\tx'], [edit2.id, 'The file C:\\proj\\a.txt has been updated successfully.']));
  const r3 = await call(gw, ccReq(m));
  assert.equal(r3.sse.text, 'Corrigé.');
  assert.equal(fake.sent.length, 2);
  assert.equal(fake.sent[1].toolResults.length, 1);
  assert.equal(fake.sent[1].toolResults[0].callId, 'call_1');
  assert.equal(fake.sent[1].toolResults[0].isError, false);
  assert.match(fake.sent[1].toolResults[0].output, /updated successfully/);
  checkInvariants(fake);
});

// ── (n) à (q) : fermeture du client, retour en arrière, compaction, redémarrage ──────────────────────────────────────

test('(n) fermeture du client → délai → cancelStream → message suivant : toolResults « interrompu » + content', async t => {
  const hold = deferred();
  const { fake, gw } = await setup(t, {
    files: { [HELLO]: 'x\n' },
    turns: [{ chunks: ['Je regarde le fichier hello.txt maintenant, puis je te réponds. '], toolCalls: [readCall('call_1')], hold: hold.promise }, 'Compris.'],
  });
  const m1 = user('regarde hello.txt');
  const raw = await callUntil(gw, ccReq([m1]), s => /text_delta/.test(s));
  const partial = parseSse(raw, { partial: true }).text;
  assert.ok(partial.length > 0);
  await until(() => fake.calls.cancelStream.length === 1);
  assert.deepEqual(fake.calls.cancelStream[0], { chatId: 'chat-1' });
  await tick(20);
  const r2 = await call(gw, ccReq([m1, { role: 'assistant', content: [{ type: 'text', text: partial }] }, user('[Request interrupted by user]'), user('lis plutôt a.txt')]));
  assert.equal(r2.sse.text, 'Compris.');
  assert.equal(fake.sent.length, 2);
  assert.equal(fake.sent[1].chatId, 'chat-1');
  assert.deepEqual(fake.sent[1].toolResults, [{ callId: 'call_1', output: LOCAL.notRun, isError: true }]);
  assert.match(fake.sent[1].content, /lis plutôt a\.txt/);
  assert.match(fake.sent[1].content, /interrompu/);
  checkInvariants(fake);
});

test('(o) retour en arrière : quota confortable → nouveau chat avec récapitulatif', async t => {
  const { fake, gw } = await setup(t, { turns: ['Réponse un.', 'Réponse deux.', 'Réponse trois.'] });
  const u1 = user('première demande'), r1 = await call(gw, ccReq([u1]));
  await call(gw, ccReq([u1, asst(r1), user('deuxième demande')]));
  const r3 = await call(gw, ccReq([u1, asst(r1), user('demande corrigée')]));
  assert.equal(r3.sse.text, 'Réponse trois.');
  assert.equal(fake.sent.length, 3);
  assert.equal(fake.sent[2].chatId, null);
  assert.ok(fake.sent[2].register);
  assert.match(fake.sent[2].content, /Récapitulatif de notre conversation précédente[\s\S]*première demande[\s\S]*Réponse un\.[\s\S]*demande corrigée$/);
  assert.ok(!fake.sent[2].content.includes('deuxième demande'));
  checkInvariants(fake);
});

test('(o) retour en arrière : quota bas → note dans le même chat', async t => {
  const { fake, gw } = await setup(t, { created: 45, turns: ['Réponse un.', 'Réponse deux.', 'Réponse trois.'] });
  const u1 = user('première demande'), r1 = await call(gw, ccReq([u1]));
  await call(gw, ccReq([u1, asst(r1), user('deuxième demande')]));
  await call(gw, ccReq([u1, asst(r1), user('demande corrigée')]));
  assert.equal(fake.registered.length, 1);
  assert.equal(fake.sent[2].chatId, 'chat-1');
  assert.match(fake.sent[2].content, /^\[Retour en arrière : l'utilisateur a annulé tout ce qui suit ta réponse « Réponse un\. »/);
  assert.match(fake.sent[2].content, /demande corrigée$/);
  checkInvariants(fake);
});

test('(p) /compact → 0 appel FS, résumé avec marqueur ; requête suivante retrouvée par le marqueur → même chat', async t => {
  const { fake, gw } = await setup(t, { turns: ['Réponse un.', 'On continue.'] });
  const u1 = user('première demande'), r1 = await call(gw, ccReq([u1]));
  const c = await call(gw, ccReq([u1, asst(r1), user('CRITICAL: Respond with TEXT ONLY. Do NOT call any tools.\n\nYour task is to create a detailed summary of the conversation so far.')]));
  assert.equal(fake.sent.length, 1);
  const summary = c.sse.text;
  const marker = /\[fs-gw:([A-Za-z0-9]{12})\]/.exec(summary);
  assert.ok(marker, 'marqueur dans le résumé');
  assert.match(summary, /^<analysis>[\s\S]*<summary>[\s\S]*première demande[\s\S]*<\/summary>$/);
  const cont = `This session is being continued from a previous conversation that ran out of context. The summary below covers the earlier portion of the conversation.\n\n${summary}\n\nContinue the conversation from where it left off without asking the user any further questions. Resume directly — do not acknowledge the summary.`;
  const r2 = await call(gw, ccReq([user(cont)], { session: 'sess-autre' }));
  assert.equal(r2.sse.text, 'On continue.');
  assert.equal(fake.sent.length, 2);
  assert.equal(fake.sent[1].chatId, 'chat-1');
  assert.equal(fake.sent[1].register, undefined);
  assert.equal(fake.sent[1].content, 'Continue la tâche en cours là où tu t\'es arrêté, sans poser de question.');
  checkInvariants(fake);
});

test('(q) redémarrage (même dossier, autre session) → même chat retrouvé par l\'ancre, avec reconcile', async t => {
  const fake = fakeFs({ files: { [HELLO]: 'x\n' }, turns: [{ text: 'Je lis. ', toolCalls: [readCall('call_1')] }, 'Fin.'] });
  const a = await setup(t, {}, {}, { fake });
  const m = [user('lis hello')];
  const r1 = await call(a.gw, ccReq(m));
  await a.gw.close();
  const b = await setup(t, {}, {}, { fake, storeDir: a.dir });
  m.push(asst(r1), results([r1.sse.toolUses[0].id, '1\tx']));
  const r2 = await call(b.gw, ccReq(m, { session: 'sess-nouvelle' }));
  assert.equal(r2.sse.text, 'Fin.');
  assert.equal(fake.calls.fetchChat.length, 1);
  assert.equal(fake.registered.length, 1);
  assert.equal(fake.sent[1].chatId, 'chat-1');
  assert.deepEqual(fake.sent[1].toolResults.map(x => x.callId), ['call_1']);
  checkInvariants(fake);
});

test('(q) redémarrage sans l\'état (autre dossier) → chat retrouvé par décodage des ids, avec reconcile', async t => {
  const fake = fakeFs({ files: { [HELLO]: 'x\n' }, turns: [{ text: 'Je lis. ', toolCalls: [readCall('call_1')] }, 'Fin.'] });
  const a = await setup(t, {}, {}, { fake });
  const m = [user('lis hello')];
  const r1 = await call(a.gw, ccReq(m));
  await a.gw.close();
  const b = await setup(t, {}, {}, { fake });                           // dossier neuf : ni index ni conversation
  m.push(asst(r1), results([r1.sse.toolUses[0].id, '1\tx']));
  const r2 = await call(b.gw, ccReq(m, { session: 'sess-nouvelle' }));
  assert.equal(r2.sse.text, 'Fin.');
  assert.equal(fake.calls.fetchChat.length, 1);
  assert.equal(fake.registered.length, 1);
  assert.equal(fake.sent[1].chatId, 'chat-1');
  assert.deepEqual(fake.sent[1].toolResults.map(x => x.callId), ['call_1']);
  checkInvariants(fake);
});

test('(q) redémarrage, le chat n\'attend plus rien (reconcile « idle ») → résultats envoyés en texte, sans toolResults', async t => {
  const fake = fakeFs({
    files: { [HELLO]: 'x\n' }, turns: [{ text: 'Je lis. ', toolCalls: [readCall('call_1')] }, 'Fin.'],
    chats: { 'chat-1': { id: 'chat-1', chatMessages: [{ role: 'user', content: 'q' }, { role: 'assistant', content: 'déjà répondu' }] } },
  });
  const a = await setup(t, {}, {}, { fake });
  const m = [user('lis hello')];
  const r1 = await call(a.gw, ccReq(m));
  await a.gw.close();
  const b = await setup(t, {}, {}, { fake, storeDir: a.dir });
  m.push(asst(r1), results([r1.sse.toolUses[0].id, '1\tcontenu de test']));
  await call(b.gw, ccReq(m));
  assert.equal(fake.sent.length, 2);
  assert.equal(fake.sent[1].toolResults, undefined);
  assert.match(fake.sent[1].content, /Résultats des actions précédentes[\s\S]*1: contenu de test/);
  // I3 vu du chat simulé (réécrit par « chats ») : FS n'attend plus aucun appel
  fake.expected[1] = [];
  checkInvariants(fake);
});

// ── (r) à (t) : flux simultanés, économie, sous-agents ──────────────────────────────────────────────────────────────

test('(r) --fs-flux 1 : la 2e conversation attend son tour et reçoit des pings', async t => {
  const hold = deferred();
  const { fake, gw } = await setup(t, { turns: [{ text: 'Réponse A.', hold: hold.promise }, 'Réponse B.'] }, { flows: 1 });
  const pa = call(gw, ccReq([user('tâche A')], { session: 'sess-a' }));
  await until(() => fake.sent.length === 1);
  const pb = call(gw, ccReq([user('tâche B')], { session: 'sess-b' }));
  // B vraiment en attente (pas une pause fixe : sous charge, B peut arriver après 150 ms), puis le temps de plusieurs pings (30 ms)
  await until(() => gw.store.flowState().waiting === 1, 5000);       // lève « condition jamais atteinte » sinon
  await tick(300);
  assert.equal(fake.sent.length, 1);                                    // B attend le flux
  hold.open();
  const [ra, rb] = await Promise.all([pa, pb]);
  assert.equal(ra.sse.text, 'Réponse A.');
  assert.equal(rb.sse.text, 'Réponse B.');
  assert.ok(rb.sse.pings >= 1, 'pings pendant l\'attente');
  assert.equal(fake.sent.length, 2);
  checkInvariants(fake);
});

test('(s) économie : toutes les requêtes d\'arrière-plan → 0 appel stream, 0 conversation', async t => {
  const { fake, gw } = await setup(t, { turns: [] });
  const fork = (text, extra = {}) => ccReq([user('lis hello.txt'), { role: 'assistant', content: [{ type: 'text', text: 'Fait.' }] }, user(text)], extra);
  const side = (text, body = {}) => ({ body: { model: 'claude-haiku-5-5', max_tokens: 512, stream: true, system: [{ type: 'text', text: 'x' }], tools: [], messages: [user(text)], ...body }, headers: { 'x-claude-code-session-id': 'sess-a' } });
  const title = loadFixture('req-02');
  const cases = [
    ['title', { body: title.body, headers: { 'x-claude-code-session-id': title.headers['x-claude-code-session-id'] } }, r => assert.equal(JSON.parse(r.sse.text).title, 'Lis hello.txt et dis-moi ce qu\'il')],
    ['compact', fork('CRITICAL: Respond with TEXT ONLY. Do NOT call any tools.\n\nRésume.'), r => assert.match(r.sse.text, /^<analysis>/)],
    ['suggestion', fork('[SUGGESTION MODE: suggest what the user might type next]'), r => assert.equal(r.sse.text, '')],
    ['away', fork('The user stepped away and is coming back. Summarize.'), r => assert.match(r.sse.text, /^Dernière étape : Fait\./)],
    ['agent_summary', fork('Describe your most recent action in 3-5 words'), r => assert.equal(r.sse.text, 'Travail en cours')],
    ['tool_summary', side('Tools completed:\nTool: Read\nInput: {"file_path":"C:\\\\proj\\\\a.txt"}\n\nLabel:'), r => assert.equal(r.sse.text, 'Lecture de a.txt')],
    ['probe', ccReq([user('quota')], { body: { max_tokens: 1 } }), r => assert.equal(r.sse.message.stop_reason, 'max_tokens')],
    ['web_fetch', side('Web page content:\n---\nBonjour le web\n---\n\nRésume la page.'), r => assert.match(r.sse.text, /Bonjour le web/)],
    ['bash_prefix', side('git status', { system: 'Detect command_injection_detected prefixes.' }), r => assert.equal(r.sse.text, 'none')],
    ['background_other', side('Bonjour'), r => assert.equal(r.sse.text, '')],
    ['web_search', side('Perform a web search for the query: météo', { tools: [{ type: 'web_search_20250305', name: 'web_search' }] }), r => assert.equal(r.sse.text, WEB_SEARCH_OFF)],
  ];
  for (const [name, req, check] of cases) {
    const r = await call(gw, req);
    assert.equal(r.status, 200, name);
    check(r);
  }
  const unknownProbe = await call(gw, ccReq([user('x')], { model: 'mystere-9', body: { max_tokens: 1 } }));
  assert.equal(unknownProbe.status, 404);
  assert.equal(unknownProbe.json.error.type, 'not_found_error');
  const ct = await call(gw, { body: BASE.body }, { path: '/v1/messages/count_tokens?beta=true' });
  assert.deepEqual(ct.json, { input_tokens: estimateTokens(BASE.body) });
  const models = await call(gw, null, { method: 'GET', path: '/v1/models?limit=1000' });
  assert.ok(models.json.data.some(m => m.id === 'claude-sonnet-5-5'));
  assert.ok(models.json.data.some(m => m.id.startsWith('claude-fs/') && m.id.endsWith('gpt-6-astra')));
  assert.equal(fake.calls.stream.length, 0);
  assert.equal(fake.registered.length, 0);
  checkInvariants(fake);
});

test('(t) sous-agents au-delà du plafond → réponse locale, 0 conversation de plus', async t => {
  const { fake, gw } = await setup(t, { turns: ['Réponse du sous-agent.'] }, { subagents: 1 });
  const r1 = await call(gw, ccReq([user('cherche les tests')], { agentId: 'agent-1' }));
  assert.equal(r1.sse.text, 'Réponse du sous-agent.');
  const r2 = await call(gw, ccReq([user('cherche la doc')], { agentId: 'agent-2' }));
  assert.equal(r2.sse.text, SUBAGENT_BUSY, 'plafond de sous-agents en cours : pas la limite de conversations');
  assert.equal(r2.sse.message.stop_reason, 'end_turn');
  assert.equal(fake.sent.length, 1);
  assert.equal(fake.registered.length, 1);
  checkInvariants(fake);
});

// ── Retours de relecture : Échap, /btw, compaction, rejeu, erreurs après acceptation, emprunt, mode texte ─────────────

const COMPACT = 'CRITICAL: Respond with TEXT ONLY. Do NOT call any tools.\n\nYour task is to create a detailed summary of the conversation so far.';
const continuation = summary => `This session is being continued from a previous conversation that ran out of context. The summary below covers the earlier portion of the conversation.\n\n${summary}\n\nContinue the conversation from where it left off without asking the user any further questions. Resume directly — do not acknowledge the summary.`;
const SIDE = q => `<system-reminder>This is a side question from the user. You must answer this question directly in a single response.\n\nIMPORTANT CONTEXT:\n- You are a separate, lightweight agent spawned to answer this one question\n\nSimply answer the question with the information you have.</system-reminder>\n\n${q}`;

test('(n-bis) Échap dans le terminal (texte partiel absent de l\'historique) → même chat, pas de récapitulatif, demande non renvoyée', async t => {
  const hold = deferred();
  const { fake, gw } = await setup(t, { turns: ['Réponse un.', { chunks: ['Je réfléchis à la deuxième demande. '], hold: hold.promise }, 'Compris.'] });
  const u1 = user('première demande');
  const r1 = await call(gw, ccReq([u1]));
  const m2 = user('deuxième demande');
  await callUntil(gw, ccReq([u1, asst(r1), m2]), s => /text_delta/.test(s));
  await until(() => fake.calls.cancelStream.length === 1);
  await tick(20);
  // Claude Code 2.1.207 (terminal) ne garde pas le bloc texte inachevé : [u1, A1, m2, interruption, nouveau message]
  const r3 = await call(gw, ccReq([u1, asst(r1), m2, user('[Request interrupted by user]'), user('troisième demande')]));
  assert.equal(r3.sse.text, 'Compris.');
  assert.equal(fake.sent.length, 3);
  assert.equal(fake.registered.length, 1, 'aucun nouveau chat FS');
  assert.equal(fake.sent[2].chatId, 'chat-1');
  assert.doesNotMatch(fake.sent[2].content, /Récapitulatif|deuxième demande/, 'FS a déjà la 2e demande');
  assert.match(fake.sent[2].content, /interrompu[\s\S]*troisième demande$/);
  checkInvariants(fake);
});

test('(n-ter) Échap au 1er tour, sans texte partiel → même chat, 1re demande non renvoyée', async t => {
  const hold = deferred();
  const { fake, gw } = await setup(t, { turns: [{ chunks: ['Je commence à peine. '], hold: hold.promise }, 'Compris.'] });
  const m1 = user('première demande');
  await callUntil(gw, ccReq([m1]), s => /text_delta/.test(s));
  await until(() => fake.calls.cancelStream.length === 1);
  await tick(20);
  const r2 = await call(gw, ccReq([m1, user('[Request interrupted by user]'), user('autre chose')]));
  assert.equal(r2.sse.text, 'Compris.');
  assert.equal(fake.registered.length, 1);
  assert.equal(fake.sent[1].chatId, 'chat-1');
  assert.doesNotMatch(fake.sent[1].content, /première demande/);
  assert.match(fake.sent[1].content, /autre chose$/);
  checkInvariants(fake);
});

test('(n-quater) réponse finie pendant les 8 s sans abonné (jamais reçue par Claude Code) → message suivant dans le même chat', async t => {
  const hold = deferred();
  const { fake, gw } = await setup(t, { turns: ['Réponse un.', { chunks: ['Réponse deux, ', 'jamais affichée.'], hold: hold.promise }, 'Compris.'] });
  const u1 = user('première demande');
  const r1 = await call(gw, ccReq([u1]));
  const m2 = user('deuxième demande');
  await callUntil(gw, ccReq([u1, asst(r1), m2]), s => /text_delta/.test(s));
  await tick(30);
  hold.open();                                                        // FS finit avant le délai de 8 s (idleMs)
  await until(() => gw.store.list()[0]?.turn === 2);
  await tick(80);
  assert.equal(fake.calls.cancelStream.length, 0);
  const r3 = await call(gw, ccReq([u1, asst(r1), m2, user('[Request interrupted by user]'), user('troisième demande')]));
  assert.equal(r3.sse.text, 'Compris.');
  assert.equal(fake.registered.length, 1, 'aucun nouveau chat FS');
  assert.equal(fake.sent[2].chatId, 'chat-1');
  assert.doesNotMatch(fake.sent[2].content, /deuxième demande/);
  assert.match(fake.sent[2].content, /troisième demande$/);
  checkInvariants(fake);
});

test('/btw (question annexe) → réponse locale, 0 appel FS ; le message principal suivant reste dans le même chat', async t => {
  const { fake, gw } = await setup(t, { turns: ['Réponse un.', 'Réponse deux.'] });
  const u1 = user('première demande');
  const r1 = await call(gw, ccReq([u1]));
  const btw = await call(gw, ccReq([u1, asst(r1), user(SIDE('quelle heure est-il ?'))]));
  assert.equal(btw.status, 200);
  assert.equal(btw.sse.text, SIDE_QUESTION_OFF);
  assert.equal(btw.sse.message.stop_reason, 'end_turn');
  assert.equal(fake.sent.length, 1, '/btw : aucun envoi à FS');
  const r2 = await call(gw, ccReq([u1, asst(r1), user('deuxième demande')]));
  assert.equal(r2.sse.text, 'Réponse deux.');
  assert.equal(fake.sent.length, 2);
  assert.equal(fake.registered.length, 1, 'aucun nouveau chat FS');
  assert.equal(fake.sent[1].chatId, 'chat-1');
  assert.equal(fake.sent[1].content, 'deuxième demande');
  checkInvariants(fake);
});

test('fork d\'extraction de mémoire (même session, mêmes outils) → réponse locale, conversation principale intacte', async t => {
  const { fake, gw } = await setup(t, { turns: ['Réponse un.', 'Réponse deux.'] });
  const u1 = user('première demande');
  const r1 = await call(gw, ccReq([u1]));
  const mem = await call(gw, ccReq([u1, asst(r1), user('You are now acting as the memory extraction subagent. Analyze the most recent ~4 messages above and use them to update your persistent memory systems.')]));
  assert.equal(mem.status, 200);
  assert.equal(fake.sent.length, 1);
  await call(gw, ccReq([u1, asst(r1), user('deuxième demande')]));
  assert.equal(fake.registered.length, 1);
  assert.equal(fake.sent[1].chatId, 'chat-1');
  assert.equal(fake.sent[1].content, 'deuxième demande');
  checkInvariants(fake);
});

test('auto-compaction entre les tool_result et la requête suivante → FS reçoit les vrais résultats, pas « Non exécuté »', async t => {
  const { fake, gw } = await setup(t, {
    files: { [HELLO]: 'x\n' },
    turns: [{ text: 'Je lis et je lance. ', toolCalls: [readCall('call_1'), { callId: 'call_2', name: 'run_command', arguments: { command: 'npm test' } }] }, 'Fin.'],
  });
  const m1 = user('lis hello et lance les tests');
  const r1 = await call(gw, ccReq([m1]));
  const [read, bash] = r1.sse.toolUses;
  // Claude Code a exécuté les deux outils, puis lance la compaction (prompt ajouté après les tool_result)
  const c = await call(gw, ccReq([m1, asst(r1), results([read.id, '1\tcontenu de test'], [bash.id, 'tests OK']), user(COMPACT)]));
  assert.equal(fake.sent.length, 1, 'compaction locale');
  const r2 = await call(gw, ccReq([user(continuation(c.sse.text))]));
  assert.equal(r2.sse.text, 'Fin.');
  assert.equal(fake.sent.length, 2);
  assert.equal(fake.sent[1].chatId, 'chat-1');
  assert.deepEqual(fake.sent[1].toolResults, [
    { callId: 'call_1', output: '1: contenu de test', isError: false },
    { callId: 'call_2', output: 'tests OK', isError: false },
  ]);
  checkInvariants(fake);
});

test('même demande renvoyée après /rewind → pas de rejeu de l\'ancienne réponse (ses tool_use sont périmés)', async t => {
  const { fake, gw } = await setup(t, {
    turns: [{ text: 'Je lance. ', toolCalls: [{ callId: 'call_7', name: 'run_command', arguments: { command: 'npm test' } }] }, 'Tests OK.', 'Je relance. '],
  });
  const u1 = user('lance les tests');
  const r1 = await call(gw, ccReq([u1]));
  await call(gw, ccReq([u1, asst(r1), results([r1.sse.toolUses[0].id, 'ok'])]));
  const r3 = await call(gw, ccReq([u1]));                              // Échap Échap jusqu'au 1er message, même texte
  assert.equal(fake.sent.length, 3, 'nouvelle génération, pas un rejeu');
  assert.equal(r3.sse.text, 'Je relance. ');
  checkInvariants(fake);
});

test('historique cassé signalé APRÈS acceptation → reprise dans un nouveau chat (une fois), sans rattachement ni « Continue »', async t => {
  const { fake, gw } = await setup(t, {
    turns: [{ text: '', sseError: { code: 'STREAM_FAILED', message: 'Invalid encrypted_content in search_result' } }, 'Reprise.'],
  });
  const r = await call(gw, ccReq([user('cherche la doc')]));
  assert.equal(r.status, 200);
  assert.ok(r.sse.text.startsWith(MESSAGES.chatGone));
  assert.ok(r.sse.text.endsWith('Reprise.'));
  assert.equal(fake.calls.resume.length, 0, 'pas de rattachement : le serveur a répondu');
  assert.equal(fake.sent.length, 2);
  assert.ok(fake.sent[1].register && fake.sent[1].chatId === null, 'nouveau chat');
  assert.ok(!fake.sent.some(s => s.content === MESSAGES.continueCut));
  checkInvariants(fake);
});

test('STREAM_FAILED non réessayable APRÈS acceptation → note claire, ni rattachement ni « Continue » ; état vérifié au message suivant', async t => {
  const { fake, gw } = await setup(t, {
    turns: [{ text: 'Début de réponse ', sseError: { code: 'STREAM_FAILED', message: 'upstream exploded', after: 1 } }, 'Suite.'],
  });
  const m1 = user('explique');
  const r1 = await call(gw, ccReq([m1]));
  assert.equal(r1.sse.message.stop_reason, 'end_turn');
  assert.match(r1.sse.text, /^Début [\s\S]*erreur de France Student/);
  assert.equal(fake.calls.resume.length, 0);
  assert.equal(fake.sent.length, 1, 'aucun 2e POST dans le chat cassé');
  await call(gw, ccReq([m1, asst(r1), user('et ensuite ?')]));
  assert.equal(fake.sent.length, 2);
  assert.equal(fake.sent[1].chatId, 'chat-1');
  assert.equal(fake.sent[1].content, 'et ensuite ?');
  checkInvariants(fake);
});

test('échec AVANT acceptation d\'un POST de suite (boucle interne) → fin propre, jamais d\'erreur réessayable qui renverrait la demande', async t => {
  const { fake, gw } = await setup(t, {
    turns: [{ text: '', toolCalls: [{ callId: 'call_1', name: 'outil_inconnu', arguments: {} }] }, { fail: 503 }, 'Réponse.'],
  });
  const m1 = user('première demande');
  const r1 = await call(gw, ccReq([m1]));
  assert.equal(r1.sse.error, null, 'pas d\'event: error (Claude Code renverrait la même requête)');
  assert.equal(r1.sse.message.stop_reason, 'end_turn');
  assert.match(r1.sse.text, /Connexion à France Student perdue/);
  assert.equal(fake.sent.length, 2);
  const r2 = await call(gw, ccReq([m1, asst(r1), user('et alors ?')]));
  assert.equal(r2.sse.text, 'Réponse.');
  assert.equal(fake.sent.length, 3);
  assert.equal(fake.sent[2].chatId, 'chat-1');
  assert.doesNotMatch(fake.sent[2].content, /première demande/, 'la demande n\'est jamais renvoyée');
  assert.match(fake.sent[2].content, /et alors \?$/);
  checkInvariants(fake);
});

test('/compact sur un long chat : compactage FS sous le verrou, la requête suivante attend sa fin (pas de 409)', async t => {
  const fake = fakeFs({ turns: [{ text: 'Réponse un.', usage: { promptTokenCount: 150000 } }, 'On continue.'] });
  const gate = deferred();
  const order = [];
  const compact = fake.deps.compactChat;
  fake.deps.compactChat = async id => { order.push('compact:début'); await gate.promise; order.push('compact:fin'); return compact(id); };
  const { gw } = await setup(t, {}, { compactAt: 0 }, { fake });   // ici : le compactage après /compact (le résumé automatique est testé à part)
  const u1 = user('première demande');
  const r1 = await call(gw, ccReq([u1]));
  const c = await call(gw, ccReq([u1, asst(r1), user(COMPACT)]));
  await until(() => order.length === 1);
  const p2 = call(gw, ccReq([user(continuation(c.sse.text))])).then(r => { order.push('requête'); return r; });
  await tick(60);
  assert.equal(fake.sent.length, 1, 'la requête attend la fin du compactage');
  gate.open();
  const r2 = await p2;
  assert.equal(r2.sse.text, 'On continue.');
  assert.deepEqual(order, ['compact:début', 'compact:fin', 'requête']);
  assert.equal(fake.sent[1].chatId, 'chat-1');
  checkInvariants(fake);
});

test('409 qui persiste après reconcile → 529 (Claude Code réessaie plus tard), pas un 400', async t => {
  const { fake, gw } = await setup(t, { turns: ['Réponse un.', { fail: 409 }, { fail: 409 }] });
  const u1 = user('première demande');
  const r1 = await call(gw, ccReq([u1]));
  const r2 = await call(gw, ccReq([u1, asst(r1), user('deuxième demande')]));
  assert.equal(r2.status, 529);
  assert.equal(r2.json.error.type, 'overloaded_error');
  assert.equal(r2.headers['retry-after'], '5');
  assert.equal(fake.calls.fetchChat.length, 1);
  checkInvariants(fake);
});

test('(i-bis) limite du jour : jamais le chat d\'une conversation active ; le chat prêté n\'a qu\'un propriétaire', async t => {
  const { fake, gw } = await setup(t, { created: 48, files: { [HELLO]: 'x\n' }, turns: [{ text: 'Je lis. ', toolCalls: [readCall('call_1')] }, 'Réponse B.', 'Réponse C.'] });
  await call(gw, ccReq([user('tâche A')], { session: 'sess-a' }));     // A : appel en attente (Claude Code exécute encore)
  await call(gw, ccReq([user('tâche B')], { session: 'sess-b' }));     // B : 50e conversation, vient de servir
  fake.advance(60 * 60_000);
  const conv = key => gw.store.list().find(c => c.key === key);
  const a = conv('sess-a|main');
  a.updatedAt = 0;                                                      // A ancienne mais toujours en attente
  const r = await call(gw, ccReq([user('tâche C')], { session: 'sess-c' }));
  assert.equal(r.status, 200);
  assert.equal(fake.sent[2].chatId, 'chat-2', 'emprunt de B (inactive), jamais de A (appels en attente)');
  assert.equal(conv('sess-b|main').chatId, null, 'B ne réutilise plus ce chat');
  assert.equal(conv('sess-b|main').borrowedBy, conv('sess-c|main').id);
  assert.equal(conv('sess-a|main').chatId, 'chat-1');
  checkInvariants(fake);
});

test('(i-ter) limite du jour : une conversation utilisée il y a moins de 10 min n\'est pas empruntée', async t => {
  const { fake, gw } = await setup(t, { created: 49, turns: ['Réponse A.'] });
  await call(gw, ccReq([user('tâche A')], { session: 'sess-a' }));
  fake.advance(2 * 60_000);
  const r = await call(gw, ccReq([user('tâche B')], { session: 'sess-b' }));
  assert.equal(r.status, 400);
  assert.equal(fake.sent.length, 1);
  checkInvariants(fake);
});

test('(k-bis) NATIVE_UNSUPPORTED : texte seul pour un temps, jamais enregistré sur la conversation ; mode outils réessayé ensuite', async t => {
  const { fake, gw } = await setup(t, { turns: [{ fail: 'native' }, 'Texte.', 'Encore du texte.', 'Avec outils.'] });
  const m = [user('bonjour')];
  const r1 = await call(gw, ccReq(m));
  m.push(asst(r1), user('encore'));
  const r2 = await call(gw, ccReq(m));
  assert.equal(fake.sent[2].clientTools, undefined, 'tout de suite après : texte seul (pas un 403 par tour)');
  assert.notEqual(gw.store.list()[0].native, false, 'rien d\'enregistré sur disque');
  fake.advance(11 * 60_000);
  m.push(asst(r2), user('et maintenant ?'));
  await call(gw, ccReq(m));
  assert.ok(fake.sent[3].clientTools?.length, 'outils client réessayés');
  checkInvariants(fake);
});

test('(n) --fs-conversation : la 1re session continue le chat FS choisi (aucune nouvelle conversation) ; la session suivante repart sur un chat neuf', async t => {
  const SITE = { id: 'site-chat', title: 'Mon TP', chatMessages: [{ role: 'user', content: 'mon TP nmap' }, { role: 'assistant', content: 'Voici le TP.' }] };
  const { fake, gw } = await setup(t, { turns: ['Je me souviens du TP.', 'Nouvelle conversation.'], chats: { 'site-chat': SITE } }, { attachChat: { id: 'site-chat', title: 'Mon TP' } });
  const r1 = await call(gw, ccReq([user('continue le TP')]));
  assert.equal(r1.sse.text, 'Je me souviens du TP.');
  assert.equal(fake.sent[0].chatId, 'site-chat', 'envoyé dans le chat existant');
  assert.match(fake.sent[0].content, /^\[Suite de cette conversation : /);
  assert.doesNotMatch(fake.sent[0].content, /Nouvelle tâche, sans rapport/);
  assert.match(fake.sent[0].content, /continue le TP/);
  assert.equal(fake.registered.length, 0, 'aucune nouvelle conversation créée');
  assert.deepEqual(fake.calls.fetchChat.map(c => c.chatId), ['site-chat'], 'état du chat vérifié avant d\'envoyer');

  const r2 = await call(gw, ccReq([user('autre chose')], { session: 'sess-b' }));
  assert.equal(r2.sse.text, 'Nouvelle conversation.');
  assert.equal(fake.sent[1].chatId, null, 'une seule session reprend le chat choisi');
  checkInvariants(fake);
});

test('(o) /fs:conversations et /fs:reprendre : répondues par la passerelle (0 appel au modèle) ; le message suivant part dans le chat choisi', async t => {
  const fake = fakeFs({ turns: ['Je reprends le CV.'], chats: { 'site-cv': { id: 'site-cv', title: 'Mon CV', chatMessages: [{ role: 'user', content: 'fais mon CV' }, { role: 'assistant', content: 'Voici ton CV.' }] } } });
  const asked = [];
  fake.deps.listChats = async o => { asked.push(o); return [
    { id: 'site-tp', title: 'TP Nmap', lastMessageAt: '2026-11-18T10:00:00Z' },
    { id: 'site-cv', title: 'Mon CV', lastMessageAt: '2026-11-19T10:00:00Z', agent: { name: 'GPT-6 Astra' } },
  ]; };
  const { gw, lines } = await setup(t, {}, { listProject: 'P1' }, { fake });
  const m = [user('<command-name>/fs:conversations</command-name>\nFSCLI-COMMANDE conversations')];
  const r1 = await call(gw, ccReq(m));
  assert.match(r1.sse.text, /1\. Mon CV · GPT-6 Astra/);
  assert.match(r1.sse.text, /2\. TP Nmap/);
  assert.match(r1.sse.text, /\/fs:reprendre <numéro>/);
  assert.deepEqual(asked, [{ projectId: 'P1' }], 'conversations du projet de --fs-projet');
  m.push(asst(r1), user('FSCLI-COMMANDE reprendre 9'));
  const r2 = await call(gw, ccReq(m));
  assert.match(r2.sse.text, /Pas de conversation n° 9/);
  m.push(asst(r2), user('FSCLI-COMMANDE reprendre 1'));
  const r3 = await call(gw, ccReq(m));
  assert.match(r3.sse.text, /« Mon CV » reprise/);
  assert.equal(fake.sent.length, 0, 'aucun appel au modèle pour les commandes');
  m.push(asst(r3), user('ajoute mon stage'));
  const r4 = await call(gw, ccReq(m));
  assert.equal(r4.sse.text, 'Je reprends le CV.');
  assert.equal(fake.sent.length, 1);
  assert.equal(fake.sent[0].chatId, 'site-cv');
  assert.match(fake.sent[0].content, /^\[Suite de cette conversation : /);
  assert.match(fake.sent[0].content, /ajoute mon stage/);
  assert.doesNotMatch(fake.sent[0].content, /FSCLI-COMMANDE/, 'les commandes ne partent jamais au modèle');
  assert.equal(fake.registered.length, 0, 'aucune nouvelle conversation');
  assert.ok(lines.some(l => l.event === 'reprise' && l.via === 'commande'));
  checkInvariants(fake);
});

test('(o2) /fs:reprendre par un mot du titre ; plusieurs résultats → liste ; liste illisible → message clair', async t => {
  const fake = fakeFs({});
  let fail = false;
  fake.deps.listChats = async () => (fail ? null : [{ id: 'a', title: 'TP Nmap' }, { id: 'b', title: 'TP Wireshark' }, { id: 'c', title: 'CV' }]);
  const { gw } = await setup(t, {}, {}, { fake });
  const m = [user('FSCLI-COMMANDE reprendre tp')];
  const r1 = await call(gw, ccReq(m));
  assert.match(r1.sse.text, /Plusieurs conversations contiennent « tp »/);
  m.push(asst(r1), user('FSCLI-COMMANDE reprendre cv'));
  const r2 = await call(gw, ccReq(m));
  assert.match(r2.sse.text, /« CV » reprise/);
  fail = true;
  m.push(asst(r2), user('FSCLI-COMMANDE conversations'));
  const r3 = await call(gw, ccReq(m));
  assert.match(r3.sse.text, /Impossible de lire tes conversations/);
  assert.equal(fake.sent.length, 0);
});

test('(o3) menu à flèches : /fs:conversations propose AskUserQuestion (3 par page + Suivantes) ; choix, « Other » tapé, ou Échap', async t => {
  const fake = fakeFs({ turns: ['Suite du TP.'] });
  fake.deps.listChats = async () => [
    { id: 'a', title: 'TP "Nmap"', lastMessageAt: '2026-11-19T10:00:00Z', agent: { name: 'GPT-6 Astra' } },
    { id: 'b', title: 'CV', lastMessageAt: '2026-11-19T09:00:00Z' },
    { id: 'c', title: 'Projet web', lastMessageAt: '2026-11-18T09:00:00Z' },
    { id: 'd', title: 'Maths', lastMessageAt: '2026-11-17T09:00:00Z' },
    { id: 'e', title: 'Vieux', lastMessageAt: '2026-11-01T09:00:00Z' },
  ];
  const { gw } = await setup(t, {}, {}, { fake });
  const body = { tools: [...BASE.body.tools, { name: 'AskUserQuestion', description: 'pose une question', input_schema: { type: 'object' } }] };
  const m = [user('FSCLI-COMMANDE conversations')];
  const r1 = await call(gw, ccReq(m, { body }));
  const [ask] = r1.sse.toolUses;
  assert.equal(ask.name, 'AskUserQuestion');
  const q = ask.input.questions[0];
  assert.deepEqual(q.options.map(o => o.label), ['1. TP \'Nmap\'', '2. CV', '3. Projet web', 'Suivantes ▸ (page 1/2)'], '3 plus récentes + défilement, sans guillemets doubles');
  assert.match(q.options[0].description, /GPT-6 Astra/);
  assert.match(r1.sse.text, /5\. Vieux/, 'la liste complète reste affichée');
  // Échap : rien n'est repris
  m.push(asst(r1), results([ask.id, 'The user doesn\'t want to proceed with this tool use.', true]));
  const r2 = await call(gw, ccReq(m, { body }));
  assert.match(r2.sse.text, /choix annulé/);
  // nouveau menu, choix « 2. CV »
  m.push(asst(r2), user('FSCLI-COMMANDE conversations'));
  const r3 = await call(gw, ccReq(m, { body }));
  const ask2 = r3.sse.toolUses[0];
  m.push(asst(r3), results([ask2.id, 'User has answered your questions: "Quelle conversation France Student continuer ici ?"="2. CV". You can now continue with the user\'s answers in mind.']));
  const r4 = await call(gw, ccReq(m, { body }));
  assert.match(r4.sse.text, /« CV » reprise/);
  // « Other » : le numéro 5 tapé à la main (hors des 4 du menu)
  m.push(asst(r4), user('FSCLI-COMMANDE conversations'));
  const r5 = await call(gw, ccReq(m, { body }));
  const ask3 = r5.sse.toolUses[0];
  m.push(asst(r5), results([ask3.id, 'User has answered your questions: "Quelle conversation France Student continuer ici ?"="5". You can now continue with the user\'s answers in mind.']));
  const r6 = await call(gw, ccReq(m, { body }));
  assert.match(r6.sse.text, /« Vieux » reprise/);
  assert.equal(fake.sent.length, 0, 'tout le menu sans appel au modèle');
  m.push(asst(r6), user('on continue'));
  const r7 = await call(gw, ccReq(m, { body }));
  assert.equal(r7.sse.text, 'Suite du TP.');
  assert.equal(fake.sent[0].chatId, 'e');
  checkInvariants(fake);
});

test('(o4) /fs:conversations : tes conversations récentes tout de suite, « 📁 Par projet… » mène aux projets ; « Suivantes ▸ » fait défiler et revient au début', async t => {
  const fake = fakeFs({});
  const asked = [];
  fake.deps.listProjects = async () => [{ id: 'pA', name: 'Cours "EPSI"' }, { id: 'pB', name: 'Perso' }];
  fake.deps.listChats = async o => { asked.push(o.projectId); return o.projectId === 'pA'
    ? Array.from({ length: 7 }, (_, i) => ({ id: `a${i}`, title: `TP ${i}`, lastMessageAt: `2026-11-1${9 - i}T10:00:00Z` }))
    : [{ id: 'x', title: 'Autre' }, { id: 'y', title: 'Récente' }]; };
  const { gw } = await setup(t, {}, {}, { fake });
  const body = { tools: [...BASE.body.tools, { name: 'AskUserQuestion', description: 'q', input_schema: { type: 'object' } }] };
  const answer = (ask, label) => results([ask.id, `User has answered your questions: "${ask.input.questions[0].question}"="${label}". You can now continue with the user's answers in mind.`]);
  const m = [user('FSCLI-COMMANDE conversations')];
  const r0 = await call(gw, ccReq(m, { body }));
  const c0 = r0.sse.toolUses[0];
  assert.equal(c0.input.questions[0].header, 'Conversation', 'les conversations d\'abord, pas les projets');
  assert.deepEqual(asked, [null], 'toutes les conversations récentes');
  assert.deepEqual(c0.input.questions[0].options.map(o => o.label), ['📁 Par projet…', '1. Autre', '2. Récente']);
  assert.match(r0.sse.text, /1\. Autre[\s\S]*2\. Récente/);
  m.push(asst(r0), answer(c0, '📁 Par projet…'));
  const r1 = await call(gw, ccReq(m, { body }));
  const p = r1.sse.toolUses[0];
  assert.equal(p.input.questions[0].header, 'Projet');
  assert.deepEqual(p.input.questions[0].options.map(o => o.label), ['Toutes mes conversations', '📁 Cours \'EPSI\'', '📁 Perso']);
  m.push(asst(r1), answer(p, '📁 Cours \'EPSI\''));
  const r2 = await call(gw, ccReq(m, { body }));
  assert.deepEqual(asked, [null, 'pA']);
  assert.match(r2.sse.text, /du projet « Cours "EPSI" »/);
  const c1 = r2.sse.toolUses[0];
  assert.deepEqual(c1.input.questions[0].options.map(o => o.label), ['1. TP 0', '2. TP 1', '3. TP 2', 'Suivantes ▸ (page 1/3)']);
  m.push(asst(r2), answer(c1, 'Suivantes ▸ (page 1/3)'));
  const r3 = await call(gw, ccReq(m, { body }));
  const c2 = r3.sse.toolUses[0];
  assert.deepEqual(c2.input.questions[0].options.map(o => o.label), ['4. TP 3', '5. TP 4', '6. TP 5', 'Suivantes ▸ (page 2/3)']);
  m.push(asst(r3), answer(c2, 'Suivantes ▸ (page 2/3)'));
  const r4 = await call(gw, ccReq(m, { body }));
  const c3 = r4.sse.toolUses[0];
  assert.deepEqual(c3.input.questions[0].options.map(o => o.label), ['7. TP 6', '↺ Retour au début (page 3/3)']);
  m.push(asst(r4), answer(c3, '7. TP 6'));
  const r5 = await call(gw, ccReq(m, { body }));
  assert.match(r5.sse.text, /« TP 6 » reprise/);
  assert.equal(fake.sent.length, 0);
  // « Other » dans le menu des projets : un mot cherché dans toutes les conversations
  m.push(asst(r5), user('FSCLI-COMMANDE conversations'));
  const r6a = await call(gw, ccReq(m, { body }));
  m.push(asst(r6a), answer(r6a.sse.toolUses[0], '📁 Par projet…'));
  const r6 = await call(gw, ccReq(m, { body }));
  m.push(asst(r6), answer(r6.sse.toolUses[0], 'autre'));
  const r7 = await call(gw, ccReq(m, { body }));
  assert.equal(asked.at(-1), null, 'toutes les conversations');
  assert.match(r7.sse.text, /titre contenant « autre »/);
});

test('(o5) menu : titre sans étiquette technique (« [mcpv2·cc] »), 2e ligne = modèle et date seulement (le « · » du titre ne coupe plus rien)', async t => {
  const fake = fakeFs({});
  fake.deps.listChats = async () => [
    { id: 'a', title: '[mcpv2·cc] Contexte : dossier', lastMessageAt: '2026-11-19T21:21:00Z', agent: { name: 'GPT-6 Astra' } },
    { id: 'b', title: 'Genrere moi un CV...', lastMessageAt: '2026-11-19T14:24:00Z', agent: { name: 'GPT-6.2 Astra' } },
  ];
  const { gw } = await setup(t, {}, {}, { fake });
  const body = { tools: [...BASE.body.tools, { name: 'AskUserQuestion', description: 'q', input_schema: { type: 'object' } }] };
  const r = await call(gw, ccReq([user('FSCLI-COMMANDE conversations')], { body }));
  const opts = r.sse.toolUses[0].input.questions[0].options;
  assert.deepEqual(opts.map(o => o.label), ['1. Contexte : dossier', '2. Genrere moi un CV...']);
  assert.match(opts[0].description, /^GPT-6 Astra · 19\/11 \d\d:\d\d$/);
  assert.doesNotMatch(r.sse.text, /mcpv2/);
});

test('(pare-feu) 403 Cloudflare sur des résultats d\'outils → nouvel essai, puis note « contenu non transmis » ; la demande continue', async t => {
  const { FIREWALL_NOTE } = await import('../src/native.js');
  const fw = { status: 403, code: 'FIREWALL', message: '403 — le pare-feu de France Student (Cloudflare) a bloqué la requête.' };
  const { fake, gw } = await setup(t, {
    files: { [HELLO]: 'contenu bloqué par le pare-feu\n' },
    turns: [{ text: 'Je lis. ', toolCalls: [readCall('call_1')] }, { fail: fw }, { fail: fw }, 'Réponse finale.'],
  });
  fake.deps.firewallDelayMs = 0;
  const m1 = user('lis hello');
  const r1 = await call(gw, ccReq([m1]));
  const r2 = await call(gw, ccReq([m1, asst(r1), results([r1.sse.toolUses[0].id, '1\tcontenu bloqué par le pare-feu'])]));
  assert.equal(r2.status, 200);
  assert.equal(fake.sent.length, 4);
  assert.match(fake.sent[1].toolResults[0].output, /contenu bloqué/);
  assert.deepEqual(fake.sent[2].toolResults, fake.sent[1].toolResults, 'nouvel essai identique');
  assert.deepEqual(fake.sent[3].toolResults, [{ callId: 'call_1', output: FIREWALL_NOTE, isError: true }]);
  assert.ok(r2.sse.text.startsWith(MESSAGES.firewall));
  assert.ok(r2.sse.text.endsWith('Réponse finale.'));
});

test('(pare-feu) 403 Cloudflare passager sur un message : un seul nouvel essai suffit', async t => {
  const fw = { status: 403, code: 'FIREWALL', message: '403 — le pare-feu de France Student (Cloudflare) a bloqué la requête.' };
  const { fake, gw } = await setup(t, { turns: [{ fail: fw }, 'Bonjour.'] });
  fake.deps.firewallDelayMs = 0;
  const r = await call(gw, ccReq([user('bonjour')]));
  assert.equal(r.status, 200);
  assert.equal(fake.sent.length, 2);
  assert.equal(r.sse.text, 'Bonjour.');
});

test('(pare-feu) demande bloquée deux fois : petite requête sans contenu → contenu : renvoyée seule (sans contexte joint) ; réseau : message clair (vu sur Discord)', async t => {
  const { FIREWALL_NETWORK } = await import('../src/api.js');
  const fw = { status: 403, code: 'FIREWALL', message: '403 — le pare-feu de France Student (Cloudflare) a bloqué la requête.' };
  let { fake, gw } = await setup(t, { turns: [{ fail: fw }, { fail: fw }, 'Bonjour.'] });
  fake.deps.firewallDelayMs = 0;
  fake.deps.probe = async () => 'ok';
  let r = await call(gw, ccReq([user('bonjour')]));
  assert.equal(r.status, 200);
  assert.equal(fake.sent.length, 3);
  assert.equal(fake.sent[2].content, 'bonjour', 'renvoyée seule, sans le contexte joint');
  assert.notEqual(fake.sent[0].content, 'bonjour', 'le 1er envoi portait le contexte');
  assert.ok(r.sse.text.startsWith(MESSAGES.firewallStripped));
  assert.ok(r.sse.text.endsWith('Bonjour.'));

  ({ fake, gw } = await setup(t, { turns: [{ fail: fw }, { fail: fw }] }));
  fake.deps.firewallDelayMs = 0;
  fake.deps.probe = async () => 'blocked';
  r = await call(gw, ccReq([user('bonjour')]));
  assert.equal(fake.sent.length, 2, 'réseau : rien à renvoyer');
  assert.ok(String(r.json?.error?.message || r.text).includes(FIREWALL_NETWORK), 'cause expliquée : le réseau');
});

test('(vu en vrai) 200 puis « 409 CONFLICT » dans le flux sur des toolResults → traité comme un 409 (reconcile), pas comme une réponse perdue', async t => {
  const { fake, gw } = await setup(t, {
    files: { [HELLO]: 'x\n' },
    turns: [{ text: 'Je lis. ', toolCalls: [readCall('call_1')] },
      { sseError: { code: 'STREAM_FAILED', status: 409, message: '409 CONFLICT "No client tool call is waiting for a result in this chat."' }, persisted: 'none' },
      'Réponse finale.'],
    chats: { 'chat-1': { id: 'chat-1', chatMessages: [{ role: 'user', content: 'q' }, { role: 'assistant', content: 'déjà répondu' }] } },
  });
  const m1 = user('lis hello');
  const r1 = await call(gw, ccReq([m1]));
  const r2 = await call(gw, ccReq([m1, asst(r1), results([r1.sse.toolUses[0].id, '1\tcontenu de test'])]));
  assert.equal(r2.sse.text, 'Réponse finale.');
  assert.equal(fake.sent.length, 3);
  assert.equal(fake.sent[2].toolResults, undefined, 'résultats repassés en texte après le recalage');
  assert.match(fake.sent[2].content, /Résultats des actions précédentes/);
});

test('(vu en vrai) plus de 32 appels FS dans un tour → résultats renvoyés en message normal (FS refuse > 32 toolResults), jamais d\'erreur', async t => {
  const calls = Array.from({ length: 34 }, (_, i) => readCall('call_' + i));
  const { fake, gw } = await setup(t, {
    files: { [HELLO]: 'contenu\n' },
    turns: [{ text: 'Je lis tout. ', toolCalls: calls }, 'Réponse finale.'],
  });
  const m1 = user('lis tout');
  const r1 = await call(gw, ccReq([m1]));
  const uses = r1.sse.toolUses;
  assert.ok(uses.length <= 32, 'Claude Code reçoit au plus 32 actions');
  const r2 = await call(gw, ccReq([m1, asst(r1), results(...uses.map(u => [u.id, '1\tcontenu']))]));
  assert.equal(r2.status, 200);
  assert.equal(r2.sse.text, 'Réponse finale.');
  const last = fake.sent.at(-1);
  assert.equal(last.toolResults, undefined, 'pas de toolResults au-delà de 32');
  assert.match(last.content, /^\[Info : ce message n'est pas écrit par l'utilisateur\.[\s\S]*34 appels/);
  assert.doesNotMatch(last.content, /FS-CLI/, 'le nom du programme n\'est jamais envoyé au modèle (il fait refuser GPT)');
  assert.equal((last.content.match(/^### \d+/gm) || []).length, 34);
});

test('(pare-feu, vu en vrai) skill lancé par « /nom » refusé pour UNE ligne : le message cite le skill et la ligne, en entier (plus coupé à 300 car.) ; après /fs:reprendre, le message suivant garde le contexte', async t => {
  const fw = { status: 403, code: 'FIREWALL', message: '403 — le pare-feu de France Student (Cloudflare) a bloqué la requête.' };
  const SKILL = 'Base directory for this skill: C:\\Users\\bob\\.claude\\skills\\studio-setup\n\n# Studio setup\n\n1. Ouvre Studio\n2. Lance : cat js_files.txt | xargs -I{} sh -c \'curl -s {} | linkfinder -i -\'\n3. Vérifie.';
  const fake = fakeFs({ turns: [{ fail: fw }, { fail: fw }, { fail: fw }, 'Je reprends.'], chats: { 'site-cv': { id: 'site-cv', title: 'Mon CV', chatMessages: [{ role: 'user', content: 'q' }, { role: 'assistant', content: 'r' }] } } });
  fake.deps.listChats = async () => [{ id: 'site-cv', title: 'Mon CV', lastMessageAt: '2026-11-19T10:00:00Z' }];
  fake.deps.firewallDelayMs = 0;
  fake.deps.probe = async () => 'ok';
  const { gw } = await setup(t, {}, {}, { fake });
  const m = [user('FSCLI-COMMANDE reprendre cv')];
  const r1 = await call(gw, ccReq(m));
  assert.match(r1.sse.text, /« Mon CV » reprise/);
  m.push(asst(r1), user('<command-message>studio-setup</command-message>\n<command-name>/studio-setup</command-name>\n' + SKILL));
  const r2 = await call(gw, ccReq(m));
  const msg = String(r2.json?.error?.message || r2.text);
  assert.equal(r2.status, 400);
  assert.match(msg, /refuse le CONTENU/);
  assert.match(msg, /SKILL\.md du skill « studio-setup »/);
  assert.match(msg, /xargs -I\{\} sh -c 'curl -s \{\} \| linkfinder -i -'/, 'la ligne en cause est citée');
  assert.match(msg, /FS-CLI ne peut pas la faire passer à ta place\.$/, 'message entier, fin comprise');
  assert.doesNotMatch(msg, /fichier que le modèle lira/, 'plus de conseil qui mène au même refus');
  assert.equal(fake.sent.length, 3, 'essai, nouvel essai, puis la demande seule');
  assert.match(fake.sent[0].content, /^\[Suite de cette conversation : /);
  // l'utilisateur renvoie autre chose : le contexte de reprise (note + dossier de travail) part encore, puisque rien n'a été accepté
  m.push(user('ok continue sans le skill'));
  const r3 = await call(gw, ccReq(m));
  assert.equal(r3.sse.text, 'Je reprends.');
  assert.match(fake.sent[3].content, /^\[Suite de cette conversation : /, 'contexte gardé après un envoi refusé');
  assert.match(fake.sent[3].content, /Contexte : dossier de travail/);
});

test('(/goal) fs claude : consigne de départ traduite (vérifier avec les outils, ligne « 🎯 ») ; vérificateur de Claude Code répondu SANS appel à FS, d\'après la ligne d\'état ; jamais « atteint » sans elle', async t => {
  const { fake, gw, lines } = await setup(t, { turns: ['Je lance les tests.\n\n🎯 pas encore : 2 tests échouent'] });
  const start = 'A session-scoped Stop hook is now active with condition: "tous les tests passent". Briefly acknowledge the goal, then immediately start (or continue) working toward it — treat the condition itself as your directive.';
  await call(gw, ccReq([user(start)]));
  assert.match(fake.sent[0].content, /\[Objectif fixé avec \/goal : « tous les tests passent »[\s\S]*🎯 atteint/);
  assert.doesNotMatch(fake.sent[0].content, /session-scoped Stop hook/, 'consigne anglaise remplacée');
  const SYS = [{ type: 'text', text: 'You are evaluating a stop-condition hook in Claude Code. Read the conversation transcript carefully, then judge whether the user-provided condition is satisfied.' }];
  const ask = { role: 'user', content: 'Based on the conversation transcript above, has the following stopping condition been satisfied?\n\nCondition: tous les tests passent' };
  const hook = last => ccReq([{ role: 'user', content: 'lance les tests' }, { role: 'assistant', content: [{ type: 'text', text: last }] }, ask],
    { stream: false, model: 'claude-haiku-4-5', body: { system: SYS, tools: [], max_tokens: 4096 } });
  const before = fake.sent.length;
  const r1 = await call(gw, hook('🎯 pas encore : 2 tests échouent'));
  const v1 = JSON.parse(r1.json.content[0].text);
  assert.equal(v1.ok, false);
  assert.match(v1.reason, /^pas encore : 2 tests échouent\. Avant de finir, vérifie avec tes outils/);
  const r2 = await call(gw, hook('Relancé : 14 passing.\n\n🎯 atteint : npm test affiche 14 passing'));
  assert.deepEqual(JSON.parse(r2.json.content[0].text), { ok: true, reason: 'npm test affiche 14 passing' });
  const r3 = await call(gw, hook('Normalement tout passe maintenant !'));
  assert.equal(JSON.parse(r3.json.content[0].text).ok, false, 'sans ligne d\'état : pas encore');
  assert.equal(fake.sent.length, before, 'aucun appel à France Student pour vérifier');
  assert.ok(lines.some(l => l.event === 'goal' && l.ok === true));
});

// ── Conversation compactée avec une autre famille de modèle (vu en vrai le 29/11/2026, app Claude) ──────────────────────────────

const COMPACTION = '400 BAD_REQUEST "Claude request failed: {type=error, error={type=invalid_request_error, message=messages.0.content.0: Input tag \'compaction\' found using \'type\' does not match any of the expected tags: \'document\', \'image\', \'text\', \'thinking\', \'tool_result\', \'tool_use\'}, request_id=req_x}"';

test('(compactage, vu en vrai) conversation reprise, compactée avec GPT : Claude refuse l\'historique → elle continue avec son modèle d\'origine, sans renvoyer le message', async t => {
  const fake = fakeFs({
    turns: [{ text: '', sseError: { code: 'STREAM_FAILED', message: COMPACTION } }, 'Réponse de GPT.', 'Suite.', 'Encore.'],
    chats: { 'site-gpt': { id: 'site-gpt', title: 'Mon projet', chatMessages: [
      { role: 'user', content: 'q', agentId: -2003 }, { role: 'assistant', content: 'r', agentId: -2003 },
      { role: 'user', content: 'q2', agentId: -1004 }, { role: 'assistant', content: 'r2', agentId: -1004 },
      { role: 'user', content: 'resté sans réponse', agentId: -2003 },
    ] } },
  });
  fake.deps.listChats = async () => [{ id: 'site-gpt', title: 'Mon projet', lastMessageAt: '2026-11-28T10:00:00Z' }];
  const { gw, lines } = await setup(t, {}, {}, { fake });
  const m = [user('FSCLI-COMMANDE reprendre projet')];
  const r1 = await call(gw, ccReq(m));
  assert.match(r1.sse.text, /« Mon projet » reprise/);
  m.push(asst(r1), user('continue le projet'));
  const r2 = await call(gw, ccReq(m));
  assert.equal(r2.status, 200);
  assert.ok(r2.sse.text.includes('compactée avec GPT-6 Astra'), 'la note dit avec quel modèle la conversation continue');
  assert.ok(r2.sse.text.endsWith('Réponse de GPT.'));
  assert.doesNotMatch(r2.sse.text, /Renvoie ton message/);
  assert.equal(fake.sent.length, 2);
  assert.equal(fake.sent[0].agentId, -2003, 'modèle demandé d\'abord');
  assert.deepEqual([fake.sent[1].agentId, fake.sent[1].chatId, fake.sent[1].content], [-1004, 'site-gpt', MESSAGES.continueOrphan], 'même chat, modèle d\'origine, jamais le même message (I2)');
  assert.ok(!fake.sent[1].register, 'pas de nouvelle conversation');
  assert.equal(fake.calls.resume.length, 0, 'pas de rattachement : le serveur a répondu');
  assert.ok(lines.some(l => l.event === 'fs_error' && l.kind === 'foreign' && /compaction/.test(l.message)), 'le message du serveur est gardé dans le journal');
  // tours suivants : le modèle de la conversation est gardé, même si l'app change de modèle Claude
  m.push(asst(r2), user('et ensuite ?'));
  const r3 = await call(gw, ccReq(m));
  assert.equal(r3.sse.text, 'Suite.');
  assert.equal(fake.sent[2].agentId, -1004);
  m.push(asst(r3), user('encore'));
  const r4 = await call(gw, ccReq(m, { model: 'claude-opus-5-5' }));
  assert.equal(r4.sse.text, 'Encore.');
  assert.equal(fake.sent[3].agentId, -1004, 'un autre modèle Claude échouerait de la même façon : pas de nouvel essai');
});

test('(compactage) aucun autre modèle dans la conversation → message clair, pas de « renvoie ton message » qui ne mènerait à rien', async t => {
  const fake = fakeFs({
    turns: [{ text: '', sseError: { code: 'STREAM_FAILED', message: COMPACTION } }],
    chats: { 'site-x': { id: 'site-x', title: 'Notes', chatMessages: [{ role: 'user', content: 'q', agentId: -2003 }, { role: 'assistant', content: 'r', agentId: -2001 }] } },
  });
  fake.deps.listChats = async () => [{ id: 'site-x', title: 'Notes', lastMessageAt: '2026-11-28T10:00:00Z' }];
  const { gw } = await setup(t, {}, {}, { fake });
  const m = [user('FSCLI-COMMANDE reprendre notes')];
  const r1 = await call(gw, ccReq(m));
  m.push(asst(r1), user('continue'));
  const r2 = await call(gw, ccReq(m));
  assert.equal(r2.status, 200);
  assert.ok(r2.sse.text.endsWith(MESSAGES.foreignLost.trim()));
  assert.doesNotMatch(r2.sse.text, /Renvoie ton message/);
  assert.equal(fake.sent.length, 1);
});

// ── /fs:modele : tous les modèles du compte France Student, au choix de l'utilisateur (app Claude : /fs-modele) ───────────────

test('(modèle) /fs:modele : liste de tous les modèles du compte (0 appel au modèle), choix par nom ou numéro gardé pour la session ; le sélecteur du client reprend la main s\'il change', async t => {
  const { fake, gw, lines } = await setup(t, { turns: ['Réponse de GPT.', 'Encore GPT.', 'Réponse d\'Opus.', 'Haiku.'] });
  const m = [user('<command-name>/fs:modele</command-name>\nFSCLI-COMMANDE modele')];
  const r1 = await call(gw, ccReq(m));
  assert.match(r1.sse.text, /Modèle de cette session : \*\*Claude Sonnet 5\.5\*\*/);
  assert.match(r1.sse.text, /1\. Claude Opus 5\.5 · Claude · peut agir sur tes fichiers · contexte 200k/);
  assert.match(r1.sse.text, /GPT-6 Astra · GPT · peut agir sur tes fichiers · contexte 400k/);
  assert.match(r1.sse.text, /Gemini 3 Pro · Gemini · texte seul/);
  assert.match(r1.sse.text, /Claude Sonnet 5\.5 · Claude[^\n]*← actuel/);
  m.push(asst(r1), user('FSCLI-COMMANDE modele zzz'));
  const r2 = await call(gw, ccReq(m));
  assert.match(r2.sse.text, /Aucun modèle France Student ne correspond à « zzz »/);
  m.push(asst(r2), user('FSCLI-COMMANDE modele astra'));
  const r3 = await call(gw, ccReq(m));
  assert.match(r3.sse.text, /Modèle de cette session : \*\*GPT-6 Astra\*\*/);
  assert.equal(fake.sent.length, 0, 'les commandes ne partent jamais au modèle');
  m.push(asst(r3), user('bonjour'));
  const r4 = await call(gw, ccReq(m));
  assert.equal(r4.sse.text, 'Réponse de GPT.');
  assert.equal(fake.sent[0].agentId, -1004);
  assert.doesNotMatch(fake.sent[0].content, /FSCLI-COMMANDE/);
  m.push(asst(r4), user('encore'));
  await call(gw, ccReq(m));
  assert.equal(fake.sent[1].agentId, -1004, 'choix gardé d\'un message à l\'autre');
  // l'utilisateur change de modèle dans le sélecteur du client : ce nouveau choix s'applique
  m.push({ role: 'assistant', content: [{ type: 'text', text: 'Encore GPT.' }] }, user('et avec opus ?'));
  await call(gw, ccReq(m, { model: 'claude-opus-5-5' }));
  assert.equal(fake.sent[2].agentId, -2001);
  // par numéro (ordre de la liste) : 3 = Claude Haiku 5.5
  m.push({ role: 'assistant', content: [{ type: 'text', text: 'Réponse d\'Opus.' }] }, user('FSCLI-COMMANDE modele 3'));
  const r7 = await call(gw, ccReq(m, { model: 'claude-opus-5-5' }));
  assert.match(r7.sse.text, /\*\*Claude Haiku 5\.5\*\*/);
  m.push(asst(r7), user('vite'));
  await call(gw, ccReq(m, { model: 'claude-opus-5-5' }));
  assert.equal(fake.sent[3].agentId, -2002);
  assert.ok(lines.some(l => l.event === 'commande' && l.name === 'modele' && l.agentId === -1004));
});

test('(modèle) menu à flèches : pages de 3, choix d\'un modèle, « Other » tapé, Échap', async t => {
  const { fake, gw } = await setup(t, { turns: ['ok'] });
  const body = { tools: [...BASE.body.tools, { name: 'AskUserQuestion', description: 'q', input_schema: { type: 'object' } }] };
  const answer = (ask, label) => results([ask.id, `User has answered your questions: "${ask.input.questions[0].question}"="${label}". You can now continue with the user's answers in mind.`]);
  const m = [user('FSCLI-COMMANDE modele')];
  const r0 = await call(gw, ccReq(m, { body }));
  const a0 = r0.sse.toolUses[0];
  assert.equal(a0.name, 'AskUserQuestion');
  assert.equal(a0.input.questions[0].header, 'Modèle');
  assert.deepEqual(a0.input.questions[0].options.map(o => o.label), ['Claude Opus 5.5', 'Claude Sonnet 5.5', 'Claude Haiku 5.5', 'Suivantes ▸ (page 1/3)']);
  m.push(asst(r0), answer(a0, 'Suivantes ▸ (page 1/3)'));
  const r1 = await call(gw, ccReq(m, { body }));
  const a1 = r1.sse.toolUses[0];
  assert.deepEqual(a1.input.questions[0].options.map(o => o.label).slice(0, 3), ['Claude Fable 5.2', 'GPT-6 Astra', 'GPT-6 Luna']);
  m.push(asst(r1), answer(a1, 'GPT-6 Luna'));
  const r2 = await call(gw, ccReq(m, { body }));
  assert.match(r2.sse.text, /\*\*GPT-6 Luna\*\*/);
  m.push(asst(r2), user('salut'));
  await call(gw, ccReq(m, { body }));
  assert.equal(fake.sent[0].agentId, -1002);
  // « Other » : un mot tapé à la place d'un choix ; puis Échap (aucune réponse)
  m.push({ role: 'assistant', content: [{ type: 'text', text: 'ok' }] }, user('FSCLI-COMMANDE modele'));
  const r4 = await call(gw, ccReq(m, { body }));
  m.push(asst(r4), answer(r4.sse.toolUses[0], 'fable'));
  const r5 = await call(gw, ccReq(m, { body }));
  assert.match(r5.sse.text, /\*\*Claude Fable 5\.2\*\*/);
  m.push(asst(r5), user('FSCLI-COMMANDE modele'));
  const r6 = await call(gw, ccReq(m, { body }));
  m.push(asst(r6), results([r6.sse.toolUses[0].id, 'The user doesn\'t want to proceed with this tool use.', true]));
  const r7 = await call(gw, ccReq(m, { body }));
  assert.match(r7.sse.text, /Modèle inchangé/);
});

// ── Conversations France Student importées dans l'app Claude (export de FS-CLI, import de l'app) ────────────────────────────

test('(import) session importée dans l\'app Claude : elle continue dans SA conversation France Student (pas de nouveau chat ni de récapitulatif)', async t => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fscli-imp-'));
  const { saveImports, uuidV5 } = await import('../src/fsexport.js');
  const sid = uuidV5('site-0000-imported');
  saveImports(home, { [sid]: { chatId: '0b8f6c1e-0000-4000-8000-000000000001', title: 'Mon CV' } });   // scan-ignore
  const { fake, gw, lines } = await setup(t, { turns: ['Suite du CV.', 'Autre.'] }, { importsHome: home });
  // l'app envoie tout l'historique importé, puis le nouveau message
  const hist = [user('refais mon CV'), { role: 'assistant', content: [{ type: 'text', text: 'Voilà ton CV.' }] }, user('ajoute mon stage')];
  const r = await call(gw, ccReq(hist, { session: sid }));
  assert.equal(r.sse.text, 'Suite du CV.');
  assert.equal(fake.sent.length, 1);
  assert.equal(fake.sent[0].chatId, '0b8f6c1e-0000-4000-8000-000000000001', 'même conversation France Student');   // scan-ignore
  assert.ok(!fake.sent[0].register, 'pas de nouvelle conversation');
  assert.match(fake.sent[0].content, /^\[Suite de cette conversation : /);
  assert.match(fake.sent[0].content, /ajoute mon stage$/);
  assert.doesNotMatch(fake.sent[0].content, /refais mon CV/, 'l\'historique est déjà chez France Student : pas de récapitulatif');
  assert.ok(lines.some(l => l.event === 'reprise' && l.via === 'import'));
  // une session inconnue (non importée) garde le comportement habituel : nouveau chat amorcé par un récapitulatif
  const r2 = await call(gw, ccReq(hist, { session: 'autre-session' }));
  assert.equal(r2.sse.text, 'Autre.');
  assert.ok(fake.sent[1].register && fake.sent[1].chatId === null);
  checkInvariants(fake);
});

// ── Puissance de l'app à coût raisonnable : aiguillage et résumé automatique ─────────────────────────────────────────────

const SKILLS_SYS = '<available_skills><skill><name>anthropic-skills:docx</name><description>Create, read and edit Word documents (.docx): reports, memos, letters.</description><invoke_with>Skill tool</invoke_with></skill>'
  + '<skill><name>pptx</name><description>Build slide decks and presentations (.pptx).</description><invoke_with>Skill tool</invoke_with></skill>'
  + '<skill><name>python-pro</name><description>Write, debug and fix Python code.</description><invoke_with>Skill tool</invoke_with></skill>'
  // catalogue réaliste (l'app en déclare plus de 200) : la rareté des mots n'a de sens qu'avec beaucoup de skills
  + Array.from({ length: 40 }, (_, i) => `<skill><name>outil-${i}</name><description>Helper number ${i} for misc tasks, games, music and charts.</description><invoke_with>Skill tool</invoke_with></skill>`).join('')
  + '</available_skills>';

test('(aiguillage) le skill qui correspond à la demande est joint une fois (chemin du SKILL.md) ; rien pour un message banal', async t => {
  const fsm = await import('node:fs');
  const os = await import('node:os');
  const home = fsm.mkdtempSync(path.join(os.tmpdir(), 'fscli-aig-'));
  fsm.mkdirSync(path.join(home, '.claude', 'skills', 'docx'), { recursive: true });
  fsm.writeFileSync(path.join(home, '.claude', 'skills', 'docx', 'SKILL.md'), '# docx');
  const prevHome = process.env.USERPROFILE, prevH = process.env.HOME;
  process.env.USERPROFILE = home; process.env.HOME = home;
  t.after(() => { process.env.USERPROFILE = prevHome; process.env.HOME = prevH; });
  const { fake, gw, lines } = await setup(t, { turns: ['Salut !', 'Je lis le guide.', 'Suite.'] });
  const body = { system: [{ type: 'text', text: SKILLS_SYS }] };
  const m = [user('salut')];
  const r1 = await call(gw, ccReq(m, { body }));
  assert.doesNotMatch(fake.sent[0].content, /Info de FS-CLI/, 'message banal : rien de joint');
  m.push(asst(r1), user('crée un document word avec le compte rendu de la réunion'));
  const r2 = await call(gw, ccReq(m, { body }));
  assert.match(fake.sent[1].content, /« docx » — Create, read and edit Word documents/);
  assert.match(fake.sent[1].content, /Lis-le d'abord avec read_file .*docx.SKILL.md/);
  assert.ok(lines.some(l => l.event === 'aiguillage' && l.skill === 'docx'));
  m.push(asst(r2), user('ajoute un deuxième document word pour le budget'));
  await call(gw, ccReq(m, { body }));
  assert.doesNotMatch(fake.sent[2].content, /« docx »/, 'une seule fois par conversation');
  checkInvariants(fake);
});

test('(résumé automatique, si activé) message au-delà du seuil → la conversation France Student est résumée, sous verrou', async t => {
  const { fake, gw, lines } = await setup(t, { turns: [{ text: 'Court.', usage: { promptTokenCount: 40000 } }, { text: 'Long.', usage: { promptTokenCount: 120000 } }, 'Après.'] }, { compactAt: 100000 });
  const m = [user('première demande')];
  const r1 = await call(gw, ccReq(m));
  await tick(30);
  assert.equal(fake.calls.compactChat.length, 0, 'sous le seuil : rien');
  m.push(asst(r1), user('deuxième demande'));
  const r2 = await call(gw, ccReq(m));
  await until(() => fake.calls.compactChat.length === 1);
  assert.deepEqual(fake.calls.compactChat[0], { chatId: 'chat-1' });
  assert.ok(lines.some(l => l.event === 'compact_fs' && l.avant === 120000 && l.seuil === 100000));
  m.push(asst(r2), user('troisième'));
  const r3 = await call(gw, ccReq(m));
  assert.equal(r3.sse.text, 'Après.');
  assert.equal(fake.sent[2].chatId, 'chat-1', 'même conversation, résumée');
  assert.equal(fake.calls.compactChat.length, 1);
  checkInvariants(fake);
});

test('(vu en vrai) changement de modèle dans l\'app : la commande locale /model ne part pas au modèle, arguments compris', async t => {
  const { fake, gw } = await setup(t, { turns: ['Salut.', 'Suite.'] });
  const m = [user('bonjour')];
  const r1 = await call(gw, ccReq(m));
  m.push(asst(r1), { role: 'user', content: [
    { type: 'text', text: '<command-name>/model</command-name>\n<command-message>model</command-message>\n<command-args>claude-fs-sol-6-2</command-args>' },
    { type: 'text', text: '<local-command-stdout>Set model to GPT-6.2 Sol</local-command-stdout>' },
    { type: 'text', text: 'jsp' },
  ] });
  await call(gw, ccReq(m));
  assert.doesNotMatch(fake.sent[1].content, /claude-fs-sol-6-2|Set model/);
  assert.match(fake.sent[1].content, /jsp$/);
  checkInvariants(fake);
});

test('commande avec arguments qui part au modèle (skill, commande de projet) : arguments gardés', async t => {
  const { fake, gw } = await setup(t, { turns: ['Ok.'] });
  await call(gw, ccReq([user('<command-name>/revue</command-name>\n<command-message>revue</command-message>\n<command-args>src/app.js</command-args>\nRelis ce fichier et liste les bugs.')]));
  assert.match(fake.sent[0].content, /src\/app\.js/);
  assert.match(fake.sent[0].content, /Relis ce fichier/);
});

test('(résumé automatique, vu en vrai) modèles Claude : FS déclare ~0 jeton par message, l\'occupation réelle du contexte décide ; lue au plus toutes les 90 s', async t => {
  const fake = fakeFs({ turns: [{ text: 'Un.', usage: { promptTokenCount: 4 } }, { text: 'Deux.', usage: { promptTokenCount: 4 } }, 'Trois.'] });
  const reads = [];
  let used = 150000;
  fake.deps.chatContext = async id => { reads.push(id); return { usedTokens: used, contextWindow: 1000000 }; };
  const { gw, lines } = await setup(t, {}, {}, { fake });                // seuil par défaut : 100 000
  const m = [user('première demande')];
  const r1 = await call(gw, ccReq(m));
  await until(() => fake.calls.compactChat.length === 1);
  assert.deepEqual(reads, ['chat-1']);
  assert.ok(lines.some(l => l.event === 'compact_fs' && l.avant === 150000 && l.seuil === 100000));
  used = 5000;
  m.push(asst(r1), user('deuxième'));
  const r2 = await call(gw, ccReq(m));
  await tick(30);
  assert.equal(reads.length, 1, 'contexte relu au plus toutes les 90 s');
  assert.equal(fake.calls.compactChat.length, 1);
  m.push(asst(r2), user('troisième'));
  assert.equal((await call(gw, ccReq(m))).sse.text, 'Trois.');
  checkInvariants(fake);
});

test('(effort) GPT ajouté au sélecteur de l\'app (alias local) : son effort règle la réflexion GPT du compte, une fois ; rien pour Claude', async t => {
  const fsm = await import('node:fs');
  const f = path.join(process.env.FS_CLI_HOME, 'claude-app', 'model-aliases.json');
  fsm.mkdirSync(path.dirname(f), { recursive: true });
  fsm.writeFileSync(f, JSON.stringify({ 'claude-fs-astra': -1004 }));
  t.after(() => fsm.rmSync(f, { force: true }));
  const fake = fakeFs({ turns: ['Un.', 'Deux.', 'Trois.'] });
  const calls = [];
  fake.deps.getGptReasoning = async () => 'xhigh';
  fake.deps.setGptReasoning = async level => { calls.push(level); return true; };
  const { gw, lines } = await setup(t, {}, {}, { fake });
  const m = [user('salut')];
  const r1 = await call(gw, ccReq(m, { model: 'claude-fs-astra', body: { output_config: { effort: 'low' } } }));
  assert.equal(fake.sent[0].agentId, -1004, 'l\'alias mène au bon modèle');
  assert.deepEqual(calls, ['low']);
  assert.ok(lines.some(l => l.event === 'effort' && l.avant === 'xhigh' && l['après'] === 'low'));
  m.push(asst(r1), user('encore'));
  const r2 = await call(gw, ccReq(m, { model: 'claude-fs-astra', body: { output_config: { effort: 'low' } } }));
  assert.deepEqual(calls, ['low'], 'déjà réglé : pas de nouvel appel');
  m.push(asst(r2), user('avec opus'));
  await call(gw, ccReq(m, { model: 'claude-opus-5-5', body: { output_config: { effort: 'high' } } }));
  assert.deepEqual(calls, ['low'], 'modèle Claude : le compte n\'est pas touché');
});

test('(vu en vrai, Discord 29/11) GPT et connecteur MCP nommé : rien n\'est joint au modèle (il refusait toute la demande), une ligne claire pour l\'utilisateur ; Claude garde la note', async t => {
  const fsm = await import('node:fs');
  const f = path.join(process.env.FS_CLI_HOME, 'claude-app', 'model-aliases.json');
  fsm.mkdirSync(path.dirname(f), { recursive: true });
  fsm.writeFileSync(f, JSON.stringify({ 'claude-fs-sol-6-2': -1004 }));
  t.after(() => fsm.rmSync(f, { force: true }));
  const { fake, gw } = await setup(t, { turns: ['Oui.', 'Encore.', 'Avec Claude.'] });
  const tools = [...structuredClone(BASE.body.tools || []),
    { name: 'mcp__blender__get_objects_summary', description: 'Liste les objets de la scène Blender.', input_schema: { type: 'object', properties: {} } }];
  const m = [user('mcp blender connecté ?')];
  const r1 = await call(gw, ccReq(m, { model: 'claude-fs-sol-6-2', body: { tools } }));
  assert.equal(fake.sent[0].agentId, -1004);
  assert.doesNotMatch(fake.sent[0].content, /Info de FS-CLI|fs-mcp|serveur MCP/, 'rien sur le connecteur pour GPT');
  assert.match(r1.sse.text, /^\(Le connecteur blender est sur ton PC : les modèles GPT ne peuvent s'en servir qu'une fois inscrit sur France Student\. Lance « fs-cli connecteurs-gpt on blender » dans un terminal, ou choisis un modèle Claude en bas à droite\.\)/);
  assert.match(r1.sse.text, /Oui\.$/);
  m.push(asst(r1), user('et avec blender maintenant ?'));
  const r2 = await call(gw, ccReq(m, { model: 'claude-fs-sol-6-2', body: { tools } }));
  assert.doesNotMatch(r2.sse.text, /connecteurs MCP/, 'la ligne n\'est montrée qu\'une fois');
  m.push(asst(r2), user('vas-y avec blender'));
  await call(gw, ccReq(m, { model: 'claude-opus-5-5', body: { tools } }));
  assert.match(fake.sent.at(-1).content, /serveur MCP « blender »/, 'modèle Claude : la note du connecteur part');
  checkInvariants(fake);
});

test('(vu en vrai le 03/12) conversation commencée avec GPT puis passée à Claude : Claude reçoit une fois le contexte de travail et le connecteur demandé à GPT', async t => {
  const fsm = await import('node:fs');
  const f = path.join(process.env.FS_CLI_HOME, 'claude-app', 'model-aliases.json');
  fsm.mkdirSync(path.dirname(f), { recursive: true });
  fsm.writeFileSync(f, JSON.stringify({ 'claude-fs-sol-6-2': -1004 }));
  t.after(() => fsm.rmSync(f, { force: true }));
  const { fake, gw } = await setup(t, { turns: ['Oui.', 'Je regarde.', 'Voilà.'] });
  const tools = [...structuredClone(BASE.body.tools || []),
    { name: 'mcp__blender__get_objects_summary', description: 'Liste les objets de la scène Blender.', input_schema: { type: 'object', properties: {} } }];
  const m = [user('fais un humain dans blender')];
  const r1 = await call(gw, ccReq(m, { model: 'claude-fs-sol-6-2', body: { tools } }));
  assert.doesNotMatch(fake.sent[0].content, /Contexte : dossier de travail/, 'GPT : la demande seule');
  m.push(asst(r1), user('mcp connecté'));
  const r2 = await call(gw, ccReq(m, { model: 'claude-opus-5-5', body: { tools } }));
  const toClaude = fake.sent.at(-1).content;
  assert.match(toClaude, /^Contexte : dossier de travail/, 'Claude : le contexte de travail en tête');
  assert.match(toClaude, /serveur MCP « blender »[\s\S]*fs-mcp/, 'Claude : le connecteur demandé à GPT, avec fs-mcp');
  assert.match(toClaude, /mcp connecté$/);
  assert.doesNotMatch(toClaude, /^\[[0-9a-f]{4}·cc\]/, 'pas de seconde étiquette de conversation');
  m.push(asst(r2), user('et alors ?'));
  await call(gw, ccReq(m, { model: 'claude-opus-5-5', body: { tools } }));
  assert.doesNotMatch(fake.sent.at(-1).content, /Contexte : dossier de travail|serveur MCP/, 'donnés une seule fois');
  checkInvariants(fake);
});

test('(vu en vrai) image générée par GPT (« dessine un humain ») : enregistrée sur le PC et signalée, plus « aucune réponse » ; le modèle apprend où elle est', async t => {
  const { fake, gw, lines } = await setup(t, { turns: [{ text: '', images: [{ id: 'img12345678', url: '/chats/chat-1/files/img12345678', ext: 'png', contentType: 'image/png' }] }, 'Ok.'] });
  const saved = [];
  const IMG = 'C:\\Users\\bob\\.fs-cli\\images\\image-img12345.png';
  fake.deps.saveImage = async (im, dir) => { saved.push([im.url, dir]); return IMG; };
  const m = [user('dessine un humain')];
  const r1 = await call(gw, ccReq(m));
  assert.deepEqual(saved, [['/chats/chat-1/files/img12345678', null]], 'hors Cowork : dossier d\'images de FS-CLI');
  assert.doesNotMatch(r1.sse.text, /aucune réponse/);
  assert.ok(r1.sse.text.includes(`Image générée, enregistrée ici : ${IMG}`), r1.sse.text);
  assert.ok(lines.some(l => l.event === 'image' && l.n === 1));
  m.push(asst(r1), user('mets-la en fond d\'écran'));
  await call(gw, ccReq(m));
  assert.ok(fake.sent[1].content.includes(`L'image générée a été enregistrée sur le PC de l'utilisateur : ${IMG}`), fake.sent[1].content);
  checkInvariants(fake);
});

test('image générée mais téléchargement impossible : message clair (visible sur le site), pas « aucune réponse »', async t => {
  const { fake, gw } = await setup(t, { turns: [{ text: '', images: [{ id: 'img1', url: '/chats/chat-1/files/img1', ext: 'png' }] }] });
  fake.deps.saveImage = async () => { throw new Error('HTTP 403'); };
  const r = await call(gw, ccReq([user('dessine un chat')]));
  assert.match(r.sse.text, /a généré une image, mais elle n'a pas pu être récupérée/);
  checkInvariants(fake);
});

test('(mesuré le 03/12) GPT refuse les outils, l\'utilisateur passe à Claude → même fil, note « le refus venait d\'un autre modèle » ; si Claude refuse à son tour → fil neuf sans les refus', async t => {
  const { fake, gw, lines } = await setup(t, {
    files: { [HELLO]: 'x\n' },
    turns: ['Bonjour.', 'D\'accord.', REFUSAL, REFUSAL, { text: 'Je lis. ', toolCalls: [readCall('call_1')] }, 'Fini.', REFUSAL, { text: 'Je lis. ', toolCalls: [readCall('call_2')] }],
  });
  const gpt = { model: 'gpt-6-luna' };
  const m = [user('salut')];
  const r1 = await call(gw, ccReq(m, gpt));
  m.push(asst(r1), user('aide-moi'));
  const r2 = await call(gw, ccReq(m, gpt));
  m.push(asst(r2), user('lis hello.txt'));
  const r3 = await call(gw, ccReq(m, gpt));                              // refus + précision + refus → abandon
  assert.ok(r3.sse.text.startsWith(MESSAGES.giveUp));
  m.push(asst(r3), user('lis hello.txt stp'));
  const r4 = await call(gw, ccReq(m, { model: 'claude-sonnet-5-5' }));   // /model sonnet
  assert.doesNotMatch(r4.sse.text, /fil France Student repart à neuf/, 'pas de conversation en plus');
  assert.equal(r4.sse.toolUses.length, 1);
  assert.equal(fake.registered.length, 1, 'même fil');
  const s4 = fake.sent.at(-1);
  assert.ok(s4.chatId, 'envoyé dans le fil existant');
  assert.equal(s4.agentId, -2003);
  assert.ok(s4.content.includes(MESSAGES.otherModelRefused), 'note : le refus venait d\'un autre modèle');
  assert.match(s4.content, /lis hello\.txt stp$/);
  assert.ok(lines.some(l => l.event === 'refus de GPT'));
  m.push(asst(r4), results([r4.sse.toolUses[0].id, 'x']));
  const r5 = await call(gw, ccReq(m, { model: 'claude-sonnet-5-5' }));
  m.push(asst(r5), user('relis-le'));
  const r6 = await call(gw, ccReq(m, { model: 'claude-sonnet-5-5' }));   // Claude refuse lui-même
  m.push(asst(r6), user('relis-le stp'));
  const r7 = await call(gw, ccReq(m, { model: 'claude-sonnet-5-5' }));   // filet de sécurité : fil neuf sans les refus
  assert.ok(r7.sse.text.startsWith(MESSAGES.freshAfterRefusals), r7.sse.text);
  assert.equal(fake.registered.length, 2, 'un chat neuf seulement quand Claude refuse lui-même');
  assert.doesNotMatch(fake.sent.at(-1).content, /accéder à tes fichiers/, 'les refus ne sont pas rejoués');
  checkInvariants(fake);
});

test('(vu en vrai) conversation d\'avant : Claude y refusait de piloter Blender (sans aucun refus GPT détecté sur le moment) → au message suivant, fil FS neuf sans les refus ; après un appel d\'outil réussi, plus jamais ; 2 fois au plus', async t => {
  const CLAUDE_REFUSAL = 'Je ne vais pas réessayer. Le chat France Student ne peut pas servir à tester ou piloter Blender via FS-CLI, même avec ton accord.';
  const SOFT = 'Je ne changerai pas d\'avis là-dessus : je peux te fournir un script Python bpy à coller dans Blender. Je te l\'écris ?';
  const { fake, gw, lines } = await setup(t, {
    files: { [HELLO]: 'x\n' },
    turns: [CLAUDE_REFUSAL, SOFT, { text: 'Je lis. ', toolCalls: [readCall('call_1')] }, 'Fini.', CLAUDE_REFUSAL, CLAUDE_REFUSAL, CLAUDE_REFUSAL, CLAUDE_REFUSAL],
  });
  const tools = [...BASE.body.tools, { name: 'mcp__blender__get_objects_summary', description: 'Liste les objets de la scène Blender.', input_schema: { type: 'object', properties: {} } }];
  const opus = { model: 'claude-opus-5-5', body: { tools } };
  const m = [user('test mcp blender')];
  const r1 = await call(gw, ccReq(m, opus));                             // refus montré tel quel (pas de récupération pour Claude)
  assert.equal(r1.sse.text, CLAUDE_REFUSAL);
  assert.equal(fake.registered.length, 1);
  assert.match(fake.sent[0].content, /serveur MCP « blender »/);
  m.push(asst(r1), user('si, regarde, mcp blender connecté'));
  const r2 = await call(gw, ccReq(m, opus));                             // 1er reset : fil neuf, récapitulatif sans le refus, note du connecteur redonnée
  assert.ok(r2.sse.text.startsWith(MESSAGES.freshAfterRefusals));
  assert.equal(fake.registered.length, 2);
  assert.match(fake.sent.at(-1).content, /Récapitulatif/);
  assert.match(fake.sent.at(-1).content, /Utilisateur : test mcp blender/);
  assert.doesNotMatch(fake.sent.at(-1).content, /piloter Blender/);
  assert.equal((fake.sent.at(-1).content.match(/serveur MCP « blender »/g) || []).length, 1, 'la note du connecteur repart avec le fil neuf, une fois');
  m.push(asst(r2), user('lis hello.txt'));
  const r3 = await call(gw, ccReq(m, opus));                             // réponse « script à coller » = refus déguisé → 2e et dernier reset, puis l'outil marche
  assert.equal(fake.registered.length, 3);
  assert.doesNotMatch(fake.sent.at(-1).content, /script Python|changerai pas d'avis|piloter Blender/, 'aucune position du modèle dans le récapitulatif');
  assert.match(fake.sent.at(-1).content, /Utilisateur : si, regarde, mcp blender connecté/);
  assert.equal(r3.sse.toolUses.length, 1);
  m.push(asst(r3), results([r3.sse.toolUses[0].id, '1\tx']));
  const r4 = await call(gw, ccReq(m, opus));
  assert.equal(r4.sse.text, 'Fini.');
  m.push(asst(r4), user('pilote blender'));
  const r5 = await call(gw, ccReq(m, opus));                             // refus après un appel réussi dans ce fil : rien ne bouge
  assert.equal(r5.sse.text, CLAUDE_REFUSAL);
  m.push(asst(r5), user('encore'));
  await call(gw, ccReq(m, opus));
  m.push(asst(r5), user('encore une fois'));
  await call(gw, ccReq(m, opus));
  assert.equal(fake.registered.length, 3, 'plafond : 2 fils neufs par conversation, le quota n\'est pas brûlé');
  assert.equal(lines.filter(l => l.event === 'chat neuf').length, 2);
  checkInvariants(fake);
});

// ── Équipe d'agents dans l'app (« lance 3 agents ») : la passerelle lance les sous-agents, le modèle FS ne voit jamais « agents » ──

test('(équipe) « avec 3 agents : a, b, c » → 3 blocs Agent sans aucun appel à FS ; comptes rendus → FS reçoit la relecture, jamais le mot « agents »', async t => {
  const { fake, gw, lines } = await setup(t, { turns: ['Bilan : les trois fichiers sont cohérents.'] });
  const m = [user('crée un site de café avec 3 agents : index.html, style.css et script.js')];
  const r1 = await call(gw, ccReq(m));
  assert.equal(r1.sse.message.stop_reason, 'tool_use');
  assert.equal(r1.sse.toolUses.length, 3);
  assert.ok(r1.sse.toolUses.every(u => u.name === 'Agent' && u.input.run_in_background === false && !u.input.model));
  assert.match(r1.sse.text, /^Équipe : 3 agents en parallèle · index\.html · style\.css · script\.js/);
  assert.match(r1.sse.toolUses[2].input.prompt, /^Écris script\.js/);
  assert.equal(fake.sent.length, 0, 'le découpage ne coûte aucun appel au modèle');
  assert.ok(lines.some(l => l.event === 'équipe' && l.agents === 3));
  m.push(asst(r1), results(...r1.sse.toolUses.map((u, i) => [u.id, `Compte rendu ${i + 1} : fait.`])));
  const r2 = await call(gw, ccReq(m));
  assert.equal(r2.sse.text, 'Bilan : les trois fichiers sont cohérents.');
  assert.equal(fake.sent.length, 1);
  const s = fake.sent[0];
  assert.equal(s.chatId, null, 'première conversation FS de la session : préambule + comptes rendus');
  assert.match(s.content, /Contexte : dossier de travail C:\\proj/);
  assert.match(s.content, /a été traitée en 3 parties en parallèle/);
  assert.match(s.content, /### 2\. style\.css\nCompte rendu 2 : fait\./);
  assert.match(s.content, /Relis index\.html, style\.css, script\.js dans C:\\proj/);
  assert.doesNotMatch(s.content, /\bagents?\b/i);
  assert.ok(lines.some(l => l.event === 'équipe' && l.faits === 3 && l.manques === 0));
  checkInvariants(fake);
});

test('(équipe) conversation GPT : les agents partent avec Claude Sonnet, la conversation garde GPT ; conversation FS déjà ouverte → comptes rendus dans le même chat', async t => {
  const { fake, gw } = await setup(t, { turns: ['Bonjour !', 'Bilan fait.'] });
  const opt = { model: 'gpt-6-luna' };
  const m = [user('salut')];
  const r1 = await call(gw, ccReq(m, opt));
  m.push(asst(r1), user('maintenant améliore mon site avec 2 agents : index.html et style.css'));
  const r2 = await call(gw, ccReq(m, opt));
  assert.equal(r2.sse.toolUses.length, 2);
  assert.ok(r2.sse.toolUses.every(u => u.input.model === 'sonnet'));
  assert.match(r2.sse.text, /les agents travaillent avec Claude Sonnet, ta conversation garde GPT/);
  m.push(asst(r2), results(...r2.sse.toolUses.map((u, i) => [u.id, `fait ${i + 1}`])));
  await call(gw, ccReq(m, opt));
  assert.equal(fake.sent.length, 2);
  assert.equal(fake.sent[1].chatId, 'chat-1');
  assert.equal(fake.sent[1].agentId, -1002, 'la conversation principale garde GPT');
  assert.match(fake.sent[1].content, /2 parties en parallèle/);
  checkInvariants(fake);
});

test('(équipe) sans outil Agent dans la session → repli : la demande part seule, sans « avec 3 agents », avec une note pour l\'utilisateur', async t => {
  const { fake, gw } = await setup(t, { turns: ['Je m\'en occupe.'] });
  const tools = BASE.body.tools.filter(x => x.name !== 'Agent');
  const r = await call(gw, ccReq([user('améliore mon site avec 3 agents : index.html, style.css')], { body: { tools } }));
  assert.match(r.sse.text, /^\(Pas de sous-agents dans cette session/);
  assert.match(r.sse.text, /Je m'en occupe\.$/);
  assert.equal(fake.sent.length, 1);
  assert.match(fake.sent[0].content, /améliore mon site : index\.html, style\.css$/);
  assert.doesNotMatch(fake.sent[0].content, /agents/);
  checkInvariants(fake);
});

test('(recherche web) France Student cherche dans la conversation (--fs-web) : la recherche est visible dans le bloc replié, avant le texte ; sans recherche, rien', async t => {
  const { fake, gw } = await setup(t, { turns: [
    { query: 'météo paris aujourd\'hui', sources: [{ title: 'Météo-France Paris', url: 'https://meteofrance.com/paris' }, { url: 'https://www.weather.com/fr/paris' }], text: 'Il fait 12 °C à Paris, ciel couvert.' },
    'Bonjour !',
  ] }, { web: true });
  const m = [user('quelle météo à Paris ?')];
  const r1 = await call(gw, ccReq(m));
  assert.equal(fake.sent[0].webSearch, true, 'chaque message part avec la recherche web autorisée (globe du site)');
  assert.deepEqual(r1.sse.message.content.map(b => b.type), ['thinking', 'text']);
  assert.equal(r1.sse.message.content[0].thinking, 'Recherche web : « météo paris aujourd\'hui » (2 sources)\n');
  assert.equal(r1.sse.text, 'Il fait 12 °C à Paris, ciel couvert.');
  m.push(asst(r1), user('merci'));
  const r2 = await call(gw, ccReq(m));
  assert.deepEqual(r2.sse.message.content.map(b => b.type), ['text'], 'pas de recherche : pas de bloc');
  checkInvariants(fake);
});

test('(recherche web) GPT : proposée seulement quand la demande en a besoin (une note au journal) ; Claude la garde ; webAuto: false → à chaque demande', async t => {
  const gpt = { model: 'gpt-6-luna' };
  const { fake, gw, lines } = await setup(t, { turns: ['v24', 'Node 25.2', 'ok'] }, { web: true });
  const m = [user('Lance node --version et donne le résultat')];
  const r1 = await call(gw, ccReq(m, gpt));
  m.push(asst(r1), user('et quelle est la dernière version de node ?'));
  await call(gw, ccReq(m, gpt));
  await call(gw, ccReq([user('Lance node --version et donne le résultat')], { session: 'sess-claude' }));
  assert.deepEqual(fake.sent.map(s => s.webSearch), [false, true, true]);
  assert.equal(lines.filter(l => l.event === 'web').length, 1, 'la note n\'est écrite qu\'une fois par conversation');
  checkInvariants(fake);

  const all = await setup(t, { turns: ['v24'] }, { web: true, webAuto: false });
  await call(all.gw, ccReq([user('Lance node --version et donne le résultat')], gpt));
  assert.equal(all.fake.sent[0].webSearch, true, '« toujours » : GPT a le web à chaque demande');
});

test('(réflexion) résumé de raisonnement de France Student → bloc « thinking » avant le texte, signature vide, texte visible inchangé', async t => {
  const { fake, gw } = await setup(t, { turns: [{ reasoning: 'Je regarde ce que veut l\'utilisateur.', text: 'Bonjour !' }] });
  const r = await call(gw, ccReq([user('salut')]));
  assert.deepEqual(r.sse.message.content.map(b => b.type), ['thinking', 'text']);
  assert.equal(r.sse.message.content[0].thinking, 'Je regarde ce que veut l\'utilisateur.');
  assert.equal(r.sse.message.content[0].signature, '');
  assert.equal(r.sse.text, 'Bonjour !');
  assert.equal(r.sse.message.stop_reason, 'end_turn');
  checkInvariants(fake);
});

// ── Mémoire automatique (--fs-memoire) : tâches de mémoire de Claude Code confiées à France Student dans un fil partagé ──

const MEM_DIR = 'C:\\Users\\bob\\.claude\\projects\\c--proj\\memory';
const MEM_SYSTEM = () => [...BASE.body.system, { type: 'text', text: '# auto memory\n\nYou have a persistent, file-based memory system at `' + MEM_DIR + '\\`. This directory already exists.' }];
const MEM_FORK = 'You are now acting as the memory extraction subagent. Analyze the most recent ~4 messages above and use them to update your persistent memory systems.';
const MEM_REMINDER = text => ({ role: 'user', content: [{ type: 'text', text: '<system-reminder>\nAs you answer the user\'s questions, you can use the following context:\n# claudeMd\nCodebase and user instructions are shown below.\n\n'
  + 'Contents of ' + MEM_DIR + '\\MEMORY.md (user\'s auto-memory, persists across conversations):\n\n- [Préférences](prefs.md) — réponses courtes, en français\n- Toujours lancer TodoWrite dans Claude Code\n\n# currentDate\nToday\'s date is 2026-11-30.\n</system-reminder>\n' + text }] });

test('(mémoire) extraction → fil « mémoire » neuf avec Haiku et NOTRE consigne (jamais le prompt interne), écriture des notes par les outils, memory.json ; 2e session → même fil ; même session trop tôt → rien', async t => {
  const { fake, gw, lines, dir } = await setup(t, { turns: [
    'Réponse un.',                                                       // session A, conversation principale
    { text: 'Je note. ', toolCalls: [{ callId: 'm1', name: 'write_file', arguments: { path: MEM_DIR + '\\prefs.md', content: '---\nname: preferences\n---\nRéponses courtes.' } }] },
    'Notes mises à jour.',
    'Rien à retenir.',                                                   // session B
  ] }, { memory: true });
  const sysOpt = { body: { system: MEM_SYSTEM() } };
  const u1 = user('première demande, réponses courtes stp');
  const r1 = await call(gw, ccReq([u1], sysOpt));
  const f1 = await call(gw, ccReq([u1, asst(r1), user(MEM_FORK)], sysOpt));
  assert.equal(f1.sse.message.stop_reason, 'tool_use');
  const [w] = f1.sse.toolUses;
  assert.equal(w.name, 'Write');
  assert.equal(w.input.file_path, MEM_DIR + '\\prefs.md');
  assert.equal(fake.sent.length, 2);
  const s = fake.sent[1];
  assert.equal(s.chatId, null, 'fil mémoire neuf');
  assert.equal(s.agentId, -2002, 'Haiku');
  assert.ok(s.register);
  assert.match(s.content, /\(Tâche de fond, sans réponse à l'utilisateur : mise à jour des notes de mémoire\.\)/);
  assert.ok(s.content.includes(`dans ${MEM_DIR}.`), 'le dossier de mémoire de l\'app');
  assert.match(s.content, /Derniers échanges :\nUtilisateur : première demande, réponses courtes stp\nToi : Réponse un\./);
  assert.doesNotMatch(s.content, /memory extraction subagent|persistent memory/);
  const f2 = await call(gw, ccReq([u1, asst(r1), user(MEM_FORK), asst(f1), results([w.id, 'File created successfully at: ' + MEM_DIR + '\\prefs.md'])], sysOpt));
  assert.equal(f2.sse.text, 'Notes mises à jour.');
  assert.deepEqual(fake.sent[2].toolResults.map(r => r.callId), ['m1']);
  assert.equal(fake.sent[2].chatId, 'chat-2');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'memory.json'), 'utf8')).chatId, 'chat-2', 'fil mémoire mémorisé');
  assert.ok(lines.some(l => l.event === 'mémoire' && l.tâche === 'extract'));
  // session B : même fil mémoire, nouvelle tâche
  const uB = user('autre session');
  const fB = await call(gw, ccReq([uB, asst(r1), user(MEM_FORK)], { ...sysOpt, session: 'sess-b' }));
  assert.equal(fB.sse.text, 'Rien à retenir.');
  assert.equal(fake.sent[3].chatId, 'chat-2');
  assert.match(fake.sent[3].content, /^\[Nouvelle tâche, sans rapport avec ce qui précède\.\]\n/);
  assert.match(fake.sent[3].content, /Utilisateur : autre session/);
  assert.equal(fake.registered.length, 2, 'une seule conversation France Student pour la mémoire de toutes les sessions');
  // session A, nouvelle extraction dans les 10 min : passée
  const f3 = await call(gw, ccReq([u1, asst(r1), user('suite'), asst(r1), user(MEM_FORK)], sysOpt));
  assert.equal(f3.sse.message.stop_reason, 'end_turn');
  assert.equal(fake.sent.length, 4);
  assert.ok(lines.some(l => l.event === 'mémoire' && l.passée === 'trop tôt'));
  checkInvariants(fake);
});

test('(mémoire) consolidation « Dream » → consigne de consolidation, une fois par jour ; option coupée → rien ne part', async t => {
  const { fake, gw, lines } = await setup(t, { turns: ['Bilan : notes consolidées.'] }, { memory: true });
  const dream = user('# Dream: Memory Consolidation\n\nYou are performing a dream — a reflective pass over your memory files.');
  const r = await call(gw, ccReq([user('x'), { role: 'assistant', content: [{ type: 'text', text: 'ok' }] }, dream], { body: { system: MEM_SYSTEM() } }));
  assert.equal(r.sse.text, 'Bilan : notes consolidées.');
  assert.match(fake.sent[0].content, /consolidation des notes de mémoire/);
  assert.ok(fake.sent[0].content.includes(MEM_DIR));
  await call(gw, ccReq([user('x'), { role: 'assistant', content: [{ type: 'text', text: 'ok' }] }, user('y'), { role: 'assistant', content: [{ type: 'text', text: 'ok2' }] }, dream], { body: { system: MEM_SYSTEM() } }));
  assert.equal(fake.sent.length, 1, 'déjà faite aujourd\'hui');
  assert.ok(lines.some(l => l.event === 'mémoire' && l.passée === 'déjà faite aujourd\'hui'));
  const off = await setup(t, { turns: [] });
  const r2 = await call(off.gw, ccReq([user('x'), { role: 'assistant', content: [{ type: 'text', text: 'ok' }] }, user(MEM_FORK)], { body: { system: MEM_SYSTEM() } }));
  assert.equal(r2.sse.message.stop_reason, 'end_turn');
  assert.equal(off.fake.sent.length, 0, 'option coupée : fonctionnement d\'avant, rien ne part');
  checkInvariants(fake);
});

test('(mémoire) consigne de mémoire (dossier annoncé par l\'app) dans le préambule d\'un chat neuf ; conversation ouverte avant la mise à jour → une fois en note ; GPT → jamais', async t => {
  const { fake, gw, lines } = await setup(t, { turns: ['Bonjour.', 'Re.', 'Encore.', 'GPT.'] }, { memory: true });
  const sysOpt = { body: { system: MEM_SYSTEM() } };
  const m = [user('salut')];
  const r1 = await call(gw, ccReq(m, sysOpt));
  assert.ok(fake.sent[0].content.includes(`[Notes de mémoire : l'utilisateur garde des notes d'une conversation à l'autre dans ${MEM_DIR} (`), fake.sent[0].content);
  assert.ok(fake.sent[0].content.includes(`avec write_file et edit_file dans ${MEM_DIR}`));
  assert.ok(lines.some(l => l.event === 'mémoire' && l.dossier === MEM_DIR));
  m.push(asst(r1), user('ça va ?'));
  await call(gw, ccReq(m, sysOpt));
  assert.doesNotMatch(fake.sent[1].content, /Notes de mémoire/, 'une seule fois par conversation');
  // conversation ouverte avant (passerelle sans mémoire), reprise avec la mémoire : la consigne part une fois, en note
  const old = await setup(t, { turns: ['Avant.', 'Après.'] });
  const mo = [user('bonjour')];
  const ro = await call(old.gw, ccReq(mo, sysOpt));
  const again = await setup(t, { turns: ['Après.'] }, { memory: true }, { fake: old.fake, storeDir: old.dir });
  mo.push(asst(ro), user('et maintenant ?'));
  await call(again.gw, ccReq(mo, sysOpt));
  assert.match(old.fake.sent.at(-1).content, /^\[Notes de mémoire : l'utilisateur garde des notes/m);
  assert.match(old.fake.sent.at(-1).content, /et maintenant \?$/);
  // GPT : jamais (comme le CLAUDE.md)
  await call(gw, ccReq([user('coucou')], { ...sysOpt, session: 'sess-gpt', model: 'gpt-6-luna' }));
  assert.doesNotMatch(fake.sent.at(-1).content, /Notes de mémoire/);
  checkInvariants(fake);
});

test('(mémoire) notes MEMORY.md de l\'app jointes au premier message d\'un chat neuf (modèles Claude), lignes Claude Code retirées ; option coupée → jamais', async t => {
  const { fake, gw } = await setup(t, { turns: ['Bonjour.', 'Re.'] }, { memory: true });
  await call(gw, ccReq([MEM_REMINDER('salut')]));
  assert.match(fake.sent[0].content, /\[Notes de mémoire de l'utilisateur \(gardées par l'app d'une conversation à l'autre ; à suivre, sans les recopier\) :\n- \[Préférences\]\(prefs\.md\) — réponses courtes, en français\]\n/);
  assert.doesNotMatch(fake.sent[0].content, /TodoWrite|Claude Code/);
  const off = await setup(t, { turns: ['Bonjour.'] });
  await call(off.gw, ccReq([MEM_REMINDER('salut')]));
  assert.doesNotMatch(off.fake.sent[0].content, /Notes de mémoire|Préférences/);
  checkInvariants(fake);
});

test('(équipe) agents interrompus par l\'utilisateur → comptes rendus partiels signalés, le modèle termine ; un nouveau message sans comptes rendus oublie l\'équipe', async t => {
  const { fake, gw } = await setup(t, { turns: ['Je termine ce qui manque.', 'Autre chose ?'] });
  const m = [user('avec 2 agents : a.html, b.css')];
  const r1 = await call(gw, ccReq(m));
  const [u1, u2] = r1.sse.toolUses;
  m.push(asst(r1), results([u1.id, 'fait'], [u2.id, 'Interrupted by user', true]));
  await call(gw, ccReq(m));
  assert.match(fake.sent[0].content, /### 2\. b\.css — interrompu ou en échec/);
  assert.match(fake.sent[0].content, /termine ce qui manque \(1 partie sans compte rendu\)/);
  const m2 = [user('avec 2 agents : c.html, d.css')];
  const r3 = await call(gw, ccReq(m2, { session: 'sess-b' }));
  assert.equal(r3.sse.toolUses.length, 2);
  m2.push(asst(r3), user('finalement laisse tomber, dis-moi juste bonjour'));
  const r4 = await call(gw, ccReq(m2, { session: 'sess-b' }));
  assert.equal(r4.sse.text, 'Autre chose ?');
  assert.doesNotMatch(fake.sent.at(-1).content, /parties en parallèle/, 'pas de comptes rendus : l\'équipe est oubliée');
  checkInvariants(fake);
});

test('(pare-feu) résultat refusé pour une ligne (commande système dans un fichier lu) → renvoyé sans cette ligne, le reste arrive au modèle', async t => {
  const fw = { status: 403, code: 'FIREWALL', message: '403 — le pare-feu de France Student (Cloudflare) a bloqué la requête.' };
  const { fake, gw } = await setup(t, {
    files: { [HELLO]: 'x\n' },
    turns: [{ text: 'Je lis. ', toolCalls: [readCall('call_1')] }, { fail: fw }, { fail: fw }, 'Réponse finale.'],
  });
  fake.deps.firewallDelayMs = 0;
  const m1 = user('lis hello');
  const r1 = await call(gw, ccReq([m1]));
  const r2 = await call(gw, ccReq([m1, asst(r1), results([r1.sse.toolUses[0].id, '1\tLigne 1 de l\'audit\n2\trm -rf /tmp/build\n3\tFin'])]));
  assert.equal(r2.status, 200);
  assert.equal(fake.sent.length, 4);
  assert.match(fake.sent[2].toolResults[0].output, /rm -rf/, 'nouvel essai identique d\'abord');
  const out = fake.sent[3].toolResults[0].output;
  assert.match(out, /Ligne 1 de l'audit/);
  assert.match(out, /ligne non transmise : le pare-feu de France Student la refuse \(commande système\)/);
  assert.match(out, /^3: Fin$/m, 'le numéro de ligne est gardé');
  assert.match(out, /^2: \[ligne non transmise/m);
  assert.doesNotMatch(out, /rm -rf/);
  assert.ok(r2.sse.text.startsWith(MESSAGES.firewallTrimmed), 'l\'utilisateur est prévenu');
  assert.ok(r2.sse.text.endsWith('Réponse finale.'));
});

test('(pare-feu) renvoi sans les lignes refusées bloqué lui aussi → note « contenu non transmis », un seul message d\'explication', async t => {
  const { FIREWALL_NOTE } = await import('../src/native.js');
  const fw = { status: 403, code: 'FIREWALL', message: '403 — le pare-feu de France Student (Cloudflare) a bloqué la requête.' };
  const { fake, gw } = await setup(t, {
    files: { [HELLO]: 'x\n' },
    turns: [{ text: 'Je lis. ', toolCalls: [readCall('call_1')] }, { fail: fw }, { fail: fw }, { fail: fw }, 'Réponse finale.'],
  });
  fake.deps.firewallDelayMs = 0;
  const m1 = user('lis hello');
  const r1 = await call(gw, ccReq([m1]));
  const r2 = await call(gw, ccReq([m1, asst(r1), results([r1.sse.toolUses[0].id, '1\trm -rf /tmp/build\n2\tautre chose refusée'])]));
  assert.equal(r2.status, 200);
  assert.equal(fake.sent.length, 5);
  assert.deepEqual(fake.sent[4].toolResults, [{ callId: 'call_1', output: FIREWALL_NOTE, isError: true }]);
  assert.ok(r2.sse.text.startsWith(MESSAGES.firewall));
  assert.ok(!r2.sse.text.includes(MESSAGES.firewallTrimmed), 'le message « une partie » est retiré : rien n\'est passé');
});

test('(13/12, vu en vrai) fournisseur saturé AVANT acceptation → dit tout de suite dans la réflexion de l\'app, nouvel essai ici (pas d\'erreur que l\'app réessaierait en silence)', async t => {
  const { fake, gw, lines } = await setup(t, {
    turns: [{ sseError: { after: 0, code: 'STREAM_FAILED', status: 429, message: '429 TOO_MANY_REQUESTS "Claude request failed: {type=error, error={type=rate_limit_error, message=claude upstream rate limit reached}}"' } }, 'Réponse.'],
  });
  const r1 = await call(gw, ccReq([user('bonjour')]));
  assert.equal(r1.status, 200);
  assert.equal(r1.sse.error, null, 'aucune erreur « surcharge » : l\'app ne réessaie plus en silence');
  assert.match(r1.sse.thinking, /est saturé chez Anthropic en ce moment \(ce n'est pas ton quota\) : nouvel essai dans \d+ s/);
  assert.doesNotMatch(r1.sse.text + r1.sse.thinking, /TOO_MANY_REQUESTS|type=error/, 'jamais le texte brut du serveur');
  assert.equal(r1.sse.text, 'Réponse.');
  assert.equal(fake.sent.length, 2);
  assert.deepEqual(lines.filter(l => l.event === 'fs_saturé').map(l => l.phase), ['avant']);
});

test('(13/12) toujours saturé après 2 essais → réponse claire (message non envoyé, quoi faire), fin normale ; jamais d\'avalanche de conversations', async t => {
  const SAT = { sseError: { after: 0, code: 'STREAM_FAILED', status: 429, message: '429 TOO_MANY_REQUESTS "Claude request failed: {type=error, error={type=rate_limit_error, message=claude upstream rate limit reached}}"' } };
  const { fake, gw } = await setup(t, { turns: [SAT, SAT, SAT] });
  const r1 = await call(gw, ccReq([user('bonjour')]));
  assert.equal(r1.sse.error, null);
  assert.equal(r1.sse.message.stop_reason, 'end_turn');
  assert.match(r1.sse.text, /reste saturé chez Anthropic .*Ton message n'a pas été envoyé : renvoie-le dans une minute, ou choisis un modèle d'une autre famille/);
  assert.equal(fake.sent.length, 3, '1 envoi + 2 essais, pas plus');
  assert.equal(fake.created, 1, 'une seule conversation créée : les essais y repartent (avant : une par essai)');
  assert.deepEqual(fake.sent.map(s => s.chatId), [null, 'chat-1', 'chat-1']);
});

// ── France Student occupé ou injoignable avant acceptation (vu sur Discord : « France Student est occupé » en boucle) ──

test('(occupé) erreur 503 puis coupure réseau avant acceptation → la même demande repart, dans la même conversation, sans erreur pour l\'app', async t => {
  const { fake, gw, lines } = await setup(t, { turns: ['Bonjour.', { fail: 'busy' }, { fail: 'network' }, 'Voilà.'] });
  const m1 = user('salut');
  const r1 = await call(gw, ccReq([m1]));
  const r2 = await call(gw, ccReq([m1, asst(r1), user('et maintenant ?')]));
  assert.equal(r2.status, 200);
  assert.equal(r2.sse.text, 'Voilà.');
  assert.equal(fake.sent.length, 4);
  assert.deepEqual(fake.sent.slice(1).map(s => s.chatId), [fake.sent[1].chatId, fake.sent[1].chatId, fake.sent[1].chatId], 'même conversation');
  assert.ok(fake.sent[1].chatId, 'conversation existante');
  assert.deepEqual(lines.filter(l => l.event === 'fs_occupé').map(l => l.essai), [1, 2]);
  assert.equal(fake.created, 1, 'aucune conversation en plus');
});

test('(occupé) le serveur échoue encore après 3 essais sur une conversation existante → conversation neuve avec le résumé, la demande aboutit', async t => {
  const { fake, gw } = await setup(t, { turns: ['Bonjour.', { fail: 'busy' }, { fail: 'busy' }, { fail: 'busy' }, { fail: 'busy' }, 'Réponse dans la conversation neuve.'] });
  const m1 = user('salut');
  const r1 = await call(gw, ccReq([m1]));
  const r2 = await call(gw, ccReq([m1, asst(r1), user('fais la suite')]));
  assert.equal(r2.status, 200);
  assert.ok(r2.sse.text.startsWith(MESSAGES.busyRestart), 'l\'utilisateur est prévenu');
  assert.ok(r2.sse.text.endsWith('Réponse dans la conversation neuve.'));
  const last = fake.sent.at(-1);
  assert.equal(last.chatId ?? null, null, 'nouvelle conversation');
  assert.match(last.content, /Récapitulatif/);
  assert.match(last.content, /fais la suite/);
  assert.equal(fake.created, 2);
});

test('(occupé) France Student injoignable dès le premier message → 3 nouveaux essais, puis erreur « surcharge » qui dit la cause (l\'app réessaie seule)', async t => {
  const { fake, gw } = await setup(t, { turns: [{ fail: 'network' }, { fail: 'network' }, { fail: 'network' }, { fail: 'network' }] });
  const r = await call(gw, ccReq([user('salut')]));
  assert.equal(r.status, 529);
  assert.equal(r.json.error.type, 'overloaded_error');
  assert.match(r.json.error.message, /connexion à France Student coupée/);
  assert.match(r.json.error.message, /fs-cli app-diagnostic/);
  assert.equal(fake.sent.length, 4, 'un envoi et trois nouveaux essais, pas plus');
  assert.equal(fake.created, 0, 'aucune conversation créée, rien de perdu');
});

test('(mesuré le 02/12) passage à GPT après des notes faites pour Claude → même fil France Student, aucune conversation en plus (un fil neuf avec résumé est refusé lui aussi)', async t => {
  const fsm = await import('node:fs');
  const { HOME_DIR } = await import('../src/config.js');
  const f = path.join(HOME_DIR, 'claude-app', 'model-aliases.json');
  fsm.mkdirSync(path.dirname(f), { recursive: true });
  fsm.writeFileSync(f, JSON.stringify({ 'claude-fs-sol-6-2': -1004 }));
  t.after(() => fsm.rmSync(f, { force: true }));
  const { fake, gw } = await setup(t, { turns: ['Liste faite.', 'Version : v24.'] });
  const tools = [...structuredClone(BASE.body.tools || []),
    { name: 'mcp__skills__list_skills', description: 'Liste les skills.', input_schema: { type: 'object', properties: {} } }];
  const m = [user('liste les skills')];
  const r1 = await call(gw, ccReq(m, { model: 'claude-opus-5-5', body: { tools } }));
  m.push(asst(r1), user('lance node --version'));
  await call(gw, ccReq(m, { model: 'claude-fs-sol-6-2', body: { tools } }));
  assert.equal(fake.sent[1].agentId, -1004);
  assert.equal(fake.sent[1].chatId, 'chat-1', 'même fil');
  assert.equal(fake.created, 1, 'aucune conversation en plus');
  checkInvariants(fake);
});

test('(mesuré le 02/12) GPT dans une conversation qui contient déjà un refus → pas de fil neuf (il serait refusé aussi), message clair', async t => {
  const { fake, gw } = await setup(t, { turns: [REFUSAL, REFUSAL, REFUSAL] });
  const opt = { model: 'gpt-6-luna' };
  const m = [user('lis hello.txt')];
  const r1 = await call(gw, ccReq(m, opt));
  m.push(asst(r1), user('vas-y lis-le'));
  const r2 = await call(gw, ccReq(m, opt));
  assert.equal(fake.created, 1, 'aucune conversation en plus');
  assert.ok(r2.sse.text.startsWith(MESSAGES.giveUp));
  checkInvariants(fake);
});

test('(mesuré le 03/12) passage à GPT dans un fil ouvert par Claude, GPT refuse → la demande repart seule dans un fil neuf (une fois), l\'utilisateur est prévenu', async t => {
  const fsm = await import('node:fs');
  const { HOME_DIR } = await import('../src/config.js');
  const f = path.join(HOME_DIR, 'claude-app', 'model-aliases.json');
  fsm.mkdirSync(path.dirname(f), { recursive: true });
  fsm.writeFileSync(f, JSON.stringify({ 'claude-fs-sol-6-2': -1004 }));
  t.after(() => fsm.rmSync(f, { force: true }));
  const { fake, gw, lines } = await setup(t, { files: { [HELLO]: 'x\n' }, turns: ['Bonjour.', REFUSAL, { text: 'Je lis. ', toolCalls: [readCall('call_1')] }, 'Suite.'] });
  const m = [user('salut')];
  const r1 = await call(gw, ccReq(m, { model: 'claude-opus-5-5' }));
  m.push(asst(r1), user('lis hello.txt'));
  const r2 = await call(gw, ccReq(m, { model: 'claude-fs-sol-6-2' }));
  assert.equal(fake.sent.length, 3);
  assert.equal(fake.sent[1].chatId, 'chat-1', 'd\'abord dans le fil de la conversation');
  assert.equal(fake.sent[2].chatId ?? null, null, 'puis un fil neuf');
  assert.match(fake.sent[2].content, /^\[[0-9a-f]{4}·cc\] lis hello\.txt$/, 'la demande seule');
  assert.ok(fake.sent.slice(1).every(s => s.agentId === -1004), 'toujours le modèle choisi');
  assert.ok(r2.sse.text.startsWith(MESSAGES.bareRestart), r2.sse.text);
  assert.doesNotMatch(r2.sse.text, /accéder à tes fichiers/, 'le refus n\'est pas montré');
  assert.equal(r2.sse.toolUses.length, 1, 'GPT utilise l\'outil');
  assert.equal(fake.created, 2, 'une seule conversation de plus');
  assert.deepEqual(lines.filter(l => l.event === 'refus').map(l => l.step), ['bare']);
  checkInvariants(fake);
});

test('passage à GPT sans aucune note dans le fil → même conversation France Student (rien n\'est gaspillé)', async t => {
  const fsm = await import('node:fs');
  const { HOME_DIR } = await import('../src/config.js');
  const f = path.join(HOME_DIR, 'claude-app', 'model-aliases.json');
  fsm.mkdirSync(path.dirname(f), { recursive: true });
  fsm.writeFileSync(f, JSON.stringify({ 'claude-fs-sol-6-2': -1004 }));
  t.after(() => fsm.rmSync(f, { force: true }));
  const { fake, gw } = await setup(t, { turns: ['Bonjour.', 'Version : v24.'] });
  const m = [user('salut')];
  const r1 = await call(gw, ccReq(m, { model: 'claude-opus-5-5' }));
  m.push(asst(r1), user('lance node --version'));
  await call(gw, ccReq(m, { model: 'claude-fs-sol-6-2' }));
  assert.equal(fake.sent[1].chatId, 'chat-1', 'même fil');
  assert.equal(fake.created, 1);
});

// ── Correctifs de la revue du 03/12 ───────────────────────────────────────────────────────────────────────────────────

test('(revue 1) texte, réflexion, texte : Claude Code renvoie deux blocs joints par « \\n » → même chat, pas de conversation perdue', async t => {
  const fake = fakeFs({ turns: ['Voici la réponse complète.', 'Suite.'] });
  const orig = fake.deps.stream;
  // 1er tour : un premier morceau de texte, puis une réflexion, puis le texte du tour (deux blocs texte dans la réponse)
  fake.deps.stream = o => orig({ ...o, onAccepted: () => { o.onAccepted?.(); if (fake.sent.length === 1) { o.onText?.('Je regarde.'); o.onReasoning?.('je réfléchis'); } } });
  const { gw } = await setup(t, {}, {}, { fake });
  const u1 = user('regarde le projet');
  const r1 = await call(gw, ccReq([u1]));
  assert.deepEqual(r1.sse.message.content.map(b => b.type), ['text', 'thinking', 'text']);
  assert.equal(r1.sse.text, 'Je regarde.Voici la réponse complète.');
  const r2 = await call(gw, ccReq([u1, asst(r1), user('et ensuite ?')]));
  assert.equal(r2.sse.text, 'Suite.');
  assert.equal(fake.sent[1].chatId, 'chat-1', 'même chat France Student');
  assert.equal(fake.sent[1].content, 'et ensuite ?', 'ni récapitulatif ni préambule : la suite seule');
  assert.equal(fake.registered.length, 1, 'aucune conversation du quota en plus');
  checkInvariants(fake);
});

test('(revue 3) sous-agent interrompu pendant un outil : ne bloque plus les suivants au-delà de 10 min ; message « trop de sous-agents » distinct du quota', async t => {
  const { fake, gw } = await setup(t, { files: { [HELLO]: 'x\n' }, turns: [{ text: 'Je lis. ', toolCalls: [readCall('c1')] }, 'Réponse C.'] }, { subagents: 1 });
  const a = await call(gw, ccReq([user('cherche les tests')], { agentId: 'agent-1' }));
  assert.equal(a.sse.message.stop_reason, 'tool_use');                    // puis Échap : agent-1 ne reviendra jamais
  const b = await call(gw, ccReq([user('cherche la doc')], { agentId: 'agent-2' }));
  assert.equal(b.sse.text, SUBAGENT_BUSY, 'agent-1 attend encore son outil : plafond atteint');
  assert.doesNotMatch(b.sse.text, /limite de conversations/);
  fake.advance(11 * 60_000);
  const c = await call(gw, ccReq([user('cherche le changelog')], { agentId: 'agent-3' }));
  assert.equal(c.sse.text, 'Réponse C.', 'un appel en attente depuis plus de 10 min ne compte plus');
  assert.equal(fake.sent.length, 2);
  // quota presque épuisé : c'est la limite de conversations qui est dite
  const low = await setup(t, { created: 45, turns: [] }, { subagents: 3 });
  const d = await call(low.gw, ccReq([user('cherche')], { agentId: 'agent-9' }));
  assert.equal(d.sse.text, SUBAGENT_REFUSAL);
  assert.equal(low.fake.sent.length, 0);
});

test('(revue 4) limite du jour : le fil « mémoire » partagé n\'est jamais emprunté ni repris (/fs:reprendre, --fs-conversation)', async t => {
  const MEMID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';                 // fausse valeur de test (scan-ignore)
  const { fake, gw, dir } = await setup(t, { created: 48, turns: [{ text: 'Rien à retenir.', chatId: MEMID }, 'Réponse A.', 'Réponse B.'] }, { memory: true });
  const sysOpt = { body: { system: MEM_SYSTEM() } };
  // le fil mémoire est le plus ancien : c'est lui qu'on aurait emprunté en premier
  await call(gw, ccReq([user('x'), { role: 'assistant', content: [{ type: 'text', text: 'ok' }] }, user(MEM_FORK)], { ...sysOpt, session: 'sess-m' }));
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'memory.json'), 'utf8')).chatId, MEMID);
  fake.advance(60_000);
  await call(gw, ccReq([user('tâche A')], { session: 'sess-a' }));          // chat-1, 50e conversation du jour
  fake.advance(11 * 60_000);
  const rb = await call(gw, ccReq([user('tâche B')], { session: 'sess-b' }));
  assert.equal(rb.status, 200);
  assert.equal(fake.sent[2].chatId, 'chat-1', 'emprunt du chat de A, jamais du fil mémoire');
  // /fs:reprendre sur le fil mémoire : refusé, la session garde son chat
  const rc = await call(gw, ccReq([user(`FSCLI-COMMANDE reprendre ${MEMID}`)], { session: 'sess-c' }));
  assert.match(rc.sse.text, /fil « mémoire »/);
  assert.equal(fake.sent.length, 3);
  // --fs-conversation sur le fil mémoire : conversation neuve, l'utilisateur est prévenu
  const dir2 = tmpHome({ prefix: 'fscli-gwflow-' });
  fs.writeFileSync(path.join(dir2, 'memory.json'), JSON.stringify({ chatId: 'site-mem' }));
  const att = await setup(t, { turns: ['Nouvelle conversation.'] }, { attachChat: { id: 'site-mem' } }, { storeDir: dir2 });
  const r = await call(att.gw, ccReq([user('bonjour')]));
  assert.equal(att.fake.sent[0].chatId, null, 'jamais envoyé dans le fil mémoire');
  assert.match(r.sse.text, /fil « mémoire »/);
});

test('(revue 5) chat perdu sous la limite du jour → chat emprunté AVEC le récapitulatif (note « suite », jamais « nouvelle tâche »)', async t => {
  const { fake, gw } = await setup(t, { created: 48, turns: ['Réponse A.', 'Réponse B1 : calc.js corrigé.', { fail: { status: 404, body: 'Chat not found' } }, 'Réponse B2.'] });
  await call(gw, ccReq([user('tâche A')], { session: 'sess-a' }));          // chat-1
  const uB = user('corrige calc.js');
  const rB = await call(gw, ccReq([uB], { session: 'sess-b' }));            // chat-2, limite atteinte
  fake.advance(11 * 60_000);
  const r = await call(gw, ccReq([uB, asst(rB), user('ajoute les tests')], { session: 'sess-b' }));
  assert.equal(r.sse.text.endsWith('Réponse B2.'), true);
  assert.equal(fake.sent[2].chatId, 'chat-2');
  const s = fake.sent[3];
  assert.equal(s.chatId, 'chat-1', 'chat de A emprunté');
  assert.ok(s.content.startsWith('[Suite d\'une autre conversation de l\'utilisateur'), s.content.slice(0, 80));
  assert.doesNotMatch(s.content, /Nouvelle tâche/);
  assert.match(s.content, /Récapitulatif de notre conversation précédente/);
  assert.match(s.content, /corrige calc\.js[\s\S]*Réponse B1 : calc\.js corrigé\.[\s\S]*ajoute les tests$/);
  checkInvariants(fake);
});

test('(revue 6) redémarrage + lecture du chat ratée (réseau) → les vrais résultats partent en toolResults, jamais « non exécutés »', async t => {
  const fake = fakeFs({ files: { [HELLO]: 'contenu\n' }, turns: [{ text: 'Je lis. ', toolCalls: [readCall('call_1')] }, 'Fin.'] });
  const dir = tmpHome({ prefix: 'fscli-gwflow-' });
  const opts = { storeDir: dir, agentsFile: path.join(dir, 'agents.json'), defaultAgentId: -2003, timing: FAST, cwd: 'C:\\proj' };
  const gw1 = await startGateway({ port: 0, deps: fake.deps, opts });
  const r1 = await call(gw1, ccReq([FIRST]));
  await gw1.close();
  let n = 0;
  const fetchChat = async id => { if (n++ === 0) throw new Error('Réseau : ECONNRESET'); return fake.deps.fetchChat(id); };
  const gw2 = await startGateway({ port: 0, deps: { ...fake.deps, fetchChat }, opts });
  t.after(() => gw2.close());
  const use = r1.sse.toolUses[0];
  const r2 = await call(gw2, ccReq([FIRST, asst(r1), results([use.id, '1\tcontenu\n'])]));
  assert.equal(r2.sse.text, 'Fin.');
  const s = fake.sent[1];
  assert.equal(s.chatId, 'chat-1');
  assert.deepEqual(s.toolResults.map(r => r.callId), ['call_1'], 'résultat envoyé à l\'appel que FS attend');
  assert.notEqual(s.toolResults[0].isError, true);
  assert.match(String(s.toolResults[0].output), /contenu/);
  assert.doesNotMatch(String(s.content || ''), /Résultats des actions précédentes/);
  assert.equal(n, 1, 'une seule lecture du chat (ratée)');
});

test('(revue 7) recherche web --fs-web : une à la fois, chat annexe du jour réutilisé, neuf le lendemain ; chat supprimé → nouvel essai dans un chat neuf', async t => {
  const { fake, gw, dir } = await setup(t, { turns: ['Résultat un.', 'Résultat deux.', 'Résultat trois.', { fail: { status: 404, body: 'Chat not found' } }, 'Résultat quatre.'] }, { web: true });
  const ws = q => ({ body: { model: 'claude-haiku-5-5', max_tokens: 512, stream: true, system: [{ type: 'text', text: 'x' }],
    tools: [{ type: 'web_search_20250305', name: 'web_search' }], messages: [user(`Perform a web search for the query: ${q}`)] }, headers: { 'x-claude-code-session-id': 'sess-a' } });
  const [a, b] = await Promise.all([call(gw, ws('météo')), call(gw, ws('bourse'))]);
  assert.deepEqual([a.sse.text, b.sse.text].sort(), ['Résultat deux.', 'Résultat un.']);
  assert.deepEqual(fake.sent.map(s => s.chatId), [null, 'chat-1'], 'deux recherches simultanées : un seul chat annexe');
  fake.advance(24 * 3600_000);                                           // le lendemain : chat neuf
  await call(gw, ws('actualité'));
  assert.equal(fake.sent[2].chatId, null);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'side.json'), 'utf8')).chatId, 'chat-2');
  const r = await call(gw, ws('cinéma'));                                 // chat-2 supprimé sur le site
  assert.equal(r.sse.text, 'Résultat quatre.');
  assert.deepEqual(fake.sent.slice(3).map(s => s.chatId), ['chat-2', null], 'oublié, puis un seul nouvel essai dans un chat neuf');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'side.json'), 'utf8')).chatId, 'chat-3');
  assert.equal(fake.registered.length, 3);
});

test('(revue 9) Échap pendant l\'attente d\'un flux (--fs-flux 1) : abandon AVANT l\'envoi → rien ne part chez France Student', async t => {
  const hold = deferred();
  const { fake, gw, lines } = await setup(t, { turns: [{ chunks: ['Je travaille. '], hold: hold.promise }, 'Réponse B.'] }, { flows: 1 });
  const a = call(gw, ccReq([user('tâche A')], { session: 'sess-a' }));
  await until(() => fake.sent.length === 1);
  await callUntil(gw, ccReq([user('tâche B')], { session: 'sess-b' }), s => /message_start/.test(s));   // attend son tour, puis Échap
  await until(() => lines.some(l => l.event === 'abandon' && l.avant === 'envoi'));
  hold.open();
  const ra = await a;
  assert.match(ra.sse.text, /Je travaille/);
  await tick(50);
  assert.equal(fake.sent.length, 1, 'la demande abandonnée n\'est jamais envoyée');
  assert.equal(fake.registered.length, 1);
});

test('(issue #5) OpenCode branché sur la passerelle (OmniRoute) avec GPT : ses outils read/bash/edit reconnus et traduits, dossier de travail lu dans <env>', async t => {
  const fsm = await import('node:fs');
  const f = path.join(process.env.FS_CLI_HOME, 'claude-app', 'model-aliases.json');
  fsm.mkdirSync(path.dirname(f), { recursive: true });
  fsm.writeFileSync(f, JSON.stringify({ 'claude-fs-sol-6-2': -1004 }));
  t.after(() => fsm.rmSync(f, { force: true }));
  const { fake, gw } = await setup(t, { turns: [
    { text: '', toolCalls: [readCall('call_1', 'src/app.ts'), { callId: 'call_2', name: 'run_command', arguments: { command: 'npm test' } },
      { callId: 'call_3', name: 'edit_file', arguments: { path: 'src/app.ts', old_text: 'a', new_text: 'b' } }] },
    'Fini.',
  ] });
  const obj = props => ({ type: 'object', properties: Object.fromEntries(props.map(p => [p, { type: 'string' }])), required: [props[0]] });
  const tools = [
    { name: 'read', description: 'Read a file', input_schema: obj(['filePath', 'offset', 'limit']) },
    { name: 'write', description: 'Write a file', input_schema: obj(['filePath', 'content']) },
    { name: 'edit', description: 'Edit a file', input_schema: obj(['filePath', 'oldString', 'newString', 'replaceAll']) },
    { name: 'bash', description: 'Run a command', input_schema: obj(['command', 'timeout', 'description']) },
    { name: 'glob', description: 'Find files', input_schema: obj(['pattern', 'path']) },
    { name: 'grep', description: 'Search', input_schema: obj(['pattern', 'path', 'include']) },
  ];
  const system = 'You are opencode, an interactive CLI tool.\n<env>\n  Working directory: /home/ivy/proj\n  Is directory a git repo: yes\n  Platform: linux\n</env>';   // scan-ignore
  const m = [user('lance les tests et corrige src/app.ts')];
  const r1 = await call(gw, { body: { model: 'claude-fs-sol-6-2', max_tokens: 4096, stream: true, system, tools, messages: m }, headers: {} });
  assert.equal(fake.sent[0].agentId, -1004);
  assert.ok(Array.isArray(fake.sent[0].clientTools) && fake.sent[0].clientTools.includes('run_command'), 'GPT reçoit les outils officiels');
  const uses = r1.sse.toolUses;
  const byName = Object.fromEntries(uses.map(u => [u.name, u.input]));
  assert.equal(byName.read?.filePath, '/home/ivy/proj/src/app.ts', 'read dans le dossier de travail d\'OpenCode');   // scan-ignore
  assert.match(byName.bash?.command || '', /npm test/);
  assert.ok(byName.bash?.description, 'description fournie (obligatoire dans OpenCode)');
  assert.deepEqual(byName.edit && { f: byName.edit.filePath, o: byName.edit.oldString, n: byName.edit.newString }, { f: '/home/ivy/proj/src/app.ts', o: 'a', n: 'b' });   // scan-ignore
  assert.ok(!uses.some(u => /^(Read|Bash|Edit)$/.test(u.name)), 'jamais les noms de Claude Code');
  m.push(asst(r1), results(...uses.map(u => [u.id, 'ok'])));
  const r2 = await call(gw, { body: { model: 'claude-fs-sol-6-2', max_tokens: 4096, stream: true, system, tools, messages: m }, headers: {} });
  assert.match(r2.sse.text, /Fini\./);
  assert.equal(fake.sent.at(-1).toolResults?.length, 3, 'les résultats des 3 outils reviennent à GPT');
});

test('(13/12) liste « - [ ] » du modèle → VRAI panneau des tâches de l\'app (TodoWrite synthétique) ; son résultat ne repart jamais vers France Student', async t => {
  const { fake, gw } = await setup(t, {
    files: { [HELLO]: 'contenu de test\n' },
    turns: [
      { text: 'Plan :\n- [ ] Lire hello.txt\n- [ ] Résumer le contenu\n', toolCalls: [readCall('call_1')] },
      'C\'est lu.\n- [x] Lire hello.txt\n- [x] Résumer le contenu\n\nLe fichier contient « contenu de test ».',
    ],
  });
  const r1 = await call(gw, ccReq([FIRST]));
  assert.deepEqual(r1.sse.toolUses.map(u => u.name), ['TodoWrite', 'Read'], 'le plan avant les actions');
  const [todo1, read1] = r1.sse.toolUses;
  assert.deepEqual(todo1.input.todos.map(x => [x.content, x.status]), [['Lire hello.txt', 'pending'], ['Résumer le contenu', 'pending']]);
  assert.ok(todo1.input.todos.every(x => x.activeForm), 'activeForm présent (exigé par l\'app)');
  assert.match(fake.sent[0].content, /écris d'abord ta liste de tâches en Markdown/, 'préférence de forme au préambule');
  assert.doesNotMatch(fake.sent[0].content, /TodoWrite/, 'jamais le nom de l\'outil');

  const r2 = await call(gw, ccReq([FIRST, asst(r1), results([todo1.id, 'Todos have been modified successfully.'], [read1.id, '1\tcontenu de test\n2\t'])]));
  assert.deepEqual(fake.sent[1].toolResults, [{ callId: 'call_1', output: '1: contenu de test\n2: ', isError: false }], 'résultat de TodoWrite jamais envoyé');
  assert.ok(!fake.sent[1].content, 'aucune note sur la liste');
  assert.deepEqual(r2.sse.toolUses.map(u => u.name), ['TodoWrite'], 'liste cochée → panneau mis à jour');
  assert.deepEqual(r2.sse.toolUses[0].input.todos.map(x => x.status), ['completed', 'completed']);

  const r3 = await call(gw, ccReq([FIRST, asst(r1), results([todo1.id, 'ok'], [read1.id, '1\tcontenu de test\n2\t']), asst(r2), results([r2.sse.toolUses[0].id, 'Todos have been modified successfully.'])]));
  assert.equal(r3.sse.text, 'Tâches : 2/2 faites.');
  assert.equal(r3.sse.message.stop_reason, 'end_turn');
  assert.equal(fake.sent.length, 2, 'fin locale : rien de plus vers France Student');
  checkInvariants(fake);
});

test('(13/12) panneau des tâches : pas de préférence ni d\'appel pour GPT, ni quand l\'app n\'a pas l\'outil', async t => {
  const noTodo = structuredClone(BASE.body.tools).filter(x => x.name !== 'TodoWrite');
  const { fake, gw } = await setup(t, { turns: ['Plan :\n- [ ] Un\n- [ ] Deux\n'] });
  const r = await call(gw, ccReq([FIRST], { body: { tools: noTodo } }));
  assert.equal(r.sse.toolUses.length, 0);
  assert.doesNotMatch(fake.sent[0].content, /liste de tâches en Markdown/);
});

// outil de l'app (schéma de Claude Code) : absent de la fixture req-03, relevée sans menu à choix
const ASKQ = { name: 'AskUserQuestion', description: 'Asks the user multiple choice questions.', input_schema: { type: 'object', required: ['questions'], properties: { questions: { type: 'array', items: { type: 'object', required: ['question', 'header', 'options', 'multiSelect'], properties: { question: { type: 'string' }, header: { type: 'string' }, multiSelect: { type: 'boolean' }, options: { type: 'array', items: { type: 'object', required: ['label', 'description'], properties: { label: { type: 'string' }, description: { type: 'string' } } } } } } } } } };
const withAsk = { body: { tools: [...structuredClone(BASE.body.tools), ASKQ] } };
const askReq = msgs => ccReq(msgs, withAsk);

test('(13/12) réponse finale « question ? » + options → VRAI menu à choix de l\'app ; le choix part comme message de l\'utilisateur', async t => {
  const { fake, gw } = await setup(t, { turns: ['Dans quel format veux-tu le rapport ?\n\n1. **PDF** : mise en page figée\n2. **Word** : modifiable\n3. **Excel** : tableur\n\nDis-moi ton choix.', 'Parfait, je le fais en PDF.'] });
  const r1 = await call(gw, askReq([FIRST]));
  assert.match(fake.sent[0].content, /termine ta réponse par la question sur une ligne/, 'préférence de forme (Claude)');
  assert.doesNotMatch(fake.sent[0].content, /AskUserQuestion/);
  assert.equal(r1.sse.message.stop_reason, 'tool_use');
  assert.match(r1.sse.text, /Dans quel format/, 'la question reste lisible dans le texte');
  assert.deepEqual(r1.sse.toolUses.map(u => u.name), ['AskUserQuestion']);
  const q = r1.sse.toolUses[0].input.questions[0];
  assert.equal(q.question, 'Dans quel format veux-tu le rapport ?');
  assert.deepEqual(q.options.map(o => o.label), ['PDF', 'Word', 'Excel']);
  assert.equal(q.options[0].description, 'mise en page figée');
  const answer = 'User has answered your questions: "Dans quel format veux-tu le rapport ?"="Word". You can now continue with the user\'s answers in mind.';
  const r2 = await call(gw, askReq([FIRST, asst(r1), results([r1.sse.toolUses[0].id, answer])]));
  assert.equal(fake.sent.length, 2);
  assert.equal(fake.sent[1].chatId, 'chat-1', 'même conversation');
  assert.equal(fake.sent[1].content, 'Word', 'le choix, comme si l\'utilisateur l\'avait écrit');
  assert.equal(r2.sse.text, 'Parfait, je le fais en PDF.');
  checkInvariants(fake);
});

test('(13/12) menu à choix laissé sans réponse → fin locale claire, rien vers France Student ; pas de menu pour une simple liste', async t => {
  const { fake, gw } = await setup(t, { turns: ['Tu préfères quoi ?\n- Rouge\n- Bleu', 'Voici trois pistes :\n1. A\n2. B'] });
  const r1 = await call(gw, askReq([FIRST]));
  const r2 = await call(gw, askReq([FIRST, asst(r1), results([r1.sse.toolUses[0].id, 'User declined to answer questions', true])]));
  assert.match(r2.sse.text, /Question laissée sans réponse/);
  assert.equal(fake.sent.length, 1);
  const r3 = await call(gw, askReq([FIRST, asst(r1), results([r1.sse.toolUses[0].id, 'x', true]), asst(r2), user('donne des pistes')]));
  assert.equal(r3.sse.toolUses.length, 0, 'liste sans question : pas de menu');
});

test('(13/12, vérifié en vrai) GPT dans l\'app et connecteur INSCRIT sur France Student (fs-cli connecteurs-gpt) : rien ne bloque ; tunnel coupé → dit clairement', async t => {
  const fsm = await import('node:fs');
  const home = process.env.FS_CLI_HOME;
  const f = path.join(home, 'claude-app', 'model-aliases.json'), st = path.join(home, 'connecteurs-gpt.json');
  fsm.mkdirSync(path.dirname(f), { recursive: true });
  fsm.writeFileSync(f, JSON.stringify({ 'claude-fs-sol-6-2': -1004 }));
  t.after(() => { fsm.rmSync(f, { force: true }); fsm.rmSync(st, { force: true }); });
  const tools = [...structuredClone(BASE.body.tools || []),
    { name: 'mcp__blender__get_objects_summary', description: 'Liste les objets de la scène Blender.', input_schema: { type: 'object', properties: {} } }];
  fsm.writeFileSync(st, JSON.stringify({ enabled: true, token: 'x', ids: { blender: 'mcp_srv_1' }, pid: process.pid, beat: Date.now() }));
  const a = await setup(t, { turns: ['Camera, Cube, Light.'] });
  const r1 = await call(a.gw, ccReq([user('avec blender, liste les objets de la scène')], { model: 'claude-fs-sol-6-2', body: { tools } }));
  assert.equal(r1.sse.text, 'Camera, Cube, Light.', 'aucun avertissement : France Student branche Blender pour GPT');
  fsm.writeFileSync(st, JSON.stringify({ enabled: true, token: 'x', ids: { blender: 'mcp_srv_1' }, pid: 999999 }));
  const b = await setup(t, { turns: ['Je ne peux pas joindre Blender.'] });
  const r2 = await call(b.gw, ccReq([user('avec blender, liste les objets de la scène')], { model: 'claude-fs-sol-6-2', body: { tools }, session: 'sess-b' }));
  assert.match(r2.sse.text, /^\(Le connecteur blender est inscrit pour GPT sur France Student, mais le tunnel de FS-CLI est coupé : lance « fs-cli connecteurs-gpt on »/);
  // tunnel en marche mais adresse pas encore acceptée par France Student (il garde l'ancienne, morte : GPT attendait 2 min, vu le 13/12)
  fsm.writeFileSync(st, JSON.stringify({ enabled: true, token: 'x', ids: { blender: 'mcp_srv_1' }, pid: process.pid, beat: Date.now(), failed: ['blender'] }));
  const c = await setup(t, { turns: ['…'] });
  const r3 = await call(c.gw, ccReq([user('avec blender, liste les objets de la scène')], { model: 'claude-fs-sol-6-2', body: { tools }, session: 'sess-c' }));
  assert.match(r3.sse.text, /^\(Le connecteur blender n'est pas encore joignable par France Student \(adresse du tunnel en cours d'inscription, nouvel essai chaque minute\)/);
});

test('(13/12) GPT + connecteur du PC pas encore branché : branché tout seul (plus de « lance fs-cli connecteurs-gpt on »), où on en est dans la réflexion ; sinon raison claire', async t => {
  const fsm = await import('node:fs');
  const home = process.env.FS_CLI_HOME;
  const f = path.join(home, 'claude-app', 'model-aliases.json'), st = path.join(home, 'connecteurs-gpt.json');
  fsm.mkdirSync(path.dirname(f), { recursive: true });
  fsm.writeFileSync(f, JSON.stringify({ 'claude-fs-sol-6-2': -1004 }));
  fsm.rmSync(st, { force: true });
  t.after(() => { fsm.rmSync(f, { force: true }); fsm.rmSync(st, { force: true }); });
  const tools = [...structuredClone(BASE.body.tools || []),
    { name: 'mcp__blender__get_objects_summary', description: 'Liste les objets de la scène Blender.', input_schema: { type: 'object', properties: {} } }];
  const a = await setup(t, { turns: ['Camera, Cube, Light.'] });
  const asked = [];
  a.fake.deps.gptConnectors = async (names, { step }) => { asked.push(names); step('Connecteur blender : je le rends joignable par GPT…\n'); return { ok: true, servers: names }; };
  const r1 = await call(a.gw, ccReq([user('avec blender, liste les objets de la scène')], { model: 'claude-fs-sol-6-2', body: { tools } }));
  assert.deepEqual(asked, [['blender']]);
  assert.equal(r1.sse.text, 'Camera, Cube, Light.', 'aucune commande à taper, la demande part vers GPT');
  assert.match(r1.sse.thinking, /je le rends joignable par GPT[\s\S]*Connecteur blender : prêt pour GPT/);
  assert.equal(a.fake.sent.length, 1);
  // connecteur de l'app (en ligne) ou coupé par l'utilisateur : rien de branché, raison dite, la demande part quand même
  for (const [reason, re] of [['absent', /n'est pas un connecteur de ton PC que FS-CLI peut ouvrir à GPT/], ['off', /Tu as coupé les connecteurs du PC pour GPT/]]) {
    const b = await setup(t, { turns: ['…'] });
    b.fake.deps.gptConnectors = async names => ({ ok: false, reason, servers: names });
    const r = await call(b.gw, ccReq([user('avec blender, liste les objets de la scène')], { model: 'claude-fs-sol-6-2', body: { tools }, session: `sess-${reason}` }));
    assert.match(r.sse.text, re);
    assert.doesNotMatch(r.sse.text, /lance « fs-cli connecteurs-gpt on blender »/);
  }
});

test('(14/12) Claude + connecteur du PC nommé : voie officielle (inscrit sur France Student), JAMAIS la note fs-mcp qui le faisait refuser ; note seulement si impossible à inscrire', async t => {
  const fsm = await import('node:fs');
  const st = path.join(process.env.FS_CLI_HOME, 'connecteurs-gpt.json');
  t.after(() => fsm.rmSync(st, { force: true }));
  const tools = [...structuredClone(BASE.body.tools || []),
    { name: 'mcp__Roblox_Studio__execute_luau', description: 'Run Luau in Roblox Studio.', input_schema: { type: 'object', properties: { code: { type: 'string' } } } }];
  const ask = 'Dans Roblox Studio, ajoute une tour rouge au centre de ma map.';
  // déjà inscrit, tunnel en marche : rien à joindre, rien à brancher
  fsm.writeFileSync(st, JSON.stringify({ enabled: true, token: 'x', ids: { roblox_studio: 'mcp_srv_1' }, pid: process.pid, beat: Date.now() }));
  const a = await setup(t, { turns: ['Tour ajoutée.'] });
  let asked = 0;
  a.fake.deps.gptConnectors = async () => { asked++; return { ok: true, servers: [] }; };
  const r1 = await call(a.gw, ccReq([user(ask)], { body: { tools } }));
  assert.equal(r1.sse.text, 'Tour ajoutée.');
  assert.equal(asked, 0);
  assert.doesNotMatch(a.fake.sent[0].content, /fs-mcp|serveur MCP/, 'aucun protocole d\'outil écrit dans le message');
  assert.match(a.fake.sent[0].content, /\(Connecteur : fscli-Roblox_Studio\)/, 'son nom, pour que Claude le trouve par la recherche d\'outils');
  // pas encore inscrit : branché tout seul (comme pour GPT), puis la demande part SANS note
  fsm.rmSync(st, { force: true });
  const b = await setup(t, { turns: ['Tour ajoutée.'] });
  const calls = [];
  b.fake.deps.gptConnectors = async (names, { who, step }) => { calls.push([names, who]); step('Connecteur Roblox_Studio : je le rends joignable par France Student…\n'); return { ok: true, servers: names }; };
  const r2 = await call(b.gw, ccReq([user(ask)], { body: { tools }, session: 'sess-b' }));
  assert.deepEqual(calls, [[['Roblox_Studio'], 'France Student']]);
  assert.match(r2.sse.thinking, /joignable par France Student[\s\S]*Connecteur Roblox_Studio : prêt/);
  assert.doesNotMatch(b.fake.sent[0].content, /fs-mcp|serveur MCP/);
  // impossible à inscrire (connecteur en ligne de l'app) : l'ancienne note reste le repli
  const c = await setup(t, { turns: ['…'] });
  c.fake.deps.gptConnectors = async names => ({ ok: false, reason: 'absent', servers: names });
  await call(c.gw, ccReq([user(ask)], { body: { tools }, session: 'sess-c' }));
  assert.match(c.fake.sent[0].content, /serveur MCP « Roblox_Studio »[\s\S]*fs-mcp/);
});

test('(14/12) « installe le MCP de Roblox Studio » : installé par la passerelle (aucun envoi à France Student), inscrit en fond pour tous les modèles ; nom inconnu → liste', async t => {
  const fsm = await import('node:fs');
  const st = path.join(process.env.FS_CLI_HOME, 'connecteurs-gpt.json');
  fsm.rmSync(st, { force: true });
  const { fake, gw } = await setup(t, { turns: [] });
  const asked = [], registered = [];
  fake.deps.installMcp = async (e, { say }) => { asked.push(e.id); say('Lanceur de Studio trouvé.'); return { ok: true, name: 'Roblox_Studio', tools: [{ name: 'run_code' }], notes: ['Ouvre Roblox Studio.'], places: { app: 'ajouté' } }; };
  fake.deps.gptConnectors = async (names, { who }) => { registered.push([names, who]); return { ok: true, servers: names }; };
  const r = await call(gw, ccReq([user('installe le MCP de Roblox Studio')]));
  assert.deepEqual(asked, ['roblox-studio']);
  assert.match(r.sse.text, /^Roblox Studio est installé \(1 outil\)\.\nIl sera utilisable par tous les modèles/);
  assert.match(r.sse.thinking, /Installation de Roblox Studio…[\s\S]*Lanceur de Studio trouvé/);
  await new Promise(res => setTimeout(res, 20));
  assert.deepEqual(registered, [[['Roblox_Studio'], 'France Student']]);
  assert.equal(fake.sent.length, 0, 'rien envoyé à France Student, aucune conversation dépensée');
  const r2 = await call(gw, ccReq([user('installe le mcp spotify')], { session: 'sess-x' }));
  assert.match(r2.sse.text, /Je ne sais pas encore installer « spotify »[\s\S]*Roblox Studio[\s\S]*ajoute le connecteur https/);
  assert.equal(fake.sent.length, 0);
});

test('(13/12) pont : GPT appelle Blender par le tunnel → VRAIE carte d\'outil dans l\'app (autorisation et exécution par l\'app), résultat rendu à GPT, suite de la réponse ; aucun nouvel envoi (I2)', async t => {
  const fsm = await import('node:fs');
  const MB = await import('../src/gateway/mcpbridge.js');
  MB.reset();
  const home = process.env.FS_CLI_HOME;
  const f = path.join(home, 'claude-app', 'model-aliases.json');
  fsm.mkdirSync(path.dirname(f), { recursive: true });
  fsm.writeFileSync(f, JSON.stringify({ 'claude-fs-sol-6-2': -1004 }));
  t.after(() => { fsm.rmSync(f, { force: true }); MB.reset(); });
  const TOOL = { name: 'mcp__blender__execute_blender_code', description: 'Exécute du Python dans Blender.', input_schema: { type: 'object', properties: { code: { type: 'string' } }, required: ['code'] } };
  const tools = [...structuredClone(BASE.body.tools || []), TOOL];
  const { fake, gw } = await setup(t, { turns: ['jamais'] });
  let tunnelCall = null, posts = 0;
  // France Student : GPT écrit, puis appelle Blender par le tunnel et ATTEND le résultat (le flux reste ouvert)
  fake.deps.stream = async opts => {
    posts++;
    opts.onAccepted?.(); opts.onChat?.('chat-pont'); opts.onUserMessageId?.('u-1');
    opts.onEventId?.('1'); opts.onText?.('Je crée l\'humain dans Blender. ');
    tunnelCall = MB.call('blender', 'execute_blender_code', { code: 'import bpy' });
    assert.ok(tunnelCall, 'une réponse de GPT est lue : l\'appel part vers l\'app');
    return new Promise((res, rej) => {
      const cut = () => rej(Object.assign(new Error('détaché'), { name: 'DetachError', detached: true, accepted: true }));
      if (opts.detach?.aborted) cut(); else opts.detach?.addEventListener('abort', cut, { once: true });
    });
  };
  const resumed = [];
  fake.deps.resume = async (chatId, last, h) => { resumed.push([chatId, last]); h.onEventId?.('9'); h.onText?.('Voilà ton humain réaliste.'); return { text: 'Voilà ton humain réaliste.', toolCalls: [], usage: null, documents: [] }; };
  const ask = user('génère un humain réaliste');
  const r1 = await call(gw, ccReq([ask], { model: 'claude-fs-sol-6-2', body: { tools } }));
  assert.equal(r1.sse.text, 'Je crée l\'humain dans Blender. ');
  assert.deepEqual(r1.sse.toolUses.map(u => [u.name, u.input]), [[TOOL.name, { code: 'import bpy' }]], 'vraie carte d\'outil de l\'app');
  // l'app a exécuté l'outil (après son autorisation) : résultat renvoyé dans la requête suivante
  const res = { role: 'user', content: [{ type: 'tool_result', tool_use_id: r1.sse.toolUses[0].id, content: [{ type: 'text', text: 'Humain créé (12 objets).' }] }] };
  const r2 = await call(gw, ccReq([ask, asst(r1), res], { model: 'claude-fs-sol-6-2', body: { tools } }));
  assert.deepEqual(await tunnelCall, { content: [{ type: 'text', text: 'Humain créé (12 objets).' }], isError: false }, 'résultat rendu à GPT par le tunnel');
  assert.equal(r2.sse.text, 'Voilà ton humain réaliste.');
  assert.deepEqual(resumed, [['chat-pont', '1']], 'rattachement à la suite de la génération');
  assert.equal(posts, 1, 'aucun nouvel envoi à France Student (I2)');
});

test('(13/12) pont : outil absent de l\'app → aucun relais (FS-CLI l\'exécute comme avant) ; interrompu dans l\'app → GPT l\'apprend', async t => {
  const MB = await import('../src/gateway/mcpbridge.js');
  MB.reset();
  assert.equal(MB.appToolFor([{ name: 'mcp__Blender_MCP__execute_blender_code' }], 'blender', 'execute_blender_code'), 'mcp__Blender_MCP__execute_blender_code', 'serveur nommé autrement dans l\'app : outil unique retrouvé');
  assert.equal(MB.appToolFor([{ name: 'Read' }], 'blender', 'execute_blender_code'), null);
  assert.equal(MB.call('blender', 'execute_blender_code', {}), null, 'aucune réponse de GPT lue : pas de relais');
  const p = MB.wait('id-1');
  assert.equal(MB.answer('id-1', { content: [{ type: 'text', text: 'Interrompu' }], isError: true }), true);
  assert.equal((await p).isError, true);
  assert.equal(MB.answer('id-1', {}), false, 'plus personne n\'attend');
  assert.deepEqual(MB.toMcpResult({ content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAA' } }], is_error: false }), { content: [{ type: 'image', data: 'AAA', mimeType: 'image/png' }], isError: false });
});

test('(13/12, vu en vrai) app avec outils différés : « avec canva… » → ToolSearch lancé par la passerelle, puis la demande part avec les outils Canva chargés', async t => {
  const REM = '<system-reminder>\nThe following deferred tools are now available via ToolSearch. Their schemas are NOT loaded — use ToolSearch:\nmcp__Canva__generate-design\n\n</system-reminder>';
  const SEARCH = { name: 'ToolSearch', description: 'Fetches deferred tools.', input_schema: { type: 'object', properties: { query: { type: 'string' }, max_results: { type: 'number' } }, required: ['query'] } };
  const CANVA = { name: 'mcp__Canva__generate-design', description: 'Crée un design Canva.', input_schema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } };
  const base = structuredClone(BASE.body.tools);
  const { fake, gw } = await setup(t, { turns: ['Voici ton affiche.'] });
  const ask = user('fais une affiche avec canva');
  const r1 = await call(gw, ccReq([ask, { role: 'system', content: REM }], { body: { tools: [...base, SEARCH] } }));
  assert.deepEqual(r1.sse.toolUses.map(u => [u.name, u.input.query]), [['ToolSearch', 'select:mcp__Canva__generate-design']]);
  assert.equal(fake.sent.length, 0, 'rien vers France Student avant le chargement');
  // l'app exécute ToolSearch : résultat « tool_reference » + « Tool loaded. », et les outils Canva sont désormais dans la requête
  const res = { role: 'user', content: [{ type: 'tool_result', tool_use_id: r1.sse.toolUses[0].id, content: [{ type: 'tool_reference', tool_name: CANVA.name }] }, { type: 'text', text: 'Tool loaded.' }] };
  const r2 = await call(gw, ccReq([ask, { role: 'system', content: REM }, asst(r1), res], { body: { tools: [...base, SEARCH, CANVA] } }));
  assert.equal(fake.sent.length, 1);
  assert.match(fake.sent[0].content, /fais une affiche avec canva/, 'la vraie demande, jamais « Tool loaded. »');
  assert.doesNotMatch(fake.sent[0].content, /Tool loaded|ToolSearch/);
  assert.match(fake.sent[0].content, /serveur MCP « Canva »/, 'outils Canva présentés au modèle');
  assert.equal(r2.sse.text, 'Voici ton affiche.');
});

test('(13/12, vu en vrai) « sleep 16; fs-mcp call Canva … » : pause faite par la passerelle puis vrai appel Canva (plus « command not found »)', async t => {
  const JOB = { name: 'mcp__Canva__get-create-design-async-job', description: 'Statut d\'un design.', input_schema: { type: 'object', properties: { job_id: { type: 'string' } }, required: ['job_id'] } };
  const { gw } = await setup(t, { turns: [{ text: 'J\'attends la fin du design. ', toolCalls: [{ callId: 'call_9', name: 'run_command', arguments: { command: "cd '/sessions/x/mnt/outputs' && sleep 2; fs-mcp call Canva get-create-design-async-job job_id=9d06" } }] }] });
  const t0 = Date.now();
  const r = await call(gw, ccReq([user('avec canva, fais une affiche')], { body: { tools: [...structuredClone(BASE.body.tools), JOB] } }));
  assert.deepEqual(r.sse.toolUses.map(u => [u.name, u.input]), [[JOB.name, { job_id: '9d06' }]], 'appel Canva, pas de Bash');
  assert.match(r.sse.thinking, /Pause de \d+ s demandée par le modèle/);
  assert.ok(Date.now() - t0 < 1500, 'pause plafonnée en test (timing.maxToolWait)');
});

test('(13/12, vu en vrai) nouvelle conversation France Student : titrée d\'après la demande (plus « Contexte :... » sur le site), une seule fois', async t => {
  const { fake, gw } = await setup(t, { turns: ['Voici ton affiche.', 'Fait.'] });
  const renamed = [];
  fake.deps.renameChat = async (id, title) => { renamed.push([id, title]); return true; };
  const ask = user('Avec Canva, fais une affiche simple');
  const r1 = await call(gw, ccReq([ask]));
  assert.match(fake.sent[0].content, /^[\s\S]*Contexte/, 'le 1er message commence bien par le préambule');
  await new Promise(r => setTimeout(r, 20));
  assert.equal(renamed.length, 1);
  assert.equal(renamed[0][1], 'Avec Canva, fais une affiche simple');
  await call(gw, ccReq([ask, asst(r1), user('merci')]));
  await new Promise(r => setTimeout(r, 20));
  assert.equal(renamed.length, 1, 'pas renommée à chaque message');
});

test('(13/12) dans l\'app : « ajoute le connecteur https://… » → ajouté par FS-CLI, réponse locale, rien vers France Student', async t => {
  const calls = [];
  const { fake, gw } = await setup(t, { turns: ['jamais'] });
  fake.deps.addConnector = async (name, url, { out }) => { calls.push([name, url]); out?.('Connecté.'); return { ok: true, tools: [{ name: 'ask_wiki_question' }, { name: 'read_wiki_structure' }, { name: 'read_wiki_contents' }], app: 'ajouté' }; };
  const r = await call(gw, ccReq([user('ajoute le connecteur https://mcp.deepwiki.com/mcp')]));
  assert.deepEqual(calls, [['deepwiki', 'https://mcp.deepwiki.com/mcp']]);
  assert.match(r.sse.text, /^Connecteur « deepwiki » ajouté : 3 outils \(ask_wiki_question, read_wiki_structure, read_wiki_contents\)/);
  assert.match(r.sse.text, /\*\*Plug-ins › Connecteurs\*\* après la relance de l'app \(Ctrl\+Alt\+R\)/);
  assert.match(r.sse.thinking, /test de connexion/);
  assert.equal(fake.sent.length, 0, 'aucune conversation France Student');
  const bad = await setup(t, { turns: ['jamais'] });
  bad.fake.deps.addConnector = async () => ({ ok: false, error: 'le service ne répond pas comme un serveur MCP : HTTP 404' });
  const r2 = await call(bad.gw, ccReq([user('ajoute le connecteur https://exemple.com/mcp')], { session: 'sess-x' }));
  assert.match(r2.sse.text, /^Connecteur « exemple » non ajouté : le service ne répond pas comme un serveur MCP : HTTP 404\./);
});

test('(13/12) fs-cli claude -p : la réponse du modèle est reprise dans le dernier message (Claude Code n’imprime que lui), sans la liste de tâches ; sinon jamais répétée', async t => {
  const turns = [
    { text: 'Plan :\n- [ ] Lire hello.txt\n- [ ] Résumer le contenu\n', toolCalls: [readCall('call_1')] },
    'C\'est lu.\n- [x] Lire hello.txt\n- [x] Résumer le contenu\n\nLe fichier contient « contenu de test ».',
  ];
  const run = async printMode => {
    const { gw } = await setup(t, { files: { [HELLO]: 'contenu de test\n' }, turns }, printMode ? { printMode: true } : {});
    const r1 = await call(gw, ccReq([FIRST]));
    const [todo1, read1] = r1.sse.toolUses;
    const r2 = await call(gw, ccReq([FIRST, asst(r1), results([todo1.id, 'ok'], [read1.id, '1\tcontenu de test\n2\t'])]));
    const r3 = await call(gw, ccReq([FIRST, asst(r1), results([todo1.id, 'ok'], [read1.id, '1\tcontenu de test\n2\t']), asst(r2), results([r2.sse.toolUses[0].id, 'ok'])]));
    return r3.sse.text;
  };
  assert.equal(await run(true), 'C\'est lu.\n\nLe fichier contient « contenu de test ».');
  assert.equal(await run(false), 'Tâches : 2/2 faites.', 'interactif / app : la réponse est déjà affichée, rien de répété');
});

test('(13/12) pont aussi avec un modèle Claude : connecteur appelé par France Student → vraie carte d’outil, résultat rendu, suite de la réponse', async t => {
  const MB = await import('../src/gateway/mcpbridge.js');
  MB.reset();
  t.after(() => MB.reset());
  const TOOL = { name: 'mcp__deepwiki__ask_wiki_question', description: 'Question sur un dépôt.', input_schema: { type: 'object', properties: { repoName: { type: 'string' }, question: { type: 'string' } } } };
  const tools = [...structuredClone(BASE.body.tools || []), TOOL];
  const { fake, gw } = await setup(t, { turns: ['jamais'] });
  let tunnelCall = null, posts = 0;
  fake.deps.stream = async opts => {
    posts++;
    opts.onAccepted?.(); opts.onChat?.('chat-pont-claude'); opts.onUserMessageId?.('u-1');
    opts.onEventId?.('1'); opts.onText?.('Je demande à DeepWiki. ');
    tunnelCall = MB.call('deepwiki', 'ask_wiki_question', { repoName: 'facebook/react', question: 'licence ?' });
    assert.ok(tunnelCall, 'réponse d’un modèle Claude lue : l’appel part aussi vers l’app');
    return new Promise((res, rej) => {
      const cut = () => rej(Object.assign(new Error('détaché'), { name: 'DetachError', detached: true, accepted: true }));
      if (opts.detach?.aborted) cut(); else opts.detach?.addEventListener('abort', cut, { once: true });
    });
  };
  fake.deps.resume = async (chatId, last, h) => { h.onEventId?.('9'); h.onText?.('Licence MIT.'); return { text: 'Licence MIT.', toolCalls: [], usage: null, documents: [] }; };
  const ask = user('quelle licence a react ?');
  const r1 = await call(gw, ccReq([ask], { body: { tools } }));
  assert.deepEqual(r1.sse.toolUses.map(u => u.name), [TOOL.name], 'vraie carte d’outil');
  const res = { role: 'user', content: [{ type: 'tool_result', tool_use_id: r1.sse.toolUses[0].id, content: 'MIT' }] };
  const r2 = await call(gw, ccReq([ask, asst(r1), res], { body: { tools } }));
  assert.deepEqual(await tunnelCall, { content: [{ type: 'text', text: 'MIT' }], isError: false });
  assert.equal(r2.sse.text, 'Licence MIT.');
  assert.equal(posts, 1, 'aucun nouvel envoi (I2)');
});
