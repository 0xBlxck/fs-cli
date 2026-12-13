// Vérification de mise à jour : lit seulement le numéro de version publié sur GitHub (package.json de la branche main),
// au plus une fois toutes les 12 h (cache dans ~/.fs-cli/update.json). Aucune donnée n'est envoyée.
// Désactivable : variable FS_CLI_NO_UPDATE_CHECK=1.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { verifyInstall, tagTarball } from './selfheal.js';
import { HOME_DIR, VERSION } from './config.js';

export const REPO = '0xBlxck/fs-cli';
// Windows : npm.cmd et pas npm. Un Windows neuf bloque les scripts PowerShell, donc le lanceur npm.ps1 que PowerShell choisit
// en premier (« l'exécution de scripts est désactivée sur ce système ») ; npm.cmd marche dans cmd, PowerShell et Git Bash.
export const installCmd = (platform = process.platform) => `${platform === 'win32' ? 'npm.cmd' : 'npm'} install -g https://github.com/${REPO}/archive/refs/heads/main.tar.gz`;
export const INSTALL_CMD = installCmd();
const URL_PKG = `https://raw.githubusercontent.com/${REPO}/main/package.json`;
const CACHE = () => path.join(HOME_DIR, 'update.json');
const EVERY = 12 * 3600 * 1000;

/** -1 si a < b, 0 si égales, 1 si a > b (versions x.y.z). */
export function compareVersions(a, b) {
  const pa = String(a).split('.').map(n => parseInt(n, 10) || 0), pb = String(b).split('.').map(n => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) { if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) < (pb[i] || 0) ? -1 : 1; }
  return 0;
}

/** { current, latest, newer } ; latest = null si inconnue (hors ligne…). Ne lève jamais. */
export async function checkUpdate({ force = false } = {}) {
  const out = { current: VERSION, latest: null, newer: false };
  if (process.env.FS_CLI_NO_UPDATE_CHECK === '1') return out;
  let cache = null; try { cache = JSON.parse(fs.readFileSync(CACHE(), 'utf8')); } catch {}
  if (!force && cache?.latest && Date.now() - (cache.checkedAt || 0) < EVERY) out.latest = cache.latest;
  else {
    try {
      const r = await fetch(URL_PKG, { headers: { 'User-Agent': `fs-cli/${VERSION}` }, signal: AbortSignal.timeout(4000), redirect: 'follow' });
      if (r.ok) {
        const v = String((await r.json())?.version || '');
        if (/^\d+\.\d+\.\d+$/.test(v)) {
          out.latest = v;
          try { fs.mkdirSync(HOME_DIR, { recursive: true, mode: 0o700 }); fs.writeFileSync(CACHE(), JSON.stringify({ latest: v, checkedAt: Date.now() }), { mode: 0o600 }); } catch {}
        }
      }
    } catch {}
  }
  out.newer = !!out.latest && compareVersions(out.latest, VERSION) > 0;
  return out;
}

// ── npm -g sans droits d'écriture (Mac avec le .pkg de nodejs.org, Linux avec le Node du système) ──
/** Sortie de npm qui signale un refus d'écriture (EACCES / EPERM) ? */
export function isNpmPermissionError(text) {
  return /\bE(ACCES|PERM)\b|permission denied|operation not permitted/i.test(String(text || ''));
}

/** Fichier de démarrage du shell où ajouter le PATH (zsh par défaut sur Mac). */
export function shellProfile({ platform = process.platform, shell = process.env.SHELL || '' } = {}) {
  if (/zsh$/.test(shell) || (platform === 'darwin' && !shell)) return '~/.zprofile';
  if (/bash$/.test(shell)) return platform === 'darwin' ? '~/.bash_profile' : '~/.bashrc';
  return platform === 'darwin' ? '~/.zprofile' : '~/.profile';
}

/** Commandes pour que npm -g écrive dans ~/.local (jamais sudo : il laisserait ~/.npm à root). */
export function npmPrefixFix(opts = {}) {
  const prof = shellProfile(opts);
  return [
    'mkdir -p ~/.local',
    'npm config set prefix ~/.local',
    `echo 'export PATH="$HOME/.local/bin:$PATH"' >> ${prof}`,
  ];
}

