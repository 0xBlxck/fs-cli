// Gardien de la passerelle seule (fs-cli gateway) : un petit processus qui lance la passerelle et la relance quand elle
// s'arrête sans qu'on le lui ait demandé (plantage, processus tué, port qui ne répond plus). Chaque arrêt est noté dans
// ~/.fs-cli/gateway/garde.log avec son code et les dernières lignes d'erreur : on sait pourquoi elle s'est arrêtée.
//  - arrêt demandé (Ctrl+C, SIGTERM, code 0) : le gardien s'arrête aussi ;
//  - échec dès le premier démarrage (mauvaise option, port déjà pris) : le gardien rend ce code, il n'insiste pas ;
//  - ensuite, tout arrêt anormal : relance après 1 s, puis de moins en moins vite si elle retombe aussitôt (60 s au plus).
// macOS (launchd) et Linux (systemd) relancent déjà leur service : pas de gardien en double sous eux.
import { spawn } from 'node:child_process';
import http from 'node:http';

export const KEEP_FLAG = '--fs-garde';
export const NO_KEEP_FLAG = '--fs-sans-garde';
export const CHILD_ENV = 'FS_CLI_GARDE';                          // posée sur la passerelle lancée par le gardien
export const AGENT_LABEL = 'org.fs-cli.gateway';                  // service launchd de l'app (src/appinstall-posix.js)
export const DELAYS = [1000, 3000, 10_000, 30_000, 60_000];       // attente avant relance, selon les chutes rapprochées
export const STABLE_MS = 60_000;                                  // au-delà, la passerelle est considérée repartie pour de bon

/**
 * Faut-il un gardien pour cette commande « fs-cli gateway … » ? → { keep, argv } (argv sans les options du gardien).
 * Oui par défaut ; non pour la passerelle lancée par un gardien, sous launchd ou systemd (ils la relancent eux-mêmes),
 * pour une demande d'aide, ou avec --fs-sans-garde.
 */
export function keeperChoice(argv = [], { env = process.env } = {}) {
  const rest = argv.filter(a => a !== KEEP_FLAG && a !== NO_KEEP_FLAG);
  if (env[CHILD_ENV] === '1' || argv.includes(NO_KEEP_FLAG)) return { keep: false, argv: rest };
  if (argv.includes(KEEP_FLAG)) return { keep: true, argv: rest };
  if (rest.some(a => a === '--help' || a === '-h' || a === '--fs-aide')) return { keep: false, argv: rest };
  const managed = !!env.INVOCATION_ID || env.XPC_SERVICE_NAME === AGENT_LABEL;       // systemd, launchd
  return { keep: !managed, argv: rest };
}

/** attente avant la relance n° `quick` d'une série de chutes rapprochées (0 = première chute après une marche normale) */
export const delayFor = (quick, delays = DELAYS) => delays[Math.min(Math.max(0, quick), delays.length - 1)];

/**
 * Gardien (logique seule, tout est injecté). deps :
 *   spawnChild() → enfant { on('exit'|'error'|'message', fn), kill(sig), stderrTail?(), clearStderrTail?() } ; log(obj) ; exit(code) ; now() ;
 *   setTimer(fn, ms) / clearTimer(id) ; probe?(port) → Promise<bool> avec every(fn, ms) / clearEvery(id) ;
 *   delays, stableMs, probeEveryMs, probeFails, graceMs, forwardSignals (POSIX : le signal est transmis à la passerelle).
 * → { start(), stop(signal), state }
 */
