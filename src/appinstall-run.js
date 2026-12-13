// Commandes « fs-cli app-install », « fs-cli app-refresh » et « fs-cli app-uninstall » : Windows (src/appinstall.js),
// macOS et Linux (src/appinstall-posix.js). Mêmes étapes partout : réglages gérés de l'app (un accord administrateur),
// passerelle au démarrage de la session, connecteurs, relance de l'app et skills.

import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { HOME_DIR } from './config.js';
import * as A from './appinstall.js';
import * as X from './appinstall-posix.js';
import { appDirs, skillsPluginDirs, installAppSkills, addDesktopMcp, claudeCodeMcp } from './claudeapp.js';
import { runRefreshScript, APP_ID } from './apprefresh.js';
import { appRunning } from './appsync.js';

const out = s => process.stdout.write(s + '\n');
const err = s => process.stderr.write(s + '\n');
const PLAT = process.platform;
const isWin = PLAT === 'win32';
const SUPPORTED = ['win32', 'darwin', 'linux'];
const sleep = ms => new Promise(r => setTimeout(r, ms));
// realNode existe pour fnm : son node est un lien dans un dossier TEMPORAIRE (fnm_multishells\<n>\), effacé à la fermeture du
// terminal, ce qui cassait le démarrage automatique. Mais résoudre tous les liens figeait Node dans un dossier VERSIONNÉ
// (nvm-windows, Scoop « current », Homebrew Cellar), effacé à la mise à jour de Node : même panne, plus tard.
const EPHEMERAL = /[\\/]fnm_multishells[\\/]|[\\/]\.?volta[\\/]/i;
const VERSIONED = /[\\/]Cellar[\\/][^\\/]+[\\/][^\\/]+[\\/]|[\\/]scoop[\\/]apps[\\/][^\\/]+[\\/](?!current[\\/])[^\\/]+[\\/]|[\\/]nvm[\\/]v?\d+\.\d+\.\d+[\\/]/i;
/**
 * Chemin de Node pour le démarrage automatique : stable d'une mise à jour de Node à l'autre.
 *  - fnm (lien temporaire) et volta : chemin réel ;
 *  - chemin versionné (Homebrew Cellar, Scoop apps\nodejs\<version>, nvm-windows) : un lien stable vers le MÊME binaire s'il y en
 *    a un (PATH, Homebrew opt/ et bin/, Scoop current) ;
 *  - sinon le chemin tel quel (un lien stable comme C:\Program Files\nodejs de nvm-windows reste un lien).
 * deps (tests) : { realpath, exists, env, platform }
 */
export function realNode(p = process.execPath, { realpath = x => fs.realpathSync.native(x), exists = x => fs.existsSync(x), env = process.env, platform = process.platform } = {}) {
  const real = x => { try { return realpath(x); } catch { return null; } };
  if (EPHEMERAL.test(p)) return real(p) || p;
  if (!VERSIONED.test(p)) return p;
  const target = real(p) || p;
  const P = platform === 'win32' ? path.win32 : path.posix;
  const exe = platform === 'win32' ? 'node.exe' : 'node';
  const cands = [];
  const brew = /^(.*)[\\/]Cellar[\\/]([^\\/]+)[\\/][^\\/]+[\\/]bin[\\/]node$/.exec(p);
  if (brew) cands.push(P.join(brew[1], 'opt', brew[2], 'bin', 'node'), P.join(brew[1], 'bin', 'node'));
  const scoop = /^(.*[\\/]scoop[\\/]apps[\\/][^\\/]+)[\\/][^\\/]+[\\/](.+)$/i.exec(p);
  if (scoop) cands.push(P.join(scoop[1], 'current', scoop[2]));
  if (env.NVM_SYMLINK) cands.push(P.join(env.NVM_SYMLINK, exe));
  for (const d of String(env.PATH || env.Path || '').split(platform === 'win32' ? ';' : ':')) if (d) cands.push(P.join(d, exe));
  for (const c of cands) {
    if (c === p || EPHEMERAL.test(c) || VERSIONED.test(c) || !exists(c)) continue;
    if (real(c) === target) return c;
  }
  return p;
}
const thisCli = () => fileURLToPath(new URL('../cli.js', import.meta.url));

function powershell(script, { file = null, timeout = 10 * 60_000 } = {}) {
  return new Promise(resolve => {
    const args = file ? ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file]
      : ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')];
    execFile('powershell.exe', args, { windowsHide: true, timeout, encoding: 'utf8' }, (e, stdout, stderr) => resolve({ ok: !e, stdout: String(stdout || ''), stderr: String(stderr || '') }));
  });
}

/** commande POSIX sans shell → { ok, stdout, stderr } (jamais d'exception) */
const run = (cmd, args, opts = {}) => new Promise(resolve => {
  execFile(cmd, args, { timeout: 60_000, encoding: 'utf8', ...opts }, (e, stdout, stderr) => resolve({ ok: !e, stdout: String(stdout || ''), stderr: String(stderr || '') }));
});

/** Windows : lance un script avec les droits administrateur (fenêtre d'accord) ; écrit dans un fichier (trop long pour une ligne de commande) */
async function elevated(script, name) {
  const dir = path.join(HOME_DIR, 'claude-app');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}.ps1`);
  fs.writeFileSync(file, '﻿' + script, 'utf8');
  const runner = `try { $p = Start-Process powershell.exe -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList '-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File','"${file.replace(/'/g, "''")}"'; "code=$($p.ExitCode)" } catch { "ADMIN_REFUSE" }`;
  const r = await powershell(runner);
  try { fs.rmSync(file, { force: true }); } catch {}
  // repère SANS accent : PowerShell 5.1 écrit dans la page de code de la console, « refusé » arrivait en « refus� » et le refus
  // (ou la fenêtre d'accord laissée 2 min sans réponse) finissait en « Réglages non écrits (pas de résultat) » (vu le 13/12)
  return /ADMIN_REFUSE/.test(r.stdout) ? 'refusé' : 'lancé';
}

