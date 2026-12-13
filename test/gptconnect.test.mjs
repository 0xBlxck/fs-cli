// Connecteurs du PC branchés tout seuls pour GPT (src/gptconnect.js) : faux tunnel et faux état, rien sur le réseau.
import test from 'node:test';
import assert from 'node:assert/strict';

const G = await import('../src/gptconnect.js');

/** faux remotemcp : état en mémoire, connecteurs exposables, tunnel qui inscrit ce qu'on lui demande */
function fakeRM({ exposable = ['blender', 'Roblox_Studio'], flag = true } = {}) {
  let state = { enabled: false, ids: {}, only: null, failed: [], pid: null, userOff: false };
  const calls = { runs: 0, refresh: 0 };
  const RM = {
    readState: () => structuredClone(state),
    writeState: (_h, s) => { state = structuredClone(s); },
    exposableServers: () => exposable,
    async runConnecteursGpt() {
      if (!flag) throw Object.assign(new Error('les serveurs MCP ne sont pas activés'), { code: 'NO_MCP_FLAG' });
      calls.runs++;
      let stopped = false;
      const sync = () => { const only = state.only; for (const n of exposable.filter(n => !only?.length || only.includes(n))) state.ids[n] = `srv_${n}`; state.enabled = true; };
      sync();
      return { url: 'https://x.trycloudflare.com', refresh: async () => { calls.refresh++; sync(); }, stop: async () => { stopped = true; }, get stopped() { return stopped; } };
    },
  };
  return { RM, calls, get state() { return state; }, set: s => { state = { ...state, ...s }; } };
}
const opts = (f, extra = {}) => ({ home: '/h', request: async () => ({ status: 200 }), pollMs: 1, timeoutMs: 200, deps: { RM: f.RM, manager: () => null }, ...extra });

test('enableFor : « off » de l\'utilisateur respecté ; connecteur hors PC → absent ; rien de lancé', async () => {
  await G.stopHost();
  const f = fakeRM();
  f.set({ userOff: true });
  assert.deepEqual(await G.enableFor(['blender'], opts(f)), { ok: false, reason: 'off', servers: ['blender'] });
  f.set({ userOff: false });
  assert.equal((await G.enableFor(['Canva'], opts(f))).reason, 'absent');
  assert.equal(f.calls.runs, 0);
});

test('enableFor : 1re demande → tunnel ouvert ici, SEUL le connecteur demandé branché ; 2e demande → rien de relancé ; nouveau connecteur → ajouté au tunnel en marche', async () => {
  await G.stopHost();
  const f = fakeRM();
  const steps = [];
  const r = await G.enableFor(['BLENDER'], opts(f, { step: t => steps.push(t) }));
  assert.deepEqual(r, { ok: true, servers: ['blender'] }, 'nom retrouvé sans tenir compte de la casse');
  assert.deepEqual(f.state.only, ['blender']);
  assert.deepEqual(Object.keys(f.state.ids), ['blender'], 'Roblox Studio pas exposé sans demande');
  assert.match(steps.join(''), /je le rends joignable par GPT/);
  assert.equal(f.state.pid, process.pid);
  assert.deepEqual(await G.enableFor(['blender'], opts(f)), { ok: true, servers: ['blender'] });
  assert.equal(f.calls.runs, 1, 'déjà prêt : aucun nouveau tunnel');
  const r2 = await G.enableFor(['roblox_studio'], opts(f));
  assert.equal(r2.ok, true);
  assert.equal(f.calls.runs, 1);
  assert.equal(f.calls.refresh, 1, 'tunnel en marche : liste relue tout de suite');
  assert.deepEqual(f.state.only.sort(), ['Roblox_Studio', 'blender']);
  await G.stopHost();
});

test('enableFor : serveurs MCP fermés sur le compte → « compte », et l\'état d\'avant est remis (rien d\'activé)', async () => {
  await G.stopHost();
  const f = fakeRM({ flag: false });
  const r = await G.enableFor(['blender'], opts(f));
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'compte');
  assert.equal(f.state.enabled, false);
  assert.equal(f.state.only, null);
});
