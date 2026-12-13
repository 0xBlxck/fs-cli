// Plusieurs connecteurs MCP (adresses https) derrière un seul serveur relais de FS-CLI (`fs-cli mcp-relais --adresses`, adresses dans
// FS_MCP_1…5) : noms tirés des adresses, cases vides ignorées. Sert au plug-in « mes connecteurs » (réglages de plug-in de l'app,
// demandés à l'activation) et à une extension .mcpb (formulaire user_config). NB (vu le 13/12) : en mode France Student, l'app
// n'installe NI connecteur personnalisé (compte claude.ai exigé) NI extension (`hasOrgPolicyBackend()` faux) depuis ses paramètres,
// et « Importer un plug-in » n'accepte que .zip/.plugin. Voie qui marche sans droits : « ajoute le connecteur https://… » (connectors.js).
import fs from 'node:fs';
import path from 'node:path';
import { zipFiles } from './fsexport.js';

export const EXT_NAME = 'fs-cli-connecteurs';
export const EXT_FILE = 'Mes connecteurs MCP.mcpb';
export const SLOTS = 5;
const ENV = n => `FS_MCP_${n}`;

/** « https://mcp.notion.com/mcp » → « notion » ; « https://huggingface.co/mcp » → « huggingface » */
export function nameFromUrl(url) {
  let host = '';
  try { host = new URL(String(url)).hostname.toLowerCase(); } catch { return 'connecteur'; }
  const parts = host.split('.').filter(p => !/^(www|mcp|api|server|remote)$/.test(p));
  const core = parts.length > 1 ? parts[parts.length - 2] : (parts[0] || host);
  return (core.replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'connecteur').slice(0, 40);
}

/** adresses saisies dans le formulaire (FS_MCP_1…5) ; une case vide arrive vide ou « ${user_config.…} » selon l'app → ignorée */
export function urlsFromEnv(env = process.env) {
  const out = [];
  for (let n = 1; n <= SLOTS; n++) {
    const v = String(env[ENV(n)] || '').trim();
    if (v && !v.startsWith('${')) out.push(v);
  }
  return out;
}

/** adresses → [{ name, url }], noms uniques (« notion », « notion-2 ») */
export function relayEntries(urls) {
  const seen = new Map();
  return urls.map(url => {
    const base = nameFromUrl(url);
    const k = (seen.get(base) || 0) + 1;
    seen.set(base, k);
    return { name: k > 1 ? `${base}-${k}` : base, url };
  });
}

/** manifeste (format accepté par l'app : manifest_version 0.2, serveur node, user_config = formulaire de réglages) */
export function extManifest({ version = '1.0.0' } = {}) {
  const user_config = {};
  const env = {};
  for (let n = 1; n <= SLOTS; n++) {
    user_config[`adresse_${n}`] = {
      type: 'string',
      title: n === 1 ? 'Adresse du connecteur MCP' : `Adresse du connecteur ${n} (facultatif)`,
      description: n === 1 ? 'Adresse https du serveur MCP, celle que donne le service (ex. https://mcp.notion.com/mcp). Si le service demande une connexion à ton compte, une page s\'ouvre dans ton navigateur.' : 'Une autre adresse https de serveur MCP, si tu en as plusieurs.',
      required: n === 1,
    };
    env[ENV(n)] = `\${user_config.adresse_${n}}`;
  }
  return {
    manifest_version: '0.2',
    name: EXT_NAME,
    display_name: 'Mes connecteurs MCP (FS-CLI)',
    version,
    description: 'Ajoute tes propres connecteurs MCP (adresse https) à l\'app Claude utilisée avec France Student.',
    long_description: 'Colle l\'adresse de tes serveurs MCP dans les réglages de cette extension : FS-CLI s\'y connecte (connexion à ton compte dans le navigateur si besoin) et met leurs outils à disposition de l\'app. Pour en ajouter ou en changer, ouvre les réglages de l\'extension.',
    author: { name: 'FS-CLI (client communautaire de France Student)' },
    server: { type: 'node', entry_point: 'server/index.js', mcp_config: { command: 'node', args: ['${__dirname}/server/index.js'], env } },
    user_config,
    compatibility: { platforms: ['win32', 'darwin', 'linux'] },
  };
}

/** lanceur de l'extension : passe la main au relais de FS-CLI installé sur ce PC (chemins écrits à la création du fichier) */
export function serverScript({ node, cliJs }) {
  return `// Extension « Mes connecteurs MCP » : relais vers FS-CLI (${JSON.stringify(cliJs)}).
const { spawn } = require('child_process');
const c = spawn(${JSON.stringify(node)}, [${JSON.stringify(cliJs)}, 'mcp-relais', '--adresses'], { stdio: 'inherit', env: process.env, windowsHide: true });
c.on('error', e => { process.stderr.write('FS-CLI introuvable (' + e.message + ') : relance « fs-cli app-install ».\\n'); process.exit(1); });
c.on('exit', code => process.exit(code == null ? 0 : code));
`;
}

/** fichier .mcpb (zip : manifest.json + server/index.js) → Buffer */
export function buildMcpb(opts) {
  return zipFiles({ 'manifest.json': JSON.stringify(extManifest(opts), null, 2) + '\n', 'server/index.js': serverScript(opts) });
}

/** dossier « Documents/FS-CLI » (là où l'utilisateur le retrouve dans le sélecteur de fichiers de l'app) */
export function extDir(home) {
  return path.join(home, 'Documents', 'FS-CLI');
}

/** écrit le .mcpb → chemin du fichier */
export function writeMcpb(dir, opts) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, EXT_FILE);
  fs.writeFileSync(file, buildMcpb(opts));
  return file;
}
