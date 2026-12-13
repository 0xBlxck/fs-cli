// Installation en un clic (Windows) : l'app Claude de bureau branchée sur France Student par la passerelle de FS-CLI.
//  1. réglages gérés de l'app (HKLM\SOFTWARE\Policies\Claude) + programme de ligne d'état dans Program Files : UN accord
//     administrateur ; les réglages d'avant sont sauvegardés (fichier .reg) pour le retour arrière ;
//  2. passerelle lancée à l'ouverture de session, sans fenêtre (raccourci du dossier Démarrage, conhost --headless) ;
//  3. connecteurs locaux de Claude Code ajoutés à l'app ; skills et commandes France Student rangés (app fermée) ;
//  4. raccourci « Rafraîchir Claude (FS-CLI) » (Ctrl+Alt+R) : synchronise et relance l'app tout de suite.
// Retour arrière : fs-cli app-uninstall (réglages retirés, programme et raccourcis supprimés ; l'app redevient l'app officielle).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { managedSettings, writeStatusProgram, statusProgramDir, REMOTE_CONNECTORS } from './claudeapp.js';
import { webSearchServer } from './gateway/websearch.js';
import { HOME_DIR } from './config.js';

export const POLICY_KEY = 'HKLM:\\SOFTWARE\\Policies\\Claude';
/** port par défaut de la passerelle de l'app ; un autre se choisit avec « fs-cli app-install --port N » (gardé, voir appPort) */
export const APP_PORT = 8787;
const portFile = fsHome => path.join(fsHome, 'claude-app', 'port.json');
const validPort = n => Number.isInteger(n) && n >= 1024 && n <= 65535;
/**
 * Port de la passerelle de l'app : celui choisi à l'installation (--port N, gardé dans ~/.fs-cli/claude-app/port.json), sinon
 * 8787. Relu par le diagnostic, la mise à jour, la désinstallation et le rafraîchissement. set : le mémorise (APP_PORT : retour au défaut).
 */
export function appPort({ fsHome = HOME_DIR, set = null } = {}) {
  const file = portFile(fsHome);
  if (set !== null) {
    if (!validPort(set)) throw new Error(`port invalide : ${set}`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(set) + '\n');
    return set;
  }
  try { const n = JSON.parse(fs.readFileSync(file, 'utf8')); return validPort(n) ? n : APP_PORT; } catch { return APP_PORT; }
}
/** « --port N » d'une ligne de commande → nombre, null (option absente) ou NaN (valeur illisible : 1024 à 65535) */
export function parsePortOption(argv = []) {
  const i = argv.findIndex(a => a === '--port' || String(a).startsWith('--port='));
  if (i < 0) return null;
  const raw = argv[i].includes('=') ? argv[i].slice(argv[i].indexOf('=') + 1) : argv[i + 1];
  const n = Number(raw);
  return validPort(n) ? n : NaN;
}
/** fichier datant l'écriture des réglages : l'app ne les lit qu'à son démarrage (le diagnostic voit si elle tourne depuis avant) */
export const settingsStampFile = (fsHome = HOME_DIR) => path.join(fsHome, 'claude-app', 'reglages-poses.json');
/** note l'heure de l'écriture des réglages (appelé après le succès du script administrateur) → chemin du fichier */
export function writeSettingsStamp({ fsHome = HOME_DIR, port = APP_PORT, version = '', now = new Date() } = {}) {
  const file = settingsStampFile(fsHome);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ t: now.toISOString(), port, version }) + '\n');
  return file;
}
/** heure de la dernière écriture des réglages → { t, port, version }, ou null (fichier absent ou cassé) */
export function readSettingsStamp({ fsHome = HOME_DIR } = {}) {
  try {
    const j = JSON.parse(fs.readFileSync(settingsStampFile(fsHome), 'utf8'));
    if (typeof j?.t === 'string' && Number.isFinite(Date.parse(j.t))) return j;
  } catch {}
  // installation d'avant cet horodatage (3.64.5 et avant) : le fichier de résultat, écrit juste après les réglages, les date
  try {
    const r = path.join(fsHome, 'claude-app', 'resultat-installation.txt');
    if (fs.readFileSync(r, 'utf8').replace(/^\uFEFF/, '').trim() === 'ok') return { t: fs.statSync(r).mtime.toISOString(), port: null, version: null };
  } catch {}
  return null;
}

