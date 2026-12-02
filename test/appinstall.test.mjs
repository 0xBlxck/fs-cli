// Installation en un clic de France Student dans l'app Claude (src/appinstall.js) : plan, scripts, raccourcis.
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fscli-install-'));
process.env.FS_CLI_HOME = path.join(tmp, 'home');
const A = await import('../src/appinstall.js');

test('modèles Claude du compte → sélecteur de l\'app (un par famille par défaut) ; les autres familles n\'y vont pas', () => {
  const m = A.claudeModelsFrom([
    { id: -2001, name: 'Claude Opus 5.5', model: 'claude-opus-5-5' },
    { id: -2003, name: 'Claude Sonnet 5.5', model: 'claude-sonnet-5-5' },
    { id: -1007, name: 'GPT-6.2 Sol', model: 'gpt-6.2-sol' },
    { id: -2009, name: 'Claude Opus 5', model: 'claude-opus-5', isActive: false },
    { id: -2002, name: 'Claude Haiku 5.5', model: 'claude-haiku-5-5' },
  ]);
  assert.deepEqual(m.map(x => [x.name, x.labelOverride, x.anthropicFamilyTier, x.isFamilyDefault]), [
    ['claude-opus-5-5', 'Claude Opus 5.5', 'opus', true], ['claude-sonnet-5-5', 'Claude Sonnet 5.5', 'sonnet', true], ['claude-haiku-5-5', 'Claude Haiku 5.5', 'haiku', true]]);
  assert.equal(A.claudeModelsFrom(null).length, 3, 'liste illisible : les trois modèles connus');
});

test('plan : réglages complets de l\'app, programme de ligne d\'état sous Program Files, passerelle sans fenêtre', () => {
  const home = path.join(tmp, 'fshome');
  const p = A.planInstall({ fsHome: home, node: 'C:\\Program Files\\nodejs\\node.exe', cliJs: 'C:\\fs\\cli.js', token: 'jeton', version: '9.9.9',
    claudeModels: A.claudeModelsFrom(null), env: { ProgramFiles: 'C:\\Program Files' } });
  assert.equal(p.url, 'http://127.0.0.1:8787');
  assert.deepEqual(Object.keys(p.values).sort(), ['allowedPluginMarketplaces', 'claudeAiImport', 'coworkEgressAllowedHosts', 'inferenceGatewayApiKey', 'inferenceGatewayAuthScheme', 'inferenceGatewayBaseUrl', 'inferenceModels',
    'inferenceProvider', 'managedMcpServers', 'organizationAnnouncement', 'sessionStatusLine'].sort());
  assert.equal(p.values.inferenceProvider, 'gateway');
  assert.equal(p.values.inferenceGatewayApiKey, 'jeton');
  assert.deepEqual(JSON.parse(p.values.sessionStatusLine), { command: 'C:\\Program Files\\FS-CLI\\statusline.cmd' });
  assert.deepEqual(JSON.parse(p.values.claudeAiImport), { enabled: true });
  assert.deepEqual(JSON.parse(p.values.allowedPluginMarketplaces).map(m => m.repo), ['anthropics/claude-plugins-official', 'anthropics/knowledge-work-plugins',
    'anthropics/financial-services', 'anthropics/claude-for-legal', 'anthropics/life-sciences'], 'Répertoire › Plugins : les bibliothèques officielles');
  const mcp = JSON.parse(p.values.managedMcpServers);
  assert.deepEqual(mcp.map(c => c.name), ['Notion', 'Trendtrack', 'Meta Ads'], 'par défaut : aucun serveur de recherche (France Student cherche dans la conversation ; un fournisseur local est refusé par l\'app : https exigé)');
  const off = A.planInstall({ fsHome: home, node: 'n', cliJs: 'c', token: 'jeton', version: '1', claudeModels: A.claudeModelsFrom(null), env: { ProgramFiles: 'C:\\Program Files' }, webSearch: 'off' });
  assert.equal(JSON.parse(off.values.managedMcpServers)[0].name, 'Notion', '--recherche-web off : aucun serveur de recherche');
  const tav = A.planInstall({ fsHome: home, node: 'n', cliJs: 'c', token: 'jeton', version: '1', claudeModels: A.claudeModelsFrom(null), env: { ProgramFiles: 'C:\\Program Files' }, webSearch: { provider: 'tavily', key: 'tvly-1' } });
  assert.deepEqual(JSON.parse(tav.values.managedMcpServers)[0], { name: 'Recherche web (Tavily)', server: 'websearch', provider: 'tavily', headers: { Authorization: 'Bearer tvly-1' } });
  assert.ok(Object.values(p.values).every(v => typeof v === 'string'), 'réglages Windows : du texte');
  assert.deepEqual(p.files.map(f => path.win32.basename(f.to)).sort(), ['statusline.cmd', 'statusline.mjs']);
  assert.ok(p.files.every(f => fs.existsSync(f.from)), 'fichiers préparés avant l\'accord administrateur');
  assert.deepEqual(p.gateway, { target: 'conhost.exe', args: ['--headless', 'C:\\Program Files\\nodejs\\node.exe', 'C:\\fs\\cli.js', 'gateway', '--fs-port', '8787'] });
  assert.deepEqual(p.refresh.args.slice(-1), ['app-refresh']);
  assert.match(p.backupFile, /sauvegardes[\\/]reglages-app-avant-fs-cli\.reg$/);
});

