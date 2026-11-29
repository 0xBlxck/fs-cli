// Commandes « fs-cli app-install », « fs-cli app-refresh » et « fs-cli app-uninstall » (Windows) : voir src/appinstall.js.

import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { HOME_DIR } from './config.js';
import * as A from './appinstall.js';
import { appDirs, skillsPluginDirs, installAppSkills, addDesktopMcp, claudeCodeMcp } from './claudeapp.js';
import { runRefreshScript, APP_ID } from './apprefresh.js';
import { appRunning } from './appsync.js';

const out = s => process.stdout.write(s + '\n');
const err = s => process.stderr.write(s + '\n');

function powershell(script, { file = null, timeout = 10 * 60_000 } = {}) {
  return new Promise(resolve => {
    const args = file ? ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file]
      : ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')];
    execFile('powershell.exe', args, { windowsHide: true, timeout, encoding: 'utf8' }, (e, stdout, stderr) => resolve({ ok: !e, stdout: String(stdout || ''), stderr: String(stderr || '') }));
  });
}

/** lance un script avec les droits administrateur : il est écrit dans un fichier (trop long pour une ligne de commande) */
async function elevated(script, name) {
  const dir = path.join(HOME_DIR, 'claude-app');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}.ps1`);
  fs.writeFileSync(file, '﻿' + script, 'utf8');
  const runner = `try { $p = Start-Process powershell.exe -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList '-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File','"${file.replace(/'/g, "''")}"'; "code=$($p.ExitCode)" } catch { "refusé" }`;
  const r = await powershell(runner);
  try { fs.rmSync(file, { force: true }); } catch {}
  return /refusé/.test(r.stdout) ? 'refusé' : 'lancé';
}

const portOpen = port => new Promise(resolve => {
  const s = net.connect({ host: '127.0.0.1', port }, () => { s.destroy(); resolve(true); });
  s.on('error', () => resolve(false));
  s.setTimeout(1500, () => { s.destroy(); resolve(false); });
});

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

/** liste JSON actuelle d'un réglage de l'app (inferenceModels, allowedPluginMarketplaces) ; [] si aucune */
async function currentPolicyList(name) {
  const r = await powershell(`try { (Get-ItemProperty 'HKLM:\\SOFTWARE\\Policies\\Claude' -ErrorAction Stop).${name} } catch { '' }`);
  try { const j = JSON.parse(r.stdout.trim() || '[]'); return Array.isArray(j) ? j : []; } catch { return []; }
}
const currentModels = () => currentPolicyList('inferenceModels');
/** noms de modèles définis par l'utilisateur dans son fichier d'alias local (claude-app/model-aliases.json) */
function userAliases() {
  try { const j = JSON.parse(fs.readFileSync(path.join(HOME_DIR, 'claude-app', 'model-aliases.json'), 'utf8')); return Object.keys(j || {}); } catch { return []; }
}

async function appPresent() {
  const r = await powershell(`(Get-StartApps | Where-Object { $_.AppID -eq '${APP_ID}' } | Measure-Object).Count`);
  return Number(r.stdout.trim()) > 0;
}

