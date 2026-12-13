// App Claude branchée sur France Student : skills rangés dans le dossier de l'app (comme un skill ajouté à la main),
// commandes France Student en skills, ligne d'état (budget), connecteurs locaux, réglages de la configuration gérée.
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fscli-app-'));
process.env.FS_CLI_HOME = path.join(tmp, 'home');
const A = await import('../src/claudeapp.js');
const { fsCommand } = await import('../src/gateway/fschats.js');

const write = (f, t) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, t); };

function fakeApp() {
  const third = fs.mkdtempSync(path.join(tmp, 'Claude-3p-'));
  const plugin = path.join(third, 'local-agent-mode-sessions', 'skills-plugin', 'org-1', 'compte-1');
  write(path.join(plugin, 'skills', 'docx', 'SKILL.md'), '---\nname: docx\ndescription: Word\n---\nx');
  write(path.join(plugin, 'manifest.json'), JSON.stringify({ lastUpdated: 1, skills: [
    { skillId: 'bundled:docx', name: 'docx', description: 'Word', creatorType: 'anthropic', source: 'anthropic', updatedAt: '1', enabled: true },
    { skillId: 'bundled:frontend-design', name: 'frontend-design', description: 'UI', creatorType: 'anthropic', source: 'anthropic', updatedAt: '1', enabled: true },
  ] }));
  const skills = path.join(tmp, 'skills-' + path.basename(third));
  write(path.join(skills, 'sql-pro', 'SKILL.md'), '---\nname: sql-pro\ndescription: "Requêtes SQL: jointures, index"\n---\n# SQL');
  write(path.join(skills, 'sql-pro', 'references', 'index.md'), 'ref');
  write(path.join(skills, 'long-desc', 'SKILL.md'), '---\nname: long-desc\ndescription: >\n  Première ligne\n  deuxième ligne\n---\ncorps');
  write(path.join(skills, 'frontend-design', 'SKILL.md'), '---\nname: frontend-design\ndescription: le mien\n---\nx');
  write(path.join(skills, 'sans-description', 'SKILL.md'), '# rien');
  write(path.join(skills, 'Nom Invalide', 'SKILL.md'), '---\ndescription: x\n---\n');
  write(path.join(skills, 'pas-un-skill', 'notes.txt'), 'x');
  return { third, plugin, skills };
}

test('skills du PC rangés dans le dossier de l\'app comme des skills « utilisateur » ; ceux de l\'app jamais touchés ; manifest sauvegardé', () => {
  const { third, plugin, skills } = fakeApp();
  assert.deepEqual(A.skillsPluginDirs(third), [plugin]);
  const backupDir = path.join(tmp, 'sauvegardes-' + path.basename(third));
  const r = A.installAppSkills(plugin, skills, { now: new Date('2026-11-29T12:00:00Z'), backupDir });
  assert.deepEqual(r.added.sort(), ['fs-conversations', 'fs-modele', 'fs-reprendre', 'fs-usage', 'long-desc', 'sql-pro']);
  assert.deepEqual(r.skipped.map(s => s.name).sort(), ['Nom Invalide', 'frontend-design', 'sans-description']);
  const m = JSON.parse(fs.readFileSync(path.join(plugin, 'manifest.json'), 'utf8'));
  assert.deepEqual(m.skills.find(s => s.name === 'sql-pro'), { skillId: 'sql-pro', name: 'sql-pro', description: 'Requêtes SQL: jointures, index', creatorType: 'user', syncManaged: false, updatedAt: '2026-11-29T12:00:00.000Z', enabled: true });
  assert.equal(m.skills.find(s => s.name === 'long-desc').description, 'Première ligne deuxième ligne');
  assert.equal(m.skills.find(s => s.name === 'frontend-design').creatorType, 'anthropic', 'skill de l\'app intact');
  assert.equal(m.skills.length, 8);
  assert.equal(fs.readFileSync(path.join(plugin, 'skills', 'sql-pro', 'references', 'index.md'), 'utf8'), 'ref', 'dossier du skill copié en entier');
  assert.equal(fs.readFileSync(path.join(plugin, 'skills', 'docx', 'SKILL.md'), 'utf8').includes('Word'), true);
  assert.ok(fs.existsSync(r.backup), 'manifest d\'avant sauvegardé');
  assert.equal(path.dirname(r.backup), backupDir, 'hors du dossier de l\'app (elle y supprime les fichiers qu\'elle n\'a pas posés)');
  assert.deepEqual(fs.readdirSync(plugin).sort(), ['manifest.json', 'skills']);
  assert.equal(JSON.parse(fs.readFileSync(r.backup, 'utf8')).skills.length, 2);
  // relancé : mis à jour, pas de doublon
  const again = A.installAppSkills(plugin, skills, { now: new Date('2026-11-30T12:00:00Z'), backupDir });
  assert.equal(again.added.length, 0);
  assert.equal(again.updated.length, 6);
  assert.equal(JSON.parse(fs.readFileSync(path.join(plugin, 'manifest.json'), 'utf8')).skills.length, 8);
});

