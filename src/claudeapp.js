// App Claude (Claude Desktop) branchée sur France Student par la passerelle de FS-CLI (mode « fournisseur tiers »).
// Ce module prépare, par les voies officielles de l'app :
//  - une marketplace de plug-ins dans un dossier du PC (Paramètres › Plug-ins › Add marketplace) : le plug-in « fs »
//    (/fs:conversations, /fs:reprendre, /fs:usage) et le plug-in « mes-skills » (copie des skills de ~/.claude/skills) ;
//  - les serveurs MCP locaux (connecteurs) dans claude_desktop_config.json de l'app, comme dans Paramètres › Développeur.
// Rien n'est supprimé : les fichiers modifiés sont sauvegardés à côté (*.avant-fs-cli-AAAAMMJJ-HHMMSS).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pluginFiles } from './gateway/fschats.js';

export const MARKETPLACE_NAME = 'france-student';

/** dossier de données réellement utilisé par l'app (elle y pose son verrou et ses sessions), pas un dossier créé par un autre */
const usedByApp = d => fs.existsSync(path.join(d, 'lockfile')) || fs.existsSync(path.join(d, 'local-agent-mode-sessions'));

/** dossiers de l'app : données du mode tiers (Windows : %LOCALAPPDATA%\Claude-3p) */
export function appDirs({ env = process.env, home = os.homedir(), platform = process.platform } = {}) {
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    const real = path.join(local, 'Claude-3p');
    // app du Microsoft Store : Windows peut ranger ses données dans le dossier du paquet (LocalCache) au lieu du vrai dossier.
    // Le vrai dossier peut exister sans être celui de l'app (créé par un autre programme) : celui qui a le verrou ou les
    // sessions de l'app l'emporte ; sinon le vrai dossier s'il existe, puis celui du paquet.
    let virt = [];
    try {
      virt = fs.readdirSync(path.join(local, 'Packages')).filter(n => /^Claude_/i.test(n))
        .map(p => path.join(local, 'Packages', p, 'LocalCache', 'Local', 'Claude-3p')).filter(v => fs.existsSync(v));
    } catch {}
    const all = [...(fs.existsSync(real) ? [real] : []), ...virt];
    return { thirdParty: all.find(usedByApp) || all[0] || real };
  }
  if (platform === 'darwin') return { thirdParty: path.join(home, 'Library', 'Application Support', 'Claude-3p') };
  return { thirdParty: path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'Claude-3p') };
}

const stamp = (d = new Date()) => d.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);

/** copie récursive d'un dossier (liens suivis, fichiers > 20 Mo ignorés) → nombre de fichiers copiés */
function copyDir(src, dst, skipped = []) {
  let n = 0;
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    if (e.name === '.git' || e.name === 'node_modules' || e.name === '__pycache__') continue;
    const s = path.join(src, e.name), d = path.join(dst, e.name);
    let st; try { st = fs.statSync(s); } catch { continue; }
    if (st.isDirectory()) n += copyDir(s, d, skipped);
    else if (st.size > 20 * 1024 * 1024) skipped.push(s);
    else { fs.copyFileSync(s, d); n++; }
  }
  return n;
}

/** skills d'un dossier (sous-dossiers contenant SKILL.md) → [{ name, dir }] */
export function listSkills(dir) {
  let ents = [];
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
  return ents.filter(e => !e.name.startsWith('.'))
    .map(e => ({ name: e.name, dir: path.join(dir, e.name) }))
    .filter(s => { try { return fs.statSync(path.join(s.dir, 'SKILL.md')).isFile(); } catch { return false; } });
}

/**
 * Marketplace locale pour l'app : <root>/.claude-plugin/marketplace.json + plugins/fs + plugins/mes-skills.
 * Reconstruite à chaque appel (les skills suivent ~/.claude/skills). → { root, skills, files, skipped }
 */