export async function runAppInstall() {
  if (process.platform !== 'win32') { err('L\'installation dans l\'app Claude est pour Windows pour l\'instant.'); return 1; }
  const api = await import('./api.js');
  const { gatewayToken } = await import('./gateway/launch.js');
  out('Installation de France Student dans l\'app Claude…');
  if (!(await appPresent())) { err('L\'app Claude de bureau n\'est pas installée (https://claude.ai/download), installe-la puis relance cette commande.'); return 1; }
  const ping = await api.requestJson('GET', '/chats?limit=1');
  if (ping.status !== 200) { err('Pas de session France Student valide : lance « fs-cli --login » puis relance cette commande.'); return 1; }
  const agents = await api.fetchAgentsFull().catch(() => null);
  const token = gatewayToken(path.join(HOME_DIR, 'gateway', 'token'));
  const version = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
  const cliJs = fileURLToPath(new URL('../cli.js', import.meta.url));
  const plan = A.planInstall({ fsHome: HOME_DIR, node: process.execPath, cliJs, token, version,
    claudeModels: A.keepUserModels(A.claudeModelsFrom(Array.isArray(agents) ? agents : agents?.data || []), await currentModels(), userAliases()),
    marketplaces: await currentPolicyList('allowedPluginMarketplaces') });
  fs.mkdirSync(path.dirname(plan.backupFile), { recursive: true });

  // 1. réglages de l'app + programme de ligne d'état (un accord administrateur)
  out('1/5 Réglages de l\'app (Windows va te demander l\'accord administrateur)…');
  const resultFile = path.join(HOME_DIR, 'claude-app', 'resultat-installation.txt');
  try { fs.rmSync(resultFile, { force: true }); } catch {}
  if ((await elevated(A.elevatedInstallScript({ ...plan, resultFile }), 'installation-admin')) === 'refusé') { err('Accord administrateur refusé : rien n\'a été changé.'); return 1; }
  const res = fs.existsSync(resultFile) ? fs.readFileSync(resultFile, 'utf8').replace(/^﻿/, '').trim() : 'pas de résultat';
  if (res !== 'ok') { err(`Réglages non écrits (${res}). Rien d'autre n'a été changé.`); return 1; }

  // 2. passerelle au démarrage de Windows + raccourci de rafraîchissement, puis passerelle lancée tout de suite
  out('2/5 Passerelle au démarrage de Windows et raccourci Ctrl+Alt+R…');
  const sc = await powershell(A.shortcutsScript({ ...A.shortcutDirs(), gateway: plan.gateway, refresh: plan.refresh, restore: plan.restore, workDir: os.homedir() }));
  if (!/ok/.test(sc.stdout)) err(`  raccourcis non créés : ${sc.stderr.trim().split('\n')[0] || 'erreur inconnue'}`);
  // lancée comme le raccourci (Start-Process) : lancée directement par Node, elle s'arrêtait avec l'installation (vu en vrai)
  let gatewayUp = await portOpen(A.APP_PORT);
  if (!gatewayUp) {
    const q = s => `'${String(s).replace(/'/g, "''")}'`;
    const args = plan.gateway.args.map(a => (/[\s"]/.test(a) ? `"${a}"` : a)).join(' ');
    await powershell(`Start-Process -FilePath ${q(plan.gateway.target)} -ArgumentList ${q(args)} -WorkingDirectory ${q(os.homedir())} -WindowStyle Hidden`);
    for (let i = 0; i < 30 && !gatewayUp; i++) { await new Promise(r => setTimeout(r, 500)); gatewayUp = await portOpen(A.APP_PORT); }
  }

  // 3. connecteurs locaux (ceux de Claude Code) dans l'app
  out('3/5 Connecteurs…');
  const thirdParty = appDirs().thirdParty;
  const mcp = addDesktopMcp(path.join(thirdParty, 'claude_desktop_config.json'), claudeCodeMcp(path.join(os.homedir(), '.claude.json')), { exclude: ['france-student'] });

  // 4. l'app relancée pour prendre les réglages ; skills rangés pendant qu'elle est fermée
  out('4/5 Relance de l\'app et installation des skills…');
  const lockfile = path.join(thirdParty, 'lockfile');
  await runRefreshScript('stop', { lockfile: fs.existsSync(lockfile) ? lockfile : '' });
  const sk = installSkillsNow({ thirdParty });
  await runRefreshScript('start', { args: '' });

  out('5/5 Terminé.');
  out('');
  out(`  App Claude → passerelle France Student ${plan.url} ${gatewayUp ? '(en marche)' : '(PAS démarrée : redémarre Windows ou lance le raccourci « FS-CLI passerelle » du dossier Démarrage)'}`);
  out(`  Modèles du sélecteur : ${JSON.parse(plan.values.inferenceModels || '[]').map(m => m.labelOverride).join(', ')} (GPT et autres : /fs-modele)`);
  out(`  Connecteurs ajoutés : ${mcp.added.length ? mcp.added.join(', ') : 'aucun nouveau'}${mcp.remote.length ? ` · à connecter dans l'app : ${mcp.remote.join(', ')}` : ''}`);
  out(`  Skills : ${sk.done ? `${sk.added} ajoutés, ${sk.updated} mis à jour` : `installés dès que possible (${sk.why})`}`);
  out('  Tes conversations France Student arrivent dans la barre de gauche (synchro chaque minute).');
  out(`  Raccourci ${A.REFRESH_HOTKEY.replace(/\+/g, '+')} : synchronise et relance l'app tout de suite.`);
  out('  Retour à l\'app officielle : fs-cli app-uninstall');
  return 0;
}

/** Ctrl+Alt+R : synchro tout de suite, puis l'app relancée (fenêtre affichée) */
export async function runAppRefresh() {
  if (process.platform !== 'win32') return 1;
  const api = await import('./api.js');
  const { syncOnce } = await import('./appsync.js');
  const thirdParty = appDirs().thirdParty;
  try {
    await syncOnce({ listChats: async () => (await api.allChatsDeep()) || [], listProjects: () => api.listFsProjects(), fetchChat: id => api.fetchChat(id) },
      { thirdParty, fsHome: HOME_DIR });
  } catch {}
  const lockfile = path.join(thirdParty, 'lockfile');
  await runRefreshScript('stop', { lockfile: fs.existsSync(lockfile) ? lockfile : '' });
  try { installPendingSkills({ thirdParty }); } catch {}
  const r = await runRefreshScript('start', { args: '' });
  return r?.restarted ? 0 : 1;
}

/**
 * Raccourci « Revenir à Claude officiel » du menu Démarrer recréé s'il manque, quand l'app est branchée (raccourci de la
 * passerelle présent) : pour ceux qui ont installé avant qu'il existe. Lancé par la passerelle à son démarrage (après
 * fs-cli update, elle tourne déjà avec le nouveau code). Sans droits administrateur. → true si créé
 */
export async function ensureRestoreShortcut() {
  if (process.platform !== 'win32') return false;
  const { startupDir, programsDir } = A.shortcutDirs();
  if (!fs.existsSync(path.join(startupDir, A.STARTUP_NAME)) || fs.existsSync(path.join(programsDir, A.RESTORE_NAME))) return false;
  const cliJs = fileURLToPath(new URL('../cli.js', import.meta.url));
  const r = await powershell(A.restoreShortcutScript({ programsDir, restore: { target: process.execPath, args: [cliJs, 'app-uninstall', '--pause'] }, workDir: os.homedir() }), { timeout: 60_000 });
  return /ok/.test(r.stdout);
}

export async function runAppUninstall() {
  if (process.platform !== 'win32') { err('Windows seulement.'); return 1; }
  const plan = A.planInstall({ fsHome: HOME_DIR, node: process.execPath, cliJs: 'cli.js', token: '', version: '0', claudeModels: [] });
  out('Retour à l\'app Claude officielle (Windows va te demander l\'accord administrateur)…');
  const resultFile = path.join(HOME_DIR, 'claude-app', 'resultat-desinstallation.txt');
  try { fs.rmSync(resultFile, { force: true }); } catch {}
  if ((await elevated(A.elevatedUninstallScript({ backupFile: plan.backupFile, programDir: plan.programDir, resultFile }), 'desinstallation-admin')) === 'refusé') { err('Accord administrateur refusé : rien n\'a été changé.'); return 1; }
  const res = fs.existsSync(resultFile) ? fs.readFileSync(resultFile, 'utf8').replace(/^﻿/, '').trim() : 'pas de résultat';
  if (res !== 'ok') { err(`Réglages non retirés (${res}).`); return 1; }
  const { startupDir, programsDir } = A.shortcutDirs();
  for (const f of [path.join(startupDir, A.STARTUP_NAME), path.join(programsDir, A.REFRESH_NAME), path.join(programsDir, A.RESTORE_NAME)]) { try { fs.rmSync(f, { force: true }); } catch {} }
  // passerelle de l'app arrêtée (celle lancée par l'installation, sur son port)
  await powershell(`Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like '*gateway*--fs-port ${A.APP_PORT}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`);
  const thirdParty = appDirs().thirdParty;
  const lockfile = path.join(thirdParty, 'lockfile');
  await runRefreshScript('stop', { lockfile: fs.existsSync(lockfile) ? lockfile : '' });
  await runRefreshScript('start', { args: '' });
  out('Fait : l\'app Claude est redevenue l\'app officielle (reconnecte-toi avec ton compte Claude si elle le demande).');
  out('Tes conversations Claude d\'avant sont là, intactes : l\'app range celles de France Student dans un dossier à part, jamais mélangé.');
  out('Rien n\'a été supprimé (ni tes conversations France Student, ni sur le site). Pour revenir à France Student : fs-cli app-install');
  return 0;
}
