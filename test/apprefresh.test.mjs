// Rafraîchissement discret de l'app Claude (src/apprefresh.js) : seulement cachée et au repos, jamais fenêtre affichée.
import test from 'node:test';
import assert from 'node:assert/strict';

const R = await import('../src/apprefresh.js');

function fake(state, { busy = false } = {}) {
  const calls = { state: 0, restart: 0 }, logs = [];
  const r = R.createRefresher({
    state: async () => { calls.state++; return typeof state === 'function' ? state() : state; },
    restart: async () => { calls.restart++; return { restarted: true }; },
    busy: () => (typeof busy === 'function' ? busy() : busy),
    log: o => logs.push(o),
  });
  return { r, calls, logs };
}

test('rien de nouveau : l\'état de l\'app n\'est même pas lu', async () => {
  const { r, calls } = fake({ running: true, visible: false });
  assert.equal(await r.tick(), 'rien');
  assert.equal(calls.state, 0);
});

test('fenêtre affichée : jamais de redémarrage ; cachée et au repos : redémarrée cachée, une seule fois', async () => {
  let st = { running: true, visible: true, minimized: false };
  const { r, calls, logs } = fake(() => st);
  r.markDirty();
  assert.equal(await r.tick(), 'fenêtre affichée');
  assert.equal(calls.restart, 0);
  st = { running: true, visible: false, minimized: false };
  assert.equal(await r.tick(), 'redémarrée');
  assert.equal(calls.restart, 1);
  assert.deepEqual(logs, [{ event: 'app-refresh', ok: true, avant: 'cachée' }]);
  assert.equal(await r.tick(), 'rien', 'plus rien à afficher');
  assert.equal(calls.restart, 1);
});

test('app au travail (requête en cours ou récente) : on attend ; app fermée : rien à faire, elle lira tout au démarrage', async () => {
  let busy = true;
  const a = fake({ running: true, visible: false, minimized: true }, { busy: () => busy });
  a.r.markDirty();
  assert.equal(await a.r.tick(), 'app au travail');
  busy = false;
  assert.equal(await a.r.tick(), 'redémarrée');
  assert.equal(a.logs[0].avant, 'réduite');
  const b = fake({ running: false });
  b.r.markDirty();
  assert.equal(await b.r.tick(), 'app fermée');
  assert.equal(b.calls.restart, 0);
  assert.equal(b.r.dirty, false);
});

test('activité de la passerelle : en cours ou récente = occupée', () => {
  const t = R.activityTracker();
  assert.equal(t.busy(60_000, Date.now() + 10 * 60_000), false, 'jamais rien eu');
  t.start();
  assert.equal(t.busy(60_000, Date.now() + 10 * 60_000), true, 'requête en cours, même longue');
  t.end();
  assert.equal(t.busy(60_000), true, 'vient de finir');
  assert.equal(t.busy(60_000, Date.now() + 61_000), false);
});

test('script PowerShell : relance par l\'identifiant de l\'app avec « --startup » (démarrage caché officiel), chemins échappés', () => {
  const s = R.refreshScript('restart', { appId: 'Claude_pzs8sxrjxfjjc!Claude', lockfile: "C:\\Users\\o'brien\\lockfile" });   // scan-ignore
  assert.match(s, /\[FsCliLaunch\]::Activate\('Claude_pzs8sxrjxfjjc!Claude', '--startup'\)/);
  assert.match(s, /\$lock = 'C:\\Users\\o''brien\\lockfile'/);   // scan-ignore
  assert.match(s, /^"@$/m, 'fin du texte C# en début de ligne (sinon PowerShell refuse)');
  assert.match(R.refreshScript('state'), /if \('state' -eq 'state'\)/);
});

test('(vu le 02/12) conversation écrite sur le site chaque minute : au plus un redémarrage caché toutes les 10 min, le reste attend', async () => {
  let t = 0, restarts = 0;
  const r = R.createRefresher({
    state: async () => ({ running: true, visible: false, minimized: false }),
    restart: async () => { restarts++; return { restarted: true }; },
    busy: () => false, log: () => {}, now: () => t,
  });
  r.markDirty();
  assert.equal(await r.tick(), 'redémarrée');
  for (let m = 1; m <= 9; m++) { t = m * 60_000; r.markDirty(); assert.equal(await r.tick(), 'trop tôt'); }
  assert.equal(restarts, 1, 'pas un redémarrage par minute');
  assert.equal(r.dirty, true, 'la mise à jour n\'est pas perdue');
  t = 10 * 60_000;
  assert.equal(await r.tick(), 'redémarrée');
  assert.equal(restarts, 2);
});

test('app qui ne se ferme pas : échec dit, la mise à jour reste à faire, nouvel essai après le délai', async () => {
  let t = 0, restarts = 0;
  const logs = [];
  const r = R.createRefresher({
    state: async () => ({ running: true, visible: false, minimized: true }),
    restart: async () => { restarts++; return { restarted: false, stopped: false }; },
    busy: () => false, log: o => logs.push(o), now: () => t,
  });
  r.markDirty();
  assert.equal(await r.tick(), 'échec');
  assert.equal(r.dirty, true, 'la mise à jour n\'est pas perdue');
  assert.equal(logs[0].ok, false);
  assert.equal(logs[0].erreur, 'app non fermée');
  assert.equal(await r.tick(), 'trop tôt');
  t = R.MIN_GAP_MS;
  assert.equal(await r.tick(), 'échec');
  assert.equal(restarts, 2);
});
