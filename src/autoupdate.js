// Mise à jour automatique de FS-CLI, lancée par la passerelle de l'app Claude : personne n'a de commande à taper.
// Toutes les 3 h (première vérification 10 min après le démarrage) : nouvelle version sur GitHub ET passerelle au repos
// depuis 15 min → « fs-cli update --auto » détaché, qui arrête la passerelle, met à jour, vérifie (retour à la version
// d'avant si la nouvelle ne se charge pas), puis la relance. Journal : ~/.fs-cli/update.log.
// Désactivable : FS_CLI_AUTO_UPDATE=0, ou "autoUpdate": false dans ~/.fs-cli/config.json.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

export const FIRST_MS = 10 * 60_000;
export const EVERY_MS = 3 * 3600_000;
export const QUIET_MS = 15 * 60_000;

/**
 * deps : { activity ({ busy(ms) }), check() → { newer, latest }, launch(), log(obj), allowed() → bool,
 *          setTimer / every / clear (tests) }. → stop()
 */
export function startAutoUpdate(d) {
  if (!d.allowed()) return () => {};
  let running = false, done = false;
  const tick = async () => {
    if (running || done) return;
    running = true;
    try {
      if (d.activity?.busy(QUIET_MS)) return;                         // une demande en cours ou récente : plus tard
      const u = await d.check().catch(() => null);
      if (!u?.newer) return;
      d.log({ event: 'mise-à-jour-auto', vers: u.latest, de: u.current });
      done = true;                                                     // la mise à jour arrête puis relance cette passerelle
      d.launch();
    } finally { running = false; }
  };
  const t1 = (d.setTimer ?? setTimeout)(tick, d.firstMs ?? FIRST_MS);
  const t2 = (d.every ?? setInterval)(tick, d.everyMs ?? EVERY_MS);
  t1?.unref?.(); t2?.unref?.();
  return () => { done = true; (d.clear ?? clearTimeout)(t1); (d.clearEvery ?? clearInterval)(t2); };
}

/** « node cli.js update --auto » détaché, sortie dans ~/.fs-cli/update.log (survit à l'arrêt de la passerelle) */
export function launchAutoUpdate({ cliJs, home }) {
  const file = path.join(home, 'update.log');
  try { if (fs.statSync(file).size > 512 * 1024) fs.renameSync(file, file + '.1'); } catch {}
  const fd = fs.openSync(file, 'a');
  const child = spawn(process.execPath, [cliJs, 'update', '--auto'], { detached: true, stdio: ['ignore', fd, fd], windowsHide: true, env: { ...process.env, FS_CLI_GARDE: '' } });
  child.on('error', () => {});
  child.unref();
  try { fs.closeSync(fd); } catch {}
}
