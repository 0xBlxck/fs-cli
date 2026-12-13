// « fs-cli app-diagnostic » : l'état du branchement de l'app Claude sur France Student, en clair, avec ce qu'il faut faire.
// « fs-cli app-diagnostic --reparer » répare ce qui se répare sans droits administrateur : passerelle arrêtée, démarrage
// automatique qui pointe vers un Node ou un FS-CLI déplacé. Le jeton de la passerelle n'est jamais lu ni affiché.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** découpe une ligne de commande (guillemets doubles ou simples) en arguments */
/**
 * Journal de l'app Claude en mode France Student (« 3P ») : preuve qu'elle a VRAIMENT pris la passerelle à son lancement.
 * L'app n'écrit dans le journal de Claude-3p qu'en mode 3P (sur un compte claude.ai, elle écrit ailleurs) :
 *   « [custom-3p] 3P mode active { provider: 'gateway' } », puis « ConfigHealth recomputed { state: 'healthy' } ».
 */
export function appLogFile(platform = process.platform, env = process.env, home = os.homedir()) {
  if (platform === 'win32') return path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'Claude-3p', 'logs', 'main.log');
  if (platform === 'darwin') return path.join(home, 'Library', 'Logs', 'Claude-3p', 'main.log');
  return path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'Claude-3p', 'logs', 'main.log');
}
const LOG_TIME = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})/;
/** Dernier lancement en mode 3P dans le texte du journal (heure locale) → { at, health } | null ; since : ms, plus ancien ignoré */
export function lastAppLaunch(text, since = 0) {
  let launch = null;
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = LOG_TIME.exec(line);
    if (!m) continue;
    const at = new Date(`${m[1]}T${m[2]}`).getTime();
    if (!(at >= since)) continue;
    if (/\[custom-3p\] 3P mode active/.test(line)) launch = { at, health: null };
    else if (launch) { const h = /ConfigHealth recomputed \{ state: '([a-z_]+)'/.exec(line); if (h) launch.health = h[1]; }
  }
  return launch;
}
/** fin du journal de l'app (400 Ko) ; '' s'il n'existe pas */
export function readAppLogTail(file, { fsImpl = fs, max = 400 * 1024 } = {}) {
  try {
    const size = fsImpl.statSync(file).size, fd = fsImpl.openSync(file, 'r');
    try { const len = Math.min(size, max), buf = Buffer.alloc(len); fsImpl.readSync(fd, buf, 0, len, size - len); return buf.toString('utf8'); }
    finally { fsImpl.closeSync(fd); }
  } catch { return ''; }
}

export function splitArgs(text) {
  return [...String(text || '').matchAll(/"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+)/g)].map(m => (m[1] !== undefined ? m[1].replace(/\\"/g, '"') : m[2] ?? m[3]));
}

/** commande de démarrage → { node, cliJs } (les deux fichiers dont dépend la passerelle), null si elle n'est pas reconnue */
export function startupTargets(target, args) {
  const all = [String(target || ''), ...(Array.isArray(args) ? args : splitArgs(args))].filter(Boolean);
  const i = all.findIndex(a => /(^|[\\/])cli\.js$/i.test(a));
  if (i < 1 || !all.slice(i + 1).includes('gateway')) return null;
  return { node: all[i - 1], cliJs: all[i] };
}

/** modèles du compte absents du sélecteur de l'app → leurs noms affichés */
export function missingModels(expected, current) {
  const have = new Set((current || []).map(m => String(m?.name || '').toLowerCase()));
  return (expected || []).filter(m => m?.name && !have.has(String(m.name).toLowerCase())).map(m => String(m.labelOverride || m.name));
}

// ── qui tient le port de la passerelle ? ──────────────────────────────────────────────────

/** sortie de « netsh int ipv4 show excludedportrange protocol=tcp » → [{ start, end }] (plages réservées par Windows) */
export function parseExcludedRanges(text) {
  const out = [];
  for (const l of String(text || '').split(/\r?\n/)) {
    const m = /^\s*(\d{1,5})\s+(\d{1,5})(?:\s+\*)?\s*$/.exec(l);
    if (m && Number(m[1]) <= Number(m[2])) out.push({ start: Number(m[1]), end: Number(m[2]) });
  }
  return out;
}
/** plage réservée qui contient le port, ou null */
export const excludedRange = (port, ranges) => (ranges || []).find(r => port >= r.start && port <= r.end) || null;
/** port à proposer pour « fs-cli app-install --port N » : hors des plages réservées */
export const suggestPort = (ranges, port = 8787) => [18787, 28787, 9787, 7787].find(p => p !== port && !excludedRange(p, ranges)) || 18787;

// ── l'app a-t-elle lu les réglages ? ──────────────────────────────────────────────────────

/** l'app tourne depuis avant l'écriture des réglages : elle les ignore (elle ne les lit qu'à son démarrage) */
export function staleApp(f) {
  const t = f?.settings?.t ? Date.parse(f.settings.t) : NaN;
  const s = f?.app?.started ? Date.parse(f.app.started) : NaN;
  // macOS, Linux : heure de départ à la seconde près (ps lstart) ; l'app lancée par app-install DANS la seconde de l'écriture
  // passait pour « ouverte depuis avant » (vu en vrai sous Linux le 13/12 : 22:27:49 contre 22:27:49,31)
  const tol = f?.app?.precisionS ? 999 : 0;
  return Number.isFinite(t) && Number.isFinite(s) && s + tol < t;
}