/** macOS, Linux : lance un script bash avec les droits administrateur (mot de passe du système, pkexec ou sudo) */
async function elevatedPosix(script, name) {
  const dir = path.join(HOME_DIR, 'claude-app');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}.sh`);
  fs.writeFileSync(file, script, { mode: 0o700 });
  const { cmd, args, interactive } = X.elevateCommand(PLAT, file);
  const r = await new Promise(resolve => {
    if (interactive) {                                                   // sudo : mot de passe dans le terminal
      const c = spawn(cmd, args, { stdio: 'inherit' });
      c.on('exit', code => resolve({ code: code ?? 1 }));
      c.on('error', () => resolve({ code: 1 }));
    } else {
      execFile(cmd, args, { timeout: 10 * 60_000, encoding: 'utf8' }, e => resolve({ code: e ? (Number(e.code) || 1) : 0 }));
    }
  });
  try { fs.rmSync(file, { force: true }); } catch {}
  return r.code === 0 ? 'lancé' : 'refusé';                              // osascript annulé (-128), pkexec refusé (126/127), sudo échoué
}

const portOpen = port => new Promise(resolve => {
  const s = net.connect({ host: '127.0.0.1', port }, () => { s.destroy(); resolve(true); });
  s.on('error', () => resolve(false));
  s.setTimeout(1500, () => { s.destroy(); resolve(false); });
});
/** la passerelle RÉPOND-elle (HEAD / → 200) ? un port seulement ouvert ne suffit pas (passerelle bloquée, autre programme) */
const answers = async port => (await (await import('./gateway/keeper.js')).probeInfo(port, { timeoutMs: 3000 })).answers;
async function waitPort(port, tries = 30) {
  let up = await answers(port);
  for (let i = 0; i < tries && !up; i++) { await sleep(500); up = await answers(port); }
  return up;
}
/** filtre PowerShell des passerelles de l'app (« gateway --fs-port <port> », pas 87870 pour 8787) */
const gatewayFilter = port => `$_.CommandLine -match 'gateway.*--fs-port[ =]"?${Number(port)}(\\D|$)'`;
/** passerelle de l'app arrêtée (port changé, désinstallation) : seulement celles lancées pour l'app sur ce port */
async function stopAppGateway(port) {
  if (isWin) await powershell(`Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { ${gatewayFilter(port)} } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`);
  else await run('pkill', ['-f', `gateway --fs-port ${Number(port)}( |$)`]);
}
const readResult = file => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').replace(/^﻿/, '').trim() : 'pas de résultat');

const pendingFile = () => path.join(HOME_DIR, 'claude-app', 'skills-a-installer');
/** skills et commandes France Student à ranger de nouveau dans l'app (après une mise à jour) : au prochain redémarrage caché */
export function markSkillsPending() { fs.mkdirSync(path.dirname(pendingFile()), { recursive: true }); fs.writeFileSync(pendingFile(), new Date().toISOString()); }

/** skills et commandes France Student dans le dossier de skills de l'app : seulement app fermée ; sinon notés « à faire » */
export function installSkillsNow({ thirdParty = appDirs().thirdParty, skillsDir = path.join(os.homedir(), '.claude', 'skills') } = {}) {
  if (appRunning(thirdParty)) { fs.mkdirSync(path.dirname(pendingFile()), { recursive: true }); fs.writeFileSync(pendingFile(), new Date().toISOString()); return { done: false, why: 'app ouverte' }; }
  const dirs = skillsPluginDirs(thirdParty);
  if (!dirs.length) { fs.mkdirSync(path.dirname(pendingFile()), { recursive: true }); fs.writeFileSync(pendingFile(), new Date().toISOString()); return { done: false, why: 'dossier de skills pas encore créé par l\'app' }; }
  let added = 0, updated = 0;
  for (const d of dirs) { const r = installAppSkills(d, skillsDir); added += r.added.length; updated += r.updated.length; }
  try { fs.rmSync(pendingFile(), { force: true }); } catch {}
  return { done: true, added, updated };
}
/** skills notés « à faire » (appelé par la passerelle quand l'app est fermée) */
export function installPendingSkills(opts) { return fs.existsSync(pendingFile()) ? installSkillsNow(opts) : { done: false, why: 'rien à faire' }; }
export const skillsPending = () => fs.existsSync(pendingFile());

/** Windows : liste JSON actuelle d'un réglage de l'app (inferenceModels, allowedPluginMarketplaces) ; [] si aucune */
async function currentPolicyList(name) {
  const r = await powershell(`try { (Get-ItemProperty 'HKLM:\\SOFTWARE\\Policies\\Claude' -ErrorAction Stop).${name} } catch { '' }`);
  try { const j = JSON.parse(r.stdout.trim() || '[]'); return Array.isArray(j) ? j : []; } catch { return []; }
}
const listOf = v => { if (Array.isArray(v)) return v; if (typeof v === 'string') { try { const j = JSON.parse(v); return Array.isArray(j) ? j : []; } catch {} } return []; };
/** macOS, Linux : réglages actuels de l'app (fichier de réglages gérés), {} s'il n'y en a pas */
async function readPolicyPosix() {
  const file = X.POLICY_FILE[PLAT];
  if (!file || !fs.existsSync(file)) return {};
  try {
    if (PLAT === 'darwin') { const r = await run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', file]); return r.ok ? JSON.parse(r.stdout) : {}; }
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch { return {}; }
}
/** réglages de l'app posés par FS-CLI sans l'accès réseau du bac à sable (installation d'avant la 3.63.1) ? false si l'app n'est pas branchée */
export async function egressMissing() {
  try {
    if (isWin) {
      const r = await powershell(`try { $p = Get-ItemProperty 'HKLM:\\SOFTWARE\\Policies\\Claude' -ErrorAction Stop; if ($p.inferenceGatewayBaseUrl) { if ($p.PSObject.Properties.Name -contains 'coworkEgressAllowedHosts') { 'present' } else { 'absent' } } else { 'aucun' } } catch { 'aucun' }`, { timeout: 30_000 });
      return r.stdout.trim() === 'absent';
    }
    const p = await readPolicyPosix();
    return !!p.inferenceGatewayBaseUrl && p.coworkEgressAllowedHosts === undefined;
  } catch { return false; }
}

/** listes actuelles à garder (modèles ajoutés par l'utilisateur, bibliothèques de plugins déclarées, connecteurs déjà posés) */
async function currentLists() {
  if (isWin) return { models: await currentPolicyList('inferenceModels'), markets: await currentPolicyList('allowedPluginMarketplaces'), connectors: await currentPolicyList('managedMcpServers') };
  const p = await readPolicyPosix();
  return { models: listOf(p.inferenceModels), markets: listOf(p.allowedPluginMarketplaces), connectors: listOf(p.managedMcpServers) };
}
const aliasesFile = () => path.join(HOME_DIR, 'claude-app', 'model-aliases.json');
/** fichier d'alias local (claude-app/model-aliases.json : { nom dans l'app: id du modèle France Student }), {} s'il n'y en a pas */
function readAliases() {
  try { const j = JSON.parse(fs.readFileSync(aliasesFile(), 'utf8').replace(/^﻿/, '')); return j && typeof j === 'object' && !Array.isArray(j) ? j : {}; } catch { return {}; }
}

const networkFile = () => path.join(HOME_DIR, 'claude-app', 'reseau-bac-a-sable.json');
/** réseau du bac à sable de l'app, gardé d'une installation à l'autre : 'tout' (défaut), 'aucun' ou une liste d'hôtes */
export function networkChoice({ set = null } = {}) {
  if (set !== null) { fs.mkdirSync(path.dirname(networkFile()), { recursive: true }); fs.writeFileSync(networkFile(), JSON.stringify(set) + '\n'); return set; }
  try { const j = JSON.parse(fs.readFileSync(networkFile(), 'utf8')); return j === 'tout' || j === 'aucun' || (Array.isArray(j) && j.length) ? j : 'tout'; } catch { return 'tout'; }
}
/** « --reseau tout | aucun | hote1,hote2 » → choix, ou null si illisible */
export function parseNetworkChoice(v) {
  const s = String(v ?? '').trim();
  if (/^(tout|all|\*)$/i.test(s)) return 'tout';
  if (/^(aucun|none|off)$/i.test(s)) return 'aucun';
  const hosts = s.split(',').map(h => h.trim()).filter(Boolean);
  return hosts.length && hosts.every(h => /^(\*\.)?[a-z0-9.-]+(:\d+)?$/i.test(h)) ? hosts : null;
}
export const networkSummary = n => (n === 'aucun' ? 'coupé (aucun hôte)' : Array.isArray(n) ? `limité à ${n.join(', ')}` : 'complet (tous les sites, comme l\'abonnement officiel)');

const webSearchFile = () => path.join(HOME_DIR, 'claude-app', 'recherche-web.json');
/** choix de recherche web de l'app, gardé d'une installation à l'autre : 'fs' (défaut), 'off' ou { provider, key } */
export function webSearchChoice({ set = null } = {}) {
  if (set !== null) { fs.mkdirSync(path.dirname(webSearchFile()), { recursive: true }); fs.writeFileSync(webSearchFile(), JSON.stringify(set) + '\n'); return set; }
  try { const j = JSON.parse(fs.readFileSync(webSearchFile(), 'utf8')); return j === 'off' || j === 'fs' || (j && typeof j === 'object' && j.provider && j.key) ? j : 'fs'; } catch { return 'fs'; }
}

async function appPresentWin() {
  // app du Microsoft Store, ou installée avec l'installeur .exe (%LOCALAPPDATA%\AnthropicClaude) : avant, seule la 1re était vue
  const r = await powershell(`(Get-StartApps | Where-Object { $_.AppID -eq '${APP_ID}' } | Measure-Object).Count + [int](Test-Path -LiteralPath (Join-Path $env:LOCALAPPDATA 'AnthropicClaude\\claude.exe'))`);
  return Number(r.stdout.trim()) > 0;
}

// ── macOS, Linux : passerelle au démarrage de la session, raccourci de retour ────────────────────────────────────────

const uid = () => (typeof process.getuid === 'function' ? process.getuid() : 501);

/**
 * macOS : service launchd rechargé avec son nouveau fichier. « bootout » rend la main avant que le service soit retiré :
 * « bootstrap » lancé aussitôt échouait (« Bootstrap failed: 5: Input/output error »). On attend que « launchctl print » ne le
 * trouve plus (quelques essais) ; s'il reste chargé, « kickstart -k » le relance tel quel. Résultat vérifié.
 * deps : { run(cmd, args) → { ok, stdout, stderr }, sleep(ms) } → { ok, error? }
 */
export async function launchdReload({ run: exec, sleep: wait = sleep, domain, label, plist, tries = 10, waitMs = 300 }) {
  const target = `${domain}/${label}`;
  await exec('launchctl', ['bootout', target]);                                  // ancienne version : ignorée si absente
  let gone = false;
  for (let i = 0; i < tries; i++) {
    if (!(await exec('launchctl', ['print', target])).ok) { gone = true; break; }
    await wait(waitMs);
  }
  let r;
  if (gone) {
    r = await exec('launchctl', ['bootstrap', domain, plist]);
    if (!r.ok) r = await exec('launchctl', ['load', '-w', plist]);              // anciens macOS
  } else r = await exec('launchctl', ['kickstart', '-k', target]);           // toujours chargé : relancé (ancien fichier jusqu'à la prochaine session)
  const loaded = (await exec('launchctl', ['print', target])).ok;
  if (r.ok && loaded) return { ok: true };
  const why = String(r.stderr || r.stdout || '').trim().split('\n')[0];
  return { ok: false, error: why || (loaded ? 'erreur inconnue' : 'service non chargé') };
}

/** passerelle lancée à l'ouverture de session (et tout de suite) → { how, ok, error? } */
async function installStartupPosix(plan, { node, cliJs, port = A.appPort() }) {
  const up = X.userPaths(PLAT);
  fs.mkdirSync(path.dirname(up.startup), { recursive: true });
  fs.mkdirSync(path.dirname(up.logFile), { recursive: true });
  if (PLAT === 'darwin') {
    fs.writeFileSync(up.startup, X.launchAgentPlist({ node, cliJs, port, workDir: os.homedir(), logFile: up.logFile }));
    const r = await launchdReload({ run, domain: `gui/${uid()}`, label: X.AGENT_LABEL, plist: up.startup });
    return { how: `LaunchAgent ${up.startup}`, ok: r.ok, error: r.error };
  }
  if ((await run('systemctl', ['--user', 'show-environment'])).ok) {
    fs.writeFileSync(up.startup, X.systemdUnit({ node, cliJs, port, workDir: os.homedir() }));
    await run('systemctl', ['--user', 'daemon-reload']);
    await run('systemctl', ['--user', 'enable', '--now', `${X.UNIT_NAME}.service`]);
    const r = await run('systemctl', ['--user', 'restart', `${X.UNIT_NAME}.service`]);
    return { how: `service utilisateur systemd ${X.UNIT_NAME}`, ok: r.ok, error: r.ok ? undefined : r.stderr.trim().split('\n')[0] };
  }
  fs.mkdirSync(path.dirname(up.autostart), { recursive: true });
  fs.writeFileSync(up.autostart, X.autostartDesktop({ node, cliJs, port }));
  if (!(await portOpen(port))) {
    const c = spawn(node, [cliJs, 'gateway', '--fs-port', String(port)], { detached: true, stdio: 'ignore', cwd: os.homedir() });
    c.unref();
  }
  return { how: `démarrage automatique ${up.autostart}`, ok: true };
}

async function removeStartupPosix(port = A.appPort()) {
  const up = X.userPaths(PLAT);
  if (PLAT === 'darwin') {
    await run('launchctl', ['bootout', `gui/${uid()}/${X.AGENT_LABEL}`]);
    try { fs.rmSync(up.startup, { force: true }); } catch {}
  } else {
    await run('systemctl', ['--user', 'disable', '--now', `${X.UNIT_NAME}.service`]);
    try { fs.rmSync(up.startup, { force: true }); } catch {}
    try { fs.rmSync(up.autostart, { force: true }); } catch {}
    await run('systemctl', ['--user', 'daemon-reload']);
  }
  await stopAppGateway(port);                                                               // passerelle lancée hors service
}

/** « Revenir à Claude officiel » : fichier .command (macOS) ou lanceur .desktop (Linux) ; → chemin */
function writeRestorePosix(restore) {
  const up = X.userPaths(PLAT);
  fs.mkdirSync(path.dirname(up.restore), { recursive: true });
  fs.writeFileSync(up.restore, X.restoreLauncher(PLAT, { node: restore.target, cliJs: restore.args[0] }), { mode: 0o755 });
  if (PLAT === 'linux') run('update-desktop-database', [path.dirname(up.restore)]).catch(() => {});
  return up.restore;
}

// ── Commandes ────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Vérification finale de l'installation : la passerelle qui répond est-elle bien CELLE DE L'APP ? (un port ouvert ne suffit pas :
 * passerelle lancée à la main dans un terminal, autre programme, passerelle bloquée). Attend jusqu'à ~15 s qu'elle démarre.
 * deps (tests) : { facts(port) → faits (appdiag.gatewayFacts), ready(port) → bool (port ouvert, test rapide), wait(ms),
 * lastFailure() → texte | null, tries } → { ok, level, detail, fix? }
 */
export async function verifyGateway(port, { facts = null, ready = null, wait = sleep, lastFailure = () => null, tries = 30, platform = PLAT } = {}) {
  const D = await import('./appdiag.js');
  const get = facts || (p => D.gatewayFacts(p, { platform }));
  // port encore libre (elle démarre, ou le gardien réessaie après un port refusé) : on lui laisse le temps (test rapide),
  // puis le relevé complet une fois (processus du port, plages réservées : quelques secondes sous Windows)
  const open = ready || (async p => (await answers(p)) || portOpen(p));
  for (let i = 0; i < tries && !(await open(port)); i++) await wait(500);
  return D.gatewayStatus(await get(port), { port, platform, lastFailure: lastFailure() });
}

/** arrêts au démarrage notés par le gardien depuis `since` (garde.log) : leur erreur, la plus récente */
function startFailureSince(since) {
  return () => {
    try {
      const lines = fs.readFileSync(path.join(HOME_DIR, 'gateway', 'garde.log'), 'utf8').split('\n').slice(-200);
      let last = null;
      for (const l of lines) { try { const o = JSON.parse(l); if (o.event === 'garde' && /au démarrage/.test(String(o['arrêt'] || '')) && o.erreur && Date.parse(o.t) >= since) last = o.erreur; } catch {} }
      return last;
    } catch { return null; }
  };
}

export async function runAppInstall({ webSearch = null, network = null, port: portArg = A.parsePortOption(process.argv.slice(3)) } = {}) {
  if (!SUPPORTED.includes(PLAT)) { err('L\'installation dans l\'app Claude est pour Windows, macOS et Linux.'); return 1; }
  if (Number.isNaN(portArg)) { err('Usage : fs-cli app-install --port N   (N de 1024 à 65535 ; défaut 8787)'); return 1; }
  const oldPort = A.appPort();
  const port = portArg ?? oldPort;
  const t0 = Date.now();
  const web = webSearch !== null ? webSearchChoice({ set: webSearch }) : webSearchChoice();
  const net = network !== null ? networkChoice({ set: network }) : networkChoice();
  const api = await import('./api.js');
  const { gatewayToken } = await import('./gateway/launch.js');
  const ctl = isWin ? null : X.appControl(PLAT);
  out('Installation de France Student dans l\'app Claude…');
  if (!(isWin ? await appPresentWin() : await ctl.present())) { err('L\'app Claude de bureau n\'est pas installée (https://claude.ai/download), installe-la puis relance cette commande.'); return 1; }
  const ping = await api.requestJson('GET', '/chats?limit=1');
  if (ping.status !== 200) { err('Pas de session France Student valide : lance « fs-cli --login » puis relance cette commande.'); return 1; }
  const agents = await api.fetchAgentsFull().catch(() => null);
  const token = gatewayToken(path.join(HOME_DIR, 'gateway', 'token'));
  const version = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
  const cliJs = fileURLToPath(new URL('../cli.js', import.meta.url));
  const current = await currentLists();
  const list = Array.isArray(agents) ? agents : agents?.data || [];
  if (!list.length) err('  Liste des modèles de ton compte illisible pour le moment : le sélecteur n\'aura que Claude Opus, Sonnet et Haiku. Relance « fs-cli app-install » dans un instant pour avoir GPT et Ministral.');
  // GPT et Ministral du compte dans le sélecteur, sous un alias que la passerelle traduit (fichier d'alias écrit avant les réglages)
  const other = A.otherModelsFrom(list, readAliases());
  if (other.entries.length) {
    fs.mkdirSync(path.dirname(aliasesFile()), { recursive: true });
    fs.writeFileSync(aliasesFile(), JSON.stringify(other.aliases, null, 2) + '\n');
  }
  const plan = A.planInstall({ fsHome: HOME_DIR, node: realNode(), cliJs, token, version, platform: PLAT, webSearch: web, network: net, port,
    claudeModels: A.keepUserModels([...A.claudeModelsFrom(list), ...other.entries], current.models, Object.keys(other.aliases)),
    marketplaces: current.markets, connectors: current.connectors });
  fs.mkdirSync(path.dirname(plan.backupFile), { recursive: true });

  // 1. réglages de l'app + programme de ligne d'état (un accord administrateur)
  const resultFile = path.join(HOME_DIR, 'claude-app', 'resultat-installation.txt');
  try { fs.rmSync(resultFile, { force: true }); } catch {}
  if (isWin) {
    out('1/5 Réglages de l\'app (Windows va te demander l\'accord administrateur)…');
    if ((await elevated(A.elevatedInstallScript({ ...plan, resultFile }), 'installation-admin')) === 'refusé') { err('Accord administrateur refusé (ou fenêtre d\'accord laissée sans réponse 2 minutes) : rien n\'a été changé. Relance la commande et clique « Oui ».'); return 1; }
  } else {
    out(`1/5 Réglages de l'app (${PLAT === 'darwin' ? 'macOS va te demander ton mot de passe' : 'ton mot de passe administrateur va être demandé'}) : ${X.POLICY_FILE[PLAT]}…`);
    if ((await elevatedPosix(X.installScript({ platform: PLAT, values: plan.values, backupFile: plan.backupFile, files: plan.files, programDir: plan.programDir, resultFile }), 'installation-admin')) === 'refusé') { err('Accord administrateur refusé (ou fenêtre d\'accord laissée sans réponse 2 minutes) : rien n\'a été changé. Relance la commande et clique « Oui ».'); return 1; }
  }
  const res = readResult(resultFile);
  if (res !== 'ok') { err(`Réglages non écrits (${res}). Rien d'autre n'a été changé.`); return 1; }
  try { A.writeSettingsStamp({ port, version }); } catch {}                 // daté : le diagnostic voit si l'app tourne depuis avant
  if (port !== oldPort) {                                                     // --port N : gardé pour le diagnostic, la mise à jour, la désinstallation
    A.appPort({ set: port });
    await stopAppGateway(oldPort);                                            // l'ancienne passerelle de l'app libère son port
  } else if (portArg != null) A.appPort({ set: port });

  // 2. passerelle au démarrage de la session + raccourcis, puis passerelle lancée tout de suite
  let startupHow = '', restorePath = '', startupNote = '';
  const D = await import('./appdiag.js');
  if (isWin) {
    out('2/5 Passerelle au démarrage de Windows et raccourci Ctrl+Alt+R…');
    const sc = await powershell(A.shortcutsScript({ ...A.shortcutDirs(), gateway: plan.gateway, refresh: plan.refresh, restore: plan.restore, workDir: os.homedir() }));
    if (!/ok/.test(sc.stdout)) err(`  raccourcis non créés : ${sc.stderr.trim().split('\n')[0] || 'erreur inconnue'}`);
    // désactivé dans Gestionnaire des tâches › Démarrage ? signalé seulement (réactivé par fs-cli app-diagnostic --reparer)
    if (A.startupDisabled([Number((await powershell(A.startupApprovedReadScript(), { timeout: 30_000 })).stdout.trim())])) {
      startupNote = 'désactivé dans Gestionnaire des tâches › Démarrage : la passerelle ne se lancera pas à l\'ouverture de session (fs-cli app-diagnostic --reparer le réactive)';
    }
    // qui tient déjà le port ? une passerelle lancée à la main ou un autre programme n'est PAS la passerelle de l'app
    const g = await D.gatewayFacts(port, { platform: PLAT });
    const kind = g.owner?.kind ?? (g.fsCli ? 'app' : null);
    if (!g.portOpen && !g.excluded) {
      // lancée comme le raccourci (Start-Process) : lancée directement par Node, elle s'arrêtait avec l'installation (vu en vrai)
      const q = s => `'${String(s).replace(/'/g, "''")}'`;
      const args = plan.gateway.args.map(a => (/[\s"]/.test(a) ? `"${a}"` : a)).join(' ');
      // terminal lancé « en administrateur » : la passerelle le serait aussi, et plus rien (gardien, diagnostic, mise à jour) ne
      // pourrait la voir ni l'arrêter (vu chez un utilisateur : « port 8787 déjà utilisé » en boucle). L'Explorateur lance le
      // raccourci du dossier Démarrage avec les droits normaux de la session.
      const lnk = path.join(A.shortcutDirs().startupDir, A.STARTUP_NAME);
      await powershell(`$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if ($admin -and (Test-Path -LiteralPath ${q(lnk)})) { Start-Process -FilePath "$env:WINDIR\explorer.exe" -ArgumentList ${q('"' + lnk + '"')} }
else { Start-Process -FilePath ${q(plan.gateway.target)} -ArgumentList ${q(args)} -WorkingDirectory ${q(os.homedir())} -WindowStyle Hidden }`);
      await waitPort(port);
    } else if (kind === 'app' && !g.answers) await restartGateway(port);       // passerelle de l'app bloquée : relancée
  } else {
    out('2/5 Passerelle au démarrage de la session et raccourci de retour…');
    const st = await installStartupPosix(plan, { node: realNode(), cliJs, port });
    startupHow = st.how;
    if (!st.ok) startupNote = `service non (re)chargé : ${st.error || 'erreur inconnue'}`;
    restorePath = writeRestorePosix(plan.restore);
    await waitPort(port);
  }

  // 3. connecteurs locaux (ceux de Claude Code) dans l'app
  out('3/5 Connecteurs…');
  const thirdParty = appDirs().thirdParty;
  const mcp = addDesktopMcp(path.join(thirdParty, 'claude_desktop_config.json'), claudeCodeMcp(path.join(os.homedir(), '.claude.json')), { exclude: ['france-student'] });

  // 4. l'app relancée pour prendre les réglages ; skills rangés pendant qu'elle est fermée
  out('4/5 Relance de l\'app et installation des skills…');
  let sk, appProblem = '';
  const relaunchAt = Date.now() - 2000;
  if (isWin) {
    const lockfile = path.join(thirdParty, 'lockfile');
    const st = await runRefreshScript('stop', { lockfile: fs.existsSync(lockfile) ? lockfile : '' });
    const stopped = st?.stopped === true || (st == null && !appRunning(thirdParty));   // relevé illisible : le verrou de l'app tranche
    sk = installSkillsNow({ thirdParty });
    if (!stopped) appProblem = 'l\'app ne s\'est pas fermée : elle n\'a pas relu les réglages';
    else if ((await runRefreshScript('start', { args: '' }))?.restarted !== true) appProblem = 'l\'app s\'est fermée mais n\'a pas pu être relancée';
  } else {
    const quit = await ctl.quit(thirdParty);
    if (!quit) { err('  l\'app ne s\'est pas fermée : quitte-la complètement puis rouvre-la pour qu\'elle prenne les réglages'); appProblem = 'l\'app ne s\'est pas fermée : elle n\'a pas relu les réglages'; }
    sk = installSkillsNow({ thirdParty });
    if (!(await ctl.start())) { err('  l\'app n\'a pas pu être relancée : ouvre-la toi-même'); if (!appProblem) appProblem = 'l\'app n\'a pas pu être relancée'; }
  }

  // 5. vérification : la passerelle de l'app répond-elle vraiment ? (sinon la cause, en clair, et un code de sortie non nul)
  out('5/5 Vérification de la passerelle…');
  const gs = await verifyGateway(port, { lastFailure: startFailureSince(t0) });
  // preuve de bout en bout : l'app relancée écrit « 3P mode active » dans son journal de Claude-3p (sur un compte claude.ai,
  // elle n'y écrit rien). Sans elle, tout semblait OK alors que l'app ignorait la passerelle (vu chez un utilisateur, 09/12).
  let proof = null;
  if (!appProblem) {
    const logFile = D.appLogFile(PLAT);
    if (fs.existsSync(logFile) || PLAT === 'win32') {
      for (let i = 0; i < 30 && !(proof?.health); i++) { proof = D.lastAppLaunch(D.readAppLogTail(logFile), relaunchAt); if (!proof?.health) await new Promise(r => setTimeout(r, 2000)); }
      if (!proof) appProblem = 'l\'app s\'est relancée mais n\'est pas passée en mode France Student (son journal ne le montre pas) : elle est peut-être restée sur ton compte claude.ai, ou n\'a pas fini de démarrer';
      else if (proof.health && proof.health !== 'healthy') appProblem = proof.health === 'unreachable' ? 'l\'app est en mode France Student mais ne joint pas la passerelle' : `l'app est en mode France Student mais signale un problème de réglages (${proof.health})`;
    }
  }
  out('');
  out(`  App Claude → passerelle France Student ${plan.url} ${gs.ok ? '(en marche)' : '(NE RÉPOND PAS, voir ci-dessous)'}${proof?.health === 'healthy' ? ' · l\'app l\'utilise (vérifié dans son journal)' : ''}`);
  if (startupHow || startupNote) out(`  Démarrage automatique : ${[startupHow, startupNote].filter(Boolean).join(' — ')}`);
  out(`  Modèles du sélecteur : ${JSON.parse(plan.values.inferenceModels || '[]').map(m => m.labelOverride).join(', ')}`);
  out(`  Connecteurs ajoutés : ${mcp.added.length ? mcp.added.join(', ') : mcp.waiting?.length ? `${mcp.waiting.join(', ')} au prochain « fs-cli app-install » (l'app n'a pas encore créé son dossier)` : 'aucun nouveau'}${mcp.remote.length ? ` · à connecter dans l'app : ${mcp.remote.join(', ')}` : ''}`);
  out(`  Recherche web : ${(await import('./gateway/websearch.js')).webSearchSummary(web)}`);
  out(`  Réseau du bac à sable (Cowork, Code) : ${networkSummary(net)}`);
  out(`  Skills : ${sk.done ? `${sk.added} ajoutés, ${sk.updated} mis à jour` : `installés dès que possible (${sk.why})`}`);
  out('  Tes conversations France Student arrivent dans la barre de gauche (synchro chaque minute).');
  if (isWin) out(`  Raccourci ${A.REFRESH_HOTKEY.replace(/\+/g, '+')} : synchronise et relance l'app tout de suite.`);
  else out('  « fs-cli app-refresh » : synchronise et relance l\'app tout de suite.');
  out(`  Retour à l'app officielle : fs-cli app-uninstall${restorePath ? ` (ou ${restorePath})` : ''}`);
  if (PLAT === 'darwin') out('  Si l\'app ne voit pas les réglages : Aide › Dépannage › rapport de diagnostic (managed-config.txt), et dis-le-moi.');
  if (appProblem) {
    err('');
    err(`PROBLÈME : ${appProblem}.`);
    err('  → ferme complètement l\'app Claude (clic droit sur son icône près de l\'horloge → Quitter, ou Gestionnaire des tâches → Fin de tâche), puis rouvre-la.');
    err('  → ou lance « fs-cli app-diagnostic --reparer » : elle la ferme et la rouvre.');
    err('  Sans ça, elle garde les anciens réglages et la passerelle ne recevra aucune demande.');
  }
  if (!gs.ok) {
    err('');
    err(`PROBLÈME : la passerelle de l'app ne répond pas sur ${plan.url} : ${gs.detail}.`);
    if (gs.fix) err(`  → ${gs.fix}`);
    err('  L\'app affichera « Impossible de joindre 127.0.0.1 » tant que ce n\'est pas réglé. État complet : fs-cli app-diagnostic');
    return 1;
  }
  return appProblem ? 1 : 0;
}

/**
 * Démarrage automatique de la passerelle réécrit avec le Node et le FS-CLI de cette commande (sans droits administrateur) :
 * pour un raccourci ou un service qui pointe vers un Node déplacé ou supprimé. → true si c'est fait
 */
export async function repairStartup() {
  const node = realNode(), cliJs = thisCli(), port = A.appPort();
  try {
    if (isWin) {
      const sc = await powershell(A.shortcutsScript({ ...A.shortcutDirs(), gateway: A.gatewayCommand({ node, cliJs, port, platform: PLAT }),
        refresh: { target: 'conhost.exe', args: ['--headless', node, cliJs, 'app-refresh'] },
        restore: { target: node, args: [cliJs, 'app-uninstall', '--pause'] }, workDir: os.homedir() }), { timeout: 60_000 });
      return /ok/.test(sc.stdout);
    }
    return (await installStartupPosix(null, { node, cliJs, port })).ok;
  } catch { return false; }
}

/**
 * Windows : raccourci de la passerelle réactivé dans Gestionnaire des tâches › Démarrage (Windows l'y avait désactivé, ou
 * l'utilisateur). Seulement depuis « fs-cli app-diagnostic --reparer », demandé par l'utilisateur. → true si c'est fait
 */
export async function enableStartup() {
  if (!isWin) return false;
  const r = await powershell(A.startupEnableScript(), { timeout: 30_000 });
  return /ok/.test(r.stdout);
}

/** démarrage automatique dont un fichier (Node, cli.js) n'existe plus ? (Windows : lu dans le raccourci) */
export async function startupBroken() {
  const D = await import('./appdiag.js');
  try {
    if (isWin) {
      const lnk = path.join(A.shortcutDirs().startupDir, A.STARTUP_NAME);
      if (!fs.existsSync(lnk)) return false;
      const q = s => `'${String(s).replace(/'/g, "''")}'`;
      const p = await powershell(`$s = (New-Object -ComObject WScript.Shell).CreateShortcut(${q(lnk)}); $s.TargetPath; $s.Arguments`, { timeout: 30_000 });
      const [target, ...rest] = p.stdout.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
      const t = D.startupTargets(target, rest.join(' '));
      return !!t && (!fs.existsSync(t.node) || !fs.existsSync(t.cliJs));
    }
    const up = X.userPaths(PLAT);
    const file = fs.existsSync(up.startup) ? up.startup : up.autostart && fs.existsSync(up.autostart) ? up.autostart : null;
    if (!file) return false;
    // chemins entiers, espaces compris (fnm : « ~/Library/Application Support/fnm/… ») : <string> du plist, '…' du service
    // (découpés aux espaces, Node passait pour disparu : réparation et rechargement inutiles à chaque relance, audit du 13/12)
    const text = fs.readFileSync(file, 'utf8');
    const paths = [...text.matchAll(/<string>(\/[^<]+)<\/string>|'(\/[^']+)'|(?<![\w'])(\/[^\s<'"]+)/g)].map(m => m[1] ?? m[2] ?? m[3])
      .filter(x => /(\/node|cli\.js)$/.test(x));
    return paths.some(x => !fs.existsSync(x));
  } catch { return false; }
}

/** passerelle de l'app arrêtée puis relancée comme au démarrage de la session (démarrage réparé d'abord s'il est cassé) → true si elle répond */
export async function restartGateway(port = A.appPort()) {
  if (await startupBroken()) await repairStartup();
  const app = await (await import('./update.js')).realApp(PLAT).catch(() => null);
  if (!app) return false;
  await app.restart().catch(() => false);
  return waitPort(port, 30);
}

/**
 * App Claude fermée complètement puis rouverte (elle ne lit les réglages qu'à son démarrage).
 * → 'ok' (fermée puis rouverte), 'ouverte' (elle ne s'est pas fermée) ou 'relance' (fermée, pas rouverte).
 * Pour « fs-cli app-diagnostic --reparer » quand elle tourne depuis avant l'écriture des réglages.
 */
export async function restartClaudeApp() {
  const thirdParty = appDirs().thirdParty;
  if (isWin) {
    const lockfile = path.join(thirdParty, 'lockfile');
    const st = await runRefreshScript('stop', { lockfile: fs.existsSync(lockfile) ? lockfile : '' });
    if (st?.stopped !== true) return 'ouverte';
    try { installPendingSkills({ thirdParty }); } catch {}
    return (await runRefreshScript('start', { args: '' }))?.restarted === true ? 'ok' : 'relance';
  }
  const ctl = X.appControl(PLAT);
  if (!(await ctl.quit(thirdParty))) return 'ouverte';
  try { installPendingSkills({ thirdParty }); } catch {}
  return (await ctl.start()) ? 'ok' : 'relance';
}

/**
 * passerelle de l'app arrêtée ou bloquée (« Impossible de joindre 127.0.0.1:8787 » dans l'app) : relancée comme au démarrage de
 * la session → true si elle répond. Un port seulement ouvert ne compte pas : une passerelle bloquée le tient sans répondre.
 */
export async function startGatewayIfDown(port = A.appPort()) {
  if (await answers(port)) return true;
  return restartGateway(port);
}

/**
 * Modèles du compte France Student absents du sélecteur de l'app (réglages posés avant leur arrivée : les réécrire demande
 * l'accord administrateur, donc fs-cli app-install). → noms affichés ([] : rien à faire, app pas branchée, ou liste illisible)
 */
/** état de l'app pour la fenêtre d'installation (rien n'est changé) → { present, branchee, modeles } */
export async function appState() {
  let present = false;
  try { present = isWin ? await appPresentWin() : await X.appControl(PLAT).present(); } catch {}
  let models = [];
  try { models = (await currentLists()).models; } catch {}
  return { present, branchee: models.length > 0, modeles: models.length };
}

export async function missingAppModels({ agents = null } = {}) {
  try {
    const current = await currentLists();
    if (!current.models.length) return [];                                 // app pas branchée par FS-CLI
    let list = agents;
    if (!list) { const a = await (await import('./api.js')).fetchAgentsFull().catch(() => null); list = Array.isArray(a) ? a : a?.data || []; }
    if (!list.length) return [];
    const { missingModels } = await import('./appdiag.js');
    return missingModels([...A.claudeModelsFrom(list), ...A.otherModelsFrom(list, readAliases()).entries], current.models);
  } catch { return []; }
}

/** Ctrl+Alt+R (Windows) ou fs-cli app-refresh : passerelle relancée si elle s'est arrêtée, synchro tout de suite, puis l'app relancée (fenêtre affichée) */
export async function runAppRefresh() {
  if (!SUPPORTED.includes(PLAT)) return 1;
  await startGatewayIfDown();
  const api = await import('./api.js');
  const { syncOnce } = await import('./appsync.js');
  const thirdParty = appDirs().thirdParty;
  try {
    await syncOnce({ listChats: async () => (await api.allChatsDeep()) || [], listProjects: () => api.listFsProjects(), fetchChat: id => api.fetchChat(id) },
      { thirdParty, fsHome: HOME_DIR });
  } catch {}
  if (isWin) {
    const lockfile = path.join(thirdParty, 'lockfile');
    const st = await runRefreshScript('stop', { lockfile: fs.existsSync(lockfile) ? lockfile : '' });
    if (st?.stopped !== true) { err('L\'app Claude ne s\'est pas fermée : ferme-la complètement (clic droit sur son icône près de l\'horloge → Quitter), puis relance « fs-cli app-refresh ».'); return 1; }
    try { installPendingSkills({ thirdParty }); } catch {}
    const r = await runRefreshScript('start', { args: '' });
    if (r?.restarted) return 0;
    err('L\'app Claude n\'a pas pu être relancée : ouvre-la toi-même.');
    return 1;
  }
  const ctl = X.appControl(PLAT);
  if (!(await ctl.quit(thirdParty))) { err('L\'app Claude ne s\'est pas fermée : ferme-la complètement, puis relance « fs-cli app-refresh ».'); return 1; }
  try { installPendingSkills({ thirdParty }); } catch {}
  return (await ctl.start()) ? 0 : 1;
}

/**
 * Raccourci « Revenir à Claude officiel » recréé s'il manque, quand l'app est branchée (démarrage de la passerelle installé) :
 * pour ceux qui ont installé avant qu'il existe. Lancé par la passerelle à son démarrage (après fs-cli update, elle tourne
 * déjà avec le nouveau code). Sans droits administrateur. → true si créé
 */
export async function ensureRestoreShortcut() {
  if (!SUPPORTED.includes(PLAT)) return false;
  const cliJs = fileURLToPath(new URL('../cli.js', import.meta.url));
  if (!isWin) {
    const up = X.userPaths(PLAT);
    if (!fs.existsSync(up.startup) || fs.existsSync(up.restore)) return false;
    // realNode : chemin stable de Node (Homebrew : opt/node, pas Cellar/<version>, qui disparaît à « brew upgrade node »)
    try { writeRestorePosix({ target: realNode(), args: [cliJs, 'app-uninstall', '--pause'] }); return true; } catch { return false; }
  }
  const { startupDir, programsDir } = A.shortcutDirs();
  if (!fs.existsSync(path.join(startupDir, A.STARTUP_NAME)) || fs.existsSync(path.join(programsDir, A.RESTORE_NAME))) return false;
  const r = await powershell(A.restoreShortcutScript({ programsDir, restore: { target: process.execPath, args: [cliJs, 'app-uninstall', '--pause'] }, workDir: os.homedir() }), { timeout: 60_000 });
  return /ok/.test(r.stdout);
}

export async function runAppUninstall() {
  if (!SUPPORTED.includes(PLAT)) { err('Windows, macOS ou Linux seulement.'); return 1; }
  const plan = A.planInstall({ fsHome: HOME_DIR, node: process.execPath, cliJs: 'cli.js', token: '', version: '0', claudeModels: [], platform: PLAT });
  out(`Retour à l'app Claude officielle (${isWin ? 'Windows va te demander l\'accord administrateur' : 'ton mot de passe administrateur va être demandé'})…`);
  const resultFile = path.join(HOME_DIR, 'claude-app', 'resultat-desinstallation.txt');
  try { fs.rmSync(resultFile, { force: true }); } catch {}
  const r = isWin
    ? await elevated(A.elevatedUninstallScript({ backupFile: plan.backupFile, programDir: plan.programDir, resultFile }), 'desinstallation-admin')
    : await elevatedPosix(X.uninstallScript({ platform: PLAT, backupFile: plan.backupFile, programDir: plan.programDir, resultFile }), 'desinstallation-admin');
  if (r === 'refusé') { err('Accord administrateur refusé (ou fenêtre d\'accord laissée sans réponse 2 minutes) : rien n\'a été changé. Relance la commande et clique « Oui ».'); return 1; }
  const res = readResult(resultFile);
  if (res !== 'ok') { err(`Réglages non retirés (${res}).`); return 1; }
  const thirdParty = appDirs().thirdParty;
  if (isWin) {
    const { startupDir, programsDir } = A.shortcutDirs();
    for (const f of [path.join(startupDir, A.STARTUP_NAME), path.join(programsDir, A.REFRESH_NAME), path.join(programsDir, A.RESTORE_NAME)]) { try { fs.rmSync(f, { force: true }); } catch {} }
    // passerelle de l'app arrêtée (celle lancée par l'installation, sur son port)
    await stopAppGateway(A.appPort());
    const lockfile = path.join(thirdParty, 'lockfile');
    await runRefreshScript('stop', { lockfile: fs.existsSync(lockfile) ? lockfile : '' });
    await runRefreshScript('start', { args: '' });
  } else {
    await removeStartupPosix();
    try { fs.rmSync(X.userPaths(PLAT).restore, { force: true }); } catch {}
    const ctl = X.appControl(PLAT);
    await ctl.quit(thirdParty);
    await ctl.start();
  }
  out('Fait : l\'app Claude est redevenue l\'app officielle (reconnecte-toi avec ton compte Claude si elle le demande).');
  out('Tes conversations Claude d\'avant sont là, intactes : l\'app range celles de France Student dans un dossier à part, jamais mélangé.');
  out('Rien n\'a été supprimé (ni tes conversations France Student, ni sur le site). Pour revenir à France Student : fs-cli app-install');
  return 0;
}