test('commandes France Student en skills : le corps du skill est le marqueur lu par la passerelle, avec ou sans « $ARGUMENTS » remplacé', () => {
  for (const [name, s] of Object.entries(A.FS_SKILLS)) assert.equal(fsCommand(s.body)?.name, name.replace(/^fs-/, ''));
  assert.deepEqual(fsCommand('Base directory for this skill: C:\\x\n\nFSCLI-COMMANDE conversations $ARGUMENTS\n'), { name: 'conversations', arg: '' });
  assert.deepEqual(fsCommand('FSCLI-COMMANDE reprendre $ARGUMENTS\n\nARGUMENTS: mon cv'), { name: 'reprendre', arg: 'mon cv' });
  assert.deepEqual(fsCommand('FSCLI-COMMANDE reprendre 3'), { name: 'reprendre', arg: '3' });
  assert.deepEqual(fsCommand('FSCLI-COMMANDE usage'), { name: 'usage', arg: '' });
});

test('ligne d\'état : budget et conversations du jour, gardée 60 s ; budget illisible → ligne neutre, non gardée', async () => {
  const cacheFile = path.join(tmp, 'status', 'cache.json');
  let calls = 0;
  const budget = async () => { calls++; return { left: 96.4 }; };
  const t0 = 1_800_000_000_000;
  assert.equal(await A.statusLine({ now: t0, cacheFile, budget, created: () => 2 }), 'France Student · budget 96 % · conversations 2/50');
  assert.equal(await A.statusLine({ now: t0 + 30_000, cacheFile, budget, created: () => 9 }), 'France Student · budget 96 % · conversations 2/50', 'réponse gardée');
  assert.equal(calls, 1);
  assert.equal(await A.statusLine({ now: t0 + 61_000, cacheFile, budget: async () => ({ left: 4 }), created: () => 9 }), 'France Student · budget 4 % (presque vide) · conversations 9/50');
  const f2 = path.join(tmp, 'status', 'cache2.json');
  assert.equal(await A.statusLine({ now: t0, cacheFile: f2, budget: async () => { throw new Error('réseau'); }, created: () => 1 }), 'France Student · conversations 1/50');
  assert.equal(fs.existsSync(f2), false);
  // modèle qui vient de répondre (donné par la passerelle) : affiché tout de suite, sans relire le budget dans la minute
  const f3 = path.join(tmp, 'status', 'cache3.json');
  let reads = 0;
  const b3 = async () => { reads++; return { left: 80 }; };
  assert.equal(await A.statusLine({ now: t0, cacheFile: f3, budget: b3, created: () => 3, model: 'Claude Opus 5.5' }), 'France Student · Claude Opus 5.5 · budget 80 % · conversations 3/50');
  assert.equal(await A.statusLine({ now: t0 + 5000, cacheFile: f3, budget: b3, created: () => 4, model: 'GPT-6.2 Sol' }), 'France Student · GPT-6.2 Sol · budget 80 % · conversations 3/50');
  assert.equal(reads, 1, 'le modèle change, le budget gardé reste valable une minute');
  assert.equal(await A.statusLine({ now: t0 + 9000, cacheFile: f3, budget: b3, created: () => 4 }), 'France Student · GPT-6.2 Sol · budget 80 % · conversations 3/50', 'sans modèle donné : celui déjà noté');
  assert.equal(await A.statusLine({ now: t0 + 62_000, cacheFile: f3, budget: b3, created: () => 4, model: 'GPT-6.2 Sol' }), 'France Student · GPT-6.2 Sol · budget 80 % · conversations 4/50');
  assert.equal(reads, 2);
  // chose à faire (modèles du compte absents du sélecteur) : en fin de ligne, tout de suite, gardée tant qu'elle n'est pas levée
  const note = '2 nouveaux modèles : lance fs-cli app-install';
  assert.equal(await A.statusLine({ now: t0 + 63_000, cacheFile: f3, budget: b3, created: () => 4, model: 'GPT-6.2 Sol', note }), `France Student · GPT-6.2 Sol · budget 80 % · conversations 4/50 · ${note}`);
  assert.equal(await A.statusLine({ now: t0 + 64_000, cacheFile: f3, budget: b3, created: () => 4 }), `France Student · GPT-6.2 Sol · budget 80 % · conversations 4/50 · ${note}`, 'non donnée : celle déjà notée');
  assert.equal(await A.statusLine({ now: t0 + 65_000, cacheFile: f3, budget: b3, created: () => 4, note: null }), 'France Student · GPT-6.2 Sol · budget 80 % · conversations 4/50', 'levée');
  assert.equal(reads, 2, 'la note ne fait pas relire le budget');
});

