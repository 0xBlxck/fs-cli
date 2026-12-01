// Garde-fou de la passerelle seule : une erreur que rien ne rattrape ne l'arrête plus en silence.
//  - promesse rejetée sans suite (tâche de fond : synchro, ligne d'état…) : notée dans le journal, la passerelle continue ;
//  - exception non rattrapée : notée (message + pile) dans le journal ET sur la sortie d'erreur, puis arrêt avec le code 1 :
//    le gardien (src/gateway/keeper.js), launchd ou systemd la relance, et l'app réessaie sa requête toute seule.
// Avant : rien n'était noté, et la sortie d'erreur d'une passerelle sans fenêtre n'allait nulle part.

const text = e => String(e?.message ?? e ?? '').slice(0, 2000);
const stackOf = e => (e && typeof e === 'object' && typeof e.stack === 'string' ? e.stack.split('\n').slice(0, 14).join('\n').slice(0, 4000) : undefined);

/** logique seule : log(obj), exit(code), err(texte) injectés → { rejection(raison), exception(erreur), count } */
export function createCrashGuard({ log, exit, err = () => {} }) {
  const g = {
    count: 0,
    record(type, e) {
      g.count++;
      try { log({ event: 'plantage', type, message: text(e), pile: stackOf(e) }); } catch {}
      try { err(`[passerelle FS-CLI] ${type} non rattrapée : ${stackOf(e) || text(e)}\n`); } catch {}
    },
    rejection(reason) { g.record('promesse', reason); },
    exception(e) { g.record('exception', e); exit(1); },
  };
  return g;
}

/** branche le garde-fou sur ce processus (vraie passerelle seulement, jamais dans les tests) */
export function installCrashGuard({ log }) {
  const g = createCrashGuard({ log, exit: code => process.exit(code), err: t => { try { process.stderr.write(t); } catch {} } });
  process.on('unhandledRejection', g.rejection);
  process.on('uncaughtException', g.exception);
  // sortie coupée (gardien arrêté, terminal fermé) : écrire dedans ne doit jamais faire tomber la passerelle
  for (const s of [process.stdout, process.stderr]) { try { s.on('error', () => {}); } catch {} }
  return g;
}
