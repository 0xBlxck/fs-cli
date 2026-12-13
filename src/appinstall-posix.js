// Installation de France Student dans l'app Claude sur macOS (Apple Silicon et Intel) et Linux : le pendant de appinstall.js
// (Windows). L'app lit ses réglages gérés dans « un fichier que seul un administrateur peut écrire » (message de l'app) :
//   macOS : /Library/Managed Preferences/com.anthropic.claudefordesktop.plist (profil au niveau de l'appareil, lu avec plutil) ;
//   Linux : /etc/claude-desktop/managed-settings.json.
// Un seul accord administrateur (fenêtre de mot de passe macOS, pkexec ou sudo sur Linux) ; les réglages d'avant sont
// sauvegardés pour le retour arrière. La passerelle démarre à l'ouverture de session (LaunchAgent macOS, service utilisateur
// systemd ou démarrage automatique XDG sur Linux). Rien n'est caché : fichiers texte, chemins connus.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';

export const BUNDLE_ID = 'com.anthropic.claudefordesktop';
export const POLICY_FILE = Object.freeze({ darwin: `/Library/Managed Preferences/${BUNDLE_ID}.plist`, linux: '/etc/claude-desktop/managed-settings.json' });
export const AGENT_LABEL = 'org.fs-cli.gateway';                 // LaunchAgent macOS
export const UNIT_NAME = 'fs-cli-gateway';                       // service utilisateur systemd / entrée de démarrage XDG
export const RESTORE_BASENAME = 'Revenir à Claude officiel (FS-CLI)';
/** nom du programme Linux de l'app (paquet officiel) ; macOS : l'app est lancée par son identifiant de bundle */
export const LINUX_PROGRAM = 'claude-desktop';

const sh = s => `'${String(s).replace(/'/g, "'\\''")}'`;
const xml = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** valeur JSON → élément plist (chaîne, nombre, booléen, tableau, dictionnaire) */
function plistValue(v, ind) {
  if (v === null || v === undefined) return `${ind}<string></string>`;
  if (typeof v === 'boolean') return `${ind}<${v}/>`;
  if (typeof v === 'number') return Number.isInteger(v) ? `${ind}<integer>${v}</integer>` : `${ind}<real>${v}</real>`;
  if (typeof v === 'string') return `${ind}<string>${xml(v)}</string>`;
  if (Array.isArray(v)) return `${ind}<array>\n${v.map(x => plistValue(x, ind + '  ')).join('\n')}\n${ind}</array>`;
  return `${ind}<dict>\n${Object.entries(v).map(([k, x]) => `${ind}  <key>${xml(k)}</key>\n${plistValue(x, ind + '  ')}`).join('\n')}\n${ind}</dict>`;
}

/** plist XML d'un objet { clé: valeur } */
export function plistXml(obj) {
  return '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n'
    + `<plist version="1.0">\n${plistValue(obj, '')}\n</plist>\n`;
}

/**
 * Valeurs des réglages (policyValues : du texte, JSON pour les objets) → objet à écrire. native : les textes JSON redeviennent
 * des objets (format naturel d'un fichier JSON ou d'un profil) ; sinon tout reste du texte, comme dans le registre Windows.
 */
