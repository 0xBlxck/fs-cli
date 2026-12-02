// « fs-cli app-diagnostic » : l'état du branchement de l'app Claude sur France Student, en clair, avec ce qu'il faut faire.
// « fs-cli app-diagnostic --reparer » répare ce qui se répare sans droits administrateur : passerelle arrêtée, démarrage
// automatique qui pointe vers un Node ou un FS-CLI déplacé. Le jeton de la passerelle n'est jamais lu ni affiché.

import fs from 'node:fs';
import path from 'node:path';

/** découpe une ligne de commande (guillemets doubles ou simples) en arguments */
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

  // 1. réglages de l'app
  if (!f.settings) add('bad', 'Réglages de l\'app', 'absents : l\'app Claude n\'est pas branchée sur France Student', 'fs-cli app-install');
  else if (f.settings.url !== url) add('warn', 'Réglages de l\'app', `l'app parle à ${f.settings.url || '?'} au lieu de ${url}`, 'fs-cli app-install');
  else add('ok', 'Réglages de l\'app', `branchée sur ${url}${f.settings.version ? ` (posés par FS-CLI ${f.settings.version})` : ''}`);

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
  } else add('ok', 'Démarrage automatique', `${s.kind} en place${s.supervised ? ' (relance automatique par le système)' : ''}`);

  // 5. passerelle
  const g = f.gateway || {};
  if (g.answers && (g.kept || g.supervised)) add('ok', 'Passerelle', `en marche sur le port ${f.port}, ${g.kept ? 'sous gardien (relancée seule si elle s\'arrête)' : 'relancée par le système si elle s\'arrête'}`);
  else if (g.answers) add('warn', 'Passerelle', `en marche sur le port ${f.port}, mais sans gardien : si elle s'arrête, rien ne la relance (elle tourne encore avec une version d'avant la 3.63)`, 'fs-cli app-diagnostic --reparer');
  else if (g.portOpen) add('bad', 'Passerelle', `le port ${f.port} est occupé par un autre programme : la passerelle ne peut pas démarrer`, 'ferme ce programme, puis fs-cli app-diagnostic --reparer');
  else { add('bad', 'Passerelle', 'arrêtée : l\'app affiche « Impossible de joindre 127.0.0.1 »', 'fs-cli app-diagnostic --reparer'); repairs.push('gateway'); }
  if (g.answers && !g.kept && !g.supervised && !repairs.includes('gateway')) repairs.push('gateway');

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
    add(bad.length || slow.length ? 'warn' : 'ok', 'Dernières demandes', `${reqs.length} récentes, ${bad.length} sans réponse, ${slow.length} de plus de 2 min ; la dernière ${when(last.t, now)} : ${last.outcome} en ${Math.round(Number(last.ms) / 1000)} s`);
  } else if (f.requests) add('warn', 'Dernières demandes', 'aucune demande de l\'app n\'est arrivée à la passerelle depuis une semaine : l\'app parle-t-elle bien à 127.0.0.1:8787 ?');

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