export const STARTUP_NAME = 'FS-CLI passerelle (app Claude).lnk';
export const REFRESH_NAME = 'Rafraîchir Claude (FS-CLI).lnk';
export const REFRESH_HOTKEY = 'CTRL+ALT+R';
/** menu Démarrer : retour à l'app officielle en un clic (fs-cli app-uninstall, fenêtre visible qui attend Entrée) */
export const RESTORE_NAME = 'Revenir à Claude officiel (FS-CLI).lnk';

/** modèles Claude du compte France Student → liste « inferenceModels » de l'app (un par famille, avec son alias) */
export function claudeModelsFrom(agents) {
  const tier = m => (/opus/i.test(m) ? 'opus' : /sonnet/i.test(m) ? 'sonnet' : /haiku/i.test(m) ? 'haiku' : null);
  const out = [], seen = new Set();
  for (const a of agents || []) {
    const model = String(a?.model || '');
    if (!/^claude-/i.test(model) || a?.isActive === false) continue;
    const t = tier(model);
    out.push({ name: model, labelOverride: String(a.name || model), ...(t ? { anthropicFamilyTier: t, isFamilyDefault: !seen.has(t) } : {}) });
    if (t) seen.add(t);
  }
  return out.length ? out : [
    { name: 'claude-opus-5-5', labelOverride: 'Claude Opus 5.5', anthropicFamilyTier: 'opus', isFamilyDefault: true },
    { name: 'claude-sonnet-5-5', labelOverride: 'Claude Sonnet 5.5', anthropicFamilyTier: 'sonnet', isFamilyDefault: true },
    { name: 'claude-haiku-5-5', labelOverride: 'Claude Haiku 5.5', anthropicFamilyTier: 'haiku', isFamilyDefault: true },
  ];
}

// Mots qui font retirer un modèle du sélecteur de l'app, où qu'ils soient dans son nom (copie de sa liste, app 7.37095) : vu en
// vrai, « claude-fs-gpt-6-2-sol » était retiré alors que « claude-fs-sol-6-2 » passait.
const APP_REFUSES = /ark-code|astron|command-r|deepseek|doubao|gemini|gemma|glm|gpt|grok|hermes|hy3|kimi|lfm|\bling\b|llama|longcat|mimo|minimax|mistral|mixtral|moonshot|nemotron|openai|phi-|qianfan|qwen|tc-code|\bunic\b|yi-|stepfun|step-3|seed-|bytedance|hunyuan|granite|amazon\.nova|nova-|devstral|ministral|ernie|codex/;
/** nom qui contient un mot de la liste de refus de l'app : retiré de son sélecteur, quel que soit le reste du nom */
export const appRefusesName = name => APP_REFUSES.test(String(name || '').toLowerCase());
/** alias sûr pour le sélecteur : commence par « claude- » et aucun mot refusé */
export const appAcceptsName = name => /^claude-/i.test(String(name || '')) && !appRefusesName(name);

/** alias du sélecteur pour un modèle : son identifiant sans les mots refusés par l'app ; à défaut, son numéro */
function aliasFor(model, id) {
  const slug = String(model).toLowerCase().replace(new RegExp(APP_REFUSES.source, 'g'), '-').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').replace(/-{2,}/g, '-');
  const name = `claude-fs-${slug}`;
  return slug && appAcceptsName(name) ? name : `claude-fs-m${Math.abs(Number(id)) || 0}`;
}

/**
 * Modèles GPT et Ministral du compte → entrées du sélecteur de l'app, avec un alias en « claude-fs-… » (l'app retire de son
 * sélecteur tout nom qui n'est pas celui d'un modèle Claude) que la passerelle traduit vers le vrai modèle (model-aliases.json).
 * Un alias déjà défini pour un modèle est réutilisé (les conversations gardent leur modèle). GPT : menu « Effort » (behavesAs,
 * la passerelle règle la réflexion GPT du compte). → { entries, aliases (fichier fusionné : ceux d'avant + les nouveaux) }
 */
