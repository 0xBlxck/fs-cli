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
    hostAlive: st => { try { return !!st.pid && st.pid !== process.pid && Date.now() - (st.beat || 0) < 45000 && process.kill(st.pid, 0); } catch { return false; } },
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

test('terminal : le branchement pour GPT a lieu même quand la demande part seule (première demande d’une conversation neuve)', async () => {
  // vu en vrai le 13/12 (3.64.8) : « avec deepwiki… » à GPT dans une conversation neuve → aucun branchement, réponse de mémoire,
  // parce que l'appel était dans le bloc sauté quand S.bareChat est vrai
  const fs = await import('node:fs');
  const src = fs.readFileSync(new URL('../main.js', import.meta.url), 'utf8');
  const call = src.indexOf('G.enableFor(named');
  const bare = src.indexOf("if (cfg.engine === 'native' && !S.bareChat) {");
  assert.ok(call > 0 && bare > 0, 'repères introuvables dans main.js');
  assert.ok(call < bare, 'le branchement GPT doit précéder le bloc réservé aux conversations qui ne partent pas seules');
  const guard = /const gptConnect = ([^;]+);/.exec(src)?.[1] || '';
  assert.match(guard, /isOpenAiModel\(S\)/);
  assert.doesNotMatch(guard, /bareChat/);
});

test('enableFor : l’attente du branchement garde Node en vie (fs-cli -p, rien d’autre ne tient la boucle)', async () => {
  // vu le 13/12 : sleep() en unref → le terminal sortait en plein branchement (code 13 « unsettled top-level await »)
  const { spawnSync } = await import('node:child_process');
  const mod = new URL('../src/gptconnect.js', import.meta.url).href;
  const script = `
    const G = await import(${JSON.stringify(mod)});
    let state = { enabled: true, ids: {}, only: ['blender'], failed: [], pid: process.ppid, beat: Date.now(), userOff: false }, reads = 0;
    const RM = {
      readState: () => { if (++reads > 4) state.ids = { ...state.ids, deepwiki: 'srv_1' }; return structuredClone(state); },
      writeState: (_h, s) => { state = structuredClone(s); },
      exposableServers: () => ['blender', 'deepwiki'],
      hostAlive: st => { try { return !!st.pid && st.pid !== process.pid && Date.now() - (st.beat || 0) < 45000 && process.kill(st.pid, 0); } catch { return false; } },
    };
    const r = await G.enableFor(['deepwiki'], { home: '.', request: async () => ({}), pollMs: 30, timeoutMs: 5000, deps: { RM } });
    console.log(JSON.stringify(r));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', timeout: 20000 });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout.trim()), { ok: true, servers: ['deepwiki'] });
});

test('(14/12, vu chez un membre) état laissé avec le numéro d\'un programme sans rapport : le tunnel est ouvert ici, plus de « pas encore joignable » sans fin', async () => {
  await G.stopHost();
  const f = fakeRM();
  f.set({ enabled: true, ids: { blender: 'srv_blender' }, only: ['blender'], pid: process.ppid, beat: 0 });   // vivant, mais aucun signe de vie
  const steps = [];
  const r = await G.enableFor(['Roblox_Studio'], opts(f, { step: t => steps.push(t) }));
  assert.equal(r.ok, true);
  assert.equal(f.calls.runs, 1, 'hébergé par ce processus');
  assert.doesNotMatch(steps.join(''), /déjà en marche/);
  await G.stopHost();
});