/** Explication en français d'un échec EACCES/EPERM de npm -g (lignes à afficher). null si ce n'en est pas un. */
export function npmPermissionHelp(text, opts = {}) {
  if (!isNpmPermissionError(text)) return null;
  const platform = opts.platform || process.platform;
  if (platform === 'win32') return [
    'npm n\'a pas pu remplacer les fichiers de FS-CLI (fichier verrouillé ou droits insuffisants).',
    'Ferme les autres fenêtres fs-cli et les éditeurs qui utilisent le panneau FS-CLI, puis relance :',
    `  ${INSTALL_CMD}`,
  ];
  return [
    'npm n\'a pas le droit d\'écrire dans son dossier global (il appartient à root : Node installé avec le .pkg de nodejs.org ou par le système).',
    'N\'utilise pas sudo : il laisserait des fichiers à root dans ~/.npm et casserait les prochains npm install.',
    'Fais une fois ceci pour installer les paquets globaux dans ton dossier personnel :',
    ...npmPrefixFix(opts).map(l => `  ${l}`),
    'Ouvre un nouveau terminal, puis :',
    `  ${INSTALL_CMD}`,
    'Ensuite /update marchera sans mot de passe.',
  ];
}

/** Dossier global de npm modifiable ? true / false, ou null si FS-CLI n'est pas installé avec npm -g. */
export function globalDirWritable(root, access = p => fs.accessSync(p, fs.constants.W_OK)) {
  const dir = path.dirname(path.resolve(root));
  if (path.basename(dir) !== 'node_modules') return null;
  try { access(dir); return true; } catch { return false; }
}

// ── fs-cli update : tout mettre à jour en une commande (FS-CLI, fs-cli claude, panneau des éditeurs) ──

/**
 * Met à jour FS-CLI (npm, ce qui comprend fs-cli claude et la passerelle), puis le panneau dans les éditeurs trouvés
 * (VS Code, Cursor, Antigravity…). Pas de question : c'est une commande explicite. → code de sortie (0 si tout va bien).
 * deps (tests) : { root, run(cmd, args) → { status }, check(), log(texte), platform, writable(root) }
 */
// ── installation entière ? Une mise à jour coupée en route (fichier verrouillé, antivirus, passerelle en marche pendant
// npm sous Windows) peut laisser des fichiers de deux versions : vu le 03/12, recover.js de la 3.63.3 avec un native.js
// plus ancien → « The requested module '../native.js' does not provide an export named 'normQuotes' », passerelle morte.
export { MODULE_MISMATCH, CORE_MODULES, verifyInstall } from './selfheal.js';
/** message pour une installation dont les fichiers ne vont pas ensemble (lignes à afficher) */
export const brokenInstallHelp = (platform = process.platform) => [
  'Installation de FS-CLI incomplète : des fichiers de deux versions différentes (mise à jour coupée en route).',
  `Pour la réparer : ferme l'app Claude, puis lance  ${installCmd(platform)}`,
  'puis  fs-cli app-diagnostic --reparer  si tu utilises l\'app Claude.',
];
/** app Claude installée par fs-cli app-install (démarrage de la passerelle installé) → { stop(), restart() } ; null sinon */
export async function realApp(platform) {
  if (platform !== 'win32') {
    if (!['darwin', 'linux'].includes(platform)) return null;
    const X = await import('./appinstall-posix.js');
    const up = X.userPaths(platform);
    const unit = fs.existsSync(up.startup), auto = !!up.autostart && fs.existsSync(up.autostart);
    if (!unit && !auto) return null;
    const A = await import('./appinstall.js');
    return {
      async restart() {
        try { (await import('./appinstall-run.js')).markSkillsPending(); } catch {}
        const uid = typeof process.getuid === 'function' ? process.getuid() : 501;
        if (platform === 'darwin') {
          if (spawnSync('launchctl', ['kickstart', '-k', `gui/${uid}/${X.AGENT_LABEL}`], { encoding: 'utf8', timeout: 60_000 }).status === 0) return true;
          // service déchargé (bootout à la main, « Autoriser en arrière-plan » coupé puis remis…) : kickstart échoue toujours ;
          // il est rechargé depuis son fichier (audit macOS du 13/12)
          const { launchdReload } = await import('./appinstall-run.js');
          const run = (cmd, args) => { const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 60_000 }); return { ok: r.status === 0, stdout: r.stdout || '', stderr: r.stderr || '' }; };
          return (await launchdReload({ run, domain: `gui/${uid}`, label: X.AGENT_LABEL, plist: up.startup })).ok;
        }
        if (unit) return spawnSync('systemctl', ['--user', 'restart', `${X.UNIT_NAME}.service`], { encoding: 'utf8', timeout: 60_000 }).status === 0;
        // démarrage automatique XDG : la passerelle est arrêtée puis relancée détachée, d'après l'entrée de démarrage
        spawnSync('pkill', ['-f', `gateway --fs-port ${A.appPort()}( |$)`], { encoding: 'utf8', timeout: 20_000 });
        const exec = /^Exec=(.+)$/m.exec(fs.readFileSync(up.autostart, 'utf8'))?.[1] || '';
        const parts = [...exec.matchAll(/'([^']*)'|(\S+)/g)].map(m => m[1] ?? m[2]);
        if (parts.length < 2) return false;
        const child = (await import('node:child_process')).spawn(parts[0], parts.slice(1), { detached: true, stdio: 'ignore' });
        child.unref();
        return true;
      },
    };
  }
  const A = await import('./appinstall.js');
  const lnk = path.join(A.shortcutDirs().startupDir, A.STARTUP_NAME);
  if (!fs.existsSync(lnk)) return null;
  // passerelles de l'app (gardien compris) sur SON port (--port N de fs-cli app-install), pas 87870 pour 8787
  const killGateways = `Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -match 'gateway.*--fs-port[ =]"?${A.appPort()}(\\D|$)' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`;
  const ps = script => spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { encoding: 'utf8', windowsHide: true, timeout: 60_000 });
  return {
    /** arrêtée AVANT npm : ses fichiers ne bougent plus sous elle pendant la mise à jour (relancée par restart() après) */
    async stop() { return /ok/.test(String(ps(`${killGateways}\nStart-Sleep -Milliseconds 800\n'ok'`).stdout || '')); },
    async restart() {
      try { (await import('./appinstall-run.js')).markSkillsPending(); } catch {}
      const q = s => `'${String(s).replace(/'/g, "''")}'`;
      const script = `${killGateways}
Start-Sleep -Milliseconds 500
$s = (New-Object -ComObject WScript.Shell).CreateShortcut(${q(lnk)})
Start-Process -FilePath $s.TargetPath -ArgumentList $s.Arguments -WorkingDirectory $s.WorkingDirectory -WindowStyle Hidden
'ok'`;
      return /ok/.test(String(ps(script).stdout || ''));
    },
  };
}