test('script administrateur : sauvegarde des réglages d\'avant (une seule fois), valeurs passées sans risque de guillemets, résultat écrit', () => {
  const s = A.elevatedInstallScript({ values: { a: "l'app \"x\"", b: '{"k":1}' }, backupFile: "C:\\u\\o'k.reg", files: [{ from: 'C:\\a', to: 'C:\\b' }], programDir: 'C:\\Program Files\\FS-CLI', resultFile: 'C:\\r.txt' });
  assert.match(s, /if \(\(Test-Path \$key\) -and -not \$ours -and -not \(Test-Path \$backup\)\) \{ & reg\.exe export/);
  assert.match(s, /\$ours = \$cur -and \(\(\(\[string\]\$cur\.organizationAnnouncement\) -match '"id":"fs-cli-'\) -or \(\(\[string\]\$cur\.inferenceGatewayBaseUrl\) -match '\^http:\/\/\(127/,
    '(vu en vrai) réglages d\'une installation FS-CLI précédente (passerelle de test 8788) : jamais pris pour ceux d\'avant FS-CLI');
  assert.match(s, /\$backup = 'C:\\u\\o''k\.reg'/);
  const enc = /FromBase64String\('([^']+)'\)\) \| ConvertFrom-Json\n  foreach \(\$p/.exec(s)[1];
  assert.deepEqual(JSON.parse(Buffer.from(enc, 'base64').toString('utf8')), { a: "l'app \"x\"", b: '{"k":1}' });
  assert.match(s, /-Type String/);
  const u = A.elevatedUninstallScript({ backupFile: 'C:\\b.reg', programDir: 'C:\\Program Files\\FS-CLI', resultFile: 'C:\\r.txt' });
  assert.match(u, /Remove-Item -Path \$key -Recurse -Force/);
  assert.match(u, /reg\.exe import \$backup/, 'réglages d\'avant remis s\'il y en avait');
  assert.match(u, /if \(\(Test-Path \$backup\) -and -not \(\(Get-Content -LiteralPath \$backup -Raw\) -match 'fs-cli-\|http:\/\/\(127/,
    '(vu en vrai) sauvegarde qui contient des réglages FS-CLI : jamais remise (le retour à l\'app officielle remettait FS-CLI sur le port 8788)');
});

test('raccourcis : passerelle dans le dossier Démarrage, rafraîchissement dans le menu Démarrer avec Ctrl+Alt+R, sans fenêtre', () => {
  const s = A.shortcutsScript({ startupDir: 'C:\\S', programsDir: 'C:\\P', workDir: 'C:\\Users\\x',
    gateway: { target: 'conhost.exe', args: ['--headless', 'C:\\Program Files\\nodejs\\node.exe', 'C:\\fs\\cli.js', 'gateway'] },
    refresh: { target: 'conhost.exe', args: ['--headless', 'node.exe', 'cli.js', 'app-refresh'] } });
  assert.match(s, /CreateShortcut\('C:\\S\\FS-CLI passerelle \(app Claude\)\.lnk'\)/);
  assert.match(s, /\$s\.Arguments = '--headless "C:\\Program Files\\nodejs\\node\.exe" C:\\fs\\cli\.js gateway'/);
  assert.match(s, /CreateShortcut\('C:\\P\\Rafraîchir Claude \(FS-CLI\)\.lnk'\)/);
  assert.match(s, /\$s\.Hotkey = 'CTRL\+ALT\+R'/);
  assert.match(s, /\$s\.WindowStyle = 7/);
  const d = A.shortcutDirs({ APPDATA: 'C:\\Users\\x\\AppData\\Roaming' });
  assert.equal(d.startupDir, path.join('C:\\Users\\x\\AppData\\Roaming', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup'));
  assert.doesNotMatch(s, /Revenir à Claude officiel/, 'sans restore : pas de raccourci de retour');
});

test('raccourci « Revenir à Claude officiel » : dans le menu Démarrer, fenêtre visible, fs-cli app-uninstall --pause', () => {
  const p = A.planInstall({ fsHome: path.join(tmp, 'fshome-r'), node: 'C:\\Program Files\\nodejs\\node.exe', cliJs: 'C:\\fs\\cli.js', token: 't', version: '1',
    claudeModels: A.claudeModelsFrom(null), env: { ProgramFiles: 'C:\\Program Files' } });
  assert.deepEqual(p.restore, { target: 'C:\\Program Files\\nodejs\\node.exe', args: ['C:\\fs\\cli.js', 'app-uninstall', '--pause'] });
  const s = A.shortcutsScript({ startupDir: 'C:\\S', programsDir: 'C:\\P', workDir: 'C:\\Users\\x', gateway: p.gateway, refresh: p.refresh, restore: p.restore });
  const block = s.slice(s.indexOf('Revenir à Claude officiel'));
  assert.ok(s.includes("CreateShortcut('C:\\P\\Revenir à Claude officiel (FS-CLI).lnk')"));
  assert.ok(block.includes("$s.Arguments = 'C:\\fs\\cli.js app-uninstall --pause'"));
  assert.ok(block.includes('$s.WindowStyle = 1'), 'fenêtre visible : l\'accord administrateur et le résultat se voient');
  assert.ok(block.includes("tes conversations Claude d''avant"));
});

test('GPT et Ministral du compte dans le sélecteur : alias « claude-fs-… » (l\'app retire les autres noms), alias existants réutilisés, menu Effort pour GPT ; Claude, Gemini et inactifs à part', () => {
  const agents = [
    { id: -2001, name: 'Claude Opus 5.5', model: 'claude-opus-5-5', modelProvider: 'anthropic' },
    { id: -1007, name: 'GPT-6.2 Sol', model: 'gpt-6.2-sol', modelProvider: 'openai' },
    { id: -1004, name: 'GPT-6 Astra', model: 'gpt-6-astra', modelProvider: 'openai' },
    { id: -1009, name: 'GPT vieux', model: 'gpt-5', modelProvider: 'openai', isActive: false },
    { id: -4003, name: 'Ministral 3 14B', model: 'ministral-3-14b', modelProvider: 'mistral' },
    { id: -3001, name: 'Gemini 3 Pro', model: 'gemini-3-pro', modelProvider: 'google' },
  ];
  const r = A.otherModelsFrom(agents, { 'claude-fs-sol-6-2': -1007, 'mon-modele': -2001 });
  assert.deepEqual(r.entries, [
    { name: 'claude-fs-sol-6-2', labelOverride: 'GPT-6.2 Sol', maxEffort: 'xhigh', behavesAs: 'claude-opus-5-5' },
    { name: 'claude-fs-6-astra', labelOverride: 'GPT-6 Astra', maxEffort: 'xhigh', behavesAs: 'claude-opus-5-5' },
    { name: 'claude-fs-3-14b', labelOverride: 'Ministral 3 14B' },
  ], 'alias existant de GPT-6.2 Sol réutilisé (ses conversations gardent leur modèle) ; « gpt » et « ministral » retirés des noms ; Ministral sans menu Effort');
  assert.deepEqual(r.aliases, { 'claude-fs-sol-6-2': -1007, 'mon-modele': -2001, 'claude-fs-6-astra': -1004, 'claude-fs-3-14b': -4003 }, 'fichier d\'alias fusionné, rien de retiré');
  assert.ok(r.entries.every(e => A.appAcceptsName(e.name)), 'noms gardés par le sélecteur de l\'app');
  const clash = A.otherModelsFrom([{ id: -1004, name: 'GPT-6 Astra', model: 'gpt-6-astra', modelProvider: 'openai' }], { 'claude-fs-6-astra': -9 });
  assert.equal(clash.entries[0].name, 'claude-fs-6-astra-2', 'nom déjà pris par un autre modèle : suffixe');
  assert.deepEqual(A.otherModelsFrom(null, null), { entries: [], aliases: {} });
  // (vu en vrai) le sélecteur de l'app retire tout nom qui contient « gpt », « mistral », « ministral »… même en « claude-… »
  for (const n of ['claude-fs-gpt-6-sol', 'claude-fs-ministral-14b-latest', 'claude-fs-openai-x', 'mon-modele']) assert.equal(A.appAcceptsName(n), false, n);
  for (const n of ['claude-fs-sol-6-2', 'claude-fs-m3-14b', 'claude-opus-5-5']) assert.equal(A.appAcceptsName(n), true, n);
  // les vrais modèles du compte : tous gardés par l'app ; alias de la 3.62.0 (refusés par l'app) remplacés, gardés dans le fichier
  const real = [['gpt-6-sol', -1001, 'GPT 6 Sol'], ['gpt-6-luna', -1002, 'GPT 6 Luna'], ['gpt-6.1-sol', -1003, 'GPT 6.1 Sol'], ['gpt-6-astra', -1004, 'GPT-6 Astra'],
    ['gpt-6.1-terra', -1005, 'GPT-6.1 Terra'], ['gpt-6.2-astra', -1006, 'GPT-6.2 Astra'], ['gpt-6.2-sol', -1007, 'GPT-6.2 Sol'], ['ministral-14b-latest', -4003, 'Ministral 3 14B']]
    .map(([model, id, name]) => ({ id, name, model, modelProvider: id === -4003 ? 'Mistral' : 'openai', isActive: true }));
  const old = { 'claude-fs-gpt-6-sol': -1001, 'claude-fs-ministral-14b-latest': -4003 };
  const fixed = A.otherModelsFrom(real, old);
  assert.equal(fixed.entries.length, 8);
  assert.ok(fixed.entries.every(e => A.appAcceptsName(e.name)), fixed.entries.map(e => e.name).join(', '));
  assert.equal(fixed.entries[0].name, 'claude-fs-6-sol');
  assert.equal(fixed.entries[7].name, 'claude-fs-14b-latest');
  assert.equal(fixed.aliases['claude-fs-gpt-6-sol'], -1001, 'ancien alias gardé dans le fichier (jamais rien de supprimé)');
  assert.equal(new Set(fixed.entries.map(e => e.name)).size, 8, 'pas de doublon');
  assert.deepEqual(A.keepUserModels([], [{ name: 'claude-fs-gpt-6-sol', labelOverride: 'x' }, { name: 'claude-fs-m3-14b', labelOverride: 'y' }], ['claude-fs-gpt-6-sol', 'claude-fs-m3-14b']).map(m => m.name),
    ['claude-fs-m3-14b'], 'installation relancée : une entrée que l\'app refuse n\'est pas recopiée');
  // ordre dans le sélecteur : les Claude d'abord (le premier est le modèle par défaut de l'app)
  const all = A.keepUserModels([...A.claudeModelsFrom(agents), ...r.entries], [], Object.keys(r.aliases));
  assert.equal(all[0].name, 'claude-opus-5-5');
  assert.deepEqual(all.slice(1).map(m => m.labelOverride), ['GPT-6.2 Sol', 'GPT-6 Astra', 'Ministral 3 14B']);
});

test('installation relancée : les modèles ajoutés par l\'utilisateur (son fichier d\'alias local) sont gardés, pas les autres', () => {
  const claude = A.claudeModelsFrom(null);
  const current = [...claude, { name: 'mon-modele', labelOverride: 'Mon modèle' }, { name: 'ancien-truc', labelOverride: 'Ancien' }];
  const out = A.keepUserModels(claude, current, ['Mon-Modele']);
  assert.deepEqual(out.map(m => m.name), ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'mon-modele']);
  assert.deepEqual(A.keepUserModels(claude, current, []).length, 3, 'sans fichier d\'alias : la liste Claude seule');
  assert.deepEqual(A.keepUserModels(claude, null, ['x']).length, 3);
});

test('installation relancée : les bibliothèques de plugins déjà déclarées sont gardées, les officielles pas en double', () => {
  const out = A.keepMarketplaces([
    { source: 'github', repo: 'Anthropics/claude-plugins-official' },
    { source: 'git', url: 'https://github.com/anthropics/knowledge-work-plugins.git' },
    { source: 'github', repo: 'salesforce/salesforce-skills', ref: 'claude-prod' },
    null, 'texte',
  ]);
  assert.deepEqual(out.map(m => m.repo || m.url), ['anthropics/claude-plugins-official', 'anthropics/knowledge-work-plugins', 'anthropics/financial-services',
    'anthropics/claude-for-legal', 'anthropics/life-sciences', 'salesforce/salesforce-skills']);
  assert.equal(out.at(-1).ref, 'claude-prod', 'entrée de l\'utilisateur gardée telle quelle');
  assert.equal(A.keepMarketplaces(null).length, 5);
  assert.ok(A.PLUGIN_MARKETPLACES.every(m => !m.installationPreference), 'rien n\'est installé de force : chacun choisit dans le Répertoire');
});

test('--reseau : tout, aucun ou une liste d\'hôtes ; le reste est refusé', async () => {
  const R = await import('../src/appinstall-run.js');
  assert.equal(R.parseNetworkChoice('tout'), 'tout');
  assert.equal(R.parseNetworkChoice('*'), 'tout');
  assert.equal(R.parseNetworkChoice('AUCUN'), 'aucun');
  assert.deepEqual(R.parseNetworkChoice('github.com, *.npmjs.org,pypi.org:443'), ['github.com', '*.npmjs.org', 'pypi.org:443']);
  for (const bad of ['', 'pas bon!', 'http://x.com', undefined]) assert.equal(R.parseNetworkChoice(bad), null, String(bad));
  assert.match(R.networkSummary('tout'), /complet/);
  assert.match(R.networkSummary(['a.com']), /limité à a\.com/);
});

test('planInstall : le réglage réseau du bac à sable est posé (tous les hôtes par défaut)', async () => {
  const A = await import('../src/appinstall.js');
  const os = await import('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fscli-net-'));
  const p = A.planInstall({ fsHome: dir, node: 'node.exe', cliJs: 'cli.js', token: 't', version: '9.9.9', claudeModels: [] });
  assert.deepEqual(JSON.parse(p.values.coworkEgressAllowedHosts), ['*']);
  const q = A.planInstall({ fsHome: dir, node: 'node.exe', cliJs: 'cli.js', token: 't', version: '9.9.9', claudeModels: [], network: 'aucun' });
  assert.deepEqual(JSON.parse(q.values.coworkEgressAllowedHosts), []);
});
