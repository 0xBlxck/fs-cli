// Rafraîchissement discret de l'app Claude (Windows) : l'app ne relit ses sessions qu'à son démarrage. Quand la synchronisation
// a ajouté ou changé des conversations, et que l'app est cachée (fermée dans la barre des tâches, ou réduite) et inactive
// (aucune requête à la passerelle depuis quelques minutes), elle est redémarrée CACHÉE avec son option officielle « --startup »
// (celle qu'elle utilise au démarrage de Windows) : à sa prochaine ouverture, les conversations sont là.
// Jamais quand sa fenêtre est affichée, jamais pendant qu'elle travaille. Désactivable : FS_CLI_APP_REFRESH=0.

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const APP_ID = 'Claude_pzs8sxrjxfjjc!Claude';               // identifiant de l'app (Get-StartApps)

/** script PowerShell : état des fenêtres de l'app (« state ») ou redémarrage caché (« restart ») */
export function refreshScript(mode, { appId = APP_ID, lockfile = '', args = '--startup' } = {}) {   // mode : state | stop | start | restart ; args '' = fenêtre affichée
  const q = s => `'${String(s).replace(/'/g, "''")}'`;
  return `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class FsCliWin {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
}
[ComImport, Guid("2e941141-7f97-4756-ba1d-9decde894a3d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]   // scan-ignore
public interface IFsCliActivation {
  void ActivateApplication([MarshalAs(UnmanagedType.LPWStr)] string appUserModelId, [MarshalAs(UnmanagedType.LPWStr)] string arguments, int options, out uint processId);
  void ActivateForFile([MarshalAs(UnmanagedType.LPWStr)] string appUserModelId, IntPtr itemArray, [MarshalAs(UnmanagedType.LPWStr)] string verb, out uint processId);
  void ActivateForProtocol([MarshalAs(UnmanagedType.LPWStr)] string appUserModelId, IntPtr itemArray, out uint processId);
}
[ComImport, Guid("45BA127D-10A8-46EA-8AB7-56EA9078943C")]   // scan-ignore
public class FsCliActivationManager {}
public static class FsCliLaunch {
  // lance l'app par son identifiant (comme le menu Démarrer), avec des arguments ; options 6 : sans écran d'erreur ni écran de démarrage
  public static uint Activate(string appUserModelId, string arguments) {
    IFsCliActivation m = (IFsCliActivation)new FsCliActivationManager();
    uint pid;
    m.ActivateApplication(appUserModelId, arguments, 6, out pid);
    return pid;
  }
}
"@
$procs = @(Get-Process -Name claude -ErrorAction SilentlyContinue | Where-Object { ($_.Path -like '*\\WindowsApps\\Claude_*' -or $_.Path -like '*\\AnthropicClaude\\*') })
$ids = @($procs | ForEach-Object { [uint32]$_.Id })
if (${q(mode)} -eq 'state') {
  $st = @{ running = ($ids.Count -gt 0); visible = $false; minimized = $false; foreground = $false }
  $fg = [FsCliWin]::GetForegroundWindow()
  [FsCliWin]::EnumWindows({ param($h, $l)
    $p = 0; [void][FsCliWin]::GetWindowThreadProcessId($h, [ref]$p)
    if ($ids -contains $p -and [FsCliWin]::IsWindowVisible($h) -and [FsCliWin]::GetWindowTextLength($h) -gt 0) {
      if ([FsCliWin]::IsIconic($h)) { $st.minimized = $true } else { $st.visible = $true }
      if ($h -eq $fg) { $st.foreground = $true }
    }
    return $true }, [IntPtr]::Zero) | Out-Null
  $st | ConvertTo-Json -Compress
  exit 0
}
$stopped = $true
if (${q(mode)} -eq 'stop' -or ${q(mode)} -eq 'restart') {
  if ($ids.Count -gt 0) { $procs | Stop-Process -Force -ErrorAction SilentlyContinue }
  $lock = ${q(lockfile)}
  $stopped = $false
  for ($i = 0; $i -lt 60; $i++) {
    Start-Sleep -Milliseconds 250
    $left = @(Get-Process -Name claude -ErrorAction SilentlyContinue | Where-Object { ($_.Path -like '*\\WindowsApps\\Claude_*' -or $_.Path -like '*\\AnthropicClaude\\*') })
    $free = $true
    if ($lock -and (Test-Path $lock)) { try { $f = [IO.File]::Open($lock, 'Open', 'ReadWrite', 'None'); $f.Close() } catch { $free = $false } }
    if ($left.Count -eq 0 -and $free) { $stopped = $true; break }
  }
  if (${q(mode)} -eq 'stop') { @{ stopped = $stopped } | ConvertTo-Json -Compress; exit 0 }
}
try { $pid2 = [FsCliLaunch]::Activate(${q(appId)}, ${q(args)}); @{ restarted = $true; stopped = $stopped; pid = $pid2 } | ConvertTo-Json -Compress }
catch {
  # pas l'app du Store : celle de l'installeur .exe (%LOCALAPPDATA%\AnthropicClaude\claude.exe)
  $exe = Join-Path $env:LOCALAPPDATA 'AnthropicClaude\claude.exe'
  if (Test-Path -LiteralPath $exe) {
    try { if (${q(args)}) { $p2 = Start-Process -FilePath $exe -ArgumentList ${q(args)} -PassThru } else { $p2 = Start-Process -FilePath $exe -PassThru }; @{ restarted = $true; stopped = $stopped; pid = $p2.Id } | ConvertTo-Json -Compress }
    catch { @{ restarted = $false; stopped = $stopped; error = $_.Exception.Message } | ConvertTo-Json -Compress }
  } else { @{ restarted = $false; stopped = $stopped; error = $_.Exception.Message } | ConvertTo-Json -Compress }
}
`;
}

