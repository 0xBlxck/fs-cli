// Pont des connecteurs de GPT entre passerelles (gateway/mcpbridge.js) : annuaire local, transmission par HTTP, route protégée.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

const MB = await import('../src/gateway/mcpbridge.js');
const S = await import('../src/gateway/server.js');

/** fausse passerelle : répond à POST /fs-cli/pont avec `answer` (null → 404), exige le jeton */
async function fakeGateway(token, answer) {
  const seen = [];
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', d => { b += d; }); req.on('end', () => {
      if (req.headers.authorization !== `Bearer ${token}`) { res.writeHead(401); return res.end(); }
      seen.push(JSON.parse(b));
      if (!answer) { res.writeHead(404, { 'content-type': 'application/json' }); return res.end('{"relayé":false}'); }
      res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(answer));
    });
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  return { port: srv.address().port, seen, close: () => new Promise(r => srv.close(r)) };
}

test('relay : aucune réponse de GPT lue ici → transmis à la passerelle de l\'annuaire qui la lit (fs-cli claude) ; refus (404), jeton faux ou processus mort → repli (null)', async () => {
  MB.reset();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fscli-ponts-'));
  const ok = await fakeGateway('jeton-a', { content: [{ type: 'text', text: 'Cube rouge créé.' }], isError: false });
  const no = await fakeGateway('jeton-b', null);
  try {
    // la passerelle qui ne lit rien est la plus récente : essayée d'abord, puis la bonne
    fs.writeFileSync(path.join(dir, '1.json'), JSON.stringify({ pid: process.ppid, port: ok.port, token: 'jeton-a', at: 1 }));
    fs.writeFileSync(path.join(dir, '2.json'), JSON.stringify({ pid: process.ppid, port: no.port, token: 'jeton-b', at: 2 }));
    fs.writeFileSync(path.join(dir, '3.json'), JSON.stringify({ pid: 99999999, port: ok.port, token: 'jeton-a', at: 3 }));   // processus disparu : ignoré
    const r = await MB.relay('blender', 'execute_blender_code', { code: 'x' }, { dir });
    assert.deepEqual(r, { content: [{ type: 'text', text: 'Cube rouge créé.' }], isError: false });
    assert.deepEqual(no.seen, [{ server: 'blender', tool: 'execute_blender_code', args: { code: 'x' } }]);
    assert.equal(ok.seen.length, 1, 'une seule passerelle a exécuté');
    fs.rmSync(path.join(dir, '1.json'));
    assert.equal(await MB.relay('blender', 'execute_blender_code', {}, { dir }), null, 'personne ne lit de réponse de GPT : repli');
    fs.writeFileSync(path.join(dir, '4.json'), JSON.stringify({ pid: process.ppid, port: ok.port, token: 'mauvais', at: 4 }));
    fs.rmSync(path.join(dir, '2.json'));
    assert.equal(await MB.relay('blender', 'execute_blender_code', {}, { dir }), null, 'jeton faux : refusé');
  } finally { await ok.close(); await no.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('annuaire : la passerelle s\'inscrit (fichier 0600, port et jeton) seulement pendant qu\'elle lit une réponse de GPT', () => {
  MB.reset();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fscli-ponts-'));
  const f = path.join(dir, `${process.pid}.json`);
  MB.setSelf({ dir, port: 4242, token: 't' });
  assert.equal(fs.existsSync(f), false, 'rien tant qu\'aucune réponse n\'est lue');
  const close = MB.open({ onCall: () => null });
  const e = JSON.parse(fs.readFileSync(f, 'utf8'));
  assert.deepEqual([e.pid, e.port, e.token], [process.pid, 4242, 't']);
  if (process.platform !== 'win32') assert.equal(fs.statSync(f).mode & 0o777, 0o600);
  close();
  assert.equal(fs.existsSync(f), false, 'retiré à la fin de la réponse');
  MB.reset();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('route /fs-cli/pont : reconnue, protégée par le jeton de la passerelle comme les autres', () => {
  assert.equal(S.route({ url: '/fs-cli/pont', method: 'POST' }), 'pont');
  assert.equal(S.route({ url: '/fs-cli/pont', method: 'GET' }), 'notfound');
  const req = tok => ({ url: '/fs-cli/pont', method: 'POST', headers: { host: '127.0.0.1:9', ...(tok ? { authorization: `Bearer ${tok}` } : {}) } });
  assert.equal(S.checkAuth(req(null), { token: 'secret', port: 9 })?.status, 401);
  assert.equal(S.checkAuth(req('secret'), { token: 'secret', port: 9 }), null);
});