const isGatewayCmd = cmd => /\bgateway\b/.test(String(cmd || '')) && /cli\.js|fs-cli/i.test(String(cmd || ''));
const base = p => String(p?.name || String(p?.cmd || '').split(/[\\/]/).pop() || '').toLowerCase().replace(/\s.*$/, '');
const SHELLS = /^(powershell|pwsh|cmd|bash|zsh|sh|fish|dash|ksh|tcsh|nu|tmux|screen|windowsterminal|wt|openconsole|code|cursor|antigravity|sshd|login|.*term.*|alacritty|kitty|wezterm.*)(\.exe)?$/i;

/**
 * Processus qui tient le port (chaîne : lui, son parent, son grand-parent…) → genre :
 *  'app'    : passerelle de l'app (« gateway --fs-port <port> », lancée par le démarrage automatique, hors d'un terminal) ;
 *  'manuel' : passerelle lancée à la main (fs-cli gateway dans un terminal, ou sans « --fs-port <port> ») ;
 *  'autre'  : un autre programme ; null : processus inconnu (relevé impossible).
 */
export function ownerKind(chain, { port, fsCli = false } = {}) {
  const c = Array.isArray(chain) ? chain.filter(Boolean) : [];
  if (!c.length) return null;
  const owner = c[0];
  const gw = isGatewayCmd(owner.cmd);
  if (!gw && !fsCli) return 'autre';
  // ligne de commande illisible (processus d'un autre compte) mais signature FS-CLI : arguments inconnus, on juge par le parent
  if (gw && !new RegExp(`--fs-port[ =]["']?${port}(?!\\d)`).test(owner.cmd)) return 'manuel';
  // lancée cachée par « conhost --headless » (démarrage automatique, --reparer, relance depuis un terminal) : détachée de
  // tout terminal, elle survit à sa fermeture. Avant : relancée depuis PowerShell, elle passait pour « lancée à la main »
  // tant que ce PowerShell restait ouvert, et le diagnostic conseillait d'arrêter la bonne passerelle (vu le 13/12)
  if (c.slice(1).some(p => /^conhost(\.exe)?$/i.test(base(p)) && /--headless/i.test(String(p.cmd || '')))) return 'app';
  const up = c.slice(1).find(p => !isGatewayCmd(p.cmd));                  // au-dessus de la passerelle et de son gardien
  if (up && SHELLS.test(base(up))) return 'manuel';
  return 'app';
}

/**
 * État de la passerelle de l'app, d'après les faits relevés (fonction pure, partagée par le diagnostic et l'installation).
 * g = { answers, fsCli, portOpen, kept, supervised, owner:{ pid, name, cmd, kind }|null, excluded:{start,end}|null, ranges }.
 * → { ok (c'est bien NOTRE passerelle et elle répond), level, detail, fix?, repair ('gateway' | null) }
 */
export function gatewayStatus(g = {}, { port = 8787, platform = process.platform, lastFailure = null } = {}) {
  const o = g.owner || null;
  const kind = o?.kind ?? (g.fsCli ? 'app' : null);
  const who = o ? `${o.name || 'programme'}${o.pid ? `, PID ${o.pid}` : ''}` : '';
  const other = `fs-cli app-install --port ${suggestPort(g.ranges, port)}`;
  const manualStop = platform === 'win32' ? `ferme le terminal où tourne « fs-cli gateway » (ou arrête le processus ${o?.pid ?? ''} dans le Gestionnaire des tâches)` : `ferme le terminal où tourne « fs-cli gateway » (ou kill ${o?.pid ?? ''})`;
  if (g.answers) {
    if (kind === 'autre') return { ok: false, level: 'bad', detail: `le port ${port} est pris par un autre programme (${who}) qui répond à la place de la passerelle`, fix: `ferme ce programme, ou choisis un autre port : ${other}`, repair: null };
    if (kind === 'manuel') return { ok: false, level: 'warn', detail: `c'est une passerelle lancée à la main qui tient le port ${port} (fs-cli gateway dans un terminal${o?.pid ? `, PID ${o.pid}` : ''}) : l'app marche tant que ce terminal reste ouvert, puis « Impossible de joindre 127.0.0.1:${port} »`, fix: `${manualStop}, puis fs-cli app-diagnostic --reparer : la passerelle de l'app prend le relais`, repair: null };
    if (g.kept || g.supervised) return { ok: true, level: 'ok', detail: `en marche sur le port ${port}, ${g.kept ? 'sous gardien (relancée seule si elle s\'arrête)' : 'relancée par le système si elle s\'arrête'}`, repair: null };
    return { ok: true, level: 'warn', detail: `en marche sur le port ${port}, mais sans gardien : si elle s'arrête, rien ne la relance (elle tourne encore avec une version d'avant la 3.63)`, fix: 'fs-cli app-diagnostic --reparer', repair: 'gateway' };
  }
  if (g.portOpen) {
    if (kind === 'app') return { ok: false, level: 'bad', detail: `bloquée : son processus (${who || 'passerelle de l\'app'}) tient le port ${port} mais ne répond plus`, fix: 'fs-cli app-diagnostic --reparer (elle est arrêtée puis relancée)', repair: 'gateway' };
    if (kind === 'manuel') return { ok: false, level: 'bad', detail: `une passerelle lancée à la main (${who}) tient le port ${port} mais ne répond plus`, fix: `${manualStop}, puis fs-cli app-diagnostic --reparer`, repair: null };
    return { ok: false, level: 'bad', detail: `le port ${port} est occupé par un autre programme${who ? ` (${who})` : ''} : la passerelle ne peut pas démarrer`, fix: `ferme ce programme, puis fs-cli app-diagnostic --reparer ; ou choisis un autre port : ${other}`, repair: null };
  }
  if (g.excluded) {
    return { ok: false, level: 'bad', detail: `le port ${port} est dans une plage réservée par Windows (${g.excluded.start}-${g.excluded.end} : Hyper-V, WSL2 ou Docker) : la passerelle ne peut pas l'ouvrir (EACCES)`,
      fix: `${other} (un port hors des plages de « netsh int ipv4 show excludedportrange protocol=tcp »)`, repair: null };
  }
  const why = lastFailure ? ` (au dernier démarrage : ${first(lastFailure, 180)})` : '';
  return { ok: false, level: 'bad', detail: `arrêtée : l'app affiche « Impossible de joindre 127.0.0.1 »${why}`, fix: 'fs-cli app-diagnostic --reparer', repair: 'gateway' };
}