export async function collectFacts({ platform = process.platform } = {}) {
  const A = await import('./appinstall.js');
  const X = await import('./appinstall-posix.js');
  const K = await import('./gateway/keeper.js');
  const { HOME_DIR, VERSION, TOKEN } = await import('./config.js');
  const { execFile } = await import('node:child_process');
  const run = (cmd, args, opts = {}) => new Promise(resolve => execFile(cmd, args, { timeout: 30_000, encoding: 'utf8', windowsHide: true, ...opts }, (e, stdout) => resolve({ ok: !e, stdout: String(stdout || '') })));
  const f = { version: VERSION, platform, port: A.APP_PORT, settings: null, expected: null, session: 'inconnue', startup: null, gateway: {}, stops: [], crashes: [], app: null };

  if (platform === 'win32') {
    const lnk = path.join(A.shortcutDirs().startupDir, A.STARTUP_NAME);
    const q = s => `'${String(s).replace(/'/g, "''")}'`;
    const { APP_ID } = await import('./apprefresh.js');
    const script = `
$o = @{}
try { $p = Get-ItemProperty 'HKLM:\\SOFTWARE\\Policies\\Claude' -ErrorAction Stop; $o.settings = @{ url = [string]$p.inferenceGatewayBaseUrl; announcement = [string]$p.organizationAnnouncement; models = [string]$p.inferenceModels; egress = $(if ($p.PSObject.Properties.Name -contains 'coworkEgressAllowedHosts') { [string]$p.coworkEgressAllowedHosts } else { $null }) } } catch { $o.settings = $null }
if (Test-Path -LiteralPath ${q(lnk)}) { $s = (New-Object -ComObject WScript.Shell).CreateShortcut(${q(lnk)}); $o.startup = @{ target = [string]$s.TargetPath; args = [string]$s.Arguments } } else { $o.startup = $null }
$o.procs = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like '*gateway*--fs-port ${A.APP_PORT}*' } | ForEach-Object { @{ pid = [int]$_.ProcessId; ppid = [int]$_.ParentProcessId } })
try { $o.app = @{ installed = ((Get-StartApps | Where-Object { $_.AppID -eq ${q(APP_ID)} } | Measure-Object).Count -gt 0); running = (@(Get-Process -Name claude -ErrorAction SilentlyContinue | Where-Object { $_.Path -like '*\\WindowsApps\\Claude_*' }).Count -gt 0) } } catch { $o.app = $null }
$o | ConvertTo-Json -Depth 5 -Compress`;
    const r = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { timeout: 60_000 });
    let j = {};
    try { j = JSON.parse(r.stdout.trim().split(/\r?\n/).filter(Boolean).at(-1) || '{}'); } catch {}
    if (j.settings) f.settings = { url: j.settings.url, version: announcedVersion(j.settings.announcement), models: policyModels(j.settings.models), egress: j.settings.egress == null ? null : policyModels(j.settings.egress) };
    if (j.startup) {
      const t = startupTargets(j.startup.target, j.startup.args) || {};
      f.startup = { kind: 'raccourci du dossier Démarrage', node: t.node, cliJs: t.cliJs, nodeExists: exists(t.node), cliExists: exists(t.cliJs), supervised: false };
    }
    const procs = Array.isArray(j.procs) ? j.procs : j.procs ? [j.procs] : [];
    f.gateway.pids = procs.map(p => p.pid);
    f.gateway.kept = procs.some(p => procs.some(x => x.pid === p.ppid));        // une passerelle dont le parent est le gardien
    f.app = j.app || null;
  } else {
    const file = X.POLICY_FILE[platform];
    let p = null;
    try {
      if (file && fs.existsSync(file)) p = platform === 'darwin' ? JSON.parse((await run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', file])).stdout) : JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {}
    if (p) f.settings = { url: p.inferenceGatewayBaseUrl, version: announcedVersion(p.organizationAnnouncement), models: policyModels(p.inferenceModels), egress: p.coworkEgressAllowedHosts === undefined ? null : policyModels(p.coworkEgressAllowedHosts) };
    const up = X.userPaths(platform);
    const unit = exists(up.startup), auto = !!up.autostart && exists(up.autostart);
    if (unit || auto) {
      const text = fs.readFileSync(unit ? up.startup : up.autostart, 'utf8');
      let t = null;
      if (platform === 'darwin') { const strs = [...text.matchAll(/<string>([^<]*)<\/string>/g)].map(m => m[1]); const i = strs.findIndex(s => /(^|\/)cli\.js$/.test(s)); if (i > 0) t = { node: strs[i - 1], cliJs: strs[i] }; }
      else { const line = /^Exec(?:Start)?=(.+)$/m.exec(text)?.[1] || ''; t = startupTargets('', line); }
      f.startup = { kind: platform === 'darwin' ? 'service launchd' : unit ? 'service systemd' : 'démarrage automatique du bureau', node: t?.node, cliJs: t?.cliJs, nodeExists: exists(t?.node), cliExists: exists(t?.cliJs), supervised: platform === 'darwin' || unit };
    }
    const pg = await run('pgrep', ['-f', `gateway --fs-port ${A.APP_PORT}`]);
    f.gateway.pids = pg.stdout.split('\n').map(s => Number(s.trim())).filter(Boolean);
    f.gateway.kept = f.gateway.pids.length > 1;
    f.gateway.supervised = !!f.startup?.supervised;
    const ctl = X.appControl(platform);
    try { f.app = { installed: await ctl.present(), running: false }; } catch {}
  }

  f.gateway.answers = await K.probePort(A.APP_PORT, { timeoutMs: 4000 });
  if (!f.gateway.answers) {
    const net = await import('node:net');
    f.gateway.portOpen = await new Promise(resolve => { const s = net.connect({ host: '127.0.0.1', port: A.APP_PORT }, () => { s.destroy(); resolve(true); }); s.on('error', () => resolve(false)); s.setTimeout(1500, () => { s.destroy(); resolve(false); }); });
  }
  f.stops = tailJson(path.join(HOME_DIR, 'gateway', 'garde.log'), o => o.event === 'garde' && !!o['arrêt'], 6);
  f.crashes = tailJson(path.join(HOME_DIR, 'gateway', 'gateway.log'), o => o.event === 'plantage', 3);
  f.fsErrors = tailJson(path.join(HOME_DIR, 'gateway', 'gateway.log'), o => o.event === 'fs_error' && o.kind !== 'aborted', 6);
  f.requests = tailJson(path.join(HOME_DIR, 'gateway', 'gateway.log'), o => o.event === 'request' && (o.kind === 'main' || o.kind === 'subagent'), 30);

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
    out((await R.restartGateway()) ? 'Passerelle relancée : elle répond.' : 'La passerelle ne répond toujours pas : lance « fs-cli gateway --fs-port 8787 » dans un terminal et regarde ce qu\'elle affiche.');
    out('');
    f = await collectFacts();
    d = diagnose(f);
    out(renderDiag(f, d));
  } else if (!repair && d.repairs.length) out('Réparation automatique possible : fs-cli app-diagnostic --reparer');
  return d.lines.some(l => l.level === 'bad') ? 1 : 0;
}