export function policyObject(values, { native = true } = {}) {
  if (!native) return { ...values };
  const out = {};
  for (const [k, v] of Object.entries(values)) {
    if (typeof v === 'string' && /^\s*[[{]/.test(v)) { try { out[k] = JSON.parse(v); continue; } catch {} }
    // réglages booléens et numériques : vrais <true/> et <integer> dans un profil macOS (un profil n'y met pas de texte ; l'app
    // accepte le vrai type dans tous les cas, le texte « true » peut-être pas : audit macOS du 13/12)
    if (TYPED_KEYS.has(k) && typeof v === 'string' && /^(true|false|-?\d+)$/.test(v.trim())) { out[k] = JSON.parse(v.trim()); continue; }
    out[k] = v;
  }
  return out;
}
/** réglages de l'app de type booléen ou nombre (écrits en texte dans le registre Windows, comme le veut le registre) */
const TYPED_KEYS = new Set(['disableDeploymentModeChooser', 'isDesktopExtensionEnabled', 'mcpToolTimeoutSec']);

/** texte du fichier de réglages gérés pour la plateforme */
export function policyText(platform, values, opts) {
  const obj = policyObject(values, opts);
  return platform === 'darwin' ? plistXml(obj) : JSON.stringify(obj, null, 2) + '\n';
}

/**
 * Script bash lancé avec les droits administrateur : sauvegarde des réglages d'avant (une seule fois : la 1re sauvegarde est
 * gardée), fichier de réglages écrit, programme de ligne d'état copié dans programDir, résultat dans resultFile. Les fichiers
 * créés dans le dossier de l'utilisateur lui sont rendus (owner).
 */
export function installScript({ platform, values, backupFile, files, programDir, resultFile, owner = os.userInfo().username, native }) {
  const policy = POLICY_FILE[platform];
  const text = policyText(platform, values, { native });
  // v : variable du script ($RESULT, $BACKUP), entre guillemets doubles pour qu'elle soit remplacée (entre apostrophes, chown
  // visait le fichier « $RESULT » lui-même : les fichiers restaient à root dans ~/.fs-cli, vu à l'audit macOS du 13/12)
  const own = v => `chown ${sh(owner)} "${v}" 2>/dev/null || true`;
  return `#!/bin/bash
set -u
POLICY=${sh(policy)}
BACKUP=${sh(backupFile)}
RESULT=${sh(resultFile)}
mkdir -p "$(dirname "$RESULT")" "$(dirname "$BACKUP")" 2>/dev/null
{
  set -e
  if [ -f "$POLICY" ] && [ ! -f "$BACKUP" ] && ! grep -Eq 'fs-cli-|http://(127\\.0\\.0\\.1|localhost):' "$POLICY"; then cp -p "$POLICY" "$BACKUP"; ${own('$BACKUP')}; fi
  mkdir -p "$(dirname "$POLICY")"
  TMP="$POLICY.fs-cli-tmp"
  cat > "$TMP" <<'FS_CLI_POLICY_EOF'
${text.replace(/\n$/, '')}
FS_CLI_POLICY_EOF
${platform === 'darwin' ? '  /usr/bin/plutil -lint -s "$TMP"\n' : ''}  chown root:${platform === 'darwin' ? 'wheel' : 'root'} "$TMP"
  chmod 644 "$TMP"
  mv -f "$TMP" "$POLICY"
${platform === 'darwin' ? '  killall cfprefsd 2>/dev/null || true\n' : ''}  mkdir -p ${sh(programDir)}
${files.map(f => `  cp -f ${sh(f.from)} ${sh(f.to)}\n  chmod 755 ${sh(f.to)}`).join('\n')}
  printf 'ok\\n' > "$RESULT"
} 2> "$RESULT.err" || { printf 'erreur : %s\\n' "$(tail -n 3 "$RESULT.err" | tr '\\n' ' ')" > "$RESULT"; }
rm -f "$RESULT.err" 2>/dev/null
${own('$RESULT')}
`;
}

/** retour arrière (droits administrateur) : réglages retirés (ceux d'avant remis s'il y en avait), programme supprimé */
export function uninstallScript({ platform, backupFile, programDir, resultFile, owner = os.userInfo().username }) {
  const policy = POLICY_FILE[platform];
  return `#!/bin/bash
set -u
POLICY=${sh(policy)}
BACKUP=${sh(backupFile)}
RESULT=${sh(resultFile)}
mkdir -p "$(dirname "$RESULT")" 2>/dev/null
{
  set -e
  rm -f "$POLICY"
  if [ -f "$BACKUP" ] && ! grep -Eq 'fs-cli-|http://(127\\.0\\.0\\.1|localhost):' "$BACKUP"; then cp -p "$BACKUP" "$POLICY"; chown root:${platform === 'darwin' ? 'wheel' : 'root'} "$POLICY"; chmod 644 "$POLICY"; fi
${platform === 'darwin' ? '  killall cfprefsd 2>/dev/null || true\n' : ''}  rm -rf ${sh(programDir)}
  printf 'ok\\n' > "$RESULT"
} 2> "$RESULT.err" || { printf 'erreur : %s\\n' "$(tail -n 3 "$RESULT.err" | tr '\\n' ' ')" > "$RESULT"; }
rm -f "$RESULT.err" 2>/dev/null
chown ${sh(owner)} "$RESULT" 2>/dev/null || true
`;
}

/**
 * Commande qui lance un script avec les droits administrateur : macOS → fenêtre de mot de passe du système (osascript) ;
 * Linux → pkexec (fenêtre du bureau) s'il existe et qu'un affichage est là, sinon sudo dans le terminal.
 */
export function elevateCommand(platform, scriptFile, { env = process.env, hasPkexec = null } = {}) {
  if (platform === 'darwin') {
    const inner = `/bin/bash ${sh(scriptFile)}`.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    return { cmd: 'osascript', args: ['-e', `do shell script "${inner}" with administrator privileges`], interactive: false };
  }
  const gui = !!(env.DISPLAY || env.WAYLAND_DISPLAY);
  const pk = hasPkexec ?? ['/usr/bin/pkexec', '/bin/pkexec'].some(p => fs.existsSync(p));
  return gui && pk ? { cmd: 'pkexec', args: ['/bin/bash', scriptFile], interactive: false } : { cmd: 'sudo', args: ['/bin/bash', scriptFile], interactive: true };
}

// ── Démarrage de la passerelle à l'ouverture de session ──────────────────────────────────────────────────────────────

/**
 * PATH du service (launchd et systemd ne lisent pas le profil du shell) : le dossier du Node qui lance la passerelle EN PREMIER
 * (nvm, fnm, volta, Homebrew : sinon npm de la mise à jour automatique et npx des connecteurs étaient introuvables, ou un
 * vieux /usr/local/bin/npm passait avant ; audit macOS du 13/12), puis ~/.local/bin (uvx), Homebrew et le système.
 */
export function servicePath(node, { home = os.homedir(), platform = process.platform } = {}) {
  const dirs = [node ? path.posix.dirname(String(node)) : null, path.posix.join(home, '.local', 'bin'),
    ...(platform === 'darwin' ? ['/opt/homebrew/bin', '/usr/local/bin'] : ['/usr/local/bin']), '/usr/bin', '/bin', '/usr/sbin', '/sbin'];
  return [...new Set(dirs.filter(Boolean))].join(':');
}

/** LaunchAgent macOS (~/Library/LaunchAgents/org.fs-cli.gateway.plist) : la passerelle, relancée si elle s'arrête */
export function launchAgentPlist({ node, cliJs, port, workDir, logFile, label = AGENT_LABEL, home = os.homedir() }) {
  return plistXml({
    Label: label,
    ProgramArguments: [node, cliJs, 'gateway', '--fs-port', String(port)],
    WorkingDirectory: workDir,
    RunAtLoad: true,
    KeepAlive: { SuccessfulExit: false },
    // sortie normale (bannière avec le jeton local, une ligne par demande) jetée : ce fichier n'était jamais vidé ; le journal
    // de la passerelle est ~/.fs-cli/gateway/gateway.log (tourné), les erreurs restent ici
    StandardOutPath: '/dev/null',
    StandardErrorPath: logFile,
    EnvironmentVariables: { PATH: servicePath(node, { home, platform: 'darwin' }) },
  });
}

/** service utilisateur systemd (~/.config/systemd/user/fs-cli-gateway.service) */
export function systemdUnit({ node, cliJs, port, workDir, home = os.homedir() }) {
  return `[Unit]
Description=Passerelle France Student pour l'app Claude (FS-CLI)
After=network-online.target

[Service]
Type=simple
ExecStart=${sh(node)} ${sh(cliJs)} gateway --fs-port ${port}
WorkingDirectory=${workDir}
Environment="PATH=${servicePath(node, { home, platform: 'linux' })}"
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
`;
}

/** entrée de démarrage automatique XDG (~/.config/autostart/fs-cli-gateway.desktop) : quand systemd --user n'est pas là */
export function autostartDesktop({ node, cliJs, port }) {
  return `[Desktop Entry]
Type=Application
Name=FS-CLI passerelle (app Claude)
Comment=Passerelle France Student pour l'app Claude
Exec=${sh(node)} ${sh(cliJs)} gateway --fs-port ${port}
Terminal=false
X-GNOME-Autostart-enabled=true
`;
}

/** fichiers de démarrage et de retour pour la plateforme (chemins dans le dossier de l'utilisateur) */
export function userPaths(platform, { home = os.homedir(), env = process.env } = {}) {
  if (platform === 'darwin') {
    return {
      startup: path.join(home, 'Library', 'LaunchAgents', `${AGENT_LABEL}.plist`),
      restore: path.join(home, 'Applications', 'FS-CLI', `${RESTORE_BASENAME}.command`),
      logFile: path.join(home, 'Library', 'Logs', 'fs-cli-gateway.log'),
    };
  }
  const config = env.XDG_CONFIG_HOME || path.join(home, '.config');
  const data = env.XDG_DATA_HOME || path.join(home, '.local', 'share');
  return {
    startup: path.join(config, 'systemd', 'user', `${UNIT_NAME}.service`),
    autostart: path.join(config, 'autostart', `${UNIT_NAME}.desktop`),
    restore: path.join(data, 'applications', 'fs-cli-revenir-claude-officiel.desktop'),
    logFile: path.join(home, '.fs-cli', 'gateway', 'gateway-service.log'),
  };
}

/** « Revenir à Claude officiel » : fichier .command (macOS, s'ouvre dans le Terminal) ou lanceur .desktop (Linux, dans un terminal) */
export function restoreLauncher(platform, { node, cliJs }) {
  if (platform === 'darwin') {
    return `#!/bin/bash
# Remet l'app Claude officielle, avec tes conversations Claude d'avant (FS-CLI). Double-clic : s'ouvre dans le Terminal.
cd "$HOME"
exec ${sh(node)} ${sh(cliJs)} app-uninstall --pause
`;
  }
  return `[Desktop Entry]
Type=Application
Name=${RESTORE_BASENAME}
Comment=Remet l'app Claude officielle, avec tes conversations Claude d'avant (FS-CLI)
Exec=${sh(node)} ${sh(cliJs)} app-uninstall --pause
Terminal=true
Categories=Utility;
`;
}

// ── L'app elle-même : présente ? ouverte ? la quitter, la relancer ───────────────────────────────────────────────────

const run = (cmd, args, opts = {}) => new Promise(resolve => {
  execFile(cmd, args, { timeout: 20_000, encoding: 'utf8', ...opts }, (e, stdout, stderr) => resolve({ ok: !e, stdout: String(stdout || ''), stderr: String(stderr || '') }));
});

/**
 * L'instance « France Student » de l'app tourne ? Electron tient dans son dossier de données un lien « SingletonLock » vers
 * « machine-pid » : le pid est vivant → l'app est ouverte. (Le verrou Windows « lockfile » n'existe pas ainsi sur POSIX.)
 */
export function appRunningPosix(thirdParty, { readlink = fs.readlinkSync, alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } } } = {}) {
  try {
    const target = readlink(path.join(thirdParty, 'SingletonLock'));
    const pid = Number(String(target).split('-').pop());
    return Number.isInteger(pid) && pid > 0 && alive(pid);
  } catch { return false; }
}