export function buildMarketplace({ root, skillsDir, version = '0.0.0' }) {
  const plugins = path.join(root, 'plugins');
  fs.rmSync(plugins, { recursive: true, force: true });                  // dossier généré par FS-CLI, rien d'autre dedans
  fs.mkdirSync(path.join(root, '.claude-plugin'), { recursive: true });
  // plug-in « fs » : commandes France Student (réponses de la passerelle, sans appel au modèle)
  for (const [rel, body] of Object.entries(pluginFiles(version))) {
    const f = path.join(plugins, 'fs', rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, rel.endsWith('plugin.json')
      ? JSON.stringify({ ...JSON.parse(body), description: 'France Student dans l\'app Claude : /fs:conversations, /fs:reprendre, /fs:usage (FS-CLI)' }, null, 2) + '\n'
      : body);
  }
  // plug-in « mes-skills » : copie des skills du PC
  const skills = listSkills(skillsDir), skipped = [];
  let files = 0;
  const sp = path.join(plugins, 'mes-skills');
  fs.mkdirSync(path.join(sp, '.claude-plugin'), { recursive: true });
  fs.writeFileSync(path.join(sp, '.claude-plugin', 'plugin.json'), JSON.stringify({
    name: 'mes-skills', version, description: `Tes ${skills.length} skills de ${skillsDir} (copiés par FS-CLI)`,
  }, null, 2) + '\n');
  for (const s of skills) files += copyDir(s.dir, path.join(sp, 'skills', s.name), skipped);
  fs.writeFileSync(path.join(root, '.claude-plugin', 'marketplace.json'), JSON.stringify({
    name: MARKETPLACE_NAME,
    owner: { name: 'FS-CLI' },
    metadata: { description: 'France Student dans l\'app Claude (FS-CLI)', version },
    plugins: [
      { name: 'fs', source: './plugins/fs', description: 'Conversations et usage France Student : /fs:conversations, /fs:reprendre, /fs:usage' },
      { name: 'mes-skills', source: './plugins/mes-skills', description: `Tes ${skills.length} skills` },
    ],
  }, null, 2) + '\n');
  return { root, skills: skills.length, files, skipped };
}

/** serveurs MCP locaux de Claude Code (~/.claude.json : global + projets) → { nom: entrée } */
export function claudeCodeMcp(claudeJson) {
  let j = {};
  try { j = JSON.parse(fs.readFileSync(claudeJson, 'utf8')); } catch { return {}; }
  const all = { ...(j.mcpServers || {}) };
  for (const p of Object.values(j.projects || {})) Object.assign(all, p?.mcpServers || {});
  return all;
}

/**
 * Ajoute des serveurs MCP locaux (programmes lancés sur le PC) à claude_desktop_config.json de l'app. Les serveurs distants
 * (http) et ceux déjà présents sont laissés de côté ; le fichier est sauvegardé avant. Le dossier de l'app n'est jamais créé
 * ici (un dossier créé à la place de l'app la détournait de ses vraies données, app du Microsoft Store) : s'il n'existe pas
 * encore, rien n'est écrit et `waiting` liste les serveurs à ajouter plus tard. → { added, kept, remote, backup, waiting }
 */
export function addDesktopMcp(configFile, servers, { exclude = [] } = {}) {
  let cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(configFile, 'utf8')); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  cfg.mcpServers ||= {};
  const added = [], kept = [], remote = [];
  for (const [name, s] of Object.entries(servers)) {
    if (exclude.includes(name)) continue;
    if (s?.url || s?.type === 'http' || s?.type === 'sse') { remote.push(name); continue; }
    if (!s?.command) continue;
    if (cfg.mcpServers[name]) { kept.push(name); continue; }
    cfg.mcpServers[name] = { command: s.command, ...(s.args?.length ? { args: s.args } : {}), ...(s.env && Object.keys(s.env).length ? { env: s.env } : {}) };
    added.push(name);
  }
  if (added.length && !fs.existsSync(path.dirname(configFile))) return { added: [], kept, remote, backup: null, waiting: added };
  let backup = null;
  if (added.length) {
    if (fs.existsSync(configFile)) { backup = `${configFile}.avant-fs-cli-${stamp()}`; fs.copyFileSync(configFile, backup); }
    fs.writeFileSync(configFile, JSON.stringify(cfg, null, 2) + '\n');
  }
  return { added, kept, remote, backup, waiting: [] };
}

// ── Ligne d'état de l'app (réglage officiel « sessionStatusLine ») ───────────────────────────────────────────────────
// L'app lance un programme et affiche sa première ligne au-dessus de la zone de message : ici le budget de chat France
// Student restant et les nouvelles conversations du jour. Résultat gardé 60 s (l'app relance souvent le programme).