/** erreur du dernier démarrage raté noté par le gardien (port refusé, pris…), dans la semaine ; null sinon */
export function lastStartFailure(stops, now = Date.now()) {
  const x = (stops || []).filter(s => /au démarrage/.test(String(s['arrêt'] || '')) && s.erreur).at(-1);
  if (!x) return null;
  const ms = now - Date.parse(x.t);
  return !Number.isFinite(ms) || ms < 7 * 86_400_000 ? x.erreur : null;
}

const first = (text, n = 160) => String(text || '').split('\n').map(l => l.trim()).filter(Boolean)[0]?.slice(0, n) || '';
const when = (t, now) => {
  const ms = now - Date.parse(t);
  if (!Number.isFinite(ms)) return '';
  const min = Math.round(ms / 60000);
  return min < 1 ? 'à l\'instant' : min < 60 ? `il y a ${min} min` : min < 48 * 60 ? `il y a ${Math.round(min / 60)} h` : `il y a ${Math.round(min / 1440)} j`;
};

/**
 * Diagnostic à partir des faits relevés (fonction pure). → { lines: [{ level: 'ok'|'warn'|'bad', label, detail, fix? }], repairs }
 * repairs : ce que --reparer sait faire ici ('startup', 'gateway').
 */
export function diagnose(f, { now = Date.now() } = {}) {
  const lines = [], repairs = [];
  const add = (level, label, detail, fix) => lines.push({ level, label, detail, ...(fix ? { fix } : {}) });
  const url = `http://127.0.0.1:${f.port}`;

  // 0. installation de FS-CLI : fichiers de deux versions (mise à jour coupée en route) = passerelle qui ne démarre plus
  const broken = f.install && !f.install.ok;
  if (broken) add('bad', 'Installation de FS-CLI', f.install.mismatch
    ? `incomplète : fichiers de deux versions différentes (mise à jour coupée en route), la passerelle ne peut pas démarrer — ${f.install.error}`
    : `ne se charge pas — ${f.install.error}`, `ferme l'app Claude, puis ${f.installCmd || 'fs-cli update'}`);
  else if (f.install) add('ok', 'Installation de FS-CLI', `v${f.version}, fichiers complets`);

  // 1. réglages de l'app
  if (!f.settings) add('bad', 'Réglages de l\'app', 'absents : l\'app Claude n\'est pas branchée sur France Student', 'fs-cli app-install');
  else if (f.settings.url !== url) add('warn', 'Réglages de l\'app', `l'app parle à ${f.settings.url || '?'} au lieu de ${url}`, 'fs-cli app-install');
  else add('ok', 'Réglages de l\'app', `branchée sur ${url}${f.settings.version ? ` (posés par FS-CLI ${f.settings.version})` : ''}`);
  // mode France Student forcé ? Sinon l'app suit le compte claude.ai déjà connecté et n'envoie rien à la passerelle (vu chez un utilisateur, 09/12)
  // l'app tourne, mais son journal ne montre aucun lancement en mode France Student depuis : elle est sur un compte claude.ai
  const started = f.app?.started ? Date.parse(f.app.started) : NaN;
  if (f.settings && f.settings.url === url && f.app?.running && Number.isFinite(started) && now - started > 90_000 && !(f.appLog?.at >= started - 60_000)) {
    add('bad', 'App lancée', 'pas en mode France Student : son journal ne montre aucun démarrage branché sur la passerelle depuis son ouverture (compte claude.ai ?)', 'fs-cli app-install, puis ferme complètement l\'app Claude et rouvre-la');
  } else if (f.appLog?.health && f.appLog.health !== 'healthy' && f.settings) {
    add('warn', 'App lancée', f.appLog.health === 'unreachable' ? 'en mode France Student, mais elle n\'a pas pu joindre la passerelle à son démarrage' : `en mode France Student, état signalé par l'app : ${f.appLog.health}`);
  }
  if (f.settings && f.settings.url === url && f.settings.mode !== '3p') add('bad', 'Mode de l\'app', 'pas forcé sur France Student : si tu es connecté à ton compte claude.ai (« Forfait Free »), l\'app l\'utilise et ignore la passerelle', 'fs-cli app-install, puis ferme complètement l\'app Claude et rouvre-la');

  // 1 bis. l'app les a-t-elle lus ? (elle ne les lit qu'à son démarrage ; vu sur Discord : tout vert, zéro demande)
  if (f.settings && staleApp(f)) {
    add('bad', 'Réglages chargés par l\'app', 'l\'app tourne depuis avant l\'écriture des réglages : elle garde les anciens, aucune demande n\'arrive à la passerelle', 'fs-cli app-diagnostic --reparer (ferme l\'app complètement et la rouvre)');
    repairs.push('app');
  }

  // 2. modèles du sélecteur
  if (f.settings) {
    const n = (f.settings.models || []).length;
    if (!f.expected) add('ok', 'Modèles du sélecteur', `${n} dans l'app (liste du compte illisible pour l'instant, pas de comparaison)`);
    else {
      const miss = missingModels(f.expected, f.settings.models);
      if (miss.length) add('warn', 'Modèles du sélecteur', `${miss.length} modèle(s) de ton compte absents du sélecteur : ${miss.slice(0, 6).join(', ')}`, 'fs-cli app-install (accepte la fenêtre d\'autorisation, l\'app est relancée)');
      else add('ok', 'Modèles du sélecteur', `${n} modèles, tous ceux de ton compte y sont`);
    }
  }

  // 2 bis. réseau du bac à sable (Cowork, Code) : absent = aucun accès, et bac à sable de Claude Code verrouillé
  if (f.settings && 'egress' in f.settings) {
    const e = f.settings.egress;
    if (e == null) add('bad', 'Réseau du bac à sable', 'aucun accès (réglage absent) : recherche web par commande, pip, npm, plugins « bloqués par le bac à sable »', 'fs-cli app-install');
    else if (e.includes('*')) add('ok', 'Réseau du bac à sable', 'complet, comme l\'abonnement officiel');
    else if (!e.length) add('warn', 'Réseau du bac à sable', 'coupé (choix « aucun »)', 'fs-cli app-install --reseau tout');
    else add('ok', 'Réseau du bac à sable', `limité à ${e.slice(0, 5).join(', ')}`);
  }

  // 3. session France Student
  if (f.session === 'ok') add('ok', 'Session France Student', 'valide');
  else if (f.session === 'injoignable') add('bad', 'Connexion à France Student', `impossible depuis ce PC${f.netError ? ` (${f.netError})` : ''} : l'app affiche « France Student est occupé »`, 'vérifie que francestudent.org s\'ouvre dans ton navigateur ; sinon coupe le VPN / proxy, ou change de réseau (partage 4G)');
  else if (f.session === 'pare-feu') add('bad', 'Connexion à France Student', 'ton réseau est bloqué par le pare-feu de France Student (Cloudflare)', 'ouvre francestudent.org dans ton navigateur et passe la vérification, ou change de réseau (partage 4G, sans VPN)');
  else if (f.session === 'serveur') add('warn', 'Connexion à France Student', `le serveur de France Student répond en erreur (${f.netError || '5xx'}) : panne de leur côté, ça repart en général tout seul`);
  else if (f.session === 'inconnue') add('warn', 'Session France Student', 'France Student ne répond pas pour l\'instant (réseau ?)');
  else add('bad', 'Session France Student', f.session === 'absente' ? 'pas de session' : 'session expirée', 'fs-cli --login');

  // 4. démarrage automatique de la passerelle
  const s = f.startup;
  if (!s) add('bad', 'Démarrage automatique', 'absent : la passerelle ne se lance pas à l\'ouverture de ta session', 'fs-cli app-install');
  else if (!s.node || !s.cliJs) add('warn', 'Démarrage automatique', `${s.kind} présent mais commande non reconnue`, 'fs-cli app-install');
  else if (!s.nodeExists || !s.cliExists) {
    add('bad', 'Démarrage automatique', `${s.kind} qui pointe vers un fichier disparu : ${!s.nodeExists ? s.node : s.cliJs} (Node ou FS-CLI déplacé)`, 'fs-cli app-diagnostic --reparer');
    repairs.push('startup');
  } else if (s.disabled) {
    // (Windows) raccourci désactivé dans Gestionnaire des tâches › Démarrage : présent, mais Windows ne le lance plus
    add('bad', 'Démarrage automatique', `${s.kind} désactivé dans Gestionnaire des tâches › Démarrage : la passerelle ne se lance plus à l'ouverture de ta session`, 'fs-cli app-diagnostic --reparer (le réactive)');
    repairs.push('startup-enable');
  } else add('ok', 'Démarrage automatique', `${s.kind} en place${s.supervised ? ' (relance automatique par le système)' : ''}`);

  // 5. passerelle : d'après le processus qui tient le port (passerelle de l'app, lancée à la main, bloquée, autre programme)
  const gs = gatewayStatus(f.gateway || {}, { port: f.port, platform: f.platform, lastFailure: lastStartFailure(f.stops, now) });
  add(gs.level, 'Passerelle', gs.detail, broken && !gs.ok ? 'répare d\'abord l\'installation (ligne « Installation de FS-CLI »)' : gs.fix);
  if (gs.repair && !broken && !repairs.includes(gs.repair)) repairs.push(gs.repair);

  // 6. derniers arrêts (gardien) et erreurs non rattrapées (passerelle)
  const recent = x => { const ms = now - Date.parse(x.t); return !Number.isFinite(ms) || ms < 7 * 86_400_000; };   // une semaine, pas plus
  const killed = a => (/^code (-1|1|4294967295)$/.test(a) ? ' (processus arrêté de l\'extérieur : gestionnaire des tâches, antivirus, mise à jour…)' : '');
  const stops = (f.stops || []).filter(x => x['arrêt'] && x['arrêt'] !== 'demandé' && recent(x)).slice(-3);
  for (const x of stops) add('warn', 'Arrêt de la passerelle', `${when(x.t, now)} : ${x['arrêt']}${x.erreur ? '' : killed(x['arrêt'])}${x.dans_s != null ? `, relancée ${x.dans_s} s après` : ''}${x.erreur ? ` — ${first(x.erreur)}` : ''}`);
  const crashes = (f.crashes || []).filter(recent).slice(-3);
  for (const x of crashes) add('warn', 'Erreur dans la passerelle', `${when(x.t, now)} : ${x.type} — ${first(x.message)}${x.pile ? ` (${first(x.pile.split('\n').slice(1).join('\n'), 100)})` : ''}`);
  if (!stops.length && !crashes.length) add('ok', 'Arrêts et erreurs', 'aucun arrêt anormal ni erreur notés depuis une semaine');

  // 6 bis. ce que la passerelle a vu récemment (vu sur Discord : diagnostic vert, mais les demandes « tournent dans le vide »)
  const fsErr = (f.fsErrors || []).filter(recent).slice(-4);
  for (const x of fsErr) add('warn', 'Erreur de France Student', `${when(x.t, now)} : ${x.kind}${x.status ? ` ${x.status}` : ''} — ${first(x.message, 180)}`);
  const reqs = (f.requests || []).filter(recent);
  if (reqs.length) {
    const bad = reqs.filter(x => /perdu|erreur|annulé/.test(String(x.outcome)));
    const slow = reqs.filter(x => Number(x.ms) > 120_000);
    const last = reqs.at(-1);
    add(bad.length || slow.length ? 'warn' : 'ok', 'Dernières demandes', `${reqs.length} récentes, ${bad.length} sans réponse, ${slow.length} de plus de 2 min ; la dernière ${when(last.t, now)} : ${last.outcome}${Number.isFinite(Number(last.ms)) && last.ms != null ? ` en ${Math.round(Number(last.ms) / 1000)} s` : ' (réponse locale, immédiate)'}`);   // sonde ou titre : pas de durée (« NaN s » vu le 13/12)
  } else if (f.requests) add('warn', 'Dernières demandes', `aucune demande de l'app n'est arrivée à la passerelle depuis une semaine : l'app parle-t-elle bien à 127.0.0.1:${f.port} ?`);

  // 7. l'app
  if (f.app) add(f.app.installed === false ? 'bad' : 'ok', 'App Claude', f.app.installed === false ? 'pas installée' : f.app.running ? 'installée, ouverte' : 'installée, fermée', f.app.installed === false ? 'https://claude.ai/download' : undefined);
  return { lines, repairs };
}