export function createKeeper(d) {
  const delays = d.delays || DELAYS;
  const stableMs = d.stableMs ?? STABLE_MS;
  const st = { child: null, starts: 0, restarts: 0, quick: 0, everReady: false, ready: false, port: null, stopping: false, startedAt: 0, timer: null, probeId: null, misses: 0, probing: false, done: false };
  const log = o => { try { d.log?.({ event: 'garde', ...o }); } catch {} };

  const finish = code => {
    if (st.done) return;
    st.done = true;
    if (st.timer) { d.clearTimer(st.timer); st.timer = null; }
    if (st.probeId != null) { try { d.clearEvery?.(st.probeId); } catch {} st.probeId = null; }
    d.exit(code);
  };

  function onExit(child, code, signal, error) {
    if (st.child !== child) return;                                    // 'error' puis 'exit' du même enfant : compté une fois
    st.child = null;
    st.ready = false;
    const lived = d.now() - st.startedAt;
    const tail = String((error ? `${error.message || error}\n` : '') + (child.stderrTail?.() || '')).trim();
    if (st.stopping || code === 0) { log({ arrêt: 'demandé', vie_s: Math.round(lived / 1000) }); return finish(0); }
    if (!st.everReady) {                                               // jamais démarrée : option fausse, port pris… on n'insiste pas
      log({ arrêt: 'échec au démarrage', code, signal: signal || undefined, erreur: tail.slice(-800) || undefined });
      return finish(typeof code === 'number' && code > 0 && code < 256 ? code : 1);
    }
    if (lived >= stableMs) st.quick = 0;
    const wait = delayFor(st.quick, delays);
    st.quick++;
    st.restarts++;
    const shown = typeof code === 'number' && code > 0x7fffffff ? code - 0x100000000 : code;   // Windows : 4294967295 = -1 (processus tué)
    log({ arrêt: signal ? `signal ${signal}` : `code ${shown}`, vie_s: Math.round(lived / 1000), relance: st.restarts, dans_s: wait / 1000, erreur: tail.slice(-1500) || undefined });
    st.timer = d.setTimer(() => { st.timer = null; if (!st.stopping) launch(); }, wait);
  }

  function launch() {
    st.starts++;
    st.ready = false;
    st.misses = 0;
    st.startedAt = d.now();
    let child;
    try { child = d.spawnChild(); }
    catch (e) { log({ arrêt: 'lancement impossible', erreur: String(e?.message || e).slice(0, 400) }); return finish(1); }
    st.child = child;
    child.on('message', m => {
      if (!m || m.event !== 'prête' || st.child !== child) return;
      st.ready = true;
      st.port = m.port ?? st.port;
      // avertissements du démarrage : pas la cause d'un arrêt futur (oubliés un peu après : ils arrivent par un autre canal)
      d.setTimer(() => { if (st.child === child) { try { child.clearStderrTail?.(); } catch {} } }, d.settleMs ?? 1500);
      if (st.everReady) log({ repartie: true, port: st.port, relance: st.restarts });
      st.everReady = true;
    });
    child.on('error', e => onExit(child, null, null, e));
    child.on('exit', (code, signal) => onExit(child, code, signal, null));
  }

  async function probeTick() {
    const child = st.child;
    if (!child || !st.ready || st.stopping || st.probing || st.port == null) return;
    st.probing = true;
    let ok = false;
    try { ok = !!(await d.probe(st.port)); } catch {}
    st.probing = false;
    if (st.child !== child || st.stopping) return;
    if (ok) { st.misses = 0; return; }
    if (++st.misses < (d.probeFails ?? 4)) return;
    st.misses = 0;
    log({ arrêt: 'ne répond plus', port: st.port });                  // vivante mais muette : arrêtée, donc relancée par onExit
    try { child.kill(); } catch {}
  }

  return {
    state: st,
    start() {
      launch();
      if (!st.done && d.probe && d.probeEveryMs && d.every) st.probeId = d.every(() => { probeTick(); }, d.probeEveryMs);
    },
    /** arrêt demandé : la passerelle se ferme elle-même (Ctrl+C reçu aussi), sinon elle est arrêtée après le délai de grâce */
    stop(signal = 'SIGTERM') {
      if (st.stopping) return;
      st.stopping = true;
      if (st.timer) { d.clearTimer(st.timer); st.timer = null; }
      const child = st.child;
      if (!child) return finish(0);
      if (d.forwardSignals) { try { child.kill(signal); } catch {} }
      d.setTimer(() => { if (st.child === child) { try { child.kill(); } catch {} } }, d.graceMs ?? 5000);
    },
    probeTick,
  };
}

/** la passerelle répond-elle sur son port ? (HEAD / : 200 sans jeton) */
export function probePort(port, { timeoutMs = 8000, host = '127.0.0.1' } = {}) {
  return new Promise(resolve => {
    let done = false;
    const end = v => { if (!done) { done = true; resolve(v); } };
    const req = http.request({ host, port, method: 'HEAD', path: '/', timeout: timeoutMs }, res => { res.resume(); end(res.statusCode === 200); });
    req.on('timeout', () => { req.destroy(); end(false); });
    req.on('error', () => end(false));
    req.end();
  });
}

/**
 * Lance le gardien pour « fs-cli gateway <argv> » et attend sa fin → code de sortie.
 * La passerelle hérite de l'écran ; ses erreurs passent par le gardien (affichées, et gardées pour le journal).
 */
export function runKeeper(argv, { node = process.execPath, cliJs, env = process.env, log = () => {}, platform = process.platform } = {}) {
  return new Promise(resolve => {
    const keeper = createKeeper({
      spawnChild() {
        const c = spawn(node, [cliJs, 'gateway', ...argv], { stdio: ['inherit', 'inherit', 'pipe', 'ipc'], env: { ...env, [CHILD_ENV]: '1' }, windowsHide: true });
        let tail = '';
        c.stderr?.on('data', b => { tail = (tail + b.toString('utf8')).slice(-4000); try { process.stderr.write(b); } catch {} });
        c.stderr?.on('error', () => {});
        c.stderrTail = () => tail;
        c.clearStderrTail = () => { tail = ''; };
        return c;
      },
      log, exit: resolve, now: () => Date.now(),
      setTimer: (fn, ms) => setTimeout(fn, ms), clearTimer: id => clearTimeout(id),
      every: (fn, ms) => { const id = setInterval(fn, ms); id.unref?.(); return id; }, clearEvery: id => clearInterval(id),
      probe: port => probePort(port), probeEveryMs: 30_000, probeFails: 4,
      forwardSignals: platform !== 'win32',
    });
    for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) { try { process.on(sig, () => keeper.stop(sig)); } catch {} }
    for (const s of [process.stdout, process.stderr]) { try { s.on('error', () => {}); } catch {} }
    keeper.start();
  });
}