/** lignes à afficher quand des modèles du compte manquent au sélecteur de l'app ([] si aucun) */
export function appModelsHint(missing) {
  if (!missing?.length) return [];
  return [
    `     app Claude : ${missing.length} modèle(s) de ton compte ne sont pas encore dans le sélecteur (${missing.slice(0, 6).join(', ')}).`,
    '     Pour les ajouter : fs-cli app-install   (une fenêtre demande l\'accord administrateur, puis l\'app est relancée)',
  ];
}

export async function updateAll(deps = {}) {
  const { ROOT } = await import('./config.js');
  const root = deps.root ?? ROOT;
  const log = deps.log ?? (t => process.stdout.write(t + '\n'));
  const platform = deps.platform ?? process.platform;
  // shell seulement pour npm.cmd (Windows l'exige pour un .cmd) ; Node est lancé DIRECTEMENT : par le shell, son chemin
  // « C:\Program Files\nodejs\node.exe » était coupé à l'espace (« 'C:\Program' n'est pas reconnu », vu en vrai le 19/11)
  const run = deps.run ?? ((cmd, args, { shell = false, cwd } = {}) => spawnSync(cmd, args, { stdio: 'inherit', shell, cwd, env: { ...process.env, FS_CLI_UPDATE_STEP: '1' } }));
  const exists = deps.exists ?? (p => fs.existsSync(p));
  const git = exists(path.join(root, '.git'));                     // installé depuis un clone git : git pull au lieu de npm
  const u = await (deps.check ?? (() => checkUpdate({ force: true })))().catch(() => ({}));
  if (deps.onlyIfNewer && !u?.newer) { log(`FS-CLI : déjà à jour (v${u?.current || VERSION}), rien à faire`); return 0; }
  log(u?.latest ? (u.newer ? `FS-CLI : v${u.current} → v${u.latest}` : `FS-CLI : déjà en v${u.current}, réinstallation (panneau compris)`) : 'FS-CLI : version en ligne inconnue (GitHub injoignable ?), on essaie quand même');
  // modules de l'après-npm chargés AVANT npm : sinon ce processus (ancien code) chargerait des fichiers neufs qui attendent
  // d'autres fichiers neufs → la même erreur « does not provide an export named » que la mise à jour doit éviter
  // (vu en vrai sous Linux le 03/12 : appdiag.js neuf chargé après npm → « la passerelle ne répond pas » alors qu'elle répondait)
  if (!deps.run) {
    for (const m of ['./appinstall-run.js', './appinstall.js', './appinstall-posix.js', './appdiag.js', './gateway/keeper.js', './api.js', './claudeapp.js', './apprefresh.js', './appsync.js']) {
      try { await import(m); } catch {}
    }
  }
  const app = deps.app !== undefined ? deps.app : (deps.run ? null : await realApp(platform));
  // Windows : la passerelle de l'app est arrêtée pendant npm (relancée plus bas), sinon des fichiers peuvent rester d'avant
  if (app?.stop && platform === 'win32' && !git) await app.stop().catch(() => false);
  if (git) {
    log(`1/2  FS-CLI (git pull dans ${root})…`);
    // git.exe lancé directement (pas de shell) ; cwd plutôt que « -C chemin » : le dossier peut contenir des espaces
    const r1 = run('git', ['pull', '--ff-only'], { shell: false, cwd: root });
    if (r1?.status !== 0) {
      log(`ÉCHEC : git pull n'a pas marché (fichiers modifiés dans ${root} ?). À la main, dans ce dossier : git pull`);
      return 1;
    }
  } else {
    if (platform !== 'win32' && (deps.writable ?? globalDirWritable)(root) === false) {
      for (const l of npmPermissionHelp('EACCES')) log('  ' + l);
      return 1;
    }
    log('1/2  FS-CLI et fs-cli claude (npm)…');
    const r1 = run(platform === 'win32' ? 'npm.cmd' : 'npm', ['install', '-g', INSTALL_CMD.split(' ').pop()], { shell: platform === 'win32' });
    if (r1?.status !== 0) {
      log('ÉCHEC : la mise à jour de FS-CLI n\'a pas marché. À la main : ' + installCmd(platform));
      if (app) await app.restart().catch(() => false);              // l'ancienne version, au moins, repart
      return 1;
    }
  }
  // fichiers tous de la même version ? sinon (mise à jour coupée en route) un second passage de npm, puis le message clair
  const verify = deps.verify ?? (deps.run ? null : () => verifyInstall(root));
  let v = verify ? verify() : { ok: true };
  if (!v.ok && v.mismatch && !git) {
    log('     fichiers de deux versions après npm : nouvel essai…');
    run(platform === 'win32' ? 'npm.cmd' : 'npm', ['install', '-g', INSTALL_CMD.split(' ').pop()], { shell: platform === 'win32' });
    v = verify();
  }
  // toujours pas : retour à la version d'avant (elle marchait), pour ne jamais laisser l'app sans passerelle
  if (!v.ok && !git && u?.current && verify) {
    log(`     la nouvelle version ne se charge pas (${v.error}) : retour à la v${u.current}…`);
    const back = run(platform === 'win32' ? 'npm.cmd' : 'npm', ['install', '-g', tagTarball(u.current)], { shell: platform === 'win32' });
    if (back?.status === 0 && verify().ok) {
      if (app) await app.restart().catch(() => false);
      log(`ÉCHEC de la mise à jour : FS-CLI est resté en v${u.current}, qui marche. Elle sera réessayée plus tard.`);
      return 1;
    }
  }
  if (!v.ok) {
    log(`ÉCHEC : FS-CLI ne se charge pas après la mise à jour (${v.error}).`);
    for (const l of (v.mismatch ? brokenInstallHelp(platform) : [`À la main : ${installCmd(platform)}`])) log('  ' + l);
    return 1;
  }
  log('2/2  panneau FS-CLI dans tes éditeurs (VS Code, Cursor, Antigravity…)…');
  const r2 = run(deps.node ?? process.execPath, [path.join(root, 'cli.js'), '--vscode'], { shell: false });
  // app Claude branchée sur France Student (fs-cli app-install) : passerelle relancée sur le nouveau code, skills et commandes
  // /fs-… rangés de nouveau. Rien à refaire à la main (avant : la passerelle gardait l'ancien code jusqu'au redémarrage du PC).
  if (app) {
    let ok = await app.restart().catch(() => false);
    // vraie mise à jour : la passerelle est vérifiée sur son port (démarrage automatique réparé s'il pointait vers un Node déplacé)
    if (deps.app === undefined) ok = await (await import('./appinstall-run.js')).startGatewayIfDown().catch(() => false);
    log(ok ? '     app Claude : passerelle relancée sur la nouvelle version, commandes /fs-… rafraîchies'
      : '     app Claude : la passerelle ne répond pas. Lance « fs-cli app-diagnostic --reparer »');
    const missing = deps.missingModels ? await deps.missingModels() : deps.app === undefined ? await (await import('./appinstall-run.js')).missingAppModels() : [];
    for (const l of appModelsHint(missing)) log(l);
    const noNet = deps.egressMissing ? await deps.egressMissing() : deps.app === undefined ? await (await import('./appinstall-run.js')).egressMissing() : false;
    if (noNet) log('     app Claude : le bac à sable de Cowork et Code n\'a pas d\'accès réseau (réglage d\'avant la 3.63.1). Pour le lui donner : fs-cli app-install');
  }
  // pas de ✓ / ✗ : l'invite de commandes de Windows les affiche en « ? »
  log(r2?.status === 0 ? 'Terminé : tout est à jour. Recharge la fenêtre de ton éditeur (Ctrl+Maj+P › « Reload Window ») et relance fs-cli / fs-cli claude.'
    : 'FS-CLI est à jour, mais le panneau n\'a pas pu être installé partout (voir ci-dessus). Pour le réessayer : fs-cli --vscode');
  return r2?.status === 0 ? 0 : 1;
}