/** texte du diagnostic (sans couleur : il se colle tel quel dans Discord) */
export function renderDiag(f, d) {
  const mark = { ok: 'OK ', warn: '!! ', bad: 'XX ' };
  const out = [`Diagnostic FS-CLI ${f.version} · app Claude · ${f.platform}`];
  for (const l of d.lines) { out.push(`${mark[l.level]} ${l.label} : ${l.detail}`); if (l.fix) out.push(`      → ${l.fix}`); }
  const bad = d.lines.filter(l => l.level === 'bad').length, warn = d.lines.filter(l => l.level === 'warn').length;
  out.push(bad || warn ? `${bad} problème(s), ${warn} avertissement(s).` : 'Tout va bien.');
  return out.join('\n');
}

/** dernières lignes JSON d'un journal qui passent le filtre (fichier absent : []) */
export function tailJson(file, keep, max = 5) {
  try {
    const text = fs.readFileSync(file, 'utf8');
    const out = [];
    for (const l of text.split('\n').slice(-4000)) { if (!l) continue; try { const o = JSON.parse(l); if (keep(o)) out.push(o); } catch {} }
    return out.slice(-max);
  } catch { return []; }
}

// ── relevé des faits (accès au système) ─────────────────────────────────────────────────

const exists = p => { try { return !!p && fs.existsSync(p); } catch { return false; } };
const policyModels = v => { if (Array.isArray(v)) return v; try { const j = JSON.parse(String(v || '[]')); return Array.isArray(j) ? j : []; } catch { return []; } };
const announcedVersion = v => { const t = typeof v === 'string' ? v : JSON.stringify(v || ''); return /fs-cli-(\d+\.\d+\.\d+)/.exec(t)?.[1] || null; };

