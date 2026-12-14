// « Installe le MCP de Roblox Studio » : un MCP installé par une simple phrase, dans l'app Claude, Claude Code et le terminal.
// En mode France Student, l'app n'a aucun bouton pour ajouter un MCP local ; elle lit pourtant ceux de son fichier
// claude_desktop_config.json (chat, Cowork) et l'onglet Code lit ceux de Claude Code (~/.claude.json). Ici FS-CLI :
//   1. reconnaît le MCP demandé (catalogue ci-dessous ; un service en ligne connu → adresse et connexion au compte),
//   2. vérifie ce qu'il faut sur le PC et installe ce qui manque (serveur Python de Blender, lanceur de Roblox Studio…),
//   3. l'écrit aux trois endroits (FS-CLI, app, Claude Code) sans jamais remplacer un serveur déjà configuré,
//   4. le teste (liste de ses outils), puis l'inscription sur France Student (tous les modèles) se fait en fond.
// Ce que l'appli elle-même doit autoriser (option MCP de Roblox Studio, extension de Blender) reste à l'utilisateur.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { loadMcpConfig, saveMcpConfig } from './mcp.js';
import { REMOTE_CONNECTORS } from './claudeapp.js';

const DEEPWIKI = { name: 'DeepWiki', url: 'https://mcp.deepwiki.com/mcp' };

/** MCP du PC que FS-CLI sait installer. name : nom du serveur (celui de l'app et des modèles) */
export const LOCAL_MCP = [
  { id: 'roblox-studio', name: 'Roblox_Studio', label: 'Roblox Studio', words: /\broblox(?:[\s_-]*studio)?\b/i },
  { id: 'navigateur', name: 'playwright', label: 'le navigateur', words: /\b(navigateur|browser|playwright)\b/i },
  { id: 'blender', name: 'blender', label: 'Blender', words: /\bblender\b/i },
];

const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const VERB = /\b(install\w*|ajoute[rz]?|ajout|branche[rz]?|connecte[rz]?|mets?|active[rz]?|configure[rz]?|add|setup|set up)\b/i;
const MCP_WORD = /\b(mcp|connecteurs?|connectors?)\b/i;

/**
 * « installe le MCP de Roblox Studio », « ajoute le connecteur blender », « branche le mcp notion » →
 * { kind: 'local', entry } | { kind: 'remote', name, url } | { kind: 'inconnu', what } ; null si ce n'est pas une demande d'installation.
 * Une seule ligne courte, un verbe d'ajout et le mot MCP/connecteur, pas d'adresse (« ajoute le connecteur https://… » : connectors.js).
 */
