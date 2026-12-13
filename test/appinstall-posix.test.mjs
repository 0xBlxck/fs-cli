// App Claude branchée sur France Student sur macOS et Linux (src/appinstall-posix.js) : fichiers de réglages, scripts
// administrateur, démarrage de la passerelle, raccourci de retour, pilotage de l'app. Tout est vérifié sans toucher au système.
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fscli-posix-'));
process.env.FS_CLI_HOME = path.join(tmp, 'home');
const X = await import('../src/appinstall-posix.js');
const A = await import('../src/appinstall.js');

const VALUES = {
  inferenceProvider: 'gateway', inferenceGatewayBaseUrl: 'http://127.0.0.1:8787', inferenceGatewayApiKey: 'jeton',
  inferenceModels: '[{"name":"claude-opus-5-5","labelOverride":"Claude Opus 5.5","isFamilyDefault":true}]',
  sessionStatusLine: '{"command":"/usr/local/lib/fs-cli/statusline.sh"}',
  organizationAnnouncement: '{"id":"fs-cli-1","body":"a & b <c>"}',
};

test('réglages gérés : plist macOS et JSON Linux, valeurs natives (les textes JSON redeviennent des objets), caractères XML protégés', () => {
  const plist = X.policyText('darwin', VALUES);
  assert.match(plist, /^<\?xml version="1\.0" encoding="UTF-8"\?>\n<!DOCTYPE plist/);
  assert.match(plist, /<key>inferenceProvider<\/key>\n\s*<string>gateway<\/string>/);
  assert.match(plist, /<key>inferenceModels<\/key>\n\s*<array>\n\s*<dict>\n\s*<key>name<\/key>\n\s*<string>claude-opus-5-5<\/string>/);
  assert.match(plist, /<key>isFamilyDefault<\/key>\n\s*<true\/>/);
  assert.match(plist, /<string>a &amp; b &lt;c&gt;<\/string>/);
  assert.doesNotMatch(plist, /\[\{/, 'plus de texte JSON brut dans le plist');
  const json = JSON.parse(X.policyText('linux', VALUES));
  assert.equal(json.inferenceProvider, 'gateway');
  assert.deepEqual(json.inferenceModels, [{ name: 'claude-opus-5-5', labelOverride: 'Claude Opus 5.5', isFamilyDefault: true }]);
  assert.deepEqual(json.sessionStatusLine, { command: '/usr/local/lib/fs-cli/statusline.sh' });
  assert.deepEqual(Object.keys(json), Object.keys(VALUES), 'clés au premier niveau, sans enveloppe');
  const strings = JSON.parse(X.policyText('linux', VALUES, { native: false }));
  assert.equal(strings.inferenceModels, VALUES.inferenceModels, 'option : texte JSON comme dans le registre Windows');
  assert.deepEqual(X.policyObject({ a: 'pas du json {', b: '  {"k":1}' }), { a: 'pas du json {', b: { k: 1 } });
});

test('script administrateur (macOS) : sauvegarde une fois, fichier écrit root:wheel 644 via un temporaire, plutil -lint, cfprefsd relancé, programme copié exécutable, résultat rendu à l\'utilisateur', () => {
  const s = X.installScript({ platform: 'darwin', values: VALUES, backupFile: '/Users/bob/.fs-cli/claude-app/sauvegardes/avant.plist',
    files: [{ from: '/Users/bob/.fs-cli/claude-app/programme/statusline.sh', to: '/usr/local/lib/fs-cli/statusline.sh' }], programDir: '/usr/local/lib/fs-cli', resultFile: '/Users/bob/.fs-cli/claude-app/resultat.txt', owner: 'bob' });
  assert.match(s, /^#!\/bin\/bash\n/);
  assert.match(s, /POLICY='\/Library\/Managed Preferences\/com\.anthropic\.claudefordesktop\.plist'/);
  assert.match(s, /if \[ -f "\$POLICY" \] && \[ ! -f "\$BACKUP" \] && ! grep -Eq 'fs-cli-\|http:\/\/\(127[^']*' "\$POLICY"; then cp -p "\$POLICY" "\$BACKUP"; chown 'bob' "\$BACKUP"/,
    'réglages déjà posés par FS-CLI : jamais sauvegardés comme ceux d\'avant');
  assert.match(s, /cat > "\$TMP" <<'FS_CLI_POLICY_EOF'\n<\?xml version="1\.0"[\s\S]*<\/plist>\nFS_CLI_POLICY_EOF\n/);
  assert.match(s, /plutil -lint -s "\$TMP"/);
  assert.match(s, /chown root:wheel "\$TMP"\n\s*chmod 644 "\$TMP"\n\s*mv -f "\$TMP" "\$POLICY"/);
  assert.match(s, /killall cfprefsd 2>\/dev\/null \|\| true/);
  assert.match(s, /mkdir -p '\/usr\/local\/lib\/fs-cli'\n\s*cp -f '\/Users\/bob\/\.fs-cli\/claude-app\/programme\/statusline\.sh' '\/usr\/local\/lib\/fs-cli\/statusline\.sh'\n\s*chmod 755 '\/usr\/local\/lib\/fs-cli\/statusline\.sh'/);
  assert.match(s, /printf 'ok\\n' > "\$RESULT"/);
  assert.match(s, /printf 'erreur : %s\\n'/, 'échec : la cause est écrite dans le fichier de résultat');
  assert.match(s, /chown 'bob' "\$RESULT" 2>\/dev\/null \|\| true\n$/, 'variable remplacée par le shell (entre apostrophes, chown visait « $RESULT » lui-même)');
});

test('script administrateur (Linux) : /etc/claude-desktop/managed-settings.json, root:root, ni plutil ni cfprefsd ; retour arrière : fichier retiré ou sauvegarde remise, programme supprimé', () => {
  const s = X.installScript({ platform: 'linux', values: VALUES, backupFile: '/home/bob/.fs-cli/claude-app/sauvegardes/avant.json', files: [], programDir: '/usr/local/lib/fs-cli', resultFile: '/home/bob/r.txt', owner: 'bob' });
  assert.match(s, /POLICY='\/etc\/claude-desktop\/managed-settings\.json'/);
  assert.match(s, /mkdir -p "\$\(dirname "\$POLICY"\)"/);
  assert.match(s, /chown root:root "\$TMP"/);
  assert.doesNotMatch(s, /plutil|cfprefsd/);
  assert.match(s, /<<'FS_CLI_POLICY_EOF'\n\{\n {2}"inferenceProvider": "gateway",/);
  const u = X.uninstallScript({ platform: 'darwin', backupFile: '/Users/bob/avant.plist', programDir: '/usr/local/lib/fs-cli', resultFile: '/Users/bob/r.txt', owner: 'bob' });
  assert.match(u, /rm -f "\$POLICY"\n\s*if \[ -f "\$BACKUP" \] && ! grep -Eq 'fs-cli-\|http:\/\/\(127[^']*' "\$BACKUP"; then cp -p "\$BACKUP" "\$POLICY"; chown root:wheel "\$POLICY"; chmod 644 "\$POLICY"; fi/,
    'sauvegarde qui contient des réglages FS-CLI : jamais remise');
  assert.match(u, /killall cfprefsd/);
  assert.match(u, /rm -rf '\/usr\/local\/lib\/fs-cli'/);
  assert.doesNotMatch(X.uninstallScript({ platform: 'linux', backupFile: '/b', programDir: '/usr/local/lib/fs-cli', resultFile: '/r', owner: 'bob' }), /cfprefsd/);
});

test('droits administrateur : macOS → fenêtre de mot de passe (osascript) ; Linux → pkexec avec un bureau, sinon sudo dans le terminal', () => {
  const m = X.elevateCommand('darwin', "/Users/bob/.fs-cli/claude-app/l'install.sh");
  assert.equal(m.cmd, 'osascript');
  assert.equal(m.args[1], `do shell script "/bin/bash '/Users/bob/.fs-cli/claude-app/l'\\\\''install.sh'" with administrator privileges`);
  assert.equal(m.interactive, false);
  assert.deepEqual(X.elevateCommand('linux', '/home/bob/i.sh', { env: { DISPLAY: ':0' }, hasPkexec: true }), { cmd: 'pkexec', args: ['/bin/bash', '/home/bob/i.sh'], interactive: false });
  assert.deepEqual(X.elevateCommand('linux', '/home/bob/i.sh', { env: {}, hasPkexec: true }), { cmd: 'sudo', args: ['/bin/bash', '/home/bob/i.sh'], interactive: true }, 'sans affichage (ssh) : sudo');
  assert.equal(X.elevateCommand('linux', '/home/bob/i.sh', { env: { DISPLAY: ':0' }, hasPkexec: false }).cmd, 'sudo');
});

test('passerelle au démarrage : LaunchAgent macOS (relancée si elle tombe), service utilisateur systemd, démarrage automatique XDG ; chemins par système', () => {
  const la = X.launchAgentPlist({ node: '/usr/local/bin/node', cliJs: '/usr/local/lib/node_modules/fs-cli/cli.js', port: 8787, workDir: '/Users/bob', logFile: '/Users/bob/Library/Logs/fs-cli-gateway.log', home: '/Users/bob' });
  assert.match(la, /<key>Label<\/key>\n\s*<string>org\.fs-cli\.gateway<\/string>/);
  assert.match(la, /<key>ProgramArguments<\/key>\n\s*<array>\n\s*<string>\/usr\/local\/bin\/node<\/string>\n\s*<string>\/usr\/local\/lib\/node_modules\/fs-cli\/cli\.js<\/string>\n\s*<string>gateway<\/string>\n\s*<string>--fs-port<\/string>\n\s*<string>8787<\/string>/);
  assert.match(la, /<key>RunAtLoad<\/key>\n\s*<true\/>/);
  assert.match(la, /<key>KeepAlive<\/key>\n\s*<dict>\n\s*<key>SuccessfulExit<\/key>\n\s*<false\/>/);
  assert.match(la, /<key>PATH<\/key>\n\s*<string>\/usr\/local\/bin:\/Users\/bob\/\.local\/bin:\/opt\/homebrew\/bin:\/usr\/bin:\/bin:\/usr\/sbin:\/sbin<\/string>/, 'PATH : dossier du Node lancé en premier, puis uvx, Homebrew (Apple Silicon) et /usr/local (Intel)');
  // Node de nvm : son dossier (npm, npx) en tête, sinon la mise à jour automatique et les connecteurs npx échouaient sous launchd
  assert.match(X.launchAgentPlist({ node: '/Users/bob/.nvm/versions/node/v24.1.0/bin/node', cliJs: '/c.js', port: 8787, workDir: '/Users/bob', logFile: '/l', home: '/Users/bob' }), /<string>\/Users\/bob\/\.nvm\/versions\/node\/v24\.1\.0\/bin:\/Users\/bob\/\.local\/bin:\/opt\/homebrew\/bin/);
  assert.match(la, /<key>StandardOutPath<\/key>\n\s*<string>\/dev\/null<\/string>\n\s*<key>StandardErrorPath<\/key>\n\s*<string>\/Users\/bob\/Library\/Logs\/fs-cli-gateway\.log<\/string>/, 'sortie normale jetée (jamais vidée), erreurs gardées');
  const unit = X.systemdUnit({ node: '/usr/bin/node', cliJs: '/usr/lib/node_modules/fs-cli/cli.js', port: 8787, workDir: '/home/bob', home: '/home/bob' });
  assert.match(unit, /\[Service\]\nType=simple\nExecStart='\/usr\/bin\/node' '\/usr\/lib\/node_modules\/fs-cli\/cli\.js' gateway --fs-port 8787\nWorkingDirectory=\/home\/bob\nEnvironment="PATH=\/usr\/bin:\/home\/bob\/\.local\/bin:\/usr\/local\/bin:\/bin:\/usr\/sbin:\/sbin"\nRestart=on-failure/);
  assert.match(unit, /\[Install\]\nWantedBy=default\.target/);
  assert.match(X.autostartDesktop({ node: '/usr/bin/node', cliJs: '/x/cli.js', port: 8787 }), /^\[Desktop Entry\]\nType=Application\n[\s\S]*Exec='\/usr\/bin\/node' '\/x\/cli\.js' gateway --fs-port 8787\nTerminal=false/);
  const mac = X.userPaths('darwin', { home: '/Users/bob' });
  assert.equal(mac.startup.replace(/\\/g, '/'), '/Users/bob/Library/LaunchAgents/org.fs-cli.gateway.plist');
  assert.equal(mac.logFile.replace(/\\/g, '/'), '/Users/bob/Library/Logs/fs-cli-gateway.log');
  assert.match(mac.restore.replace(/\\/g, '/'), /\/Users\/bob\/Applications\/FS-CLI\/Revenir à Claude officiel \(FS-CLI\)\.command$/);
  const lin = X.userPaths('linux', { home: '/home/bob', env: { XDG_CONFIG_HOME: '/home/bob/cfg' } });
  assert.match(lin.startup.replace(/\\/g, '/'), /\/home\/bob\/cfg\/systemd\/user\/fs-cli-gateway\.service$/);
  assert.match(lin.autostart.replace(/\\/g, '/'), /\/home\/bob\/cfg\/autostart\/fs-cli-gateway\.desktop$/);
  assert.match(lin.restore.replace(/\\/g, '/'), /\/home\/bob\/\.local\/share\/applications\/fs-cli-revenir-claude-officiel\.desktop$/);
});

test('« Revenir à Claude officiel » : .command macOS (s\'ouvre dans le Terminal, attend Entrée) et lanceur .desktop Linux dans un terminal', () => {
  const c = X.restoreLauncher('darwin', { node: '/usr/local/bin/node', cliJs: '/usr/local/lib/node_modules/fs-cli/cli.js' });
  assert.match(c, /^#!\/bin\/bash\n/);
  assert.match(c, /exec '\/usr\/local\/bin\/node' '\/usr\/local\/lib\/node_modules\/fs-cli\/cli\.js' app-uninstall --pause\n$/);
  const d = X.restoreLauncher('linux', { node: '/usr/bin/node', cliJs: '/x/cli.js' });
  assert.match(d, /^\[Desktop Entry\]\nType=Application\nName=Revenir à Claude officiel \(FS-CLI\)\n/);
  assert.match(d, /Exec='\/usr\/bin\/node' '\/x\/cli\.js' app-uninstall --pause\nTerminal=true/);
});

test('app ouverte ? lien SingletonLock d\'Electron vers « machine-pid » : pid vivant → ouverte ; absent, cassé ou pid mort → fermée', () => {
  const tp = '/Users/bob/Library/Application Support/Claude-3p';
  const readlink = target => f => { if (f.replace(/\\/g, '/') === `${tp}/SingletonLock` && target) return target; throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); };
  assert.equal(X.appRunningPosix(tp, { readlink: readlink('mac-de-bob.local-4242'), alive: pid => pid === 4242 }), true);
  assert.equal(X.appRunningPosix(tp, { readlink: readlink('mac-de-bob.local-4242'), alive: () => false }), false, 'pid mort (lien resté après un plantage)');
  assert.equal(X.appRunningPosix(tp, { readlink: readlink(null), alive: () => true }), false, 'pas de lien : app fermée');
  assert.equal(X.appRunningPosix(tp, { readlink: readlink('bizarre'), alive: () => true }), false);
  assert.ok(X.linuxAppCandidates({ env: { PATH: '/usr/local/bin:/usr/bin' }, home: '/home/bob' }).map(p => p.replace(/\\/g, '/')).includes('/usr/bin/claude-desktop'));
});

test('(vu en vrai, Linux) l\'app ouverte en mode officiel (~/.config/Claude) est trouvée aussi : pids de tous les dossiers de données, sans doublon, vivants seulement', () => {
  const locks = { '/home/bob/.config/Claude-3p': null, '/home/bob/.config/Claude': 'pc-bob-5151', '/home/bob/.config/Claude-Data': 'pc-bob-5151', '/home/bob/.config/Autre': 'pc-bob-77' };
  const readlink = f => { const d = f.replace(/\\/g, '/').replace(/\/SingletonLock$/, ''); if (locks[d]) return locks[d]; throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); };
  assert.deepEqual(X.runningPids(['/home/bob/.config/Claude-3p', '/home/bob/.config/Claude', '/home/bob/.config/Claude-Data'], { readlink, alive: () => true }), [5151],
    'instance officielle trouvée (avant : seul Claude-3p était regardé, l\'app n\'était jamais fermée)');
  assert.deepEqual(X.runningPids(['/home/bob/.config/Claude'], { readlink, alive: () => false }), [], 'lien resté après un plantage : rien');
  assert.deepEqual(X.runningPids([], { readlink, alive: () => true }), []);
});

test('plan d\'installation macOS et Linux : programme de ligne d\'état sous /usr/local/lib/fs-cli (statusline.sh), passerelle lancée par node (pas de conhost), sauvegarde .plist ou .json', () => {
  for (const [platform, ext] of [['darwin', 'plist'], ['linux', 'json']]) {
    const p = A.planInstall({ fsHome: path.join(tmp, `fshome-${platform}`), node: '/usr/local/bin/node', cliJs: '/usr/local/lib/node_modules/fs-cli/cli.js', token: 'jeton', version: '9.9.9', claudeModels: A.claudeModelsFrom(null), platform });
    assert.equal(p.programDir, '/usr/local/lib/fs-cli');
    assert.deepEqual(JSON.parse(p.values.sessionStatusLine), { command: '/usr/local/lib/fs-cli/statusline.sh' });
    assert.deepEqual(p.files.map(f => f.to).sort(), ['/usr/local/lib/fs-cli/statusline.mjs', '/usr/local/lib/fs-cli/statusline.sh']);
    assert.ok(p.files.every(f => fs.existsSync(f.from)));
    assert.match(fs.readFileSync(p.files.find(f => f.to.endsWith('.sh')).from, 'utf8'), /^#!\/bin\/sh\nexec "\/usr\/local\/bin\/node" "\/usr\/local\/lib\/fs-cli\/statusline\.mjs"\n$/);
    assert.deepEqual(p.gateway, { target: '/usr/local/bin/node', args: ['/usr/local/lib/node_modules/fs-cli/cli.js', 'gateway', '--fs-port', '8787'] });
    assert.deepEqual(p.refresh, { target: '/usr/local/bin/node', args: ['/usr/local/lib/node_modules/fs-cli/cli.js', 'app-refresh'] });
    assert.match(p.backupFile, new RegExp(`reglages-app-avant-fs-cli\\.${ext}$`));
    assert.equal(p.values.inferenceProvider, 'gateway');
    assert.equal(p.platform, platform);
  }
});

test('profil macOS / fichier Linux : réglages booléens et numériques écrits avec leur vrai type (<true/>, <integer>), le reste en texte', () => {
  const o = X.policyObject({ disableDeploymentModeChooser: 'true', isDesktopExtensionEnabled: 'false', mcpToolTimeoutSec: '600', inferenceGatewayApiKey: '12345', deploymentMode: '3p' });
  assert.deepEqual(o, { disableDeploymentModeChooser: true, isDesktopExtensionEnabled: false, mcpToolTimeoutSec: 600, inferenceGatewayApiKey: '12345', deploymentMode: '3p' }, 'un jeton qui ressemble à un nombre reste du texte');
  const p = X.policyText('darwin', { disableDeploymentModeChooser: 'true', mcpToolTimeoutSec: '600' });
  assert.match(p, /<key>disableDeploymentModeChooser<\/key>\n\s*<true\/>\n\s*<key>mcpToolTimeoutSec<\/key>\n\s*<integer>600<\/integer>/);
  assert.deepEqual(X.policyObject({ mcpToolTimeoutSec: '600' }, { native: false }), { mcpToolTimeoutSec: '600' }, 'registre Windows : texte, inchangé');
});
