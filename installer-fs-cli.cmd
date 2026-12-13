@echo off
setlocal
rem Installation de FS-CLI en un double-clic (Windows) : Node.js si besoin, FS-CLI, connexion au compte France Student,
rem panneau dans les editeurs (VS Code, Cursor, Antigravity...), app Claude de bureau si elle est installee, raccourci de mise a jour.
rem Sert aussi a REPARER : relance-le si FS-CLI ou l'app Claude ne marchent plus (rien n'est perdu, pas de reconnexion).
rem "installer-fs-cli.cmd --essai" affiche les commandes sans rien installer.
title Installation de FS-CLI
set "RUN="
if /i "%~1"=="--essai" set "RUN=echo [essai]"
set "PKG=https://github.com/0xBlxck/fs-cli/archive/refs/heads/main.tar.gz"

echo.
echo  Installation de FS-CLI (client communautaire de France Student)
echo  ----------------------------------------------------------------
echo.

rem 1. Node.js
where node >nul 2>nul
if errorlevel 1 (
  echo 1/5  Node.js absent : installation avec winget, Windows peut demander ton accord...
  %RUN% winget install -e --id OpenJS.NodeJS.LTS --accept-source-agreements --accept-package-agreements
  set "PATH=%PATH%;%ProgramFiles%\nodejs;%APPDATA%\npm"
) else (
  echo 1/5  Node.js : deja installe.
)
if not defined RUN (
  where node >nul 2>nul
  if errorlevel 1 (
    echo.
    echo  Node.js n'a pas pu etre installe. Installe la version LTS depuis https://nodejs.org puis relance ce fichier.
    pause
    exit /b 1
  )
)

rem 2. FS-CLI (passerelle de l'app Claude arretee pendant l'installation : sinon des fichiers peuvent rester d'avant)
echo 2/5  FS-CLI...
%RUN% powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'node.exe' -and $_.CommandLine -match 'fs-cli.+gateway' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }" >nul 2>nul
%RUN% call npm.cmd install -g %PKG%
if errorlevel 1 (
  echo.
  echo  L'installation de FS-CLI n'a pas marche. Verifie ta connexion internet puis relance ce fichier.
  pause
  exit /b 1
)
set "PATH=%PATH%;%APPDATA%\npm"

rem 3. Compte France Student
if exist "%USERPROFILE%\.fs-cli\.env" (
  echo 3/5  Compte France Student : deja connecte.
) else (
  echo 3/5  Connexion a ton compte France Student...
  %RUN% call fs-cli --login
)

rem 4. Panneau dans les editeurs
echo 4/5  Panneau FS-CLI dans tes editeurs (VS Code, Cursor, Antigravity...)...
%RUN% call fs-cli --vscode

rem 5. App Claude de bureau (si elle est installee) : seulement si tu le veux
powershell -NoProfile -Command "if ((Get-StartApps | Where-Object { $_.AppID -eq 'Claude_pzs8sxrjxfjjc!Claude' }) -or (Test-Path -LiteralPath (Join-Path $env:LOCALAPPDATA 'AnthropicClaude\claude.exe'))) { exit 0 } else { exit 1 }" >nul 2>nul
if errorlevel 1 (
  echo 5/5  App Claude de bureau : pas installee, etape passee.
) else (
  if defined RUN (
    echo [essai] question : brancher l'app Claude sur France Student, puis : call fs-cli app-install
  ) else (
    choice /c ON /m "5/5  L'app Claude de bureau est installee. La brancher sur France Student (O = oui, N = non)"
    if not errorlevel 2 call fs-cli app-install
  )
)

rem App Claude deja branchee : sa passerelle repart tout de suite sur la nouvelle version
rem (seulement si aucune passerelle ne tourne deja : deux passerelles se disputaient le port 8787)
%RUN% powershell -NoProfile -Command "$l = Join-Path ([Environment]::GetFolderPath('Startup')) 'FS-CLI passerelle (app Claude).lnk'; $up = $false; try { $up = (Invoke-WebRequest -UseBasicParsing -Method Head -Uri 'http://127.0.0.1:8787/' -TimeoutSec 3).StatusCode -eq 200 } catch {}; $gw = @(Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'node.exe' -and $_.CommandLine -match 'cli\.js.* gateway' }).Count; if ((Test-Path $l) -and -not $up -and $gw -eq 0) { Start-Process $l }" >nul 2>nul

rem Raccourci "Mettre a jour FS-CLI" dans le menu Demarrer (FS-CLI, fs-cli claude, panneau et app Claude en une fois)
%RUN% powershell -NoProfile -Command "$s = (New-Object -ComObject WScript.Shell).CreateShortcut([IO.Path]::Combine($env:APPDATA, 'Microsoft\Windows\Start Menu\Programs', 'Mettre a jour FS-CLI.lnk')); $s.TargetPath = $env:ComSpec; $s.Arguments = '/k fs-cli update'; $s.Description = 'Met a jour FS-CLI, fs-cli claude, le panneau et l''app Claude'; $s.Save()"
rem Raccourci "FS-CLI (installation)" : la fenetre qui montre ce qui est installe ou pas, avec un bouton pour reparer
%RUN% powershell -NoProfile -Command "$s = (New-Object -ComObject WScript.Shell).CreateShortcut([IO.Path]::Combine($env:APPDATA, 'Microsoft\Windows\Start Menu\Programs', 'FS-CLI (installation).lnk')); $s.TargetPath = $env:ComSpec; $s.Arguments = '/c fs-cli installation'; $s.WindowStyle = 7; $s.Description = 'Ce qui est installe ou pas, et reparer'; $s.Save()"

echo.
echo  Termine !
echo  - Dans un terminal, dans le dossier de ton projet : fs-cli
echo  - Dans VS Code, Cursor ou Antigravity : le panneau FS-CLI (recharge la fenetre si besoin)
echo  - Mises a jour : automatiques (passerelle de l'app au repos) ; sinon menu Demarrer, "Mettre a jour FS-CLI"
echo  - Un souci ? Relance ce fichier : il repare tout. Ou, dans le menu Demarrer, "FS-CLI (installation)".
echo.
echo  La fenetre "FS-CLI : installation" s'ouvre : elle montre ce qui est en place et repare ce qui manque.
if defined RUN (echo [essai] call fs-cli installation) else (call fs-cli installation)
if errorlevel 1 if not defined RUN pause