export function installRequest(text) {
  const t = String(text || '').trim();
  if (!t || t.length > 160 || t.includes('\n') || /https?:\/\//i.test(t)) return null;
  if (!VERB.test(t) || !MCP_WORD.test(t)) return null;
  // une vraie tâche qui parle d'un MCP (« ajoute un outil au mcp de mon projet ») n'est pas une installation
  if (/\b(code|fichier|projet|script|fonction|bug|outil\s+(?:au|dans))\b/i.test(t)) return null;
  const local = LOCAL_MCP.find(e => e.words.test(t));
  if (local) return { kind: 'local', entry: local };
  const n = norm(t);
  const remote = [...REMOTE_CONNECTORS, DEEPWIKI].find(c => new RegExp(`(^| )${norm(c.name)}( |$)`).test(n));
  if (remote) return { kind: 'remote', name: norm(remote.name).replace(/ /g, '-'), url: remote.url, label: remote.name };
  const what = n.replace(/\b(s il te plait|stp|installe[rz]?|install|ajoute[rz]?|ajout|branche[rz]?|connecte[rz]?|mets?|active[rz]?|configure[rz]?|add|setup|le|la|les|l|un|une|du|de|des|d|mon|ma|mes|moi|pour|sur|dans|the|a|mcp|connecteurs?|connectors?|serveur|server)\b/g, ' ').replace(/\s+/g, ' ').trim();
  return what && what.length <= 40 ? { kind: 'inconnu', what } : null;
}

/** liste lisible des MCP installables par une phrase (réponse à un nom inconnu) */
export function catalogText() {
  const remote = [...REMOTE_CONNECTORS, DEEPWIKI].map(c => c.name).join(', ');
  return `Sur ton PC : ${LOCAL_MCP.map(e => e.label.replace(/^le /, '')).join(', ')}. En ligne (connexion à ton compte si le service la demande) : ${remote}. `
    + 'Pour un autre service en ligne, donne son adresse : « ajoute le connecteur https://… ».';
}

// ── Recherche sur le PC ─────────────────────────────────────────────────────────────────────────────────────────────

const exists = p => { try { fs.accessSync(p); return true; } catch { return false; } };
const dirs = p => { try { return fs.readdirSync(p, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name); } catch { return []; } };
const mtime = p => { try { return fs.statSync(p).mtimeMs; } catch { return 0; } };

/** StudioMCP.exe le plus récent (Windows) → chemin | null */
export function findStudioMcp({ localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local') } = {}) {
  const base = path.join(localAppData, 'Roblox', 'Versions');
  const found = dirs(base).map(d => path.join(base, d, 'StudioMCP.exe')).filter(exists).sort((a, b) => mtime(b) - mtime(a));
  return found[0] || null;
}

/** blender.exe le plus récent → chemin | null */
export function findBlender({ platform = process.platform, programFiles = process.env.ProgramFiles || 'C:\\Program Files' } = {}) {
  if (platform === 'darwin') return exists('/Applications/Blender.app/Contents/MacOS/Blender') ? '/Applications/Blender.app/Contents/MacOS/Blender' : null;
  if (platform !== 'win32') {
    for (const p of ['/usr/bin/blender', '/usr/local/bin/blender', '/snap/bin/blender']) if (exists(p)) return p;
    return null;
  }
  const base = path.join(programFiles, 'Blender Foundation');
  const ver = s => (s.match(/(\d+)\.(\d+)/) || [0, 0, 0]).slice(1).map(Number);
  const found = dirs(base).map(d => ({ d, v: ver(d) })).sort((a, b) => b.v[0] - a.v[0] || b.v[1] - a.v[1])
    .map(x => path.join(base, x.d, 'blender.exe')).filter(exists);
  return found[0] || null;
}

/** extension MCP déjà installée dans Blender ? (dossier extensions/<dépôt>/mcp) */
export function blenderExtensionInstalled({ appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming') } = {}) {
  const base = path.join(appData, 'Blender Foundation', 'Blender');
  return dirs(base).some(v => dirs(path.join(base, v, 'extensions')).some(r => exists(path.join(base, v, 'extensions', r, 'mcp'))));
}

/** Python 3.10 ou plus → { cmd, args } | null */
export function findPython({ platform = process.platform, run = spawnSync } = {}) {
  const tries = platform === 'win32' ? [['py', ['-3']], ['python', []], ['python3', []]] : [['python3', []], ['python', []]];
  for (const [cmd, pre] of tries) {
    const r = run(cmd, [...pre, '-c', 'import sys;print("%d.%d" % sys.version_info[:2])'], { encoding: 'utf8', windowsHide: true, timeout: 20000 });
    const m = /^(\d+)\.(\d+)/.exec(String(r?.stdout || '').trim());
    if (r?.status === 0 && m && (Number(m[1]) > 3 || (Number(m[1]) === 3 && Number(m[2]) >= 10))) return { cmd, args: pre };
  }
  return null;
}

// Serveur MCP officiel de Blender (Blender Lab). Pas le paquet PyPI « blender-mcp », qui est un autre projet.
// Méthode du README officiel : pip + git. Sans git : archive par l'API publique du dépôt (la page web de l'archive est derrière
// un contrôle anti-robot de Cloudflare, vu le 14/12 : pip recevait 403).
export const BLENDER_MCP_GIT = 'git+https://projects.blender.org/lab/blender_mcp.git#subdirectory=mcp';
export const BLENDER_MCP_ARCHIVE = 'https://projects.blender.org/api/v1/repos/lab/blender_mcp/archive/main.zip';
export const BLENDER_EXTENSION_HOW = 'dans Blender, Préférences › Extensions : ajoute le dépôt https://lab.blender.org/, puis installe et active « MCP »';
/** télécharge et décompresse l'archive avec le Python du serveur → dossier du serveur (…/mcp) | null */
const UNZIP_PY = 'import io,sys,urllib.request,zipfile\n'
  + 'r=urllib.request.urlopen(urllib.request.Request(sys.argv[1],headers={"User-Agent":"FS-CLI"}),timeout=180)\n'
  + 'zipfile.ZipFile(io.BytesIO(r.read())).extractall(sys.argv[2])';

// ── Entrées de configuration ────────────────────────────────────────────────────────────────────────────────────────

/** lanceur de Roblox Studio écrit par FS-CLI : StudioMCP.exe de la version installée la plus récente, retrouvé à chaque lancement */
export const STUDIO_LAUNCHER = [
  '@echo off',
  'for /f "delims=" %%D in (\'dir /b /ad /o-d "%LOCALAPPDATA%\\Roblox\\Versions" 2^>nul\') do (',
  '  if exist "%LOCALAPPDATA%\\Roblox\\Versions\\%%D\\StudioMCP.exe" (',
  '    "%LOCALAPPDATA%\\Roblox\\Versions\\%%D\\StudioMCP.exe" %*',
  '    exit /b',
  '  )',
  ')',
  'echo Roblox Studio est introuvable sur ce PC 1>&2',
  'exit /b 1',
  '',
].join('\r\n');

/** commande lancée par l'app (Windows : les .cmd/.bat et npx passent par cmd.exe) */
const winCmd = (file, args = []) => ({ command: 'cmd.exe', args: ['/c', file, ...args] });

/** serveur du même MCP déjà configuré quelque part (même nom, ou même programme) → { name, entry, where } | null */
export function alreadyConfigured(entry, configs) {
  const same = (n, s) => n.toLowerCase() === entry.name.toLowerCase()
    || (entry.id === 'roblox-studio' && /StudioMCP|Roblox\\mcp\.bat/i.test(JSON.stringify(s)))
    || (entry.id === 'blender' && /blender-mcp|blmcp/i.test(JSON.stringify(s)))
    || (entry.id === 'navigateur' && /@playwright\/mcp/i.test(JSON.stringify(s)));
  for (const [where, servers] of Object.entries(configs)) {
    for (const [n, s] of Object.entries(servers || {})) if (s && !s.disabled && same(n, s)) return { name: n, entry: s, where };
  }
  return null;
}

// ── Installation ────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Prépare le serveur d'un MCP du PC → { ok, entry?: {command,args,env}, notes:[], error? } (rien d'écrit dans les configs ici).
 * d : { home (dossier FS-CLI), platform, run, say(texte), findStudio, findBlender, findPython, extensionInstalled, nodeDir }
 */
export async function prepareLocal(e, d = {}) {
  const platform = d.platform || process.platform;
  const run = d.run || spawnSync;
  const say = d.say || (() => {});
  const notes = [];
  if (e.id === 'roblox-studio') {
    if (platform !== 'win32') return { ok: false, notes, error: 'l\'installation automatique de Roblox Studio n\'est faite que sous Windows pour l\'instant' };
    const exe = (d.findStudio || findStudioMcp)();
    if (!exe) return { ok: false, notes, error: 'Roblox Studio n\'est pas installé sur ce PC (son MCP est fourni avec Studio) : installe Roblox Studio puis redemande' };
    const official = path.join(d.localAppData || process.env.LOCALAPPDATA || '', 'Roblox', 'mcp.bat');
    let launcher = official;
    if (!exists(official)) {                                       // pas encore créé par Studio : le nôtre, même principe
      launcher = path.join(d.home, 'mcp', 'roblox-studio-mcp.cmd');
      fs.mkdirSync(path.dirname(launcher), { recursive: true });
      fs.writeFileSync(launcher, STUDIO_LAUNCHER);
    }
    notes.push('Ouvre Roblox Studio avec ta place, MCP activé dans Studio, pour qu\'il réponde.');
    return { ok: true, entry: winCmd(launcher), notes };
  }
  if (e.id === 'navigateur') {
    const outDir = path.join(d.home, 'navigateur');
    const args = ['-y', '@playwright/mcp@latest', '--caps', 'vision,pdf,devtools', '--output-dir', outDir];
    notes.push('Il ouvre son propre navigateur (séparé de ton Chrome) la première fois qu\'un modèle s\'en sert.');
    return { ok: true, entry: platform === 'win32' ? winCmd('npx', args) : { command: 'npx', args }, notes };
  }
  if (e.id === 'blender') {
    const blender = (d.findBlender || findBlender)({ platform });
    if (!blender) return { ok: false, notes, error: 'Blender n\'est pas installé sur ce PC : installe Blender (blender.org) puis redemande' };
    const py = (d.findPython || findPython)({ platform, run });
    if (!py) return { ok: false, notes, error: 'il faut Python 3.10 ou plus pour le serveur MCP de Blender (python.org, case « Add python.exe to PATH ») : installe-le puis redemande' };
    const venv = path.join(d.home, 'mcp', 'blender');
    const bin = platform === 'win32' ? path.join(venv, 'Scripts') : path.join(venv, 'bin');
    const server = path.join(bin, platform === 'win32' ? 'blender-mcp.exe' : 'blender-mcp');
    if (!exists(server)) {
      say('Installation du serveur MCP officiel de Blender (Blender Lab), une minute environ…');
      const mk = run(py.cmd, [...py.args, '-m', 'venv', venv], { encoding: 'utf8', windowsHide: true, timeout: 180000 });
      if (mk.status !== 0) return { ok: false, notes, error: `environnement Python non créé : ${String(mk.stderr || mk.error?.message || '').trim().slice(-200)}` };
      const vpy = path.join(bin, platform === 'win32' ? 'python.exe' : 'python');
      let src = BLENDER_MCP_GIT;
      if (run('git', ['--version'], { encoding: 'utf8', windowsHide: true, timeout: 20000 }).status !== 0) {
        const dest = path.join(d.home, 'mcp', 'blender-src');
        fs.rmSync(dest, { recursive: true, force: true });
        const dl = run(vpy, ['-c', UNZIP_PY, BLENDER_MCP_ARCHIVE, dest], { encoding: 'utf8', windowsHide: true, timeout: 300000 });
        const top = dirs(dest).map(x => path.join(dest, x, 'mcp')).find(exists);
        if (dl.status !== 0 || !top) return { ok: false, notes, error: `serveur de Blender non téléchargé : ${String(dl.stderr || dl.error?.message || '').trim().slice(-200)}` };
        src = top;
      }
      const pip = run(vpy, ['-m', 'pip', 'install', '--disable-pip-version-check', '-q', src], { encoding: 'utf8', windowsHide: true, timeout: 600000 });
      if (pip.status !== 0 || !exists(server)) return { ok: false, notes, error: `serveur de Blender non installé : ${String(pip.stderr || pip.error?.message || '').trim().slice(-300)}` };
    }
    if (!(d.extensionInstalled || blenderExtensionInstalled)()) notes.push(`Dernière étape, ${BLENDER_EXTENSION_HOW} : c'est elle qui laisse le serveur piloter Blender.`);
    notes.push('Blender doit être ouvert pour qu\'il réponde.');
    return { ok: true, entry: { command: server, env: { BLENDER_PATH: blender } }, notes };
  }
  return { ok: false, notes, error: 'MCP inconnu' };
}

/** ajoute un serveur au fichier de l'app (claude_desktop_config.json) s'il n'y est pas → 'ajouté' | 'déjà là' | 'app absente' */
export function addLocalToApp(configFile, name, entry) {
  if (!configFile || !exists(path.dirname(configFile))) return 'app absente';
  let cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(configFile, 'utf8')); } catch (err) { if (err.code !== 'ENOENT') throw err; }
  cfg.mcpServers ||= {};
  if (cfg.mcpServers[name]) return 'déjà là';
  cfg.mcpServers[name] = { command: entry.command, ...(entry.args?.length ? { args: entry.args } : {}), ...(entry.env ? { env: entry.env } : {}) };
  fs.writeFileSync(configFile, JSON.stringify(cfg, null, 2) + '\n');
  return 'ajouté';
}

/** ajoute à Claude Code (onglet Code de l'app, fs-cli claude) par sa propre commande → 'ajouté' | 'déjà là' | 'absent' | 'échec' */
export function addLocalToClaudeCode(name, entry, { claude, existing = {}, run = spawnSync } = {}) {
  if (existing[name]) return 'déjà là';
  if (!claude) return 'absent';
  const json = JSON.stringify({ type: 'stdio', command: entry.command, args: entry.args || [], ...(entry.env ? { env: entry.env } : {}) });
  const r = run(claude.cmd, [...(claude.args || []), 'mcp', 'add-json', '--scope', 'user', name, json], { encoding: 'utf8', windowsHide: true, timeout: 60000, shell: !!claude.isCmd });
  return r.status === 0 ? 'ajouté' : 'échec';
}

/**
 * Installation complète d'un MCP du PC → { ok, name, tools, notes, places:{fscli,app,claudeCode}, error? }
 * d : { home (dossier FS-CLI : fichiers installés), cwd (dossier des configs MCP, ~), appConfig, claudeJson, claude, manager(), say,
 *       readClaudeCode(file) → {nom: entrée}, … (prepareLocal) }
 */
export async function installLocal(e, d) {
  const fsCli = loadMcpConfig(d.cwd || os.homedir()).mcpServers || {};
  const app = (() => { try { return JSON.parse(fs.readFileSync(d.appConfig, 'utf8')).mcpServers || {}; } catch { return {}; } })();
  const cc = d.readClaudeCode ? d.readClaudeCode(d.claudeJson) : {};
  const found = alreadyConfigured(e, { 'FS-CLI': fsCli, app, 'Claude Code': cc });
  let name = e.name, entry, notes = [];
  if (found) {                                                     // déjà configuré quelque part : on réutilise tel quel
    name = found.name;
    entry = { command: found.entry.command, ...(found.entry.args ? { args: found.entry.args } : {}), ...(found.entry.env ? { env: found.entry.env } : {}) };
    if (!entry.command) return { ok: false, name, notes, error: `« ${name} » est déjà configuré, mais pas comme un programme du PC` };
  } else {
    const p = await prepareLocal(e, d);
    if (!p.ok) return { ok: false, name, notes: p.notes, error: p.error };
    entry = p.entry; notes = p.notes;
  }
  const places = {};
  if (!fsCli[name]) {
    const user = Object.fromEntries(Object.entries(fsCli).filter(([, s]) => s?._scope === 'user'));
    const saved = saveMcpConfig('user', d.cwd || os.homedir(), { mcpServers: { ...user, [name]: { ...entry, description: `${e.label} (installé par FS-CLI)` } } });
    places.fscli = saved.ok ? 'ajouté' : 'échec';
  } else places.fscli = 'déjà là';
  places.app = addLocalToApp(d.appConfig, name, entry);
  places.claudeCode = addLocalToClaudeCode(name, entry, { claude: d.claude, existing: cc, run: d.run });
  // test réel : le serveur démarre et donne ses outils (Studio ou Blender fermés : ses outils sont quand même listés)
  let tools = [];
  const mgr = d.manager?.();
  if (mgr) {
    const r = await mgr.test(name, 60000).catch(err => ({ ok: false, error: err.message }));
    if (!r.ok) return { ok: false, name, notes, places, error: `installé, mais le serveur ne démarre pas : ${String(r.error || '').slice(0, 200)}` };
    tools = r.tools || [];
  }
  if (found) notes.unshift(`Déjà configuré (${found.where}) : rien de réinstallé.`);
  return { ok: true, name, tools, notes, places };
}

/** réponse à l'utilisateur, courte */
export function installText(e, r, { registering = false } = {}) {
  if (!r.ok) return `${e.label[0].toUpperCase() + e.label.slice(1)} non installé : ${r.error}.`;
  const n = r.tools.length;
  const lines = [`${e.label[0].toUpperCase() + e.label.slice(1)} est installé${n ? ` (${n} outil${n > 1 ? 's' : ''})` : ' (ses outils apparaissent dès que le programme est ouvert)'}.`];
  if (registering) lines.push('Il sera utilisable par tous les modèles (Claude, GPT, site France Student) dans une minute environ.');
  if (r.places?.app === 'ajouté') lines.push('Dans l\'app Claude, il apparaît dans Plug-ins › Connecteurs après la relance de l\'app (Ctrl+Alt+R) ; les modèles peuvent déjà s\'en servir avant.');
  lines.push(...r.notes);
  return lines.join('\n');
}