/** « France Student · budget 96 % · conversations 2/50 » ; jamais d'exception (ligne neutre si le budget est illisible) */
export async function statusLine({ now = Date.now(), cacheFile = null, budget = null, created = null, limit = 50, model = undefined, note = undefined } = {}) {
  const file = cacheFile || await statusFile();
  let c = null;
  try { c = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  const fresh = !!c && typeof c.line === 'string' && now - c.at < 60_000;
  // model : nom du modèle qui vient de répondre (passerelle) ; non donné → celui déjà noté dans le fichier
  const mdl = model !== undefined ? (model || null) : (c?.model ?? null);
  // note : chose à faire, affichée en fin de ligne (ex. modèles du compte absents du sélecteur) ; non donnée → celle déjà notée
  const nt = note !== undefined ? (note || null) : (c?.note ?? null);
  if (fresh && mdl === (c.model ?? null) && nt === (c.note ?? null)) return c.line;
  let left = null, n = null;
  if (fresh && Number.isFinite(c.left)) { left = c.left; n = c.n ?? null; }   // budget lu il y a moins d'une minute : seul le modèle a changé
  else {
    try { const b = budget ? await budget() : await (await import('./account.js')).chatBudget(5000); if (b && Number.isFinite(b.left)) left = b.left; } catch {}
    try { n = created ? created() : (await import('./chats.js')).createdToday(now); } catch { n = null; }
  }
  const pct = x => (x > 0 && x < 1 ? `${x.toFixed(1).replace('.', ',')} %` : `${Math.round(x)} %`);
  const parts = ['France Student'];
  if (mdl) parts.push(String(mdl).slice(0, 40));
  if (left != null) parts.push(`budget ${pct(left)}${left <= 10 ? ' (presque vide)' : ''}`);
  if (n != null) parts.push(`conversations ${n}/${limit}`);
  if (nt) parts.push(String(nt).slice(0, 60));
  const line = parts.join(' · ');
  if (left != null) {
    try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify({ at: fresh ? c.at : now, line, left, n, model: mdl, ...(nt ? { note: nt } : {}) })); } catch {}
  }
  return line;
}

/** fichier où la passerelle range la dernière ligne d'état (lu par le programme installé pour l'app) */
export async function statusFile() {
  if (process.env.FS_CLI_STATUS_FILE) return process.env.FS_CLI_STATUS_FILE;
  const { HOME_DIR } = await import('./config.js');
  return path.join(HOME_DIR, 'claude-app', 'statusline.json');
}

// Sur Windows, l'app n'exécute un programme de ligne d'état que s'il est rangé sous « Program Files » (dossier que seul un
// administrateur peut modifier ; journal de l'app : « it must be a full local path under a Program Files folder »). Pour
// respecter cette protection, le programme installé là est AUTONOME : il ne lance aucun fichier du dossier de l'utilisateur,
// il lit seulement la dernière ligne préparée par la passerelle (un fichier texte) et l'affiche, nettoyée.

/** dossier d'installation du programme de ligne d'état */
export function statusProgramDir({ env = process.env, platform = process.platform } = {}) {
  return platform === 'win32' ? path.join(env.ProgramFiles || 'C:\\Program Files', 'FS-CLI') : '/usr/local/lib/fs-cli';
}

/** source du programme autonome (aucune dépendance, aucun autre fichier exécuté) */
export function statusProgramSource() {
  return [
    '// Ligne d\'état de l\'app Claude pour France Student (FS-CLI). Programme autonome : il n\'exécute aucun autre fichier.',
    '// Il affiche la dernière ligne préparée par la passerelle FS-CLI (~/.fs-cli/claude-app/statusline.json), si elle a moins de 30 min.',
    'import fs from \'node:fs\';',
    'import os from \'node:os\';',
    'import path from \'node:path\';',
    'let line = \'France Student\';',
    'try {',
    '  const c = JSON.parse(fs.readFileSync(path.join(os.homedir(), \'.fs-cli\', \'claude-app\', \'statusline.json\'), \'utf8\'));',
    '  if (c && typeof c.line === \'string\' && Math.abs(Date.now() - Number(c.at)) < 30 * 60000) {',
    '    const clean = [...c.line].filter(ch => ch.codePointAt(0) >= 32 && ch.codePointAt(0) !== 127).join(\'\').trim().slice(0, 160);',
    '    if (clean) line = clean;',
    '  }',
    '} catch {}',
    'process.stdout.write(line + \'\\n\');',
    '',
  ].join('\n');
}

/**
 * Écrit le programme de ligne d'état (statusline.mjs) et son lanceur dans `dir` (dossier de préparation) ; `target` est le
 * dossier où ils seront installés (Program Files : la copie demande les droits administrateur, faite à part).
 * → { files:[chemins écrits], command (chemin installé à donner à l'app) }
 */
