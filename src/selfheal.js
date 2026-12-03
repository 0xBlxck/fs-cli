// Réparation automatique d'une installation de FS-CLI incomplète, sans rien demander à l'utilisateur.
// Vu le 03/12 : une mise à jour coupée en route avait laissé recover.js de la 3.63.3 avec un native.js plus ancien
// (« The requested module '../native.js' does not provide an export named 'normQuotes' ») : passerelle de l'app morte,
// et l'utilisateur aurait dû taper une commande npm. Ici, le point d'entrée (cli.js) voit l'erreur, réinstalle FS-CLI
// depuis GitHub avec le npm du Node qui tourne, vérifie, puis relance la même commande.
// Ce fichier n'importe RIEN de FS-CLI (seulement Node) : il doit marcher justement quand le reste ne va plus ensemble.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export const REPO = '0xBlxck/fs-cli';
export const TARBALL = `https://github.com/${REPO}/archive/refs/heads/main.tar.gz`;
export const tagTarball = version => `https://github.com/${REPO}/archive/refs/tags/v${version}.tar.gz`;
export const MODULE_MISMATCH = /does not provide an export named|ERR_MODULE_NOT_FOUND|Cannot find module/;
export const CORE_MODULES = ['src/gateway/launch.js', 'src/gateway/index.js', 'src/agent.js', 'src/mcp-server.js'];
export const REPAIRED_ENV = 'FS_CLI_REPARE';                     // posée sur la commande relancée : pas de seconde réparation en boucle
const HOME = () => process.env.FS_CLI_HOME || path.join(os.homedir(), '.fs-cli');
const STAMP = () => path.join(HOME(), 'reparation.json');
export const REPAIR_EVERY_MS = 10 * 60_000;                      // au plus une réparation toutes les 10 min (réseau coupé, GitHub en panne…)

/** npm du Node qui tourne (à côté de node.exe sous Windows : le PATH du démarrage automatique ne l'a pas toujours) */
export function npmBin({ platform = process.platform, execPath = process.execPath, exists = fs.existsSync } = {}) {
  const dir = path.dirname(execPath);
  const cand = platform === 'win32' ? path.join(dir, 'npm.cmd') : path.join(dir, 'npm');
  if (exists(cand)) return cand;
  return platform === 'win32' ? 'npm.cmd' : 'npm';
}

/** Charge les modules principaux dans un Node à part (rien n'est lancé) → { ok, mismatch, error } */
export function verifyInstall(root, { node = process.execPath, run = spawnSync } = {}) {
  const urls = CORE_MODULES.map(m => pathToFileURL(path.join(root, m)).href);
  const code = `for (const u of ${JSON.stringify(urls)}) await import(u); process.exit(0);`;
  const r = run(node, ['--input-type=module', '-e', code], { encoding: 'utf8', timeout: 60_000, windowsHide: true, env: { ...process.env, FS_CLI_NO_UPDATE_CHECK: '1' } });
  if (r?.status === 0) return { ok: true, mismatch: false, error: '' };
  const err = String(r?.stderr || r?.error?.message || '').trim();
  const lines = err.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  return { ok: false, mismatch: MODULE_MISMATCH.test(err), error: (lines.find(l => MODULE_MISMATCH.test(l)) || lines.at(-1) || `code ${r?.status}`).slice(0, 300) };
}

/** npm install -g <spec> avec le npm du Node qui tourne → true si npm a réussi. Sortie dans `out` (fd ou 'ignore'). */
export function npmInstall(spec, { platform = process.platform, run = spawnSync, out = 'ignore' } = {}) {
  const npm = npmBin({ platform });
  const win = platform === 'win32';
  // Windows : un .cmd demande le shell ; chemin entre guillemets (C:\Program Files\nodejs\npm.cmd)
  const r = win ? run(`"${npm}" install -g ${spec}`, [], { shell: true, stdio: ['ignore', out, out], windowsHide: true, timeout: 10 * 60_000 })
    : run(npm, ['install', '-g', spec], { stdio: ['ignore', out, out], timeout: 10 * 60_000 });
  return r?.status === 0;
}

/** dossier de FS-CLI installé par npm -g ? (un clone git ne se répare pas tout seul : on n'écrase pas le travail de quelqu'un) */
export const isNpmInstall = root => path.basename(path.dirname(path.resolve(root))) === 'node_modules' && !fs.existsSync(path.join(root, '.git'));