/** pids vivants des instances de l'app d'après le lien « SingletonLock » de chaque dossier de données (sans doublon) */
export function runningPids(dataDirs, { readlink = fs.readlinkSync, alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } } } = {}) {
  const out = [];
  for (const d of dataDirs) {
    try {
      const pid = Number(String(readlink(path.join(d, 'SingletonLock'))).split('-').pop());
      if (Number.isInteger(pid) && pid > 0 && !out.includes(pid) && alive(pid)) out.push(pid);
    } catch {}
  }
  return out;
}

/** candidats du programme Linux de l'app */
export function linuxAppCandidates({ env = process.env, home = os.homedir() } = {}) {
  const fromPath = (env.PATH || '').split(':').filter(Boolean).map(d => path.join(d, LINUX_PROGRAM));
  return [...fromPath, `/usr/bin/${LINUX_PROGRAM}`, `/usr/local/bin/${LINUX_PROGRAM}`, `/opt/Claude/${LINUX_PROGRAM}`, `/opt/claude-desktop/${LINUX_PROGRAM}`, path.join(home, '.local', 'bin', LINUX_PROGRAM)];
}

/** pilotage de l'app pour la plateforme : present(), running(thirdParty), quit(thirdParty), start({ hidden }) */
export function appControl(platform, { home = os.homedir(), env = process.env } = {}) {
  if (platform === 'darwin') {
    const apps = ['/Applications/Claude.app', path.join(home, 'Applications', 'Claude.app')];
    return {
      async present() {
        if (apps.some(p => fs.existsSync(p))) return true;
        const r = await run('mdfind', [`kMDItemCFBundleIdentifier == "${BUNDLE_ID}"`]);
        return r.ok && r.stdout.trim().length > 0;
      },
      running: tp => appRunningPosix(tp),
      /** quitte l'app (quelle que soit son instance : officielle ou France Student, même binaire) et attend sa fin */
      async quit(tp) {
        const anyRunning = async () => appRunningPosix(tp) || (await run('pgrep', ['-x', 'Claude'])).ok;
        if (!(await anyRunning())) return true;
        await run('osascript', ['-e', `tell application id "${BUNDLE_ID}" to quit`]);
        for (let i = 0; i < 40 && (await anyRunning()); i++) await new Promise(r => setTimeout(r, 250));
        // « quit » par AppleScript demande l'autorisation « Automatisation » (Terminal souhaite contrôler Claude) : refusée ou
        // laissée sans réponse, l'app restait ouverte et ne relisait jamais ses réglages. Repli : fin demandée au processus
        // (SIGTERM : Electron se ferme proprement), comme sous Linux.
        if (await anyRunning()) {
          const pids = new Set(runningPids([tp, path.join(home, 'Library', 'Application Support', 'Claude')]));
          for (const l of (await run('pgrep', ['-x', 'Claude'])).stdout.split('\n')) { const n = Number(l.trim()); if (Number.isInteger(n) && n > 0) pids.add(n); }
          for (const pid of pids) { try { process.kill(pid, 'SIGTERM'); } catch {} }
          for (let i = 0; i < 40 && (await anyRunning()); i++) await new Promise(r => setTimeout(r, 250));
        }
        return !(await anyRunning());
      },
      async start({ hidden = false } = {}) {
        const r = await run('open', [...(hidden ? ['-g', '-j'] : []), '-b', BUNDLE_ID, ...(hidden ? ['--args', '--startup'] : [])]);
        return r.ok;
      },
    };
  }
  const program = () => linuxAppCandidates({ env, home }).find(p => { try { return fs.statSync(p).isFile(); } catch { return false; } }) || null;
  const config = env.XDG_CONFIG_HOME || path.join(home, '.config');
  // l'app tourne sous l'un de ses dossiers de données : France Student (Claude-3p) ou officiel (Claude) : vu en vrai, une app
  // ouverte en mode officiel n'était jamais fermée, la « relance » ne faisait que la remettre au premier plan, sans relire ses réglages
  const dirs = tp => [...new Set([tp, path.join(config, 'Claude'), path.join(config, 'Claude-Data')])];
  return {
    async present() { return !!program() || fs.existsSync(path.join(config, 'Claude')); },
    running: tp => appRunningPosix(tp),
    async quit(tp) {
      const pids = runningPids(dirs(tp));
      for (const pid of pids) { try { process.kill(pid, 'SIGTERM'); } catch {} }
      for (let i = 0; i < 60 && runningPids(dirs(tp)).length; i++) await new Promise(r => setTimeout(r, 250));
      return runningPids(dirs(tp)).length === 0;
    },
    async start({ hidden = false } = {}) {
      const p = program();
      if (!p) return false;
      try {
        const child = spawn(p, hidden ? ['--startup'] : [], { detached: true, stdio: 'ignore', env });
        child.unref();
        return true;
      } catch { return false; }
    },
  };
}