export function writeStatusProgram({ dir, target = statusProgramDir(), node = process.execPath, platform = process.platform }) {
  fs.mkdirSync(dir, { recursive: true });
  const P = platform === 'win32' ? path.win32 : path.posix;
  const script = path.join(dir, 'statusline.mjs');
  fs.writeFileSync(script, statusProgramSource());
  if (platform === 'win32') {
    const f = path.join(dir, 'statusline.cmd');
    fs.writeFileSync(f, `@echo off\r\n"${node}" "${P.join(target, 'statusline.mjs')}"\r\n`);
    return { files: [script, f], command: P.join(target, 'statusline.cmd') };
  }
  const f = path.join(dir, 'statusline.sh');
  fs.writeFileSync(f, `#!/bin/sh\nexec "${node}" "${P.join(target, 'statusline.mjs')}"\n`, { mode: 0o755 });
  return { files: [script, f], command: P.join(target, 'statusline.sh') };
}

// ── Skills dans Cowork ───────────────────────────────────────────────────────────────────────────────────────────────
// Cowork tourne dans un Linux isolé : il ne voit que les skills du dossier « skills-plugin » de l'app (manifest.json +
// skills/<nom>/SKILL.md). Un skill ajouté à la main dans l'app y est rangé avec creatorType "user" ; on range les skills
// du PC au même endroit, de la même façon. À faire app FERMÉE (elle réécrit ce fichier). manifest.json est sauvegardé avant,
// hors du dossier de l'app.

/** commandes France Student, sous forme de skills (dans Cowork, « /nom » lance un skill) : la passerelle répond elle-même */
export const FS_SKILLS = {
  'fs-usage': { description: 'France Student : budget de chat restant (%) et nouvelles conversations du jour. Tape /fs-usage.', body: 'FSCLI-COMMANDE usage\n' },
  'fs-modele': { description: 'France Student : choisis le modèle qui répond dans cette session, parmi tous ceux de ton compte (Claude, GPT, Ministral). Tape /fs-modele.', body: 'FSCLI-COMMANDE modele $ARGUMENTS\n' },
  'fs-conversations': { description: 'France Student : liste tes conversations du site (ajoute un mot pour filtrer les titres). Tape /fs-conversations.', body: 'FSCLI-COMMANDE conversations $ARGUMENTS\n' },
  'fs-reprendre': { description: 'France Student : continue ici une conversation du site (numéro de /fs-conversations, mot du titre ou identifiant). Tape /fs-reprendre.', body: 'FSCLI-COMMANDE reprendre $ARGUMENTS\n' },
};

/** dossiers « skills-plugin/<org>/<compte> » de l'app (un par compte) */
export function skillsPluginDirs(thirdParty) {
  const base = path.join(thirdParty, 'local-agent-mode-sessions', 'skills-plugin');
  const out = [];
  let orgs = []; try { orgs = fs.readdirSync(base, { withFileTypes: true }).filter(e => e.isDirectory()); } catch { return out; }
  for (const o of orgs) {
    let accs = []; try { accs = fs.readdirSync(path.join(base, o.name), { withFileTypes: true }).filter(e => e.isDirectory()); } catch { continue; }
    for (const a of accs) { const d = path.join(base, o.name, a.name); if (fs.existsSync(path.join(d, 'manifest.json'))) out.push(d); }
  }
  return out;
}