function readStamp() { try { return JSON.parse(fs.readFileSync(STAMP(), 'utf8')); } catch { return null; } }
function writeStamp(o) { try { fs.mkdirSync(HOME(), { recursive: true }); fs.writeFileSync(STAMP(), JSON.stringify(o)); } catch {} }

/**
 * Réinstalle FS-CLI (dernière version, puis la version d'avant si la dernière ne se charge pas) et vérifie.
 * → { ok, tried, reason }. Ne lève jamais. deps (tests) : { root, now, npm(spec) → bool, verify(root), say(texte) }.
 */
export function repairInstall(deps = {}) {
  const root = deps.root;
  const now = deps.now ?? Date.now();
  const say = deps.say ?? (t => { try { process.stderr.write(t + '\n'); } catch {} });
  if (!deps.npm && !isNpmInstall(root)) return { ok: false, tried: false, reason: 'pas une installation npm' };
  // Mac/Linux : dossier global de npm à root (Node du .pkg ou du système) → jamais sudo ; l'installeur le règle (~/.local)
  if (!deps.npm && process.platform !== 'win32') {
    try { fs.accessSync(path.dirname(path.resolve(root)), fs.constants.W_OK); }
    catch { say('FS-CLI : installation incomplète, et le dossier de npm est réservé à root. Relance installer-fs-cli.sh (sans sudo) pour réparer.'); return { ok: false, tried: false, reason: 'dossier npm protégé' }; }
  }
  const last = deps.stamp !== undefined ? deps.stamp : readStamp();
  if (last?.at && now - last.at < REPAIR_EVERY_MS && !last.ok) return { ok: false, tried: false, reason: 'réparation déjà essayée il y a moins de 10 min' };
  const npm = deps.npm ?? (spec => npmInstall(spec));
  const verify = deps.verify ?? (r => verifyInstall(r));
  say('FS-CLI : installation incomplète (mise à jour coupée en route). Réparation automatique, 1 à 2 min…');
  let ok = npm(TARBALL) && verify(root).ok;
  if (!ok) ok = npm(TARBALL) && verify(root).ok;                   // second essai (fichier verrouillé un instant, réseau)
  if (!ok && deps.previous) ok = npm(tagTarball(deps.previous)) && verify(root).ok;   // la version d'avant, qui marchait
  (deps.writeStamp ?? writeStamp)({ at: now, ok });
  say(ok ? 'FS-CLI réparé : on reprend.' : `Réparation impossible pour l'instant (Internet ?). Elle sera réessayée au prochain lancement.`);
  return { ok, tried: true, reason: ok ? '' : 'npm ou vérification en échec' };
}

/**
 * Point d'entrée protégé : charge le vrai programme ; si ses fichiers ne vont pas ensemble, répare puis relance
 * la même commande dans un nouveau processus (les modules déjà chargés ne se rechargent pas). Messages sur stderr
 * seulement : stdout peut être un canal (serveur MCP, panneau VS Code).
 */
export async function runEntry(load, { root, script, argv = process.argv.slice(2), env = process.env } = {}) {
  try { return await load(); }
  catch (e) {
    const msg = String(e?.message || e);
    if (!MODULE_MISMATCH.test(msg) || env[REPAIRED_ENV] === '1') throw e;
    try { process.stderr.write(msg + '\n'); } catch {}
    const r = repairInstall({ root });
    if (!r.ok) {
      try { process.stderr.write(`Pour réparer à la main : ferme l'app Claude, puis ${process.platform === 'win32' ? 'npm.cmd' : 'npm'} install -g ${TARBALL}\n`); } catch {}
      process.exit(1);
    }
    // relance : même Node, même script, mêmes arguments ; messages de la passerelle (gardien) transmis
    const child = spawn(process.execPath, [script, ...argv], { stdio: ['inherit', 'inherit', 'inherit', ...(process.send ? ['ipc'] : [])], env: { ...env, [REPAIRED_ENV]: '1' }, windowsHide: true });
    if (process.send) child.on('message', m => { try { process.send(m); } catch {} });
    for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) { try { process.on(sig, () => { try { child.kill(sig); } catch {} }); } catch {} }
    const code = await new Promise(res => { child.on('exit', c => res(c ?? 1)); child.on('error', () => res(1)); });
    process.exit(code);
  }
}