export function otherModelsFrom(agents, aliases = {}, { behavesAs = 'claude-opus-5-5' } = {}) {
  const merged = { ...(aliases && typeof aliases === 'object' ? aliases : {}) };
  // alias existant réutilisé seulement si l'app le garde (ceux de la 3.62.0 contenaient « gpt » : retirés par l'app)
  const byId = new Map(Object.entries(merged).filter(([n]) => appAcceptsName(n)).map(([n, id]) => [Number(id), n]));
  const entries = [];
  for (const a of agents || []) {
    const model = String(a?.model || '');
    const provider = String(a?.modelProvider || a?.namespace || '').toLowerCase();
    if (!model || /^claude-/i.test(model) || a?.isActive === false || !['openai', 'mistral'].includes(provider)) continue;
    const id = Number(a.id);
    let name = byId.get(id);
    if (!name) {
      const base = aliasFor(model, id);
      name = base;
      for (let n = 2; Object.hasOwn(merged, name) && Number(merged[name]) !== id; n++) name = `${base}-${n}`;
      merged[name] = id;
      byId.set(id, name);
    }
    if (entries.some(e => e.name === name)) continue;
    entries.push({ name, labelOverride: String(a.name || model), ...(provider === 'openai' ? { maxEffort: 'xhigh', behavesAs } : {}) });
  }
  return { entries, aliases: merged };
}

/**
 * Modèles ajoutés par l'utilisateur lui-même (noms de son fichier d'alias local) : gardés quand l'installation est relancée,
 * au lieu d'être écrasés par la liste des modèles Claude.
 */
export function keepUserModels(claudeModels, current, aliasNames) {
  const own = new Set((aliasNames || []).map(n => String(n).toLowerCase()));
  const have = new Set(claudeModels.map(m => String(m.name).toLowerCase()));
  const kept = (current || []).filter(m => m && own.has(String(m.name || '').toLowerCase()) && !have.has(String(m.name).toLowerCase()) && !appRefusesName(m.name));
  return [...claudeModels, ...kept];
}

/**
 * Bibliothèques de plugins officielles d'Anthropic (celles que l'app propose elle-même aux organisations : réglage
 * allowedPluginMarketplaces). Sans elles, le Répertoire › Plugins de l'app est vide en mode passerelle (« Votre organisation
 * n'a pas fourni de plugins »). « available » : listées dans le Répertoire, chacun installe ce qu'il veut ; l'app les
 * télécharge elle-même depuis GitHub et les tient à jour.
 */
export const PLUGIN_MARKETPLACES = [
  { source: 'github', repo: 'anthropics/claude-plugins-official' },   // plugins Claude Code (claude.com/marketplace)
  { source: 'github', repo: 'anthropics/knowledge-work-plugins' },    // plugins Cowork
  { source: 'github', repo: 'anthropics/financial-services' },
  { source: 'github', repo: 'anthropics/claude-for-legal' },
  { source: 'github', repo: 'anthropics/life-sciences' },
];