/** pourquoi api.francestudent.org est injoignable : DNS, connexion refusée, délai… (texte court, jamais d'exception) */
export async function netReason(host = 'api.francestudent.org') {
  const dns = await import('node:dns');
  try { await dns.promises.lookup(host); } catch (e) { return `adresse introuvable : ${e.code || 'DNS'}, pas d'internet ou DNS bloqué`; }
  const https = await import('node:https');
  return new Promise(resolve => {
    const req = https.request({ host, method: 'HEAD', path: '/', timeout: 8000 }, res => { res.resume(); resolve(`le serveur répond (${res.statusCode}) : réessaie`); });
    req.on('timeout', () => { req.destroy(); resolve('délai dépassé : connexion trop lente ou filtrée'); });
    req.on('error', e => resolve(`connexion impossible : ${e.code || e.message}`));
    req.end();
  });
}

/** commande sans shell → { ok, stdout } (jamais d'exception) */
async function defaultRun(cmd, args, opts = {}) {
  const { execFile } = await import('node:child_process');
  return new Promise(resolve => execFile(cmd, args, { timeout: 30_000, encoding: 'utf8', windowsHide: true, ...opts }, (e, stdout) => resolve({ ok: !e, stdout: String(stdout || '') })));
}
const psRun = (run, script, timeout = 60_000) => run('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { timeout });
const lastJson = text => { try { return JSON.parse(String(text || '').trim().split(/\r?\n/).filter(Boolean).at(-1) || '{}'); } catch { return {}; } };
const asList = v => (Array.isArray(v) ? v : v ? [v] : []);

/**
 * Faits sur la passerelle de l'app (lecture seule) : répond-elle (et est-ce une passerelle FS-CLI) ? qui tient le port
 * (processus, ligne de commande, parents) ? port dans une plage réservée par Windows ? passerelles de l'app en mémoire ?
 * deps (tests) : { run(cmd, args, opts) → { ok, stdout }, probe(port) → { answers, fsCli, pid }, portOpen(port) → bool }
 */
export async function gatewayFacts(port, { platform = process.platform, run = defaultRun, probe = null, portOpen = null } = {}) {
  const K = await import('./gateway/keeper.js');
  const g = { pids: [], kept: false, owner: null, excluded: null, ranges: [] };
  const info = await (probe || (p => K.probeInfo(p, { timeoutMs: 4000 })))(port);
  g.answers = !!info.answers;
  g.fsCli = !!info.fsCli;
  g.portOpen = g.answers || await (portOpen || tcpOpen)(port);
  let chain = [];
  if (platform === 'win32') {
    const script = String.raw`[Console]::OutputEncoding = [Text.Encoding]::UTF8
$port = ${Number(port)}
$o = @{}
$o.procs = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -match ('gateway.*--fs-port[ =]"?' + $port + '(\D|$)') } | ForEach-Object { @{ pid = [int]$_.ProcessId; ppid = [int]$_.ParentProcessId } })
$opid = 0
try { $opid = [int](@(Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction Stop)[0].OwningProcess) } catch { }
if (-not $opid) { foreach ($l in @(netstat -ano -p tcp)) { if ($l -match ('^\s*TCP\s+\S+:' + $port + '\s+\S+:0\s+\S+\s+(\d+)\s*$')) { $opid = [int]$Matches[1]; break } } }
$chain = @(); $p = $opid
for ($i = 0; $i -lt 6 -and $p -gt 0; $i++) { $w = Get-CimInstance Win32_Process -Filter "ProcessId=$p" -ErrorAction SilentlyContinue; if (-not $w) { break }; $chain += @{ pid = [int]$w.ProcessId; ppid = [int]$w.ParentProcessId; name = [string]$w.Name; cmd = [string]$w.CommandLine }; $p = [int]$w.ParentProcessId }
$o.chain = $chain
$o.excluded = [string](netsh int ipv4 show excludedportrange protocol=tcp | Out-String)
$o | ConvertTo-Json -Depth 5 -Compress`;
    const j = lastJson((await psRun(run, script)).stdout);
    const procs = asList(j.procs);
    g.pids = procs.map(p => p.pid);
    g.kept = procs.some(p => procs.some(x => x.pid === p.ppid));               // une passerelle dont le parent est le gardien
    chain = asList(j.chain);
    g.ranges = parseExcludedRanges(j.excluded);
    g.excluded = excludedRange(port, g.ranges);
  } else {
    const pg = await run('pgrep', ['-f', `gateway --fs-port ${port}( |$)`]);
    g.pids = pg.stdout.split('\n').map(s => Number(s.trim())).filter(Boolean);
    g.kept = g.pids.length > 1;
    let pid = Number(/^p(\d+)/m.exec((await run('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fp'])).stdout)?.[1]) || 0;
    if (!pid && platform === 'linux') pid = Number(/pid=(\d+)/.exec((await run('ss', ['-ltnpH', `sport = :${port}`])).stdout)?.[1]) || 0;
    for (let i = 0; i < 6 && pid > 0; i++) {
      const m = /^\s*(\d+)\s+(.*)$/.exec((await run('ps', ['-o', 'ppid=,args=', '-p', String(pid)])).stdout.trim());
      if (!m) break;
      chain.push({ pid, ppid: Number(m[1]), name: m[2].split(/\s+/)[0].split('/').pop().replace(/^-/, ''), cmd: m[2] });
      pid = Number(m[1]);
    }
  }
  if (chain.length && g.portOpen) {
    const top = chain[0];
    g.owner = { pid: top.pid, name: top.name, cmd: top.cmd, kind: ownerKind(chain, { port, fsCli: g.fsCli }) };
    if (g.owner.kind === 'app' && chain[1] && isGatewayCmd(chain[1].cmd)) g.kept = true;
  }
  return g;
}

