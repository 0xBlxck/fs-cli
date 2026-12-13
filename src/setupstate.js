// État de l'installation de FS-CLI, élément par élément : fenêtre « FS-CLI : installation » (Windows) et `fs-cli installation`
// (texte, ou --json pour la fenêtre). Rien n'est changé ici : chaque élément dit où il en est et, s'il manque quelque chose,
// l'action de FS-CLI qui le règle (les mêmes commandes que l'installeur).
import fs from 'node:fs';
import path from 'node:path';

export const NODE_MIN = 20;
const ETATS = { ok: '✓', alerte: '!', manque: '✗', off: '–' };

const item = (id, nom, etat, detail, action = null) => ({ id, nom, etat, detail, ...(action ? { action } : {}) });

/**
 * → { version, items: [{ id, nom, etat: 'ok'|'alerte'|'manque'|'off', detail, action?: { label, args, console? } }] }
 * d (tests) : { version, nodeVersion, checkUpdate(), account(), editors(), app(), gpt() }
 */
export async function collectState(d = {}) {
  const items = [];
  const nodeVersion = d.nodeVersion || process.versions.node;
  const major = Number(String(nodeVersion).split('.')[0]) || 0;
  items.push(item('node', 'Node.js', major >= NODE_MIN ? 'ok' : 'alerte', major >= NODE_MIN ? nodeVersion : `${nodeVersion} : il faut la version ${NODE_MIN} ou plus (nodejs.org)`));

  const version = d.version || JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
  const up = await (d.checkUpdate || (async () => (await import('./update.js')).checkUpdate({ force: true })))().catch(() => null);
  items.push(up?.newer
    ? item('fscli', 'FS-CLI', 'alerte', `${version} · nouvelle version ${up.latest} disponible`, { label: 'Mettre à jour', args: ['update'] })
    : item('fscli', 'FS-CLI', 'ok', up ? `${version} (à jour)` : `${version} (dernière version non vérifiée : pas de réseau ?)`));

  const acc = await (d.account || defaultAccount)().catch(() => ({ ok: false, token: false }));
  items.push(acc.ok
    ? item('compte', 'Compte France Student', 'ok', 'connecté')
    : item('compte', 'Compte France Student', 'manque', acc.token ? 'session expirée ou refusée' : 'pas connecté', { label: 'Se connecter', args: ['--login'], console: true }));

  const eds = await (d.editors || defaultEditors)().catch(() => []);
  if (!eds.length) items.push(item('editeurs', 'Panneau dans les éditeurs', 'off', 'aucun VS Code, Cursor ou Antigravity trouvé (facultatif)'));
  else {
    const missing = eds.filter(e => !e.ext);
    items.push(item('editeurs', 'Panneau dans les éditeurs', missing.length ? 'manque' : 'ok', eds.map(e => `${e.ext ? '✓' : '✗'} ${e.name}`).join('   '),
      missing.length ? { label: 'Installer', args: ['--vscode'] } : null));
  }

  const app = await (d.app || defaultApp)().catch(() => ({ present: false }));
  if (!app.present) items.push(item('app', 'App Claude de bureau', 'off', 'pas installée (facultatif : claude.ai/download)'));
  else if (!app.branchee) items.push(item('app', 'App Claude de bureau', 'manque', 'installée, pas encore branchée sur France Student', { label: 'Brancher', args: ['app-install'] }));
  else if (!app.passerelle) items.push(item('app', 'App Claude de bureau', 'alerte', `branchée · ${app.modeles} modèles · passerelle arrêtée`, { label: 'Réparer', args: ['app-diagnostic', '--reparer'] }));
  else if (app.manquants?.length) items.push(item('app', 'App Claude de bureau', 'alerte', `branchée · passerelle OK · à ajouter : ${app.manquants.slice(0, 3).join(', ')}${app.manquants.length > 3 ? '…' : ''}`, { label: 'Ajouter', args: ['app-install'] }));
  else items.push(item('app', 'App Claude de bureau', 'ok', `branchée · passerelle OK · ${app.modeles} modèles`));

  const g = await (d.gpt || defaultGpt)().catch(() => ({}));
  if (g.userOff) items.push(item('gpt', 'Connecteurs du PC pour GPT', 'off', 'coupés (fs-cli connecteurs-gpt off)', { label: 'Réactiver', args: ['connecteurs-gpt', 'on'] }));
  else if (!g.enabled) items.push(item('gpt', 'Connecteurs du PC pour GPT', 'ok', 'se branchent tout seuls quand tu nommes un connecteur à GPT'));
  else items.push(item('gpt', 'Connecteurs du PC pour GPT', g.running ? 'ok' : 'alerte',
    `${g.inscrits} inscrit(s) sur France Student · tunnel ${g.running ? 'en marche' : 'arrêté (il repart avec la passerelle de l\'app)'}${g.cloudflared ? '' : ' · cloudflared pas encore téléchargé'}`));

  return { version, items };
}

async function defaultAccount() {
  const C = await import('./config.js');
  if (!C.TOKEN) return { ok: false, token: false };
  const r = await (await import('./api.js')).requestJson('GET', '/chats?limit=1').catch(() => null);
  return { ok: r?.status === 200, token: true };
}

async function defaultEditors() {
  const V = await import('./vscode-install.js');
  return V.findEditors().map(e => ({ name: e.name, ext: V.hasExtension(e) }));
}

async function defaultApp() {
  const R = await import('./appinstall-run.js');
  const st = await R.appState();
  if (!st.present || !st.branchee) return st;
  const A = await import('./appinstall.js');
  const K = await import('./gateway/keeper.js');
  const info = await K.probeInfo(A.appPort(), { timeoutMs: 3000 }).catch(() => ({}));
  return { ...st, passerelle: !!info.answers, manquants: info.answers ? await R.missingAppModels() : [] };
}

async function defaultGpt() {
  const RM = await import('./remotemcp.js');
  const { HOME_DIR } = await import('./config.js');
  const st = RM.readState(HOME_DIR);
  let running = false;
  try { running = !!st.pid && process.kill(st.pid, 0); } catch {}
  const bin = path.join(HOME_DIR, 'bin', process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared');
  return { enabled: st.enabled, userOff: st.userOff, running, inscrits: Object.keys(st.ids || {}).length, cloudflared: fs.existsSync(bin) || !!st.url };
}

/** texte pour le terminal (Mac, Linux, ou fs-cli installation --texte) */
export function stateText(s) {
  const w = Math.max(...s.items.map(i => i.nom.length));
  const lines = s.items.map(i => `  ${ETATS[i.etat] || '?'} ${i.nom.padEnd(w)}  ${i.detail}${i.action ? `\n    → fs-cli ${i.action.args.join(' ')}` : ''}`);
  return `FS-CLI : installation\n\n${lines.join('\n')}\n`;
}