// ── mise à jour automatique (passerelle de l'app au repos) : personne n'a rien à taper ──

/** mise à jour automatique permise ici ? (pas un clone git ; Linux sous systemd : le redémarrage du service tuerait la mise à jour) */
export function autoUpdateAllowed({ root, platform = process.platform, env = process.env, cfgValue, unitExists = false, writable = globalDirWritable } = {}) {
  if (env.FS_CLI_AUTO_UPDATE === '0' || env.FS_CLI_NO_UPDATE_CHECK === '1' || cfgValue === false) return false;
  if (path.basename(path.dirname(path.resolve(root))) !== 'node_modules' || fs.existsSync(path.join(root, '.git'))) return false;
  if (platform === 'linux' && unitExists) return false;
  // Mac (.pkg de nodejs.org) / Linux (Node du système) : dossier global de npm à root → jamais de sudo, pas de mise à jour seule
  if (platform !== 'win32' && writable(root) === false) return false;
  return ['win32', 'darwin', 'linux'].includes(platform);
}

/** autres FS-CLI en marche (terminal, panneau VS Code, serveur MCP) ? On ne remplace pas leurs fichiers sous eux. */
export function otherFsCliRunning({ platform = process.platform, run = spawnSync, selfPid = process.pid } = {}) {
  // Mac/Linux : la commande du terminal est le lien « …/bin/fs-cli » (ou fs-mcp), pas …/fs-cli/cli.js
  const busy = cmd => (/fs-cli[\\/]+(cli|main|mcp-cli)\.js/i.test(cmd) || /[\\/]bin[\\/]+fs-(cli|mcp)(\s|$)/.test(cmd)) && !/\b(gateway|update|app-refresh|statusline)\b/.test(cmd);
  if (platform === 'win32') {
    const r = run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | ForEach-Object { \"$($_.ProcessId)`t$($_.CommandLine)\" }"], { encoding: 'utf8', windowsHide: true, timeout: 30_000 });
    return String(r.stdout || '').split(/\r?\n/).some(l => { const [pid, ...c] = l.split('\t'); return Number(pid) !== selfPid && busy(c.join('\t')); });
  }
  const r = run('ps', ['-axo', 'pid=,command='], { encoding: 'utf8', timeout: 15_000 });
  return String(r.stdout || '').split('\n').some(l => { const m = /^\s*(\d+)\s+(.*)$/.exec(l); return m && Number(m[1]) !== selfPid && /node/.test(m[2]) && busy(m[2]); });
}

const LOCK = () => path.join(HOME_DIR, 'update.lock');
/** « fs-cli update --auto » (lancé par la passerelle) : une seule à la fois, reportée si FS-CLI sert ailleurs, rien si à jour */
export async function autoUpdateRun(deps = {}) {
  const log = deps.log ?? (t => process.stdout.write(`${new Date().toISOString()} ${t}\n`));
  try {
    const l = JSON.parse(fs.readFileSync(LOCK(), 'utf8'));
    if (Date.now() - l.at < 20 * 60_000) { log('mise à jour déjà en cours'); return 0; }
  } catch {}
  if ((deps.others ?? otherFsCliRunning)()) { log('reportée : FS-CLI est ouvert dans un terminal ou un éditeur'); return 0; }
  try { fs.writeFileSync(LOCK(), JSON.stringify({ at: Date.now(), pid: process.pid })); } catch {}
  try { return await (deps.update ?? updateAll)({ onlyIfNewer: true, log }); }
  finally { try { fs.rmSync(LOCK(), { force: true }); } catch {} }
}