/** description d'un skill, lue dans l'en-tête de SKILL.md (une ligne, 1000 caractères au plus) */
export function skillDescription(file) {
  let t = ''; try { t = fs.readFileSync(file, 'utf8').slice(0, 20000); } catch { return ''; }
  const fm = /^﻿?---[ \t]*\r?\n([\s\S]*?)\r?\n---/.exec(t)?.[1] || '';
  const m = /^description:[ \t]*(?:[>|][+-]?[ \t]*\r?\n((?:[ \t]+.*\r?\n?)+)|(.*))$/m.exec(fm);
  if (!m) return '';
  const raw = m[1] != null ? m[1].split(/\r?\n/).map(l => l.trim()).join(' ') : m[2];
  return String(raw).trim().replace(/^(["'])([\s\S]*)\1$/, '$2').replace(/\s+/g, ' ').slice(0, 1000);
}

const validSkillName = n => /^[a-z0-9][a-z0-9._-]{0,63}$/.test(n);

/**
 * Range les skills du PC (et les commandes France Student) dans un dossier skills-plugin de l'app.
 * → { added, updated, skipped:[{name, why}], backup }. Ne retire jamais un skill que l'app connaît déjà.
 */
export function installAppSkills(pluginDir, skillsDir, { now = new Date(), fsSkills = FS_SKILLS, backupDir = null } = {}) {
  const manifestFile = path.join(pluginDir, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  if (!Array.isArray(manifest.skills)) throw new Error('manifest.json inattendu : pas de liste « skills »');
  const byName = new Map(manifest.skills.map(s => [s.name, s]));
  const added = [], updated = [], skipped = [];
  const entry = (name, description) => ({ skillId: name, name, description, creatorType: 'user', syncManaged: false, updatedAt: now.toISOString(), enabled: true });
  const put = (name, description, write) => {
    const known = byName.get(name);
    if (known && known.creatorType !== 'user') { skipped.push({ name, why: 'un skill fourni par l\'app porte déjà ce nom' }); return; }
    if (!validSkillName(name)) { skipped.push({ name, why: 'nom non accepté par l\'app (minuscules, chiffres, tirets)' }); return; }
    if (!description) { skipped.push({ name, why: 'pas de description dans SKILL.md' }); return; }
    const dst = path.join(pluginDir, 'skills', name);
    fs.rmSync(dst, { recursive: true, force: true });                   // notre copie précédente de CE skill (jamais un skill de l'app : filtré plus haut)
    write(dst);
    if (known) { Object.assign(known, { description, updatedAt: now.toISOString() }); updated.push(name); }
    else { const e = entry(name, description); manifest.skills.push(e); byName.set(name, e); added.push(name); }
  };
  for (const [name, s] of Object.entries(fsSkills)) {
    put(name, s.description, dst => { fs.mkdirSync(dst, { recursive: true }); fs.writeFileSync(path.join(dst, 'SKILL.md'), `---\nname: ${name}\ndescription: ${JSON.stringify(s.description)}\n---\n${s.body}`); });
  }
  for (const s of listSkills(skillsDir)) {
    put(s.name, skillDescription(path.join(s.dir, 'SKILL.md')), dst => { copyDir(s.dir, dst); });
  }
  let backup = null;
  if (added.length || updated.length) {
    // sauvegarde HORS du dossier de l'app : elle y supprime tout fichier qu'elle n'a pas posé (vu en vrai)
    const bdir = backupDir || path.join(os.homedir(), '.fs-cli', 'claude-app', 'sauvegardes');
    fs.mkdirSync(bdir, { recursive: true });
    backup = path.join(bdir, `skills-manifest-${stamp(now)}.json`);
    fs.copyFileSync(manifestFile, backup);
    manifest.lastUpdated = now.getTime();
    fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2) + '\n');
  }
  return { added, updated, skipped, backup };
}

// ── Réglages officiels de l'app (configuration gérée, mode fournisseur tiers) ───────────────────────────────────────

/**
 * connecteurs que l'app connecte elle-même, sans compte claude.ai : les préréglages officiels de sa configuration gérée
 * (schéma de l'app 19.9903.1 : « dcr » = sa propre fenêtre de connexion OAuth ; « server » = connecteur intégré à l'app).
 * L'annuaire complet de claude.ai (Canva, Slack, Figma…) exige un compte Anthropic : impossible en mode France Student.
 * Ceux que l'utilisateur a déjà dans sa configuration gérée sont gardés (appinstall.keepConnectors).
 */
// Annuaire officiel de claude.ai : ces connecteurs ont une adresse MCP publique dont le serveur de connexion accepte
// l'inscription automatique d'une app (« registration_endpoint », vérifié le 12/12/2026) : l'app peut donc les connecter
// seule. Slack, Supabase, HubSpot, Stripe, Monday, Airtable ne l'acceptent pas ; Google demande un identifiant à soi.
const dcr = (name, url) => ({ name, url, transport: 'http', oauth: { mode: 'dcr' } });
export const REMOTE_CONNECTORS = [
  dcr('Notion', 'https://mcp.notion.com/mcp'),
  dcr('Linear', 'https://mcp.linear.app/mcp'),
  dcr('Sentry', 'https://mcp.sentry.dev/mcp'),
  // GitHub et Microsoft 365 (connecteurs intégrés « server ») exigent l'identifiant d'une application OAuth créée par
  // l'utilisateur (clientId, + tenantId pour Microsoft 365) : sans lui l'app les écarte au démarrage (« managedMcpServers
  // entry "GitHub" dropped — clientId… », journal de l'app, 13/12). Plus posés par défaut (appinstall.keepConnectors).
  dcr('Canva', 'https://mcp.canva.com/mcp'),
  dcr('Atlassian', 'https://mcp.atlassian.com/v1/mcp'),
  dcr('Figma', 'https://mcp.figma.com/mcp'),
  dcr('Vercel', 'https://mcp.vercel.com'),
  dcr('PayPal', 'https://mcp.paypal.com/mcp'),
  dcr('Wix', 'https://mcp.wix.com/mcp'),
  dcr('Intercom', 'https://mcp.intercom.com/mcp'),
  dcr('Hugging Face', 'https://huggingface.co/mcp'),
  dcr('Netlify', 'https://netlify-mcp.netlify.app/mcp'),
  dcr('Cloudflare', 'https://bindings.mcp.cloudflare.com/mcp'),
  dcr('ClickUp', 'https://mcp.clickup.com/mcp'),
];

/** message affiché une fois au lancement de l'app (boîte de dialogue native) */
export function announcement(version) {
  return {
    id: `fs-cli-${version}`,
    title: 'France Student dans l\'app Claude',
    placement: 'modal',
    body: [
      'Cette app utilise maintenant ton abonnement France Student, grâce à FS-CLI.',
      '',
      'Modèles : le sélecteur propose les modèles de ton compte, Claude, GPT et Ministral. Les connecteurs de ton PC (Blender, Roblox…) marchent aussi avec GPT : FS-CLI les lui branche tout seul la première fois que tu les demandes.',
      '',
      'Tes conversations France Student restent séparées de cette app. Pour en continuer une ici, tape /fs-conversations dans une session et choisis-la.',
      '',
      'Ton budget restant et le modèle qui répond s\'affichent au-dessus de la zone de message ; le détail avec /fs-usage.',
      '',
      'Tes skills du PC sont disponibles avec « / ».',
    ].join('\n'),
  };
}

/** valeurs à poser dans la configuration gérée de l'app (chaque valeur est écrite en texte : JSON pour les objets) ;
 *  webSearch : entrée « serveur de recherche intégré » (gateway/websearch.js), null = aucune */
/**
 * Accès réseau du bac à sable de l'app (Cowork, Code, Chat) : réglage « coworkEgressAllowedHosts ». En mode passerelle, l'app
 * coupe TOUT le réseau du bac à sable quand il n'est pas posé (« Unset: none »), et verrouille le bac à sable de Claude Code
 * dès que la liste n'est pas « * » (vu sur Discord : recherche Google, pip, npm, plugins « bloqués par le bac à sable »).
 * Défaut : « * », tous les hôtes, comme l'abonnement officiel. 'aucun' : rien. Sinon une liste d'hôtes.
 */
export function egressHosts(choice = 'tout') {
  if (Array.isArray(choice)) return choice.map(String).filter(Boolean);
  if (choice === 'aucun' || choice === 'off') return [];
  return ['*'];
}

export function managedSettings({ version, statusLauncher, connectors = REMOTE_CONNECTORS, claudeModels = [], webSearch = null, network = 'tout' }) {
  return {
    coworkEgressAllowedHosts: JSON.stringify(egressHosts(network)),
    organizationAnnouncement: JSON.stringify(announcement(version)),
    sessionStatusLine: JSON.stringify({ command: statusLauncher }),
    managedMcpServers: JSON.stringify([...(webSearch ? [webSearch] : []), ...connectors]),
    // outils des connecteurs : 10 min au lieu de 60 s (l'app coupait Blender, Roblox Studio, un rendu ou un script long ;
    // réglage officiel du mode tiers, 60 à 3600 s)
    mcpToolTimeoutSec: JSON.stringify(600),
    // extensions de bureau (.mcpb) : réglage posé, mais en mode tiers l'app n'en laisse PAS installer (bouton réservé aux
    // organisations à console d'administration, hasOrgPolicyBackend, vérifié dans l'app 19.9903 le 13/12) ; gardé pour le jour
    // où l'app l'ouvrira. Ajouter un connecteur : « ajoute le connecteur https://… » (connectors.js)
    isDesktopExtensionEnabled: JSON.stringify(true),
    ...(claudeModels.length ? { inferenceModels: JSON.stringify(claudeModels) } : {}),
  };
}
