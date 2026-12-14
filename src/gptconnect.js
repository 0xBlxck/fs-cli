// Connecteurs du PC (Blender, Roblox Studio…) pour les modèles GPT, branchés tout seuls à la première demande : plus besoin
// de taper « fs-cli connecteurs-gpt on ». Avec GPT, ce sont les serveurs d'OpenAI (par France Student) qui appellent le
// connecteur : il doit être joignable depuis Internet. D'où le tunnel cloudflared (version officielle, empreinte et signature
// vérifiées), protégé par un jeton secret neuf à chaque démarrage, l'inscription officielle sur France Student (Lab MCP, ouvert
// à tous les comptes) et une confirmation sur le PC avant toute action qui exécute ou modifie quelque chose (remotemcp.js).
// Seuls les connecteurs demandés sont branchés. « fs-cli connecteurs-gpt off » coupe tout et reste respecté (userOff).
import os from 'node:os';

let host = null;            // tunnel + serveur hébergés par CE processus (passerelle de l'app, de fs-cli claude…)
let starting = null;

const sleep = ms => new Promise(r => { const t = setTimeout(r, ms); t.unref?.(); });
// attente qui garde Node en vie : dans `fs-cli -p`, rien d'autre ne tient la boucle pendant que la passerelle inscrit le connecteur,
// et une attente unref() faisait sortir le terminal en plein branchement (code 13 « unsettled top-level await », vu le 13/12)
const wait = ms => new Promise(r => setTimeout(r, ms));

/**
 * Hébergement dans ce processus (au démarrage de la passerelle si activé, ou à la première demande) → poignée de
 * runConnecteursGpt ({ url, refresh(), stop(), stopped }). Un seul à la fois, même si deux demandes arrivent ensemble.
 * deps (tests) : { RM (remotemcp), manager(), run (options de runConnecteursGpt) }
 */
export async function startHost({ home, request, log = () => {}, cwd = os.homedir(), deps = {} }) {
  if (host && !host.stopped) return host;
  if (starting) return starting;
  starting = (async () => {
    const RM = deps.RM || await import('./remotemcp.js');
    let mgr = null;
    const manager = deps.manager || (() => mgr);
    if (!deps.manager) { const { McpManager } = await import('./mcp.js'); mgr = new McpManager({ cwd }); }
    // appels relayés dans l'app quand une réponse de GPT y est lue (carte, autorisation et exécution par l'app)
    const MB = await import('./gateway/mcpbridge.js');
    try {
      const dir = (await import('node:path')).join(home, 'gateway', 'ponts');          // annuaire des passerelles (mcpbridge.js)
      const r = await RM.runConnecteursGpt({ home, cwd, request, manager, log, bridge: (s, t, a) => MB.relay(s, t, a, { dir, log }), ...(deps.run || {}) });
      RM.writeState(home, { ...RM.readState(home), pid: process.pid, beat: Date.now() });
      host = {
        get url() { return r.url; }, get stopped() { return r.stopped; }, refresh: () => r.refresh(),
        stop: async () => { await r.stop().catch(() => {}); await mgr?.closeAll?.().catch(() => {}); if (host?.inner === r) host = null; },
        inner: r,
      };
      return host;
    } catch (e) { mgr?.closeAll?.().catch(() => {}); throw e; } finally { starting = null; }
  })();
  return starting;
}

/** arrêt de l'hébergement de ce processus (fin de la passerelle, sortie du terminal) */
export async function stopHost() { const h = host; host = null; if (h) await h.stop(); }

/** ce processus héberge-t-il le tunnel ? */
export const hosting = () => !!host && !host.stopped;

/** fin du processus (passerelle, terminal) : tunnel fermé (cloudflared ne lui survit pas) et place d'hôte libérée → true si fermé */
export async function release(home, { timeoutMs = 2000 } = {}) {
  if (!hosting()) return false;
  await Promise.race([stopHost(), sleep(timeoutMs)]).catch(() => {});
  try { const RM = await import('./remotemcp.js'); const s = RM.readState(home); if (s.pid === process.pid) RM.writeState(home, { ...s, pid: null }); } catch {}
  return true;
}

/**
 * Connecteurs nommés pour un modèle GPT → branchés s'il le faut.
 * → { ok, servers:[noms], reason?: 'off' | 'absent' | 'compte' | 'attente' | 'erreur', error? }
 *   off : coupés par l'utilisateur ; absent : pas un connecteur du PC que FS-CLI sait lancer (connecteur de l'app, en ligne) ;
 *   compte : serveurs MCP fermés sur le compte ; attente : pas encore inscrit au bout du délai.
 * step(texte) : où on en est (réflexion de l'app). deps (tests) : { RM, exposable(cwd), manager(), run }
 */
export async function enableFor(names, { home, request, log = () => {}, cwd = os.homedir(), step = () => {}, who = 'GPT', timeoutMs = 90_000, pollMs = 1000, deps = {} }) {
  const RM = deps.RM || await import('./remotemcp.js');
  const st = RM.readState(home);
  const want0 = [...new Set((names || []).map(String))];
  if (st.userOff) return { ok: false, reason: 'off', servers: want0 };
  const exposable = (deps.exposable || RM.exposableServers)(cwd);
  const want = [...new Set(want0.map(n => exposable.find(e => e.toLowerCase() === n.toLowerCase())).filter(Boolean))];
  if (!want.length) return { ok: false, reason: 'absent', servers: want0 };
  const ready = () => { const s = RM.readState(home); return s.enabled && want.every(n => s.ids?.[n] && !(s.failed || []).includes(n)); };
  const other = () => RM.hostAlive(RM.readState(home));
  if (ready() && ((host && !host.stopped) || other())) return { ok: true, servers: want };
  // ces connecteurs-là s'ajoutent à ceux déjà choisis (« tous » reste « tous »)
  const only = st.enabled && !st.only?.length ? null : [...new Set([...(st.only || []), ...want])];
  RM.writeState(home, { ...st, enabled: true, only });
  try {
    if (host && !host.stopped) { step(`Connecteur ${want.join(', ')} : branchement pour ${who}…\n`); await host.refresh(); }
    else if (other()) step(`Connecteur ${want.join(', ')} : branchement pour ${who} par FS-CLI déjà en marche…\n`);   // il l'inscrit dans la minute
    else {
      step(`Connecteur ${want.join(', ')} : je le rends joignable par ${who} (tunnel sécurisé, la première fois peut prendre une minute)…\n`);
      await startHost({ home, request, log, cwd, deps });
    }
  } catch (e) {
    RM.writeState(home, { ...RM.readState(home), enabled: st.enabled, only: st.only, pid: st.enabled ? RM.readState(home).pid : null });   // rien ne tourne : état d'avant
    return { ok: false, reason: e.code === 'NO_MCP_FLAG' ? 'compte' : 'erreur', error: e.message, servers: want };
  }
  const t0 = Date.now();
  while (!ready() && Date.now() - t0 < timeoutMs) await wait(pollMs);
  if (!ready()) {
    // pourquoi (refus de France Student au dernier essai), pour que le message le dise au lieu d'un simple « réessaie »
    const why = (RM.readState(home).why || []).filter(w => want.includes(w.name)).map(w => `${w.status || 'réseau'}${w.message ? ' ' + w.message : ''}`)[0];
    return { ok: false, reason: 'attente', servers: want, ...(why ? { error: why } : {}) };
  }
  log({ event: 'connecteurs-gpt', branchés_pour_gpt: want });
  return { ok: true, servers: want };
}
