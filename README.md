# FS-CLI

**Un agent de code pour [France Student AI](https://ia.francestudent.org), dans ton terminal.** Tu lui parles normalement (« fais-moi un site de café », « corrige le bug dans script.js ») : il lit tes fichiers, les crée ou les modifie et lance des commandes **sur ton PC**, en te demandant ton accord quand c'est sensible.

Gratuit, open source, sans dépendance et sans télémétrie. Interface en français.

> *English: an unofficial community terminal client for France Student AI — a coding agent built on the platform's official client-tools API, with sub-agents, permissions, per-project memory and MCP. Zero dependencies, Node.js ≥ 20, French UI.*

> ⚠️ **Projet communautaire, non affilié à France Student.** Tu utilises ton propre compte : respecte les conditions d'utilisation de la plateforme. Logiciel fourni « tel quel », sans garantie (licence MIT). Il exécute des commandes sur ton ordinateur : lis la section [Sécurité](#sécurité).

---

## Installation (5 minutes, Windows)

**Le plus simple : un double-clic.** Télécharge `installer-fs-cli.cmd` sur la [page des versions](https://github.com/0xBlxck/fs-cli/releases/latest) et double-clique dessus. Il installe Node.js si besoin, puis FS-CLI. Il connecte ensuite ton compte France Student et ajoute le panneau dans VS Code, Cursor et Antigravity. Il branche l'app Claude de bureau si tu le veux. Enfin, il met « Mettre à jour FS-CLI » dans le menu Démarrer, et ouvre la fenêtre **FS-CLI : installation**, qui montre ce qui est installé ou pas (Node.js, FS-CLI, compte, panneau des éditeurs, app Claude, connecteurs pour GPT) avec un bouton pour installer ou réparer chaque élément. Tu la retrouves dans le menu Démarrer (« FS-CLI (installation) ») ou avec `fs-cli installation` (liste dans le terminal sous Mac et Linux). Si Windows affiche « Windows a protégé votre ordinateur » : *Informations complémentaires* › *Exécuter quand même*.

Ou à la main :

**1. Installe Node.js** (une seule fois) : version **LTS** sur <https://nodejs.org>, ou dans PowerShell :

```powershell
winget install OpenJS.NodeJS.LTS
```

Ferme puis rouvre le terminal (sinon il ne connaît pas encore `npm`).

**2. Installe FS-CLI** (dans PowerShell, cmd ou Git Bash, la même commande) :

```powershell
npm.cmd install -g https://github.com/0xBlxck/fs-cli/archive/refs/heads/main.tar.gz
```

`npm.cmd` plutôt que `npm` : un Windows neuf bloque les scripts PowerShell, donc `npm` y répond « l'exécution de scripts est désactivée sur ce système ». `npm.cmd` marche partout, sans toucher à la sécurité de Windows.

**3. Lance-le dans le dossier de ton projet :**

```powershell
cd "C:\chemin\vers\ton projet"
fs-cli
```

`fs-cli` marche tel quel dans **PowerShell, cmd et Git Bash**, même quand Windows bloque les scripts PowerShell : l'installation s'en rend compte et fait passer `fs-cli` par son lanceur `fs-cli.cmd` (aucun réglage de sécurité n'est changé). Si `fs-cli` « n'est pas reconnu », ferme et rouvre le terminal. Sous WSL (Linux dans Windows), installe FS-CLI à part, comme sous Linux.

Au premier lancement, un **assistant** connecte ton compte France Student : il ouvre le site, t'explique où copier ta clé de session (F12, ou ⌘⌥I sur Mac → *Application* → *Cookies* → `next-auth.session-token`), la vérifie et l'enregistre sur ton PC (`~/.fs-cli/.env`). Rien à éditer à la main. Il te demande ensuite si tu fais confiance au dossier.

> 🔐 **Ta clé de session = ton mot de passe.** Ne la donne à personne, ne la colle pas dans un ticket ou une capture d'écran. Si elle a fuité : déconnecte-toi puis reconnecte-toi sur le site, et lance `fs-cli --login`.

| Besoin | Commande |
|---|---|
| Mettre à jour | `fs-cli update` : FS-CLI, `fs-cli claude`, le panneau des éditeurs et l'app Claude en une fois (ou menu Démarrer › « Mettre à jour FS-CLI », ou `/update` dans FS-CLI) |
| Changer de compte / clé expirée | `fs-cli --login` |
| Reprendre la dernière session du dossier | `fs-cli -c` |
| Une seule demande, puis quitter | `fs-cli -p "résume ce dossier"` |
| Vérifier que tout marche | `fs-cli` puis `/doctor` |
| Signaler un bug (rapport à coller sur Discord, sans clé ni conversation) | `/bug` |
| Envoyer une demande quand le budget revient (ou à 5h, 17h30…) | `/plus-tard ta demande` · `/plus-tard 5h ta demande` |
| Laisser le modèle travailler jusqu'à ce que ce soit vraiment fait (il vérifie avec ses outils) | `/goal tous les tests passent` · `/goal` (état) · `/goal clear` |
| Désinstaller | `npm.cmd uninstall -g fs-cli` (tes réglages restent dans `~/.fs-cli` ; il peut rester `fs-cli.ps1.bloque` dans le dossier de npm, sans effet) |

## Installation sur Mac (Apple Silicon et Intel) et Linux

**En une commande** (Node.js vérifié, FS-CLI, connexion au compte, panneau dans les éditeurs, app Claude si tu le veux) :

```bash
curl -fsSLO https://github.com/0xBlxck/fs-cli/releases/latest/download/installer-fs-cli.sh && bash installer-fs-cli.sh
```

(`bash installer-fs-cli.sh --essai` montre ce qu'il ferait sans rien installer.) Ou à la main :

**1. Installe Node.js 20 ou plus récent** (une seule fois). Sur Mac, le plus simple est [Homebrew](https://brew.sh) :

```bash
brew install node
```

Sans Homebrew : l'installeur **LTS** de <https://nodejs.org> (sur un Mac Apple Silicon M1/M2/M3/M4, prends la version **ARM64**). Sous Linux : `nvm install --lts` ou la version LTS de nodejs.org.

**2. Installe FS-CLI** (archive GitHub : git n'est pas nécessaire) :

```bash
npm install -g https://github.com/0xBlxck/fs-cli/archive/refs/heads/main.tar.gz
```

Si npm répond `EACCES` / `permission denied` (Node installé avec le .pkg de nodejs.org ou par le système), **n'utilise pas sudo** : il laisserait des fichiers à root dans `~/.npm` et `/update` redemanderait un mot de passe à chaque version. Fais plutôt une fois :

```bash
mkdir -p ~/.local
npm config set prefix ~/.local
echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.zprofile
```

(Linux avec bash : `~/.bashrc` au lieu de `~/.zprofile`.) Ouvre un nouveau terminal, relance la commande de l'étape 2 : les mises à jour par `/update` marcheront ensuite sans mot de passe.

**3. Lance-le dans le dossier de ton projet :**

```bash
cd ~/mon-projet
fs-cli
```

Sur Mac, `/doctor` vérifie aussi Rosetta (Node doit tourner en ARM64 natif sur Apple Silicon), le dossier global de npm, les outils de ligne de commande Xcode (`xcode-select --install` s'ils manquent) et, dans Terminal.app, l'option « Utiliser Option comme touche Méta » pour les raccourcis Alt. La suite de tests complète tourne en continu sur macOS (Apple Silicon et Intel) et Linux, sauf les tests propres à PowerShell.

---

## Premiers pas

Tape ta demande et appuie sur Entrée. **Pas besoin de connaître les commandes** : le CLI comprend les demandes courantes.

| Tu écris | Ce qui se passe |
|---|---|
| « crée un site de café avec une page menu » | le modèle crée les fichiers dans ton dossier |
| « fais ce site avec plusieurs agents » | une **équipe d'agents** se partage le travail |
| « … avec 3 agents en parallèle, et relis le résultat » | 3 agents en même temps, puis une relecture |
| « compare gpt et claude sur … » | la même question posée à deux modèles |
| « retiens que je code en TypeScript » | enregistré dans la mémoire du dossier |
| « combien de conversations il me reste ? » / « mon quota ? » | ton compteur du jour / ta consommation (`/usage`) |
| « résume https://exemple.fr/article » | la page est lue et jointe à ta demande |

Dis « sans agents » pour l'éviter ; `/intent off` désactive cette compréhension automatique.

### Les 4 modes (Maj+Tab)

| Mode | Comportement |
|---|---|
| **auto** | agit sans demander pour ce qui n'est pas dangereux ; demande pour les actions sensibles |
| **modifs auto** | modifie les fichiers sans demander, mais te demande avant chaque commande |
| **confirmer** | demande ton accord avant chaque écriture et chaque commande |
| **plan** | lecture seule : il explore et propose un plan, **rien n'est modifié** (`/plan <demande>` pour une seule demande) |

### Raccourcis

| Touche | Action |
|---|---|
| Entrée · `\` + Entrée · Ctrl+J | envoyer · nouvelle ligne (le collage multi-ligne est géré) |
| Échap · Ctrl+C | interrompre (la génération s'arrête aussi côté serveur) · effacer ; deux fois Ctrl+C pour quitter |
| `/` · `@fichier` · `!commande` | commandes · joindre un fichier · commande shell directe |
| **Alt+V** | coller une image (capture Win+Maj+S…) ; glisser-déposer une image ou `@image.png` marche aussi |
| ↑ ↓ · Ctrl+R | historique · recherche dans l'historique |
| `?` · `# info` | afficher les raccourcis · retenir une info en mémoire |
| Ctrl+O | déplier les sorties résumées et la pensée du modèle |
| Échap × 2 | revenir en arrière (état des fichiers avant une demande) |

---

## Extension VS Code (aussi Cursor, Windsurf, Antigravity)

Le même agent dans un panneau de chat de ton éditeur :

- Le fichier ouvert et ton code sélectionné sont joints à la demande.
- Les diffs s'affichent dans le panneau, et tu peux les ouvrir dans le diff de l'éditeur.
- Les confirmations se font en un clic.
- Un bilan des fichiers modifiés, avec **Annuler** par fichier.
- Les tâches, le modèle et le mode sont accessibles en un clic.

L'extension est livrée avec FS-CLI. Pour l'installer, tape **`/vscode`** dans FS-CLI (ou `fs-cli --vscode` dans un terminal) : il trouve tes éditeurs (VS Code, Cursor, Windsurf, Antigravity) et l'y installe. Recharge ensuite la fenêtre de l'éditeur.

Sans le CLI sous la main, tu peux aussi télécharger `fs-cli-vscode-*.vsix` dans les [releases](https://github.com/0xBlxck/fs-cli/releases), puis dans l'éditeur : Extensions › **⋯ › Installer depuis un VSIX…**.

Pour l'ouvrir : l'icône ✻ dans la barre latérale, ou **Ctrl+Alt+I** pour un onglet. Pour envoyer la sélection : **Ctrl+Alt+K**, ou clic droit › *Demander à FS-CLI*.

---

## Utiliser Claude Code avec France Student

FS-CLI peut faire tourner **le vrai Claude Code** avec un modèle de ton compte France Student : tu gardes l'interface, les outils, les permissions, les diffs et `/rewind` de Claude Code, et c'est le modèle France Student qui répond.

**1. Installe Claude Code** (une fois) :

```bash
npm i -g @anthropic-ai/claude-code
```

(ou l'installeur de https://code.claude.com). FS-CLI doit déjà être connecté à France Student (`fs-cli --login`).

**2. Lance-le à travers FS-CLI**, dans le dossier de ton projet :

```bash
fs-cli claude
fs-cli claude --model gpt-6-astra          # un autre modèle France Student
fs-cli claude -p "explique ce projet"      # toutes les options de Claude Code passent telles quelles
```

FS-CLI démarre une petite passerelle locale (127.0.0.1, avec un jeton tiré au hasard), lance Claude Code branché dessus, puis s'efface : l'écran est à Claude Code. Le journal est dans `~/.fs-cli/gateway/gateway.log`.

Attention : `fs-cli claude` lance maintenant Claude Code. Pour envoyer le mot « claude » comme demande à FS-CLI, tape `fs-cli -- claude`.

**Régler une fois pour toutes** : ajoute `--fs-garder` une seule fois, tes options sont enregistrées et `fs-cli claude` tout court les reprend ensuite.

```bash
fs-cli claude --fs-garder --model gpt-6-astra --fs-projet "Mon projet" --permission-mode acceptEdits
fs-cli claude                  # ensuite : reprend ces réglages (une option tapée remplace la même option enregistrée)
fs-cli claude --fs-garder      # voir les réglages enregistrés
fs-cli claude --fs-oublier     # les effacer
```

Sont enregistrées les options `--fs-*` et `--model` / `--permission-mode` de Claude Code ; jamais `-p`, `-c` ou `--resume`. Les options `--fs-*` enregistrées servent aussi à `fs-cli gateway`.

**Reprendre une conversation du site France Student** dans Claude Code :

```bash
fs-cli claude --fs-conversations                          # menu à flèches : tes projets, puis leurs conversations (5 visibles, ça défile)
fs-cli claude --fs-projet "Mon projet" --fs-conversations # directement les conversations de ce projet
fs-cli claude --fs-conversation "TP nmap"                 # directement, par un mot du titre (ou son id)
```

Ou directement **dans Claude Code**, sans le relancer :

| Commande | Effet |
|---|---|
| `/fs:conversations` | menu à flèches : tes projets du site, puis leurs conversations, 3 par page avec « Suivantes ▸ » (un mot pour filtrer les titres ; directement celles du projet avec `--fs-projet`) |
| `/fs:reprendre 3` | la session continue dans la conversation n° 3 de la liste (ou un mot du titre, ou son id) |

Ces commandes sont traitées par FS-CLI : elles ne coûtent ni requête au modèle ni conversation. Le modèle se souvient de tout ce qui a été dit dans la conversation reprise ; Claude Code n'affiche pas les anciens messages. Aucune nouvelle conversation n'est créée.

**Tes serveurs MCP** (Roblox Studio, Blender, leboncoin…) : nomme le serveur dans ta demande (« avec le mcp leboncoin… », « dans Roblox Studio… »). Le modèle reçoit la liste de ses outils et les appelle avec `fs-mcp call <serveur> <outil> …`, comme dans FS-CLI ; FS-CLI en fait un vrai appel MCP de Claude Code, avec ses demandes d'accord habituelles. Les serveurs MCP sont gardés par défaut (`--fs-mcp=off` pour les couper). GPT Astra refuse les MCP (consigne de France Student) : prends un modèle Claude (`/model sonnet`).

**Options de FS-CLI** (toutes commencent par `--fs-`, le reste part à Claude Code) :

| Option | Effet |
|---|---|
| `--fs-projet "Nom"` | range les conversations dans ce projet du site |
| `--fs-conversations` | choisir une conversation du site à reprendre (celles du projet avec `--fs-projet`) |
| `--fs-conversation "mot"` | reprendre directement la conversation dont le titre contient ce mot (ou son id) |
| `--fs-web` | recherche web de France Student (et réponses à WebSearch) ; pour GPT, seulement quand la demande en a besoin (voir `/web toujours`) |
| `--fs-claude-md` | envoie aussi le CLAUDE.md du projet aux modèles GPT |
| `--fs-retour auto\|note\|chat` | comment traiter un retour en arrière (`auto` par défaut) |
| `--fs-sous-agents N` | sous-agents au plus par session (3 par défaut) |
| `--fs-flux N` | réponses France Student en même temps (3 par défaut) |
| `--fs-demander` | Claude Code demande ta confirmation avant chaque commande |
| `--fs-journal` | affiche le chemin du journal |
| `--fs-mcp=off` | coupe tes serveurs MCP (gardés par défaut : le modèle FS s'en sert avec claude-tool) |
| `--fs-historique commun` | sessions dans ton Claude Code habituel. Par défaut, elles sont à part (`~/.fs-cli/claude-home`) et ne se mélangent pas aux tiennes ; tes réglages, skills, commandes, plugins et serveurs MCP restent partagés |
| `--fs-debug` | garde les échanges (masqués) dans `~/.fs-cli/gateway/debug/` |

**Passerelle seule** (Claude Code lancé à la main, ou l'extension VS Code de Claude Code) :

```bash
fs-cli gateway                 # port 8787 ; --fs-port N pour en changer, --fs-nouveau-jeton pour changer de jeton
```

Elle affiche les deux variables à définir avant de lancer `claude` :

```bash
ANTHROPIC_BASE_URL=http://127.0.0.1:8787 ANTHROPIC_AUTH_TOKEN=<jeton affiché> claude
```

En PowerShell : `$env:ANTHROPIC_BASE_URL="http://127.0.0.1:8787"; $env:ANTHROPIC_AUTH_TOKEN="<jeton>"; claude`. Pour l'extension VS Code, mets ces deux variables dans le réglage « claudeCode.environmentVariables ».

**Plusieurs agents en parallèle.** Écris « améliore mon site avec 3 agents », « crée ce site avec plusieurs agents : index.html, style.css et script.js » ou « corrige tout ça avec 2 agents | api.js : les routes | db.js : les requêtes ». FS-CLI découpe le travail (un agent par fichier cité, sinon par fichier de ton projet, 12 fichiers au plus, sinon le trio index.html / style.css / script.js pour un site), lance de vrais sous-agents de Claude Code (visibles dans l'interface), chacun dans sa propre conversation France Student, puis le modèle de ta conversation relit les fichiers et fait le bilan. Le modèle France Student ne voit jamais « lance des agents » : c'est ce qu'il refusait. Avec GPT, les agents travaillent avec Claude Sonnet (GPT refuse les tâches d'une équipe) et ta conversation garde GPT. Chaque agent coûte une conversation du quota ; 3 agents en même temps au plus (`--fs-sous-agents N`).

**À savoir avant de t'en servir :**

1. **Six actions seulement.** Le modèle France Student peut lister, lire, chercher, modifier et écrire des fichiers, et lancer des commandes (les « outils client » officiels de France Student). Il ne peut pas lancer lui-même la liste de tâches, WebFetch, les notebooks, les tâches planifiées ni les worktrees de Claude Code ; les commandes slash qui en dépendent (`/review`, `/security-review`) marchent mal. En revanche : **plusieurs agents** (« fais ça avec 3 agents », voir ci-dessous), tes **skills** (proposés quand ils correspondent à la demande) et tes **serveurs MCP** (« avec le mcp blender… », modèles Claude seulement) marchent, parce que c'est FS-CLI qui s'en charge.
2. **Les actions arrivent à la fin de chaque réponse** du modèle, pas au fil de l'eau. Avec GPT, le début du texte est retenu un instant pour détecter un refus.
3. **Quota de 50 nouvelles conversations par jour.** Une session neuve coûte 1. Un refus de GPT au 1er message peut coûter 1 de plus. Un retour en arrière coûte 1 tant qu'il en reste plus de 10, ensuite c'est une note dans la même conversation. Chaque sous-agent coûte 1. Les titres, suggestions, résumés et `/compact` ne coûtent rien. Quand la limite est atteinte, la passerelle continue dans une conversation existante. Chaque tour d'outil compte aussi comme un message dans les limites de France Student : les longues sessions coûtent cher.
4. **Le prompt système de Claude Code n'est pas transmis.** Le CLAUDE.md du projet n'est envoyé qu'aux modèles Claude (un extrait). Ton e-mail n'est jamais envoyé. Ta mémoire automatique ne l'est qu'avec `--fs-memoire` (active par défaut dans l'app Claude, pas dans `fs claude`) : les tâches de mémoire de Claude Code sont alors faites par France Student dans un seul fil « mémoire » (une conversation du quota en tout), et tes notes MEMORY.md sont jointes aux nouvelles conversations, comme le CLAUDE.md. Le contenu des fichiers lus et la sortie des commandes, eux, partent tels quels.
5. **Permissions : ce sont celles de Claude Code.** Si tes réglages autorisent toutes les commandes Bash (`"allow": ["Bash"]`), les commandes proposées par le modèle France Student s'exécuteront **sans te demander**. Ajoute `--fs-demander` pour confirmer chaque commande.
6. **`/context` et le coût affichés par Claude Code** sont des estimations, pas la facturation France Student. Après `/compact`, France Student garde toute la conversation.
7. **GPT** peut encore refuser malgré la récupération automatique ; **Gemini** répond en texte seul. Dans `/model`, les modèles qui ne sont pas des Claude apparaissent sous `claude-fs/…`.
8. La réflexion des modèles GPT (résumé de raisonnement de France Student) s'affiche repliée, comme celle de Claude ; les modèles Claude de France Student n'en renvoient pas. Les images générées sont enregistrées sur le PC (et affichées dans l'app Claude).
9. Dans `fs claude`, la recherche web passe par `--fs-web` ; dans l'app Claude (`fs-cli gateway`) elle est active par défaut (`--fs-web=off` pour la couper). Chaque message part alors avec la recherche de France Student autorisée, comme le globe du site : le modèle cherche quand il en a besoin, rien de plus n'est consommé sinon. **Exception pour GPT** : il lançait une recherche même pour « node --version » (58 réponses sur 97 mesurées le 02/12/2026, avec une sortie 2 à 7 fois plus longue). La recherche ne lui est donc proposée que quand ta demande en a besoin : actualité, dernière version, prix, météo, lien public, « cherche sur le web »… Une demande qui dit « sans chercher » n'en a jamais. Claude la garde à chaque message. Pour la laisser à GPT à chaque message : `/web toujours` dans le CLI (ou l'interrupteur « GPT : web seulement si utile » du panneau VS Code), et `/web auto` pour revenir au mode par défaut. Le réglage est gardé et repris par l'app Claude à son prochain démarrage.
10. Prévu pour Claude Code 2.1.2xx : une mise à jour de Claude Code peut demander une mise à jour de FS-CLI. La passerelle n'écoute qu'en local, avec un jeton. Client communautaire non officiel, soutenu ni par Anthropic ni par France Student.

---

## Utiliser l'app Claude de bureau avec France Student (expérimental : Windows, macOS, Linux)

L'app Claude officielle (chat, Cowork, Code) peut passer par la passerelle de FS-CLI, avec son mode « fournisseur tiers » prévu par Anthropic.

```powershell
fs-cli app-install      # une fois : accord administrateur (Windows) ou mot de passe (macOS, Linux), l'app se relance
fs-cli app-uninstall    # retour à l'app officielle (les réglages d'avant sont remis)
```

**Tout annuler en un clic** : menu Démarrer › **Revenir à Claude officiel (FS-CLI)** sur Windows ; sur Mac le fichier `~/Applications/FS-CLI/Revenir à Claude officiel (FS-CLI).command` (double-clic) ; sur Linux le lanceur « Revenir à Claude officiel (FS-CLI) » du menu des applications. L'app redevient l'app officielle, avec tes conversations Claude d'avant telles quelles : en mode France Student, l'app range tout dans un dossier à part (`%LOCALAPPDATA%\Claude-3p`, `~/Library/Application Support/Claude-3p`, `~/.config/Claude-3p`), jamais mélangé avec tes conversations officielles. Rien n'est supprimé, et `fs-cli app-install` te ramène sur France Student.

Ce que tu obtiens :

- tous les modèles de ton compte dans le sélecteur de l'app : Claude, GPT (avec le menu Effort) et Ministral ;
- au-dessus de la zone de message : le modèle qui répond, ton budget de chat restant et tes conversations du jour ;
- tes skills (`~/.claude/skills`) et tes serveurs MCP de Claude Code dans l'app, plus `/fs-usage`, `/fs-conversations`, `/fs-reprendre` ;
- **plusieurs agents** : « améliore mon site avec 3 agents » lance 3 sous-agents en parallèle, visibles dans l'app (voir la section Claude Code ci-dessus) ;
- **la mémoire automatique**, comme avec l'abonnement officiel : l'app retient tes préférences et le contexte de tes projets d'une conversation à l'autre (ses tâches de mémoire sont faites par France Student dans un seul fil « mémoire » ; `fs-cli gateway --fs-memoire=off` pour la couper) ;
- **la recherche web de France Student** dans toutes tes conversations, comme le globe du site : le modèle cherche quand il en a besoin (GPT seulement quand ta demande en a besoin, voir le point 9), et la recherche apparaît dans le bloc replié de sa réponse. Il n'y a pas de bouton dans le menu « + » (il n'y en a pas non plus dans Cowork avec l'abonnement officiel). L'outil de recherche propre à l'app, lui, reste coupé en mode tiers sauf avec un fournisseur à clé : `fs-cli app-install --recherche-web tavily:<clé>` (ou `brave:<clé>`, `exa:<clé>`), gardé pour les prochaines installations ;
- tes conversations France Student dans la barre de gauche, avec leurs projets (synchronisées chaque minute, affichées au prochain démarrage de l'app) ; une conversation reprise continue dans la même conversation du site ;
- les plugins officiels d'Anthropic dans **Répertoire › Plugins** (bibliothèques Claude Code, Cowork, Finance, Juridique, Sciences de la vie) ;
- les images générées par GPT, affichées dans la conversation ;
- une conversation supprimée dans l'app n'y revient plus ; pour la supprimer aussi sur le site (définitif, copie gardée dans `~/.fs-cli/claude-app/corbeille`) : `fs-cli app-sync --supprimer-sur-le-site oui` ;
- `Ctrl+Alt+R` (Windows) ou `fs-cli app-refresh` (macOS, Linux) : synchronise tout de suite et relance l'app ;
- la passerelle (le petit programme qui relie l'app à France Student) est gardée : si elle s'arrête, elle est relancée en 1 à 2 secondes et la cause est notée ;
- `fs-cli app-diagnostic` : l'état du branchement en clair (réglages, modèles, passerelle, démarrage automatique, derniers arrêts). `fs-cli app-diagnostic --reparer` répare ce qui se répare sans droits administrateur.

À savoir :

1. **Où vont les réglages.** Windows : clé de registre `HKLM\SOFTWARE\Policies\Claude`. macOS : `/Library/Managed Preferences/com.anthropic.claudefordesktop.plist` (le « profil au niveau de l'appareil » que lit l'app). Linux : `/etc/claude-desktop/managed-settings.json` (app officielle en `.deb`, Ubuntu 22.04+ ou Debian 12+). À chaque fois un seul accord administrateur, et les réglages d'avant sont sauvegardés dans `~/.fs-cli/claude-app/sauvegardes`. **macOS et Linux sont nouveaux** : si l'app ne voit pas France Student, génère son rapport de diagnostic (Aide › Dépannage, fichier `managed-config.txt`) et ouvre une issue avec.
2. **La passerelle doit tourner** : `app-install` la lance à l'ouverture de ta session, sans fenêtre (port 8787) : dossier Démarrage sur Windows, LaunchAgent `org.fs-cli.gateway` sur Mac, service utilisateur systemd `fs-cli-gateway` (ou démarrage automatique XDG) sur Linux. L'installation finit en vérifiant que c'est bien cette passerelle qui répond (pas un `fs-cli gateway` lancé à la main dans un terminal, ni un autre programme) ; sinon elle dit pourquoi et rend un code d'erreur. Port pris ou réservé par Windows (Hyper-V, WSL2, Docker : `netsh int ipv4 show excludedportrange protocol=tcp`) : `fs-cli app-install --port N`, gardé pour la suite (diagnostic, mise à jour, désinstallation).
3. **Le sélecteur de l'app n'accepte que des noms de modèles Claude** (règle de l'app) : GPT et Ministral y sont donc sous un alias en `claude-fs-…`, avec leur vrai nom affiché, et la passerelle les traduit (`~/.fs-cli/claude-app/model-aliases.json`). Si une mise à jour de l'app retire ces entrées, `/fs-modele` reste disponible.
4. **L'app ne relit ses conversations qu'à son démarrage** : une conversation créée ailleurs apparaît à la prochaine ouverture (ou `Ctrl+Alt+R`).
5. **Les commandes de l'app sont des skills** : tape `/fs-modele`, pas `/fs:modele`.
6. **Mode « Auto » de l'app : les commandes sont bloquées** (sa vérification de sécurité ne passe pas par France Student). Choisis « Demander les autorisations » ; pour un outil qui revient souvent, autorise-le une fois pour toutes.
7. **Les modèles GPT de France Student refusent les connecteurs MCP de l'app** (Blender, Roblox Studio…) : c'est une règle du site. FS-CLI les leur branche tout seul par la voie officielle de France Student (ci-dessous) : demande simplement « avec blender… », rien à taper. Une conversation France Student n'a qu'un seul historique, quel que soit le modèle, et le modèle relit les refus passés à chaque message (Claude s'aligne alors sur ceux de GPT). Quand une conversation contient un refus des outils et que tu redemandes, elle continue dans l'app mais son fil France Student repart à neuf (résumé en tête, sans les refus ; sur le site, c'est une nouvelle conversation). Deux fois au plus par conversation.

8. **Connecteurs de l'app** : ceux de l'annuaire officiel que l'app sait connecter sans compte claude.ai, prêts à brancher dans Plug-ins › Connecteurs : Notion, Linear, Sentry, Canva, Atlassian, Figma, Vercel, PayPal, Wix, Intercom, Hugging Face, Netlify, Cloudflare, ClickUp. La page de l'annuaire elle-même (« Les plus utilisés », « En vogue »…) n'est montrée par l'app qu'avec un compte claude.ai ; Slack, Supabase, HubSpot, Stripe ou les comptes Google n'acceptent pas la connexion automatique.

### Installer un MCP par une phrase

Écris **« installe le MCP de Roblox Studio »** (ou « …de Blender », « …du navigateur »), dans l'app Claude, Claude Code ou le terminal. FS-CLI l'installe lui-même, sans passer par le modèle : il vérifie ce qu'il faut sur ton PC, installe ce qui manque (le serveur officiel de Blender, par exemple), l'ajoute à l'app, à Claude Code et à FS-CLI sans jamais remplacer un MCP que tu as déjà, puis le rend utilisable par tous les modèles (Claude, GPT et le site France Student). Pour un service en ligne connu (« installe le MCP notion »), la page de connexion à ton compte s'ouvre toute seule. Ce que le programme doit autoriser de son côté reste à toi : Roblox Studio ouvert avec son option MCP, l'extension MCP de Blender (Préférences › Extensions, dépôt https://lab.blender.org/).

### Tes propres connecteurs

Le plus simple : écris **« ajoute le connecteur https://mcp.notion.com/mcp »**, dans l'app Claude, Claude Code, le terminal ou le panneau VS Code. FS-CLI teste le service, ouvre la connexion à ton compte dans le navigateur si besoin, et l'ajoute partout. Dans l'app, il apparaît dans **Plug-ins › Connecteurs** après la relance (Ctrl+Alt+R). En mode France Student, l'app n'a pas de champ pour ajouter un connecteur : c'est voulu par l'app, pas une limite de FS-CLI.

Ou en commande :

```
fs-cli connecteur ajouter canva https://mcp.canva.com/mcp
fs-cli connecteur liste
fs-cli connecteur retirer canva
```

N'importe quel serveur MCP distant (adresse https). S'il demande une connexion à ton compte, la page s'ouvre dans ton navigateur. Le connecteur marche ensuite dans le terminal, le panneau VS Code, l'app Claude et Claude Code lancé avec `fs-cli claude` (pour cette session, sans toucher à ta configuration de Claude Code) : en mode France Student, l'app n'a pas de bouton « connecteur personnalisé », FS-CLI l'y ajoute comme serveur local (« Dev local ») qui relaie vers le service, sans droits administrateur. Relance l'app pour le voir.

### Tes connecteurs MCP pour tous les modèles, GPT compris

Rien à faire : quand tu nommes un connecteur de ton PC (« avec blender, crée un cube rouge ») avec un modèle GPT, FS-CLI le lui branche tout seul, dans l'app Claude, Claude Code ou le terminal. Les commandes servent seulement à régler ou couper :

```
fs-cli connecteurs-gpt on                      # tous tes connecteurs actifs et approuvés
fs-cli connecteurs-gpt on blender robloxstudio # seulement ceux-là
fs-cli connecteurs-gpt statut
fs-cli connecteurs-gpt off                     # les retire de France Student
```

France Student sait inscrire des serveurs MCP : ce sont alors des outils officiels de la plateforme, et GPT s'en sert sans refuser. FS-CLI expose tes connecteurs du PC par un tunnel Cloudflare protégé par un jeton secret, les inscrit sur ton compte (noms en `fscli-…`), et tient tout à jour : un connecteur activé plus tard est inscrit tout seul, la nouvelle adresse du tunnel est reportée à chaque démarrage. Avec l'app Claude, sa passerelle s'en occupe en arrière-plan ; sinon, laisse la fenêtre ouverte.

- Il faut que France Student ait ouvert les serveurs MCP à ton compte (fonction en test : sinon la commande le dit, sans rien inscrire).
- `cloudflared` (gratuit, sans compte) est installé par FS-CLI s'il manque : version officielle de Cloudflare sur GitHub, empreinte SHA-256 et signature Cloudflare (Windows et Mac) vérifiées avant tout lancement. Tu peux aussi l'installer toi-même : `winget install Cloudflare.cloudflared`, `brew install cloudflared`.
- Dans l'app Claude et Claude Code, chaque action de GPT s'affiche en direct comme une vraie carte d'outil, avec la demande d'autorisation de l'app, exactement comme avec un modèle Claude : c'est l'app qui l'exécute.
- Sans app ni Claude Code ouverts (terminal seul), une action qui exécute du code ou modifie quelque chose (`execute_blender_code`, `execute_luau`…) te demande ton accord dans une fenêtre qui montre le code, sur Windows et Mac (« Toujours pour ce connecteur » pendant 1 h) ; sous Linux elle est refusée. `--sans-confirmation` l'enlève, à tes risques : un modèle pourrait alors exécuter du code sur ton PC sans te demander.
- `fs-cli connecteurs-gpt off` coupe tout, et reste coupé tant que tu ne remets pas `on`.
- Ton PC doit être allumé, et les appels passent par Cloudflare et par le fournisseur du modèle.

---

## Utiliser France Student depuis un autre agent (Claude Code, VS Code, opencode, Cursor, Antigravity…)

FS-CLI peut servir de **serveur MCP** : un autre agent (Claude Code, Claude Desktop, VS Code avec Copilot, opencode, Cursor, Windsurf, Codex, Gemini CLI, Antigravity…) peut alors interroger les modèles France Student ou leur confier une tâche de code. Les modèles FS y apparaissent comme des **outils** (pas comme le modèle principal de l'agent).

```bash
fs-cli --install-mcp
```

Cette commande ajoute le serveur **`france-student`** (`node <chemin>/cli.js --mcp`) dans la configuration des agents trouvés sur ton PC :

| Agent | Fichier modifié |
|---|---|
| Antigravity (application) | `~/.gemini/config/mcp_config.json` |
| Antigravity (éditeur) | `~/.gemini/antigravity-ide/mcp_config.json` |
| Claude Code | `~/.claude.json` |
| Claude Desktop | `%APPDATA%\Claude\claude_desktop_config.json` (Windows) · `~/Library/Application Support/Claude/claude_desktop_config.json` (Mac) |
| Codex | `~/.codex/config.toml` |
| VS Code (Copilot, mode agent) | `~/.copilot/mcp-config.json` |
| opencode | `~/.config/opencode/opencode.json` (`mcp` › `servers`) — un `opencode.jsonc` à commentaires n'est jamais modifié : la commande t'indique quoi ajouter |
| Cursor | `~/.cursor/mcp.json` |
| Windsurf | `~/.codeium/windsurf/mcp_config.json` |
| Gemini CLI | `~/.gemini/settings.json` (seulement s'il existe déjà) |

Seule l'entrée `france-student` est ajoutée ou mise à jour : tes autres serveurs ne bougent pas, une copie `.bak` est faite avant chaque modification, et un fichier illisible n'est jamais touché. **Redémarre ensuite l'application de l'agent.** Pour Claude Code, ferme-le avant de lancer la commande, sinon il risque de réécrire son fichier par-dessus.

L'agent voit alors huit outils :

- **`fs_models`** : la liste des modèles France Student (id, nom, taille du contexte).
- **`fs_ask`** : pose une question à un modèle (sans accès à tes fichiers ; `web_search: true` pour qu'il cherche sur le web). Une seule conversation est réutilisée, même après un redémarrage, pour ne pas encombrer ton compte ni la limite de 50 nouvelles conversations par jour. `new_conversation: true` en démarre une nouvelle, `conversation_id` en vise une précise.
- **`fs_agent`** : lance le vrai agent FS-CLI dans un dossier (`task`, `folder` en chemin absolu, `model` facultatif). Il renvoie le compte rendu du modèle, les fichiers modifiés et le nombre d'appels d'outils. Il utilise la même conversation que `fs_ask`.
- **`fs_image`** : génère une image avec le meilleur modèle GPT du compte et la renvoie directement (`save_dir` pour l'enregistrer aussi).
- **`fs_web`** : répond à une question avec la recherche web de France Student (actualité, docs récentes, versions…).
- **`fs_files`** : fait analyser 1 à 5 fichiers du PC (images, PDF, code, Markdown, CSV, logs…). Les fichiers sensibles (`.env`, clés, mots de passe, dossiers système) sont toujours refusés.
- **`fs_conversations`** : liste tes conversations (celles du site et de tes projets comprises), en relit une, ou la choisit comme conversation du MCP.
- **`fs_usage`** : ce qu'il reste du budget du jour et des 50 nouvelles conversations.

**Choisir où le MCP parle** : au premier appel de chaque session, un IDE qui sait afficher des formulaires (Claude Code…) ouvre une fenêtre pour choisir la conversation (celle du MCP, une nouvelle, ou une de tes conversations du site) et le projet où la ranger. Ailleurs, ou pour régler ça une fois pour toutes : `/mcp conversation` dans fs-cli, puis redémarre l'agent.

Règles de sécurité de `fs_agent` (personne n'est là pour répondre aux confirmations) :

- Il ne travaille que dans un dossier **que tu as déjà approuvé** en l'ouvrant une fois avec `fs-cli`. L'agent qui l'appelle ne peut pas approuver un dossier lui-même.
- Les modifications de fichiers dans ce dossier sont permises.
- Tout ce qui demanderait ton accord est **refusé automatiquement** : commandes (toutes, par défaut), chemins protégés, secrets, écritures hors du dossier. La raison du refus est renvoyée au modèle et listée dans le résultat.
- Pour autoriser les commandes **sans danger** (les dangereuses restent refusées), ajoute `"env": { "FS_MCP_ALLOW_COMMANDS": "1" }` à l'entrée `france-student` de ton agent.

Il faut une clé de session France Student : si FS-CLI n'est pas encore connecté, lance `fs-cli` une fois dans un terminal.

---

## Fonctions

- **Agent natif** : le modèle utilise les outils officiels « outils client » de France Student (lire, chercher, écrire, éditer, lancer une commande) ; le CLI les exécute sur ton PC avec ses garde-fous.
- **Suivi des tâches** : sur une tâche longue, le modèle écrit son plan et le coche au fur et à mesure ; il reste affiché au-dessus de la zone de saisie (☐ à faire · ◐ en cours · ☑ fait).
- **Skills choisis automatiquement** : selon ta demande (« fais un beau site », « un tableur Excel », « ma lettre de motivation »…), FS-CLI joint tout seul le guide le plus adapté parmi tes skills installés.
- **Diff coloré** : chaque modification montre les lignes retirées (rouge) et ajoutées (vert), avec les numéros de ligne.
- **Mode plan** : le modèle propose un plan en lecture seule, puis te demande s'il doit l'appliquer (automatiquement ou en validant chaque action).
- **Commandes perso** : un fichier `ma-commande.md` dans `.fs-cli/commands/` (projet) ou `~/.fs-cli/commands/` devient `/ma-commande` (`$ARGUMENTS` = ce que tu tapes après). Tes commandes de Claude Code (`.claude/commands/`) marchent aussi.
- **Valider dans l'éditeur** : en mode « confirmer », chaque modification proposée s'ouvre dans le diff de l'éditeur avec Accepter / Refuser (panneau ou boutons ✓ / ✗ du diff). En mode auto ou « modifs auto », il fait tout seul.
- **Agents** : avec `/team`, le panneau suit chaque agent en direct (état, durée, tokens, résultat), avec une vue en arbre comme l'« Agent map » de Claude.
- **Images** : les modèles GPT de France Student génèrent des images ; elles s'affichent directement dans le panneau (bouton « Enregistrer… »), et sont renvoyées aux autres agents via le serveur MCP.
- **Contexte adapté au modèle** : résumé automatique à 200k tokens par message pour Claude (1M), ~80k pour GPT, 60k pour Haiku (`/autocompact 150k` pour choisir).
- **Sélecteur de modèle** groupé par fournisseur (Anthropic, OpenAI) avec logos et taille de contexte.
- **Bilan des fichiers** : après chaque demande, la liste des fichiers modifiés (+/− lignes) ; `/changes` montre le diff d'un fichier et permet de **l'annuler seul**.
- **Alerte** : quand l'agent attend ta réponse, le terminal bipe (la barre des tâches clignote) — tu peux faire autre chose pendant qu'il travaille.
- **Retour en arrière** : `/rewind` (ou « reviens en arrière ») remet tous les fichiers dans l'état d'avant la demande de ton choix.
- **Plusieurs agents** : `/team` répartit une tâche entre agents (jusqu'à 8), **à la suite dans la même conversation** (défaut) ou **en parallèle** ; `/compare` pose la même question à deux modèles.
- **Interface type Claude Code** : saisie ancrée en bas de la fenêtre, suggestions, menus à flèches, file d'attente de messages, code replié en une ligne.
- **Mémoire** : notes par dossier, préprompt, faits appris, compétences (`/skills`), compactage automatique avant que le contexte soit plein.
- **Instructions du projet** : `/init` crée `FSCLI.md` (ou utilise un `AGENTS.md` existant), lu au début de chaque conversation.
- **Projets France Student** : par défaut, tes conversations FS-CLI sont des **conversations normales**, visibles dans la liste du site. Au premier lancement, FS-CLI te demande si tu préfères les ranger dans un projet. `/projet` (ou « travaille dans mon projet Marketing ») choisit un projet : les conversations y sont rangées et le modèle suit ses **instructions personnalisées**. `/projet off` revient aux conversations normales.
- **Sur tous tes PC** : `/resume` et le menu Conversations montrent aussi les conversations de ton compte faites ailleurs (autre PC, site).
- **MCP avec compte (OAuth)** : pour un serveur qui demande une connexion (Meta Ads, Trendtrack…), tape `/mcp login <nom>` ou clique « Se connecter » dans la fenêtre Serveurs MCP. La page de connexion s'ouvre dans ton navigateur, et FS-CLI garde sa propre clé sur ton PC (`~/.fs-cli/mcp-oauth.json`), renouvelée toute seule. `/mcp logout <nom>` pour la retirer.
- **Commandes & skills** : le bouton « / » du panneau (ou `/skills`) liste tes skills du PC, tes commandes perso et les compétences France Student, avec un interrupteur On/Off. `/nom-du-skill ta demande` joint ce guide à la demande.
- **Serveurs locaux sans fenêtre** : « ouvre le site en local » lance le serveur en arrière-plan, sans fenêtre de console, et donne son adresse. `/jobs` le montre, `/jobs stop <n>` l'arrête, et il s'arrête aussi en quittant FS-CLI.
- **Images** : colle une capture avec **Alt+V** (ou `/image`), glisse-dépose une image dans le terminal, ou écris `@capture.png` : le modèle la voit.
- **Web** : une URL citée est lue automatiquement ; `/search` et `/fetch` (adresses locales refusées).
- **Tes outils déjà installés, automatiquement** : FS-CLI retrouve les serveurs **MCP** configurés dans Claude Code, Claude Desktop, Codex, Cursor, Gemini CLI ou Windsurf, et les **skills** (`SKILL.md` de `~/.claude/skills`, `~/.agents/skills`, `~/.codex/skills`, plugins installés). Les skills adaptés à ta demande sont joints automatiquement (ou avec `/nom-du-skill`) ; un serveur MCP s'utilise quand tu le nommes (« avec le mcp leboncoin… »), via le programme **`fs-mcp`** installé avec FS-CLI. FS-CLI n'injecte pas de protocole d'outils dans tes messages : France Student le bloque, la voie officielle étant ses « outils client », que FS-CLI utilise. Les serveurs importés sont **actifs tout de suite** : ils viennent de tes propres réglages. Avec `/mcp ask on`, FS-CLI te demande ton accord avant le premier démarrage de chacun. Un `.mcp.json` trouvé dans un dossier de projet demande toujours ton approbation (`/mcp trust`). `/import` montre ce qui a été trouvé, `/import off` désactive.
- **Contrôle du navigateur, avec la vue** : `/navigateur` (une fois) et le modèle ouvre des pages, clique, remplit des formulaires, lit la console et le réseau… et **voit la page** grâce aux captures d'écran (design, bug visuel, vérification du résultat), comme Claude in Chrome. `/navigateur chrome` pour piloter **ton** Chrome avec tes comptes déjà connectés (extension « Playwright MCP Bridge »). L'extension affiche une ligne `PLAYWRIGHT_MCP_EXTENSION_TOKEN=…` : colle-la dans FS-CLI pour ne plus avoir à autoriser chaque connexion (elle reste sur ton PC, jamais envoyée au modèle).
- **MCP** : tes propres serveurs MCP (stdio et HTTP) avec presets (Blender, Playwright…).
- **Fichiers protégés** : le modèle ne peut pas écraser un fichier que tu as modifié depuis sa dernière lecture ; écritures atomiques ; `/undo` annule la dernière modification.

### Conversations et limites du compte

France Student limite à **50 nouvelles conversations par jour**. FS-CLI en utilise **une par session** : tous tes messages et toutes les actions de l'agent restent dans la même conversation, y compris `/team` en mode normal.

Créent une conversation en plus : `/new`, le compactage (`/compact`, ou automatique à 80 % de contexte), `/team --pool` (jusqu'à 3, réutilisées ensuite) et `/compare` (2, réutilisées). `/chats` montre ton compteur du jour et quelles conversations appartiennent à ta session.

Chaque envoi de résultats d'outils compte comme **une requête de chat** dans les limites de messages et le budget de ton compte (la fin de chaque tour affiche le nombre de requêtes).

### Moteur natif et mode « chat »

Le moteur **natif** fonctionne avec les modèles Claude et GPT (pas Gemini). Si ton compte ou ton modèle ne le gère pas, le CLI repasse seul en mode **chat** : le modèle écrit du code dans sa réponse et le CLI l'exécute avec les mêmes garde-fous. `/engine native|chat` pour choisir.

---

## Commandes

`/help` les liste toutes. Les plus utiles :

| Thème | Commandes |
|---|---|
| Éditeur | `/vscode` (panneau de chat dans VS Code, Cursor, Windsurf, Antigravity) |
| Conversation | `/usage` · `/goal <condition>` · `/plus-tard [heure] <demande>` · `/bug` · `/changes` · `/messages [off\|on]` · `/plan <demande>` · `/rewind` · `/doctor` · `/new` · `/resume` · `/rename <titre>` · `/export [fichier.md\|.html]` · `/importer <fichier.md>` · `/btw <question>` · `/model` · `/effort <niveau>` · `/compact` · `/context` · `/quota` · `/chats` · `/clean` · `/undo` |
| Automatisation | `fs-cli -p "<demande>" --max-turns N` · `/webhook <url>` (POST JSON à la fin de chaque demande) |
| Agents | `/team [-n N] [--pool] [--review] <tâche>` · `/teammode same\|pool` · `/parallel N` · `/workers <modèle>` · `/compare <question>` |
| Projet | `/init` · `/cd` · `/target` · `/tree` · `/index` · `/project` · `/fr-project` |
| Mémoire | `/remember` · `/forget` · `/memory` · `/preprompt` · `/profil` · `/skills` |
| Web et outils | `/navigateur` · `/search` · `/fetch` · `/mcp` · `/import` · `/jobs` · `!commande` |
| Sécurité | `/permissions` · `/mode auto\|edits\|ask\|plan` · `/intent on\|off` |

---

## Sécurité

Résumé ; le détail et le modèle de menace sont dans [SECURITY.md](SECURITY.md).

- **Ta clé** n'est envoyée qu'à `api.francestudent.org` (l’adresse du site officiel, en HTTPS), n'est jamais affichée ni journalisée, et **n'est pas transmise** aux commandes, scripts et serveurs MCP que le CLI lance.
- **Confiance par dossier** : le CLI demande avant d'agir dans un nouveau dossier. S'il doit écrire **en dehors** du dossier de travail, il te le demande une fois (« faire confiance à ce dossier » évite les questions suivantes).
- **Commandes analysées** : refus net (formatage de disque, code téléchargé puis exécuté, `git push --force`, suppression de la racine ou du dossier personnel…), confirmation (suppressions, `git push`, installations globales, `npx`…) ou autorisation.
- **Fichiers sensibles** (`.env`, clés, `.ssh`…) et **secrets** écrits dans un fichier : toujours une confirmation, même en mode auto.
- Le `.env` du dossier courant n'est **jamais lu** ; un `.mcp.json` de projet ne démarre rien sans `/mcp trust`.
- Les pages web et fichiers peuvent contenir des instructions hostiles (prompt injection) : en cas de doute, passe en mode **confirmer** ou **plan**.
- **Limites** : l'analyse des commandes est heuristique ; le CLI agit avec **tes** droits ; une commande autorisée peut envoyer des données sur Internet. Liste complète : [SECURITY.md](SECURITY.md#limites-connues-à-lire).

Une faille ? Signale-la en privé (onglet *Security* → *Report a vulnerability*), jamais dans un ticket public.

---

## Problèmes fréquents

| Problème | Solution |
|---|---|
| « l'exécution de scripts est désactivée sur ce système » (npm ou fs-cli) | tape `npm.cmd` au lieu de `npm`. Pour `fs-cli` (installation d'avant la 3.56.4) : `fs-cli.cmd update` une fois, ensuite `fs-cli` marche partout. Aucun réglage de sécurité à changer |
| `npm` ou `fs-cli` n'est pas reconnu | ferme et rouvre le terminal ; sinon vérifie que `npm config get prefix` est dans ton `PATH` |
| « clé de session expirée » / erreur 401 | `fs-cli --login` |
| « Limite de 50 nouvelles conversations par jour » | continue dans une conversation existante (`fs-cli -c`, `/resume`) ; remise à zéro vers 5 h du matin |
| « Ce modèle ne gère pas les outils client » | choisis un modèle Claude ou GPT avec `/model` |
| Il me demande Oui/Non en mode auto | il écrit hors du dossier de travail : réponds « faire confiance à ce dossier », ou lance `fs-cli` dans ce dossier |
| Accents illisibles | utilise Windows Terminal ou PowerShell 7 |
| App Claude : « Impossible de joindre 127.0.0.1:8787 » ou « Démarrage de la session » sans fin | la passerelle ne tourne pas. Depuis la 3.63 elle se relance seule si elle s'arrête ; sinon `fs-cli app-diagnostic --reparer` la relance et répare son démarrage automatique (ou `Ctrl+Alt+R`). `fs-cli app-diagnostic` dit ce qui ne va pas et pourquoi elle s'est arrêtée |
| App Claude : « API Error: 529 France Student est occupé » qui revient | la passerelle a déjà réessayé 3 fois (et changé de conversation si c'était elle qui bloquait) : France Student est injoignable depuis ton PC. `fs-cli app-diagnostic` dit pourquoi (réseau, VPN, pare-feu de France Student, panne du serveur) |
| App Claude : Cowork ou Code dit que « le bac à sable bloque » (recherche, pip, npm, plugins) | réglages posés avant la 3.63.1, sans accès réseau pour le bac à sable : `fs-cli update` puis `fs-cli app-install`. Pour limiter : `fs-cli app-install --reseau hote1,hote2` (ou `aucun`) |
| App Claude : un modèle de ton compte (GPT…) n'est pas dans le sélecteur | les réglages de l'app datent d'avant ce modèle (`fs-cli update` seul ne peut pas les réécrire, il faut l'accord administrateur) : sous Windows, FS-CLI te le propose tout seul dans une fenêtre ; sinon `fs-cli app-install`, accepte la fenêtre, l'app est relancée |
| App Claude : pas de GPT dans le sélecteur | `fs-cli update` puis `fs-cli app-install` (la ligne « Modèles du sélecteur » de la fin doit citer les GPT) |
| « contenu non transmis » / le pare-feu bloque un fichier | le pare-feu de France Student refuse certains contenus (commandes shell, chemins système dans un texte). Le modèle continue sans ; montre-lui une autre partie du fichier, ou résume-la |

---

## Contribuer

```bash
git clone https://github.com/0xBlxck/fs-cli.git
cd fs-cli
git config core.hooksPath .githooks   # bloque tout commit contenant un secret
node cli.js                           # ou : npm link, puis fs-cli
npm test                              # tests (aucun appel à la vraie API)
npm run scan                          # cherche tokens, clés, e-mails, chemins personnels
```

Voir [CONTRIBUTING.md](CONTRIBUTING.md).

| Fichier | Rôle |
|---|---|
| `cli.js` | point d'entrée, commandes de base, sessions |
| `src/native.js` · `src/agent.js` | moteur natif · exécution des outils, confirmations, mode chat |
| `src/stdio.js` · `vscode/` | mode `--stdio` (événements JSON) · extension VS Code (panneau de chat, `node vscode/scripts/pack.mjs` pour le .vsix) |
| `src/permissions.js` · `src/trust.js` | politique de commandes et secrets · confiance par dossier |
| `src/intent.js` | compréhension des demandes en langage naturel |
| `src/team.js` · `src/chats.js` | agents multiples · gestion des conversations |
| `src/api.js` · `src/setup.js` · `src/config.js` | API France Student · assistant de connexion · configuration |
| `src/tools.js` · `src/web.js` · `src/mcp.js` | outils locaux · web sûr · client MCP |
| `src/memory.js` · `src/extra-commands.js` · `src/tui/` | mémoire · commandes · interface |

## Licence

MIT — voir [LICENSE](LICENSE) et [THIRD_PARTY.md](THIRD_PARTY.md).