function tcpOpen(port) {
  return import('node:net').then(net => new Promise(resolve => {
    const s = net.connect({ host: '127.0.0.1', port }, () => { s.destroy(); resolve(true); });
    s.on('error', () => resolve(false));
    s.setTimeout(1500, () => { s.destroy(); resolve(false); });
  }));
}

/**
 * Windows : script PowerShell (lecture seule) des faits de l'app : réglages gérés, raccourci de démarrage (cible, arguments,
 * désactivé ou non dans Gestionnaire des tâches › Démarrage), app installée / ouverte. Sortie : une ligne JSON.
 */
export function windowsFactsScript({ lnk, appId, approvedRead }) {
  const q = s => `'${String(s).replace(/'/g, "''")}'`;
  return `[Console]::OutputEncoding = [Text.Encoding]::UTF8
$o = @{}
try { $p = Get-ItemProperty 'HKLM:\\SOFTWARE\\Policies\\Claude' -ErrorAction Stop; $o.settings = @{ url = [string]$p.inferenceGatewayBaseUrl; mode = [string]$p.deploymentMode; announcement = [string]$p.organizationAnnouncement; models = [string]$p.inferenceModels; egress = $(if ($p.PSObject.Properties.Name -contains 'coworkEgressAllowedHosts') { [string]$p.coworkEgressAllowedHosts } else { $null }) } } catch { $o.settings = $null }
if (Test-Path -LiteralPath ${q(lnk)}) { $s = (New-Object -ComObject WScript.Shell).CreateShortcut(${q(lnk)}); $o.startup = @{ target = [string]$s.TargetPath; args = [string]$s.Arguments } } else { $o.startup = $null }
$o.approved = $(${approvedRead})
try { $o.app = @{ installed = (((Get-StartApps | Where-Object { $_.AppID -eq ${q(appId)} } | Measure-Object).Count -gt 0) -or (Test-Path -LiteralPath (Join-Path $env:LOCALAPPDATA 'AnthropicClaude\\claude.exe'))); running = (@(Get-Process -Name claude -ErrorAction SilentlyContinue | Where-Object { ($_.Path -like '*\\WindowsApps\\Claude_*' -or $_.Path -like '*\\AnthropicClaude\\*') }).Count -gt 0) } } catch { $o.app = $null }
$o | ConvertTo-Json -Depth 5 -Compress`;
}