test('programme de ligne d\'état installé pour l\'app : autonome (n\'exécute aucun fichier du dossier de l\'utilisateur), il affiche la ligne préparée par la passerelle', () => {
  const dir = path.join(tmp, 'prog');
  const prog = A.writeStatusProgram({ dir, target: 'C:\\Program Files\\FS-CLI', node: 'C:\\Program Files\\nodejs\\node.exe', platform: 'win32' });
  assert.equal(prog.command, 'C:\\Program Files\\FS-CLI\\statusline.cmd', 'chemin donné à l\'app : sous Program Files (elle refuse tout autre dossier)');
  assert.equal(fs.readFileSync(path.join(dir, 'statusline.cmd'), 'utf8'), '@echo off\r\n"C:\\Program Files\\nodejs\\node.exe" "C:\\Program Files\\FS-CLI\\statusline.mjs"\r\n');
  const src = fs.readFileSync(path.join(dir, 'statusline.mjs'), 'utf8');
  assert.doesNotMatch(src, /child_process|import\(|require\(|eval\(|Function\(/, 'aucun autre code lancé');
  const home = path.join(tmp, 'faux-home');
  const cache = path.join(home, '.fs-cli', 'claude-app', 'statusline.json');
  const run = () => execFileSync(process.execPath, [path.join(dir, 'statusline.mjs')], { env: { ...process.env, USERPROFILE: home, HOME: home }, encoding: 'utf8' });
  assert.equal(run(), 'France Student\n', 'pas encore de ligne : texte neutre');
  write(cache, JSON.stringify({ at: Date.now(), line: 'France Student · budget 96 % · conversations 2/50' }));
  assert.equal(run(), 'France Student · budget 96 % · conversations 2/50\n');
  write(cache, JSON.stringify({ at: Date.now(), line: 'budget 5 %\u001b[31m\nrm -rf' + 'x'.repeat(300) }));
  assert.equal(run().length, 161, 'une seule ligne, 160 caractères au plus (la place d\'une note en fin de ligne)');
  assert.doesNotMatch(run().slice(0, -1), /[\u0000-\u001f]/, 'caractères de contrôle retirés');
  write(cache, JSON.stringify({ at: Date.now() - 31 * 60_000, line: 'France Student · budget 96 %' }));
  assert.equal(run(), 'France Student\n', 'ligne de plus de 30 min : plus affichée');
  write(cache, 'pas du json');
  assert.equal(run(), 'France Student\n');
});

test('connecteurs locaux ajoutés à la configuration de l\'app (sauvegardée) ; distants laissés à l\'app ; réglages gérés en JSON', () => {
  const cfg = path.join(tmp, 'cfg', 'claude_desktop_config.json');
  write(cfg, JSON.stringify({ preferences: { a: 1 }, mcpServers: { existant: { command: 'x' } } }));
  const cj = path.join(tmp, 'claude.json');
  write(cj, JSON.stringify({ mcpServers: { leboncoin: { type: 'stdio', command: 'python', args: ['lbc.py'], env: {} }, trendtrack: { type: 'http', url: 'https://api.trendtrack.io/v1/mcp' }, existant: { command: 'y' } },
    projects: { 'C:/p': { mcpServers: { blender: { command: 'blender-mcp.exe', env: { BLENDER_PATH: 'C:/b' } }, 'france-student': { command: 'node' } } } } }));
  const r = A.addDesktopMcp(cfg, A.claudeCodeMcp(cj), { exclude: ['france-student'] });
  assert.deepEqual(r.added.sort(), ['blender', 'leboncoin']);
  assert.deepEqual(r.kept, ['existant']);
  assert.deepEqual(r.remote, ['trendtrack']);
  const out = JSON.parse(fs.readFileSync(cfg, 'utf8'));
  assert.deepEqual(out.preferences, { a: 1 });
  assert.deepEqual(out.mcpServers.existant, { command: 'x' }, 'serveur déjà présent jamais écrasé');
  assert.deepEqual(out.mcpServers.leboncoin, { command: 'python', args: ['lbc.py'] });
  assert.deepEqual(out.mcpServers.blender, { command: 'blender-mcp.exe', env: { BLENDER_PATH: 'C:/b' } });
  assert.ok(fs.existsSync(r.backup));
  assert.equal(A.addDesktopMcp(cfg, A.claudeCodeMcp(cj), { exclude: ['france-student'] }).backup, null, 'rien à ajouter : fichier intact');

  const set = A.managedSettings({ version: '9.9.9', statusLauncher: 'C:\\x\\statusline.cmd', claudeModels: [{ name: 'claude-opus-5-5' }] });
  const ann = JSON.parse(set.organizationAnnouncement);
  assert.equal(ann.placement, 'modal');
  assert.equal(ann.id, 'fs-cli-9.9.9');
  assert.equal(ann.message, undefined, 'le champ s\'appelle « body » (journal de l\'app : « message » ignoré)');
  assert.ok(ann.body.length <= 1000, 'limite de l\'app : 1000 caractères');
  assert.match(ann.body, /\/fs-conversations/);
  assert.deepEqual(JSON.parse(set.sessionStatusLine), { command: 'C:\\x\\statusline.cmd' });
  assert.deepEqual(JSON.parse(set.managedMcpServers).map(c => [c.name, c.transport || c.server, c.oauth?.mode || 'intégré']), [['Notion', 'http', 'dcr'], ['Linear', 'http', 'dcr'], ['Sentry', 'http', 'dcr'], ...['Canva', 'Atlassian', 'Figma', 'Vercel', 'PayPal', 'Wix', 'Intercom', 'Hugging Face', 'Netlify', 'Cloudflare', 'ClickUp'].map(n => [n, 'http', 'dcr'])], 'par défaut : préréglages officiels de l\'app (pas les connecteurs personnels du développeur)');
  assert.ok(JSON.parse(set.inferenceModels).every(m => /^claude-/.test(m.name)), 'seulement des modèles Claude : l\'app retire les autres');
  // (vu sur Discord) sans ce réglage, l'app coupe tout le réseau du bac à sable et verrouille celui de Claude Code
  assert.deepEqual(JSON.parse(set.coworkEgressAllowedHosts), ['*'], 'réseau complet par défaut, comme l\'abonnement officiel');
  assert.deepEqual(JSON.parse(A.managedSettings({ version: '1', statusLauncher: 'x', network: 'aucun' }).coworkEgressAllowedHosts), []);
  assert.deepEqual(JSON.parse(A.managedSettings({ version: '1', statusLauncher: 'x', network: ['github.com', '*.npmjs.org'] }).coworkEgressAllowedHosts), ['github.com', '*.npmjs.org']);
});

test('app du Microsoft Store : données rangées dans le dossier du paquet (LocalCache) trouvées quand le vrai dossier n\'existe pas', () => {
  const local = fs.mkdtempSync(path.join(tmp, 'local-'));
  assert.equal(A.appDirs({ env: { LOCALAPPDATA: local }, platform: 'win32' }).thirdParty, path.join(local, 'Claude-3p'), 'rien nulle part : le dossier habituel');
  const v = path.join(local, 'Packages', 'Claude_pzs8sxrjxfjjc', 'LocalCache', 'Local', 'Claude-3p');
  fs.mkdirSync(v, { recursive: true });
  assert.equal(A.appDirs({ env: { LOCALAPPDATA: local }, platform: 'win32' }).thirdParty, v);
  fs.mkdirSync(path.join(local, 'Claude-3p'));
  assert.equal(A.appDirs({ env: { LOCALAPPDATA: local }, platform: 'win32' }).thirdParty, path.join(local, 'Claude-3p'), 'le vrai dossier d\'abord');
});

test('app du Microsoft Store : le vrai dossier créé par un autre (sans verrou ni sessions) ne détourne plus l\'app de ses données', () => {
  const local = fs.mkdtempSync(path.join(tmp, 'local-store-'));
  const real = path.join(local, 'Claude-3p');
  const v = path.join(local, 'Packages', 'Claude_pzs8sxrjxfjjc', 'LocalCache', 'Local', 'Claude-3p');
  write(path.join(real, 'claude_desktop_config.json'), '{}');                 // créé par une ancienne installation de FS-CLI
  write(path.join(v, 'local-agent-mode-sessions', 'x.json'), '{}');            // celui où l'app travaille vraiment
  assert.equal(A.appDirs({ env: { LOCALAPPDATA: local }, platform: 'win32' }).thirdParty, v, 'le dossier qui a les sessions de l\'app');
  write(path.join(real, 'lockfile'), '');
  assert.equal(A.appDirs({ env: { LOCALAPPDATA: local }, platform: 'win32' }).thirdParty, real, 'le vrai dossier quand l\'app y pose son verrou');
});

test('connecteurs locaux : le dossier de l\'app n\'est jamais créé par FS-CLI (rien écrit, serveurs « en attente »)', () => {
  const cfg = path.join(tmp, 'pas-encore', 'Claude-3p', 'claude_desktop_config.json');
  const r = A.addDesktopMcp(cfg, { blender: { command: 'blender-mcp.exe' }, notion: { type: 'http', url: 'https://x' } });
  assert.deepEqual(r.added, []);
  assert.deepEqual(r.waiting, ['blender']);
  assert.deepEqual(r.remote, ['notion']);
  assert.equal(fs.existsSync(path.dirname(cfg)), false, 'dossier de l\'app pas créé');
});