/** exécute le script PowerShell (sans fenêtre) → objet JSON de sa dernière ligne, ou null */
export function runRefreshScript(mode, opts = {}) {
  return new Promise(resolve => {
    const enc = Buffer.from(refreshScript(mode, opts), 'utf16le').toString('base64');
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', enc],
      { windowsHide: true, timeout: 60_000 }, (err, stdout) => {
        const line = String(stdout || '').trim().split(/\r?\n/).filter(Boolean).at(-1) || '';
        try { resolve(JSON.parse(line)); } catch { resolve(null); }
      });
  });
}

/**
 * Rafraîchisseur : markDirty() après une synchro qui a changé quelque chose ; tick() régulier.
 * deps : { state() → { running, visible, minimized, foreground } | null, restart() → résultat, busy() → bool, log(obj), now() }
 */
// au plus un redémarrage caché toutes les 10 min (vu le 02/12 : une conversation écrite sur le site chaque minute faisait
// redémarrer l'app chaque minute ; ouverte pendant un redémarrage, elle paraissait charger dans le vide)
export const MIN_GAP_MS = 10 * 60_000;

export function createRefresher(deps, { quietMs = 90_000, minGapMs = MIN_GAP_MS } = {}) {
  let dirty = false, busyTick = false, lastRestart = -Infinity;
  const now = () => (typeof deps.now === 'function' ? deps.now() : Date.now());
  return {
    markDirty() { dirty = true; },
    get dirty() { return dirty; },
    async tick() {
      if (!dirty || busyTick) return 'rien';
      busyTick = true;
      try {
        const st = await deps.state();
        if (!st) return 'état illisible';
        if (!st.running) { dirty = false; return 'app fermée'; }           // elle lira tout à son prochain démarrage
        if (st.visible) return 'fenêtre affichée';                         // l'utilisateur la regarde : jamais
        if (deps.busy(quietMs, now())) return 'app au travail';            // requête en cours ou récente : on attend
        if (now() - lastRestart < minGapMs) return 'trop tôt';              // redémarrée il y a peu : la suite attendra (reste à faire)
        const r = await deps.restart();
        const ok = !!r?.restarted;
        dirty = !ok;                                                       // échec : la mise à jour reste à faire, nouvel essai après le délai
        lastRestart = now();
        deps.log?.({ event: 'app-refresh', ok, avant: st.minimized ? 'réduite' : 'cachée', ...(ok ? {} : { erreur: r?.stopped === false ? 'app non fermée' : 'relance impossible' }) });
        return ok ? 'redémarrée' : 'échec';
      } finally { busyTick = false; }
    },
  };
}

/** activité de la passerelle (requêtes du modèle en cours ou récentes) : à brancher sur son journal */
export function activityTracker() {
  let inflight = 0, last = 0;
  return {
    start() { inflight++; last = Date.now(); },
    end() { inflight = Math.max(0, inflight - 1); last = Date.now(); },
    busy(quietMs, t = Date.now()) { return inflight > 0 || t - last < quietMs; },
  };
}

/** rafraîchisseur réel (Windows) pour l'app branchée sur la passerelle */
export function startAppRefresher({ thirdParty, activity, log = () => {}, everyMs = 15_000, onStopped = null } = {}) {
  if (process.platform !== 'win32' || process.env.FS_CLI_APP_REFRESH === '0') return { markDirty() {}, stop() {} };
  const lockfile = path.join(thirdParty, 'lockfile');
  const r = createRefresher({
    state: () => runRefreshScript('state'),
    // arrêt, puis ce qui ne se fait qu'app fermée (skills en attente…), puis relance cachée
    restart: async () => {
      const st = await runRefreshScript('stop', { lockfile: fs.existsSync(lockfile) ? lockfile : '' });
      if (st?.stopped !== true) return { restarted: false, stopped: false };   // encore ouverte : la relancer ne servirait à rien
      try { await onStopped?.(); } catch {}
      return (await runRefreshScript('start')) || { restarted: false, stopped: true };
    },
    busy: (q, t) => activity.busy(q, t),
    log,
  });
  const t = setInterval(() => { r.tick().catch(() => {}); }, everyMs);
  t.unref?.();
  return { markDirty: () => r.markDirty(), stop: () => clearInterval(t) };
}