/** Windows : heure de démarrage de l'app (la plus ancienne), en ISO UTC ; vide si elle est fermée (lecture seule) */
export function windowsAppStartScript() {
  return `[Console]::OutputEncoding = [Text.Encoding]::UTF8
$p = @(Get-Process -Name claude -ErrorAction SilentlyContinue | Where-Object { $_.Path -like '*WindowsApps*' -or $_.Path -like '*\\AnthropicClaude\\*' })
if ($p.Count -eq 0) { '' } else { try { ($p | Sort-Object StartTime | Select-Object -First 1).StartTime.ToUniversalTime().ToString('o') } catch { '' } }`;
}

export async function collectFacts({ platform = process.platform } = {}) {
  const A = await import('./appinstall.js');
  const X = await import('./appinstall-posix.js');
  const { HOME_DIR, VERSION, TOKEN } = await import('./config.js');
  const run = defaultRun;
  const port = A.appPort();
  const f = { version: VERSION, platform, port, settings: null, expected: null, session: 'inconnue', startup: null, gateway: {}, stops: [], crashes: [], app: null, appLog: null };
  { const file = appLogFile(platform); const tail = readAppLogTail(file); if (tail) f.appLog = lastAppLaunch(tail); }   // dernier lancement de l'app en mode France Student

  if (platform === 'win32') {
    const { APP_ID } = await import('./apprefresh.js');
    const j = lastJson((await psRun(run, windowsFactsScript({ lnk: path.join(A.shortcutDirs().startupDir, A.STARTUP_NAME), appId: APP_ID, approvedRead: A.startupApprovedReadScript() }))).stdout);
    const stamp = A.readSettingsStamp();
    if (j.settings) f.settings = { url: j.settings.url, mode: j.settings.mode || null, version: announcedVersion(j.settings.announcement), models: policyModels(j.settings.models), egress: j.settings.egress == null ? null : policyModels(j.settings.egress), t: stamp?.t ?? null };
    if (j.startup) {
      const t = startupTargets(j.startup.target, j.startup.args) || {};
      f.startup = { kind: 'raccourci du dossier Démarrage', node: t.node, cliJs: t.cliJs, nodeExists: exists(t.node), cliExists: exists(t.cliJs), supervised: false,
        disabled: A.startupDisabled(j.approved == null ? null : [j.approved]) };
    }
    f.app = j.app || null;
    if (f.app) {
      const started = (await psRun(run, windowsAppStartScript(), 30_000)).stdout.trim();
      if (/^\d{4}-\d{2}-\d{2}T/.test(started)) f.app.started = started;
    }
  } else {
    const file = X.POLICY_FILE[platform];
    let p = null;
    try {
      if (file && fs.existsSync(file)) p = platform === 'darwin' ? JSON.parse((await run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', file])).stdout) : JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {}
    // t : heure d'écriture des réglages (comme sous Windows) : sans elle, « l'app tourne depuis avant les réglages » n'était jamais vu
    if (p) f.settings = { url: p.inferenceGatewayBaseUrl, mode: p.deploymentMode || null, version: announcedVersion(p.organizationAnnouncement), models: policyModels(p.inferenceModels), egress: p.coworkEgressAllowedHosts === undefined ? null : policyModels(p.coworkEgressAllowedHosts), t: A.readSettingsStamp()?.t ?? null };
    const up = X.userPaths(platform);
    const unit = exists(up.startup), auto = !!up.autostart && exists(up.autostart);
    if (unit || auto) {
      const text = fs.readFileSync(unit ? up.startup : up.autostart, 'utf8');
      let t = null;
      if (platform === 'darwin') { const strs = [...text.matchAll(/<string>([^<]*)<\/string>/g)].map(m => m[1]); const i = strs.findIndex(s => /(^|\/)cli\.js$/.test(s)); if (i > 0) t = { node: strs[i - 1], cliJs: strs[i] }; }
      else { const line = /^Exec(?:Start)?=(.+)$/m.exec(text)?.[1] || ''; t = startupTargets('', line); }
      f.startup = { kind: platform === 'darwin' ? 'service launchd' : unit ? 'service systemd' : 'démarrage automatique du bureau', node: t?.node, cliJs: t?.cliJs, nodeExists: exists(t?.node), cliExists: exists(t?.cliJs), supervised: platform === 'darwin' || unit };
    }
    const ctl = X.appControl(platform);
    // ouverte ? depuis quand ? (avant : « fermée » écrit en dur, l'app ouverte depuis avant les réglages n'était jamais relancée
    // par --reparer ; audit macOS du 13/12). Instance France Student d'après son verrou, heure de départ par ps (BSD et GNU).
    try {
      const { appDirs } = await import('./claudeapp.js');
      const tp = appDirs({ platform }).thirdParty;
      const pid = X.runningPids([tp])[0] || null;
      f.app = { installed: await ctl.present(), running: !!pid };
      if (pid) {
        const d = new Date((await run('ps', ['-o', 'lstart=', '-p', String(pid)])).stdout.trim());
        if (!Number.isNaN(d.getTime())) { f.app.started = d.toISOString(); f.app.precisionS = true; }
      }
    } catch {}
  }

  // fichiers de FS-CLI tous de la même version ? (celui que lance le démarrage automatique, sinon celui-ci)
  const U = await import('./update.js');
  const { ROOT } = await import('./config.js');
  const root = f.startup?.cliExists && f.startup.cliJs ? path.dirname(f.startup.cliJs) : ROOT;
  f.install = U.verifyInstall(root);
  f.installCmd = U.installCmd(platform);

  f.gateway = await gatewayFacts(port, { platform, run });
  if (platform !== 'win32') f.gateway.supervised = !!f.startup?.supervised;
  f.stops = tailJson(path.join(HOME_DIR, 'gateway', 'garde.log'), o => o.event === 'garde' && !!o['arrêt'], 6);
  f.crashes = tailJson(path.join(HOME_DIR, 'gateway', 'gateway.log'), o => o.event === 'plantage', 3);
  f.fsErrors = tailJson(path.join(HOME_DIR, 'gateway', 'gateway.log'), o => o.event === 'fs_error' && o.kind !== 'aborted', 6);
  // demandes de l'app : celles de SA passerelle (port noté depuis la 3.64.7 ; lignes plus anciennes sans port acceptées), titres et
  // sondes compris (une app branchée mais pas encore utilisée en envoie dès son ouverture)
  f.requests = tailJson(path.join(HOME_DIR, 'gateway', 'gateway.log'), o => (o.port == null || Number(o.port) === Number(port))
    && ((o.event === 'request' && (o.kind === 'main' || o.kind === 'subagent')) || (o.event === 'local' && /^(probe|title|session_title|name)$/.test(String(o.kind)))), 30)
    .map(o => (o.event === 'local' ? { ...o, outcome: o.outcome || 'ok' } : o));

  const api = await import('./api.js');
  if (!TOKEN) f.session = 'absente';
  else {
    const ping = await api.requestJson('GET', '/chats?limit=1').catch(() => ({ status: 0 }));
    if (ping.status === 200) f.session = 'ok';
    else if (ping.status === 401) f.session = 'expirée';
    else if (ping.status === 403) f.session = (await api.firewallProbe().catch(() => null)) === 'blocked' ? 'pare-feu' : 'expirée';
    else if (ping.status >= 500) { f.session = 'serveur'; f.netError = `erreur ${ping.status}`; }
    else if (!ping.status) { f.session = 'injoignable'; f.netError = await netReason(); }
    else f.session = 'inconnue';
    if (f.session === 'ok') {
      const agents = await api.fetchAgentsFull().catch(() => null);
      const list = Array.isArray(agents) ? agents : agents?.data || [];
      if (list.length) {
        let aliases = {};
        try { aliases = JSON.parse(fs.readFileSync(path.join(HOME_DIR, 'claude-app', 'model-aliases.json'), 'utf8').replace(/^﻿/, '')); } catch {}
        f.expected = [...A.claudeModelsFrom(list), ...A.otherModelsFrom(list, aliases).entries];
      }
    }
  }
  return f;
}

/** commande : affiche le diagnostic ; --reparer : répare puis réaffiche. → code de sortie (0 : rien de bloquant) */
export async function runAppDiag({ repair = false, out = t => process.stdout.write(t + '\n') } = {}) {
  let f = await collectFacts();
  let d = diagnose(f);
  out(renderDiag(f, d));
  if (repair && d.repairs.length) {
    out('');
    const R = await import('./appinstall-run.js');
    if (d.repairs.includes('startup')) out((await R.repairStartup()) ? 'Démarrage automatique réparé (Node et FS-CLI actuels).' : 'Démarrage automatique non réparé : relance « fs-cli app-install ».');
    // demandé par l'utilisateur (--reparer) : seulement ici le raccourci désactivé dans le Gestionnaire des tâches est réactivé
    if (d.repairs.includes('startup-enable')) out((await R.enableStartup()) ? 'Démarrage automatique réactivé (Gestionnaire des tâches › Démarrage).' : 'Démarrage automatique non réactivé : Gestionnaire des tâches › Démarrage › « FS-CLI passerelle » › Activer.');
    const gatewayRepair = d.repairs.some(r => r === 'gateway' || r === 'startup');
    const gwOk = gatewayRepair ? await R.restartGateway() : await R.startGatewayIfDown();
    if (gatewayRepair) out(gwOk ? 'Passerelle relancée : elle répond.' : `La passerelle ne répond toujours pas : lance « fs-cli gateway --fs-port ${f.port} » dans un terminal et regarde ce qu'elle affiche.`);
    else if (!gwOk) out(`La passerelle ne répond pas : lance « fs-cli gateway --fs-port ${f.port} » dans un terminal et regarde ce qu'elle affiche.`);
    if (d.repairs.includes('app')) {
      if (f.install && !f.install.ok) out('App Claude non relancée : répare d\'abord l\'installation (ligne « Installation de FS-CLI »).');
      else {
        const r = await R.restartClaudeApp();
        out(r === 'ok' ? 'App Claude fermée puis rouverte : elle a relu les réglages.'
          : r === 'ouverte' ? 'L\'app Claude ne s\'est pas fermée : ferme-la complètement (clic droit sur son icône près de l\'horloge → Quitter), puis rouvre-la.'
          : 'L\'app Claude s\'est fermée mais n\'a pas pu être rouverte : ouvre-la toi-même.');
      }
    }
    out('');
    f = await collectFacts();
    d = diagnose(f);
    out(renderDiag(f, d));
  } else if (!repair && d.repairs.length) out('Réparation automatique possible : fs-cli app-diagnostic --reparer');
  return d.lines.some(l => l.level === 'bad') ? 1 : 0;
}

