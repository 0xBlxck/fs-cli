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
  const asked = new Set();
  const tick = async () => {
    if (running || done) return;
    running = true;
    try {
      const u = await d.check().catch(() => null);
      if (!u?.newer) return;
      if (d.activity?.busy(QUIET_MS)) {                               // l'app sert en ce moment : fenêtre « maintenant ? », une fois par version
        if (!d.ask || asked.has(u.latest)) return;
        asked.add(u.latest);
        const now = await d.ask(u.latest).catch(() => false);
        d.log({ event: 'mise-à-jour-proposée', vers: u.latest, réponse: now ? 'maintenant' : 'plus tard' });
        if (!now || done) return;                                      // « plus tard » : faite seule quand l'app sera au repos
      }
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

/**
 * Fenêtre Windows « Mettre à jour maintenant ? » (Oui / Non, fermée seule au bout de 10 min), une fois par version même
 * après un redémarrage de la passerelle (~/.fs-cli/update-popup.json). → true si « Oui ». Autres systèmes : false.
 */
export function askUpdate({ version, home, platform = process.platform, run = spawn }) {
  const file = path.join(home, 'update-popup.json');
  try { if (JSON.parse(fs.readFileSync(file, 'utf8')).version === version) return Promise.resolve(false); } catch {}
  if (platform !== 'win32') return Promise.resolve(false);
  try { fs.writeFileSync(file, JSON.stringify({ version, at: Date.now() })); } catch {}
  const texte = `Une nouvelle version de FS-CLI est disponible (${version}).\n\nLa mettre à jour maintenant ? L'app Claude sera indisponible environ une minute.\n\nNon : elle se fera toute seule plus tard, quand tu ne te sers pas de l'app.`;
  // texte passé par l'environnement (pas de guillemets à échapper) ; 4 = Oui/Non, 64 = information, 4096 = au premier plan
  return new Promise(resolve => {
    const child = run('powershell.exe', ['-NoProfile', '-Command', 'exit (New-Object -ComObject WScript.Shell).Popup($env:FSCLI_TEXTE, 600, $env:FSCLI_TITRE, 4 + 64 + 4096)'],
      { windowsHide: true, stdio: 'ignore', env: { ...process.env, FSCLI_TEXTE: texte, FSCLI_TITRE: `FS-CLI ${version}` } });
    child.on('error', () => resolve(false));
    child.on('exit', code => resolve(code === 6));                    // 6 = Oui, 7 = Non, -1 = fermée seule
  });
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