/** bibliothèques officielles + celles déjà déclarées (par l'utilisateur ou son administrateur), sans doublon */
export function keepMarketplaces(current) {
  const id = m => String(m?.repo || m?.url || '').trim().toLowerCase().replace(/^https?:\/\/github\.com\//, '').replace(/\/+$/, '').replace(/\.git$/, '');
  const have = new Set(PLUGIN_MARKETPLACES.map(id));
  const kept = (Array.isArray(current) ? current : []).filter(m => m && typeof m === 'object' && id(m) && !have.has(id(m)));
  return [...PLUGIN_MARKETPLACES, ...kept];
}

/** connecteur intégré de l'app sans les identifiants qu'elle exige (elle l'écarte au démarrage, erreur dans son journal) */
const unusable = c => (c.server === 'github' && !c.clientId) || (c.server === 'microsoft365' && (!c.clientId || !c.tenantId));

/**
 * Connecteurs distants de l'app : ceux par défaut (Notion) + ceux déjà déclarés dans la configuration gérée de l'utilisateur
 * (rien n'est retiré à qui les a déjà, ex. Trendtrack ou Meta Ads posés par une version d'avant), sans doublon ; le serveur de
 * recherche web (server « websearch ») n'est pas un connecteur : il est reposé à part, d'après le choix --recherche-web.
 */
export function keepConnectors(current, defaults = REMOTE_CONNECTORS) {
  const key = c => String(c?.url || c?.name || '').trim().toLowerCase().replace(/\/+$/, '');
  const have = new Set(defaults.map(key));
  const kept = [];
  for (const c of Array.isArray(current) ? current : []) {
    if (!c || typeof c !== 'object' || c.server === 'websearch' || !key(c) || have.has(key(c))) continue;
    if (unusable(c)) continue;                     // GitHub / Microsoft 365 posés sans identifiant par la 3.64.x : refusés par l'app
    have.add(key(c));
    kept.push(c);
  }
  return [...defaults, ...kept];
}

/** valeurs des réglages gérés (texte ; JSON pour les objets). webSearch : 'fs' (défaut : France Student cherche, aucune entrée), 'off' ou { provider, key } */
export function policyValues({ url, token, version, statusCommand, claudeModels, marketplaces = PLUGIN_MARKETPLACES, webSearch = 'fs', network = 'tout', connectors = [] }) {
  return {
    // sans lui, l'app suit le mode choisi par l'utilisateur : déjà connecté à son compte claude.ai, elle ignorait la passerelle
    // (vu le 09/12 chez un utilisateur : « Forfait Free », aucune demande reçue, diagnostic tout vert)
    deploymentMode: '3p',
    // apps d'avant la 4.16336 (sans deploymentMode) : le choix « compte claude.ai » est ignoré (existe depuis la 1.3834)
    disableDeploymentModeChooser: JSON.stringify(true),
    inferenceProvider: 'gateway',
    inferenceGatewayBaseUrl: url,
    inferenceGatewayApiKey: token,
    inferenceGatewayAuthScheme: 'bearer',
    ...managedSettings({ version, statusLauncher: statusCommand, claudeModels, webSearch: webSearchServer(webSearch), network, connectors: keepConnectors(connectors) }),
    claudeAiImport: JSON.stringify({ enabled: true }),
    allowedPluginMarketplaces: JSON.stringify(marketplaces),
  };
}

const ps = s => `'${String(s).replace(/'/g, "''")}'`;
const b64 = obj => Buffer.from(JSON.stringify(obj), 'utf8').toString('base64');

/**
 * Script PowerShell lancé avec les droits administrateur (une fenêtre d'accord Windows) : sauvegarde des réglages d'avant
 * (une seule fois : la 1re sauvegarde est gardée), réglages écrits, programme de ligne d'état copié. Résultat dans resultFile.
 */
export function elevatedInstallScript({ values, backupFile, files, programDir, resultFile }) {
  return `
$ErrorActionPreference = 'Stop'
try {
  $key = ${ps(POLICY_KEY)}
  $backup = ${ps(backupFile)}
  # réglages déjà posés par FS-CLI (installation précédente, passerelle de test) : jamais pris pour ceux d'avant FS-CLI
  $cur = Get-ItemProperty -Path $key -ErrorAction SilentlyContinue
  $ours = $cur -and ((([string]$cur.organizationAnnouncement) -match '"id":"fs-cli-') -or (([string]$cur.inferenceGatewayBaseUrl) -match '^http://(127\\.0\\.0\\.1|localhost):'))
  if ((Test-Path $key) -and -not $ours -and -not (Test-Path $backup)) { & reg.exe export 'HKLM\\SOFTWARE\\Policies\\Claude' $backup /y | Out-Null }
  if (-not (Test-Path $key)) { New-Item -Path $key -Force | Out-Null }
  $values = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String(${ps(b64(values))})) | ConvertFrom-Json
  foreach ($p in $values.PSObject.Properties) { Set-ItemProperty -Path $key -Name $p.Name -Value ([string]$p.Value) -Type String }
  New-Item -ItemType Directory -Force -Path ${ps(programDir)} | Out-Null
  $files = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String(${ps(b64(files))})) | ConvertFrom-Json
  foreach ($f in $files) { Copy-Item -LiteralPath $f.from -Destination $f.to -Force }
  'ok' | Out-File -LiteralPath ${ps(resultFile)} -Encoding utf8
} catch { ('erreur : ' + $_.Exception.Message) | Out-File -LiteralPath ${ps(resultFile)} -Encoding utf8 }
`;
}

/** retour arrière (droits administrateur) : réglages de l'app retirés (ceux d'avant remis s'il y en avait), programme supprimé */
export function elevatedUninstallScript({ backupFile, programDir, resultFile }) {
  return `
$ErrorActionPreference = 'Stop'
try {
  $key = ${ps(POLICY_KEY)}
  if (Test-Path $key) { Remove-Item -Path $key -Recurse -Force }
  $backup = ${ps(backupFile)}
  # sauvegarde qui contient elle-même des réglages de FS-CLI (prise par erreur sur une installation précédente) : jamais remise
  if ((Test-Path $backup) -and -not ((Get-Content -LiteralPath $backup -Raw) -match 'fs-cli-|http://(127\\.0\\.0\\.1|localhost):')) { & reg.exe import $backup | Out-Null }
  if (Test-Path ${ps(programDir)}) { Remove-Item -LiteralPath ${ps(programDir)} -Recurse -Force }
  'ok' | Out-File -LiteralPath ${ps(resultFile)} -Encoding utf8
} catch { ('erreur : ' + $_.Exception.Message) | Out-File -LiteralPath ${ps(resultFile)} -Encoding utf8 }
`;
}

/** lance un script PowerShell avec les droits administrateur (fenêtre d'accord de Windows) et attend sa fin */
export function elevatedRunner(script) {
  const enc = Buffer.from(script, 'utf16le').toString('base64');
  return `
try {
  $p = Start-Process powershell.exe -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList '-NoProfile','-NonInteractive','-EncodedCommand','${enc}'
  "code=$($p.ExitCode)"
} catch { "refusé : $($_.Exception.Message)" }
`;
}

/** commande de la passerelle de l'app : Windows sans fenêtre (conhost --headless, Windows 10 2004+) ; ailleurs node directement */
export function gatewayCommand({ node, cliJs, port = APP_PORT, platform = 'win32' }) {
  return platform === 'win32'
    ? { target: 'conhost.exe', args: ['--headless', node, cliJs, 'gateway', '--fs-port', String(port)] }
    : { target: node, args: [cliJs, 'gateway', '--fs-port', String(port)] };
}

const quoteArg = a => (/[\s"]/.test(a) ? `"${String(a).replace(/"/g, '\\"')}"` : String(a));

/**
 * script PowerShell : raccourcis (dossier Démarrage pour la passerelle, menu Démarrer pour le rafraîchissement + touche, et
 * pour le retour à l'app officielle si `restore` est donné)
 */
export function shortcutsScript({ startupDir, programsDir, gateway, refresh, restore = null, workDir }) {
  const one = (file, cmd, extra = '', style = 7) => `
$s = $sh.CreateShortcut(${ps(file)})
$s.TargetPath = ${ps(cmd.target)}
$s.Arguments = ${ps(cmd.args.map(quoteArg).join(' '))}
$s.WorkingDirectory = ${ps(workDir)}
$s.WindowStyle = ${style}
${extra}
$s.Save()`;
  return `
$ErrorActionPreference = 'Stop'
$sh = New-Object -ComObject WScript.Shell
${one(path.win32.join(startupDir, STARTUP_NAME), gateway, "$s.Description = 'Passerelle France Student pour l''app Claude (FS-CLI)'")}
${one(path.win32.join(programsDir, REFRESH_NAME), refresh, `$s.Hotkey = ${ps(REFRESH_HOTKEY)}\n$s.Description = 'Synchronise tes conversations France Student et relance l''app Claude'`)}
${restore ? one(path.win32.join(programsDir, RESTORE_NAME), restore, "$s.Description = 'Remet l''app Claude officielle, avec tes conversations Claude d''avant (FS-CLI)'", 1) : ''}
'ok'
`;
}

/** script PowerShell : le seul raccourci « Revenir à Claude officiel » (créé après coup pour ceux qui ont installé avant lui) */
export function restoreShortcutScript({ programsDir, restore, workDir }) {
  return `
$ErrorActionPreference = 'Stop'
$sh = New-Object -ComObject WScript.Shell
$s = $sh.CreateShortcut(${ps(path.win32.join(programsDir, RESTORE_NAME))})
$s.TargetPath = ${ps(restore.target)}
$s.Arguments = ${ps(restore.args.map(quoteArg).join(' '))}
$s.WorkingDirectory = ${ps(workDir)}
$s.WindowStyle = 1
$s.Description = 'Remet l''app Claude officielle, avec tes conversations Claude d''avant (FS-CLI)'
$s.Save()
'ok'
`;
}

let knownFolders;
/**
 * Vrais dossiers Démarrage et Programmes de l'utilisateur, d'après Windows ([Environment]::GetFolderPath) : ils peuvent être
 * redirigés ailleurs que sous %APPDATA% (OneDrive, stratégie d'entreprise). Lu une fois ; null si illisible.
 */
export function windowsFolders(query = null) {
  if (!query && knownFolders !== undefined) return knownFolders;
  let r = null;
  try {
    const script = "[Console]::OutputEncoding = [Text.Encoding]::UTF8; [Environment]::GetFolderPath('Startup'); [Environment]::GetFolderPath('Programs')";
    const text = query ? query(script) : String(spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true, timeout: 20_000 }).stdout || '');
    const [startup, programs] = text.replace(/^﻿/, '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    if (startup && programs && path.win32.isAbsolute(startup) && path.win32.isAbsolute(programs)) r = { startup, programs };
  } catch {}
  if (!query) knownFolders = r;
  return r;
}

/**
 * dossiers Windows de l'utilisateur pour les raccourcis : les vrais (windowsFolders) ; à défaut, déduits de %APPDATA%.
 * folders : dossiers déjà connus (tests) ; un env donné à la main (tests) n'interroge pas Windows.
 */
export function shortcutDirs(env = process.env, { folders = undefined } = {}) {
  const f = folders !== undefined ? folders : (env === process.env && process.platform === 'win32' ? windowsFolders() : null);
  if (f?.startup && f?.programs) return { startupDir: f.startup, programsDir: f.programs };
  const appData = env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  const programs = path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs');
  return { startupDir: path.join(programs, 'Startup'), programsDir: programs };
}

/** clé où Windows note les éléments de démarrage désactivés (Gestionnaire des tâches › Démarrage) : une valeur par raccourci */
export const STARTUP_APPROVED_KEY = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\StartupFolder';
/** octets de StartupApproved → true si l'élément est désactivé (1er octet impair : 03 ; 02 = activé) ; absent → false */
export const startupDisabled = bytes => Array.isArray(bytes) && bytes.length > 0 && (Number(bytes[0]) & 1) === 1;

/** script PowerShell (lecture seule) : 1er octet de StartupApproved pour le raccourci de la passerelle, ou rien */
export function startupApprovedReadScript(name = STARTUP_NAME) {
  return `try { $n = ${ps(name)}; $v = (Get-ItemProperty -LiteralPath ${ps(STARTUP_APPROVED_KEY)} -Name $n -ErrorAction Stop).$n; if ($v) { [int]$v[0] } } catch { }`;
}

/**
 * script PowerShell : raccourci de la passerelle réactivé dans Gestionnaire des tâches › Démarrage (1er octet mis à 02, le reste
 * gardé). Seulement s'il est désactivé ; lancé par « fs-cli app-diagnostic --reparer », jamais en silence. Écrit « ok » ou « rien ».
 */
export function startupEnableScript(name = STARTUP_NAME) {
  return `
$ErrorActionPreference = 'Stop'
$key = ${ps(STARTUP_APPROVED_KEY)}
$name = ${ps(name)}
$v = $null
try { $v = (Get-ItemProperty -LiteralPath $key -Name $name).$name } catch { }
if ($v -and ($v[0] -band 1)) { $v[0] = 2; Set-ItemProperty -LiteralPath $key -Name $name -Value ([byte[]]$v) -Type Binary; 'ok' } else { 'rien' }
`;
}

/**
 * Plan d'installation (rien n'est fait ici). → { values, files, programDir, statusCommand, gateway, refresh, backupFile, url }
 */
export function planInstall({ fsHome, node, cliJs, token, version, claudeModels, marketplaces, port = APP_PORT, env = process.env, platform = 'win32', webSearch = 'fs', network = 'tout', connectors = [] }) {
  const win = platform === 'win32';
  const P = win ? path.win32 : path.posix;
  const programDir = statusProgramDir({ env, platform });
  const stage = path.join(fsHome, 'claude-app', 'programme');
  const prog = writeStatusProgram({ dir: stage, target: programDir, node, platform });
  const url = `http://127.0.0.1:${port}`;
  const values = policyValues({ url, token, version, statusCommand: prog.command, claudeModels, marketplaces: keepMarketplaces(marketplaces), webSearch, network, connectors });
  return {
    url, values, programDir, statusCommand: prog.command, platform,
    files: prog.files.map(f => ({ from: f, to: P.join(programDir, path.basename(f)) })),
    // sauvegarde des réglages d'avant : export du registre (Windows), copie du fichier de réglages (macOS : plist, Linux : json)
    backupFile: path.join(fsHome, 'claude-app', 'sauvegardes', win ? 'reglages-app-avant-fs-cli.reg' : platform === 'darwin' ? 'reglages-app-avant-fs-cli.plist' : 'reglages-app-avant-fs-cli.json'),
    gateway: gatewayCommand({ node, cliJs, port, platform }),
    refresh: win ? { target: 'conhost.exe', args: ['--headless', node, cliJs, 'app-refresh'] } : { target: node, args: [cliJs, 'app-refresh'] },
    restore: { target: node, args: [cliJs, 'app-uninstall', '--pause'] },
  };
}
