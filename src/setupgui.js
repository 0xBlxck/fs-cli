// Fenêtre « FS-CLI : installation » (Windows) : ce qui est installé ou pas, élément par élément, avec un bouton pour installer
// ou réparer ce qui manque, et « Tout installer / réparer ». Fenêtre native (WinForms par PowerShell, script passé par
// -Command comme la fenêtre d'accord des connecteurs : aucun fichier temporaire, aucun téléchargement). L'état vient de
// « fs-cli installation --json » (setupstate.js) ; chaque action lance la commande de FS-CLI correspondante, puis l'état
// est relu. La connexion au compte s'ouvre dans une fenêtre de terminal (elle te pose des questions).
import { spawn } from 'node:child_process';

export const WIN_SETUP_SCRIPT = String.raw`
$ErrorActionPreference = 'Continue'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()
$node = $env:FSCLI_NODE
$cli = $env:FSCLI_CLI
$essai = $env:FSCLI_ESSAI_JSON
$font = New-Object System.Drawing.Font('Segoe UI', 10)
$bold = New-Object System.Drawing.Font('Segoe UI', 10, [System.Drawing.FontStyle]::Bold)
$sym = New-Object System.Drawing.Font('Segoe UI Symbol', 13, [System.Drawing.FontStyle]::Bold)

# Windows applique l'état « caché » demandé au lancement (console cachée) au PREMIER affichage de fenêtre du processus :
# une fenêtre leurre, transparente et hors de l'écran, l'absorbe ; sinon la vraie restait invisible (vu le 13/12)
$leurre = New-Object System.Windows.Forms.Form
$leurre.Opacity = 0; $leurre.StartPosition = 'Manual'
$leurre.Location = New-Object System.Drawing.Point(-4000, -4000); $leurre.Size = New-Object System.Drawing.Size(1, 1)
$leurre.Show(); $leurre.Close(); $leurre.Dispose()

$form = New-Object System.Windows.Forms.Form
$form.Text = 'FS-CLI : installation'
$form.StartPosition = 'CenterScreen'
$form.ClientSize = New-Object System.Drawing.Size(820, 440)
$form.FormBorderStyle = 'FixedDialog'
$form.MaximizeBox = $false
$form.Font = $font
$form.BackColor = [System.Drawing.Color]::White

$head = New-Object System.Windows.Forms.Label
$head.Text = 'Ce qui est installé sur ce PC'
$head.Font = New-Object System.Drawing.Font('Segoe UI', 13, [System.Drawing.FontStyle]::Bold)
$head.Location = New-Object System.Drawing.Point(18, 14)
$head.AutoSize = $true
$form.Controls.Add($head)

$grid = New-Object System.Windows.Forms.TableLayoutPanel
$grid.Location = New-Object System.Drawing.Point(18, 54)
$grid.Size = New-Object System.Drawing.Size(784, 270)
$grid.ColumnCount = 4
[void]$grid.ColumnStyles.Add((New-Object System.Windows.Forms.ColumnStyle([System.Windows.Forms.SizeType]::Absolute, 34)))
[void]$grid.ColumnStyles.Add((New-Object System.Windows.Forms.ColumnStyle([System.Windows.Forms.SizeType]::Absolute, 230)))
[void]$grid.ColumnStyles.Add((New-Object System.Windows.Forms.ColumnStyle([System.Windows.Forms.SizeType]::Percent, 100)))
[void]$grid.ColumnStyles.Add((New-Object System.Windows.Forms.ColumnStyle([System.Windows.Forms.SizeType]::Absolute, 130)))
$form.Controls.Add($grid)

$log = New-Object System.Windows.Forms.Label
$log.Location = New-Object System.Drawing.Point(18, 334)
$log.Size = New-Object System.Drawing.Size(784, 48)
$log.ForeColor = [System.Drawing.Color]::FromArgb(90, 90, 90)
$log.Text = 'Vérification en cours…'
$form.Controls.Add($log)

function New-Btn([string]$text, [int]$x, [int]$w) {
  $b = New-Object System.Windows.Forms.Button
  $b.Text = $text
  $b.Location = New-Object System.Drawing.Point($x, 392)
  $b.Size = New-Object System.Drawing.Size($w, 34)
  $form.Controls.Add($b)
  return $b
}
$btnAll = New-Btn 'Tout installer / réparer' 18 210
$btnRefresh = New-Btn 'Actualiser' 236 120
$btnClose = New-Btn 'Fermer' 682 120
$btnClose.Add_Click({ $form.Close() })

$colors = @{ ok = [System.Drawing.Color]::FromArgb(22, 163, 74); alerte = [System.Drawing.Color]::FromArgb(217, 119, 6); manque = [System.Drawing.Color]::FromArgb(220, 38, 38); off = [System.Drawing.Color]::FromArgb(150, 150, 150) }
$icons = @{ ok = [string][char]0x2713; alerte = '!'; manque = [string][char]0x2717; off = [string][char]0x2013 }
$script:state = $null
$script:job = $null
$script:queue = @()
$script:actionButtons = @()

function Set-Busy([bool]$busy) {
  foreach ($b in @($btnAll, $btnRefresh) + $script:actionButtons) { $b.Enabled = -not $busy }
}

function Show-State($s) {
  $script:state = $s
  $grid.SuspendLayout()
  $grid.Controls.Clear()
  $grid.RowStyles.Clear()
  $script:actionButtons = @()
  $grid.RowCount = $s.items.Count
  $row = 0
  foreach ($it in $s.items) {
    [void]$grid.RowStyles.Add((New-Object System.Windows.Forms.RowStyle([System.Windows.Forms.SizeType]::Absolute, 44)))
    $ic = New-Object System.Windows.Forms.Label
    $ic.Text = $icons[$it.etat]; $ic.Font = $sym; $ic.ForeColor = $colors[$it.etat]
    $ic.Dock = 'Fill'; $ic.TextAlign = 'MiddleCenter'
    $nm = New-Object System.Windows.Forms.Label
    $nm.Text = $it.nom; $nm.Font = $bold; $nm.Dock = 'Fill'; $nm.TextAlign = 'MiddleLeft'
    $dt = New-Object System.Windows.Forms.Label
    $dt.Text = $it.detail; $dt.Dock = 'Fill'; $dt.TextAlign = 'MiddleLeft'; $dt.AutoEllipsis = $true
    $grid.Controls.Add($ic, 0, $row); $grid.Controls.Add($nm, 1, $row); $grid.Controls.Add($dt, 2, $row)
    if ($it.action) {
      $b = New-Object System.Windows.Forms.Button
      $b.Text = $it.action.label; $b.Dock = 'Fill'; $b.Tag = $it.action
      $b.Add_Click({ param($sender, $e) Start-Actions @($sender.Tag) })
      $grid.Controls.Add($b, 3, $row)
      $script:actionButtons += $b
    }
    $row++
  }
  $grid.ResumeLayout()
  $todo = @($s.items | Where-Object { $_.action -and ($_.etat -eq 'manque' -or $_.etat -eq 'alerte') })
  $btnAll.Visible = $todo.Count -gt 0
  $bad = @($s.items | Where-Object { $_.etat -eq 'manque' -or $_.etat -eq 'alerte' }).Count
  if ($bad -eq 0) { $log.Text = 'Tout est en place. FS-CLI se met à jour tout seul.' }
  elseif ($todo.Count -gt 0) { $log.Text = "$bad élément(s) à régler : clique sur son bouton, ou sur « Tout installer / réparer »." }
  else { $log.Text = "$bad élément(s) à vérifier : voir le détail ci-dessus." }
}

function Clean([string]$t) { return (($t -replace '\x1b\[[0-9;]*m', '').Trim()) }

function Start-Fs([string[]]$fsArgs, [bool]$console, [scriptblock]$done) {
  $quoted = ($fsArgs | ForEach-Object { '"' + $_ + '"' }) -join ' '
  if ($console) {
    $line = '"' + $node + '" "' + $cli + '" ' + $quoted
    $p = Start-Process -FilePath $env:ComSpec -ArgumentList ('/c "' + $line + ' & echo. & pause"') -PassThru
    $script:job = @{ Proc = $p; Out = $null; Err = $null; Done = $done }
    return
  }
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $node
  $psi.Arguments = '"' + $cli + '" ' + $quoted
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.StandardOutputEncoding = [System.Text.Encoding]::UTF8
  $psi.StandardErrorEncoding = [System.Text.Encoding]::UTF8
  $psi.EnvironmentVariables['NO_COLOR'] = '1'
  $p = [System.Diagnostics.Process]::Start($psi)
  $script:job = @{ Proc = $p; Out = $p.StandardOutput.ReadToEndAsync(); Err = $p.StandardError.ReadToEndAsync(); Done = $done }
}

function Refresh-State {
  Set-Busy $true
  $log.Text = 'Vérification en cours…'
  Start-Fs @('installation', '--json') $false {
    param($code, $out, $err)
    try {
      Show-State ($out | ConvertFrom-Json)
    } catch { $log.Text = 'Lecture de l''état impossible : ' + (Clean ($out + ' ' + $err)) }
    Set-Busy $false
  }
}

function Start-Actions($actions) {
  $script:queue = @($actions)
  Next-Action
}

function Next-Action {
  if ($script:queue.Count -eq 0) { Refresh-State; return }
  $a = $script:queue[0]
  $script:queue = @($script:queue | Select-Object -Skip 1)
  Set-Busy $true
  $log.Text = $a.label + ' : en cours…' + $(if ($a.console) { ' (réponds dans la fenêtre qui vient de s''ouvrir)' } else { '' })
  $cb = {
    param($code, $out, $err)
    $last = @((Clean ([string]$out + [Environment]::NewLine + [string]$err)) -split '\r?\n' | Where-Object { $_.Trim() }) | Select-Object -Last 1
    if ($code -eq 0) { $log.Text = $a.label + ' : terminé.' }
    else { $log.Text = $a.label + ' : échec. ' + $last }
    Next-Action
  }.GetNewClosure()
  Start-Fs @($a.args) ([bool]$a.console) $cb
}

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 400
$timer.Add_Tick({
  $j = $script:job
  if ($null -eq $j -or -not $j.Proc.HasExited) { return }
  $script:job = $null
  $out = ''; $err = ''
  if ($j.Out) { $out = $j.Out.Result; $err = $j.Err.Result }
  & $j.Done $j.Proc.ExitCode $out $err
})

$btnRefresh.Add_Click({ Refresh-State })
$btnAll.Add_Click({ Start-Actions @($script:state.items | Where-Object { $_.action -and ($_.etat -eq 'manque' -or $_.etat -eq 'alerte') } | ForEach-Object { $_.action }) })

if ($env:FSCLI_ESSAI_PNG) {
  # essai : rendu dans une image, fenêtre hors de l'écran (rien ne s'affiche) ; état donné (FSCLI_ESSAI_JSON) ou vraiment relu
  $form.StartPosition = 'Manual'; $form.ShowInTaskbar = $false
  $form.Location = New-Object System.Drawing.Point(-4000, -4000)
  $form.Show(); [System.Windows.Forms.Application]::DoEvents()
  if ($essai) { Show-State ((Get-Content -Raw -Encoding UTF8 $essai) | ConvertFrom-Json) }
  elseif ($env:FSCLI_ESSAI_ACTION) {
    $timer.Start(); Start-Actions @([pscustomobject]@{ label = 'Essai'; args = @($env:FSCLI_ESSAI_ACTION) })
    $t0 = Get-Date
    while (($null -ne $script:job -or $script:queue.Count -gt 0) -and ((Get-Date) - $t0).TotalSeconds -lt 90) { [System.Windows.Forms.Application]::DoEvents(); Start-Sleep -Milliseconds 100 }
    [System.IO.File]::WriteAllText($env:FSCLI_ESSAI_PNG + '.txt', $log.Text, [System.Text.Encoding]::UTF8)
  }
  else {
    $timer.Start(); Refresh-State
    $t0 = Get-Date
    while ($null -ne $script:job -and ((Get-Date) - $t0).TotalSeconds -lt 90) { [System.Windows.Forms.Application]::DoEvents(); Start-Sleep -Milliseconds 100 }
  }
  [System.Windows.Forms.Application]::DoEvents()
  $bmp = New-Object System.Drawing.Bitmap($form.Width, $form.Height)
  $form.DrawToBitmap($bmp, (New-Object System.Drawing.Rectangle(0, 0, $form.Width, $form.Height)))
  $bmp.Save($env:FSCLI_ESSAI_PNG, [System.Drawing.Imaging.ImageFormat]::Png)
  $form.Close()
  exit 0
}
$timer.Start()
$form.Add_Shown({ $form.TopMost = $true; $form.Activate(); $form.TopMost = $false; Refresh-State })
[void]$form.ShowDialog()
`;

/** ouvre la fenêtre et attend qu'elle soit fermée → code de sortie (0 si fermée normalement) */
export function openSetupWindow({ node = process.execPath, cli, run = spawn, env = process.env } = {}) {
  return new Promise(resolve => {
    const child = run('powershell.exe', ['-NoProfile', '-STA', '-Command', WIN_SETUP_SCRIPT],
      // sorties en tuyaux : avec stdio « ignore » et windowsHide, la fenêtre ne s'affichait jamais (vu le 13/12, « il se passe rien »)
      { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...env, FSCLI_NODE: node, FSCLI_CLI: cli } });
    child.stdout?.resume?.(); child.stderr?.resume?.();
    child.on('error', () => resolve(1));
    child.on('exit', code => resolve(code ?? 1));
  });
}
