// « Quoi de neuf » : affiché à l'accueil du terminal et du panneau, en entier avec /nouveautes.
// Une ligne = une nouveauté visible, en mots simples. La version la plus récente en premier.
export const WHATS_NEW = [
  { version: '3.65.1', items: [
    'Terminal FS-CLI avec un modèle Claude : « ouvre un onglet sur mon navigateur » ne fait plus refuser Claude (« ne peut pas servir de moteur à un outil externe »). Le terminal passe maintenant par la même voie officielle que l’app Claude et Claude Code (la 3.65.0 ne l’avait corrigé que dans l’app)',
    'Claude trouve tes connecteurs quand tu les appelles par ce qu’ils font (« mon navigateur ») et pas par leur nom (playwright) : chez France Student, Claude doit chercher ses connecteurs, et FS-CLI lui donne maintenant leur nom. Vérifié en vrai avec Claude et GPT : l’onglet s’ouvre et le titre de la page revient',
  ] },
  { version: '3.65.0', items: [
    'Un MCP s’installe par une phrase : « installe le MCP de Roblox Studio » (ou de Blender, ou du navigateur), dans l’app Claude, Claude Code ou le terminal. FS-CLI vérifie ce qu’il faut sur ton PC, installe ce qui manque, l’ajoute à l’app, à Claude Code et à FS-CLI sans rien remplacer, puis le rend utilisable par tous les modèles. Aucune conversation France Student n’est utilisée. Un service en ligne connu (« installe le MCP notion ») ouvre la connexion à ton compte. Vérifié en vrai : Roblox Studio 11 s, navigateur 2 s, Blender environ 2 min (serveur officiel de Blender Lab)',
    'Modèles Claude et connecteurs du PC : fini le refus « ne peut pas servir de moteur à un outil externe… fs-mcp ». Claude passe maintenant par la même voie officielle que GPT (connecteur inscrit sur France Student), au lieu d’un mode d’emploi écrit dans le message que France Student refusait',
    '« Connecteur pas encore joignable par France Student » à chaque demande, sans fin : corrigé. Après un redémarrage du PC, FS-CLI pouvait croire qu’un autre FS-CLI tenait déjà le tunnel (Windows avait redonné son numéro de processus à un autre programme) et n’ouvrait jamais le sien. Le message dit aussi la raison quand France Student refuse',
    'Onglet Code de l’app Claude : ses outils internes ne sont plus pris pour des connecteurs de ton PC',
  ] },
  { version: '3.64.11', items: [
    'App Claude sous Linux et macOS : `fs-cli app-diagnostic` ne dit plus à tort « l’app tourne depuis avant l’écriture des réglages » quand `app-install` vient de la lancer (l’heure de départ n’y est connue qu’à la seconde près). Vérifié en vrai avec l’app Claude officielle pour Linux : réglages, passerelle en service systemd, mode France Student, diagnostic tout vert',
  ] },
  { version: '3.64.10', items: [
    'Connecteurs, terminal seul (sans app ni Claude Code ouverts) : la fenêtre d’accord « Autoriser / Toujours / Refuser » s’affiche enfin. Depuis la 3.64.8 elle restait invisible et l’action était refusée au bout du délai',
    'Fenêtre « FS-CLI : installation » (Windows) : ce qui est installé ou pas, élément par élément (Node.js, FS-CLI, compte France Student, panneau des éditeurs, app Claude, connecteurs pour GPT), avec un bouton pour installer ou réparer chacun et « Tout installer / réparer ». Elle s’ouvre à la fin de l’installeur et depuis le menu Démarrer (« FS-CLI (installation) ») ; `fs-cli installation` montre la même liste dans le terminal sous Mac et Linux',
    'Modèles Claude aussi : quand ils appellent un connecteur de ton PC par France Student (ce qu’ils font maintenant, comme GPT), l’action s’affiche en vraie carte d’outil dans l’app et Claude Code (vérifié en vrai avec Sonnet et deepwiki)',
    '`fs-cli claude -p` : la réponse du modèle s’affiche bien à la fin. Avant, quand il tenait une liste de tâches, seul « Tâches : 3/3 faites. » sortait et sa réponse était perdue (vu en vrai avec Sonnet et deepwiki)',
    'App Claude sous Windows : quand France Student ajoute un modèle, une fenêtre te propose de l’ajouter au sélecteur de l’app (accord administrateur, l’app est relancée). Une seule fois par nouveauté, jamais pendant une réponse. Avant : il n’apparaissait qu’après un « fs-cli app-install » tapé à la main',
    'Mac : cloudflared (le tunnel des connecteurs pour GPT) est aussi vérifié par sa signature. Un binaire signé par quelqu’un d’autre que Cloudflare, ou dont la signature est cassée, est jeté sans être lancé (avant : seulement l’empreinte officielle, comme sous Linux)',
  ] },
  { version: '3.64.9', items: [
    'Terminal avec GPT : « avec deepwiki… » (ou tout autre connecteur de ton PC) le branche enfin dès la première demande d’une conversation neuve. En 3.64.8, ce cas-là sautait le branchement et GPT répondait de mémoire ; le terminal attend aussi le branchement au lieu de s’arrêter net (vérifié en vrai avec GPT 6 Sol et deepwiki)',
    'Un connecteur demandé à GPT depuis le terminal ou Claude Code est inscrit par la passerelle de l’app en 10 s au plus (avant : jusqu’à une minute)',
    'Claude Code (`fs-cli claude`) : tes propres connecteurs (« ajoute le connecteur https://… », comme deepwiki ou snov) y sont enfin aussi, pour tous les modèles, par le relais de FS-CLI qui garde ta connexion au compte. Avant : seulement dans le terminal, VS Code et l’app. Ta configuration de Claude Code n’est pas touchée',
  ] },
  { version: '3.64.8', items: [
    'App Claude et Claude Code avec GPT : les connecteurs de ton PC (Blender, Roblox Studio…) marchent comme avec Claude. Chaque action de GPT s’affiche en direct en vraie carte d’outil, avec la demande d’autorisation de l’app, et c’est l’app qui l’exécute. Plus de fenêtre FS-CLI à part (vérifié en vrai avec GPT 6 Sol et Blender)',
    'Plus de commande à taper pour GPT : demande « avec blender… » et FS-CLI lui branche le connecteur tout seul, par la voie officielle de France Student (tunnel cloudflared protégé par un jeton secret). Pareil dans le terminal. `fs-cli connecteurs-gpt off` coupe tout et reste coupé jusqu’à `on`',
    'Terminal seul, sans app ni Claude Code ouverts : la fenêtre d’accord montre le code ligne par ligne et propose « Toujours pour ce connecteur (1 h) » ; Entrée ou Échap refusent',
  ] },
  { version: '3.64.7', items: [
    'App Claude : `fs-cli app-install` force le mode France Student. Avant, si tu étais déjà connecté à ton compte claude.ai, l’app restait dessus (« Forfait Free ») et ignorait la passerelle. `fs-cli app-diagnostic` le signale',
    'Connecteurs du PC pour TOUS les modèles, GPT compris : `fs-cli connecteurs-gpt on` (ou `on blender robloxstudio` pour en choisir). Ils sont inscrits comme connecteurs officiels de France Student, par un tunnel protégé par un jeton secret, et chaque action qui exécute ou modifie quelque chose te demande d’abord ton accord. FS-CLI installe lui-même cloudflared (version officielle, empreinte et signature vérifiées). Il faut que France Student ait ouvert les serveurs MCP à ton compte (fonction en test : sinon la commande le dit, sans rien inscrire). `off` les retire, `statut` montre l’état. Vérifié en vrai avec Blender, depuis le terminal comme depuis l’app Claude : GPT s’en sert (plus de « GPT n’a pas le droit »), et chaque appel apparaît dans la réflexion de l’app. Un seul tunnel à la fois (terminal ou passerelle de l’app, plus de doublon), `off` respecté partout, et un tunnel laissé par une passerelle arrêtée est fermé au démarrage suivant. L’adresse n’est inscrite que quand elle répond vraiment ; si France Student la refuse, nouvel essai chaque minute, et `statut` le dit (avant : France Student gardait une adresse morte, GPT attendait 2 minutes pour rien)',
    'App Claude : 14 connecteurs de l’annuaire officiel prêts à brancher, dont Canva, Atlassian, Figma, Vercel, Linear et Notion (ceux que l’app sait connecter sans compte claude.ai ; la page de l’annuaire elle-même exige un compte claude.ai). GitHub et Microsoft 365, qui demandent une application OAuth à soi, ne sont plus posés à vide (l’app les rejetait)',
    'App Claude (Cowork) : la liste de tâches du modèle s’affiche dans le vrai panneau des tâches de l’app (en cours, faite), et quand il te demande de choisir entre quelques options, tu choisis d’un clic dans le menu de l’app ; le modèle ne voit jamais les outils de l’app (ce qui le faisait refuser)',
    'App Claude (Cowork) : un PDF, Word, Excel ou PowerPoint joint est enfin lu par le modèle (avant : seulement son nom et sa taille), un fichier créé par une commande (docx, pdf…) apparaît en carte à la fin de la réponse, et le titre n’affiche plus « <uploaded_files>… »',
    '`/messages off` : reprendre une conversation sans réafficher son historique (`/messages on` pour revenir) ; la reprise n’attend plus jamais plus de 10 s',
    '`/importer <fichier.md>` : reprendre une conversation exportée en .md par FS-CLI, ChatGPT ou Claude',
    'Emojis : plus jamais coupés en deux dans les réponses en direct (« � » dans l’app)',
    'App Claude : les connecteurs (Canva, Notion, Blender…) marchent même quand l’app « diffère » leurs outils (beaucoup de connecteurs) : avant, « Canva connecté » mais aucun outil Canva pour le modèle. Le panneau des tâches et le menu à choix aussi',
    'Connecteurs : quand le modèle attend la fin d’un travail (design Canva en cours…) avant de relancer un outil, l’appel part bien vers le connecteur (avant : « fs-mcp: command not found » dans Cowork), et la barre d’état affiche le modèle de la conversation en cours dès le début de la réponse',
    'Sur le site France Student, les conversations de l’app Claude et de Claude Code portent le titre de ta demande au lieu de « Contexte :... »',
    'macOS et Linux : la passerelle lancée au démarrage trouve le Node installé par nvm, fnm ou volta (mise à jour automatique et connecteurs npx/uvx), le diagnostic voit si l’app est ouverte, un service macOS déchargé est rechargé, l’app est fermée même sans l’autorisation « Automatisation », les chemins avec espaces sont bien lus, et le journal du service macOS ne grossit plus sans fin',
    '`fs-cli gateway` avec la session donnée par la variable FS_SESSION_TOKEN (Docker, serveur, réglage du shell sous Linux ou macOS) : la passerelle la reçoit enfin (avant : « Pas encore de session France Student »)',
    'Ajoute TON MCP en une phrase, dans l’app Claude, Claude Code, le terminal ou VS Code : « ajoute le connecteur https://… » (connexion au compte dans le navigateur si besoin). En mode France Student, l’app n’a aucun champ pour ça ; il apparaît ensuite dans Plug-ins › Connecteurs après Ctrl+Alt+R',
    'Tes propres connecteurs : `fs-cli connecteur ajouter <nom> <adresse https>` (connexion à ton compte dans le navigateur si le service en demande une). Il marche dans le terminal, le panneau VS Code et l’app Claude, qui n’a pas de bouton « connecteur personnalisé » en mode France Student. `liste` et `retirer` aussi',
    '`fs-cli app-install` vérifie à la fin, dans le journal de l’app, qu’elle utilise vraiment France Student (sinon il dit pourquoi) ; un terminal ouvert en administrateur ne casse plus la passerelle ; un refus de l’accord administrateur (ou la fenêtre laissée sans réponse) est dit clairement au lieu de « Réglages non écrits (pas de résultat) » ; l’app installée avec le .exe est reconnue comme celle du Microsoft Store',
    'App Claude : les outils des connecteurs ont 10 minutes au lieu de 60 s (Blender, Roblox Studio, rendus longs)',
    'Modèle surchargé chez son fournisseur (« Model is at capacity », « servers overloaded ») : message clair au lieu de « erreur de France Student »',
    'Terminal, app Claude et Claude Code : modèle saturé juste après l’envoi → nouvel essai dans la même conversation (avant : abandon, et une conversation perdue). Dans l’app, l’attente s’affiche dans la réflexion (« GPT-6 Astra est saturé chez OpenAI : nouvel essai dans 20 s… ») au lieu d’une « Réflexion… » muette, et l’app ne réessaie plus en silence en ouvrant une conversation à chaque fois (les pannes passagères d’OpenAI qui disent « You can retry » aussi) ; le récapitulatif d’une reprise ne recopie plus « No response requested ». Terminal : `fs-cli -r <id ou mot du titre>` reprend une conversation précise ; une option inconnue est refusée au lieu de partir comme demande ; sous Git Bash, `fs-cli -p "/help"` n’est plus envoyé au modèle ; avertissement avant d’ouvrir une conversation quand il en reste peu dans la journée',
    '`/export "mon fichier.md"` accepte les guillemets et crée le dossier ; `/resume` dit quand un numéro n’est pas dans la liste ; les sessions de l’app et de Claude Code ont un titre lisible au lieu de « Contexte : dossier de travail… »',
    'App Claude et Claude Code : une page web longue lue par WebFetch garde les passages qui répondent à ta demande (avant : seulement son début) ; plus de faux avertissement « connecteur cowork » quand un chemin contient « cowork » ; « lance un sous-agent pour… » lance un vrai sous-agent (avant : « Rien à répartir entre plusieurs agents »)',
  ] },
  { version: '3.64.6', items: [
    'App Claude : `fs-cli app-install` vérifie que l’app s’est vraiment fermée avant de dire « réussi ». Si elle reste ouverte, elle garde les anciens réglages : l’installation le dit maintenant, avec quoi faire, au lieu d’annoncer 5/5 (vu le 10/12 : diagnostic tout vert, aucune demande reçue par la passerelle)',
    '`fs-cli app-diagnostic` repère l’app ouverte depuis avant l’écriture des réglages (elle ne les lit qu’à son démarrage), même sur une installation d’avant cette version ; `--reparer` la ferme complètement et la rouvre',
    '`fs-cli app-refresh` et la relance cachée ne disent plus « réussi » quand l’app ne s’est pas fermée : la mise à jour reste à faire et réessaie plus tard',
    'OpenCode branché sur la passerelle (OmniRoute…) : ses outils `read`, `bash`, `edit`, `grep` et `glob` sont reconnus et traduits, et son dossier de travail est lu dans `<env>` ; GPT peut enfin travailler (issue #5)',
  ] },
  { version: '3.64.5', items: [
    'GPT dans le terminal et le panneau VS Code : une conversation neuve ne reçoit plus que ta demande, sans les notes de FS-CLI qui le faisaient refuser (mesuré le 03/12 : GPT-6.2 lance les commandes et écrit les fichiers du premier coup, 4 fois sur 4)',
    'Compactage : celui de France Student d’abord, dans la même conversation (pas une conversation de plus sur tes 50 du jour). Avec GPT, France Student ne sait pas encore le faire : FS-CLI repart avec son résumé, mais sans ses notes, et GPT garde le fil au lieu de répondre « ne peut pas servir de moteur à un agent externe »',
  ] },
  { version: '3.64.4', items: [
    'App Claude sous Windows : quand une nouvelle version sort pendant que tu utilises l’app, une fenêtre te propose « Mettre à jour maintenant ? ». Oui : c’est fait en une minute. Non : elle se fera toute seule plus tard. Une seule fois par version, plus besoin de PowerShell',
  ] },
  { version: '3.64.3', items: [
    'App Claude : une conversation commencée avec GPT puis passée à Claude marche enfin avec les connecteurs. Claude reçoit le dossier de travail et le mode d’emploi du connecteur demandé (vu le 03/12 : Claude ne trouvait pas Blender, puis a lu la scène)',
    'Retour à Claude après un refus de GPT : la conversation reste dans le même fil France Student, au lieu d’en ouvrir un nouveau à chaque fois (mesuré le 03/12 : 4 fois sur 4, Claude travaille normalement dans le même fil). Une conversation de moins sur tes 50 du jour à chaque aller-retour',
  ] },
  { version: '3.64.2', items: [
    'App Claude avec un modèle GPT : quand tu demandes un connecteur (Blender, Roblox Studio…), le message dit clairement que le connecteur est bien activé mais que les modèles GPT de France Student n’ont pas le droit de s’en servir, et qu’il faut choisir un modèle Claude en bas à droite (avant, on croyait que le connecteur était en panne)',
  ] },
  { version: '3.64.1', items: [
    'App Claude (Cowork) : un dossier du PC que tu acceptes en cours de tâche est enfin utilisable par les commandes (vu le 03/12 : « lis mon dossier Téléchargements » échouait). Lister un dossier se fait dans le Linux de Cowork au lieu de parcourir tout le dossier (fini « Ripgrep search timed out after 20 seconds ») ; un chemin Windows écrit dans une commande est traduit ; une commande PowerShell reçoit tout de suite « c’est un Linux, voici les chemins »',
  ] },
  { version: '3.64.0', items: [
    'Recherche web : GPT ne la reçoit plus que quand ta demande en a besoin (actualité, dernière version, prix, météo, lien public, « cherche sur le web »…), et jamais quand tu écris « sans chercher ». Mesuré le 02/12 : GPT cherchait dans 58 réponses sur 97 sans raison, ce qui rendait ses réponses 2 à 7 fois plus longues et plus lentes. Claude la garde à chaque message',
    '`/web toujours` pour laisser la recherche à GPT à chaque message, `/web auto` pour revenir au mode par défaut (aussi dans le panneau VS Code et dans l’app Claude)',
    'Plus rien à taper : FS-CLI se met à jour tout seul (passerelle de l’app Claude au repos depuis 15 min, vérifié toutes les 3 h, reporté si FS-CLI est ouvert dans un terminal ou un éditeur ; retour automatique à la version d’avant si la nouvelle ne se charge pas). Pour le couper : "autoUpdate": false dans ~/.fs-cli/config.json',
    'Réparation automatique : une mise à jour coupée en route (vu le 03/12 : « does not provide an export named \'normQuotes\' », app Claude sans passerelle) est réinstallée toute seule au lancement suivant, puis la commande repart ; `fs-cli update` et /update arrêtent la passerelle pendant npm et vérifient l’installation ; `fs-cli app-diagnostic` le signale',
    'installer-fs-cli.cmd sert aussi à réparer : double-clic, sans reconnexion si tu es déjà connecté, passerelle de l’app arrêtée puis relancée',
    'App Claude : GPT qui refuse dans une conversation commencée avec Claude (ou reprise avec un résumé) → ta demande repart seule dans un fil neuf, et tu es prévenu ; plus de note de dossier ou de shell envoyée à GPT en cours de conversation',
    'Sécurité des commandes : `-whatif` n’excuse plus une commande bash, noms de commande déguisés ou calculés (`r\\m`, `& $a`, `$(…)`, `[scriptblock]::Create`) repérés, suppression hors du projet ou après un `cd` jamais couverte par « toujours autoriser », écriture dans `.bashrc` / `$PROFILE` / dossier Démarrage demandée, `git -c core.sshCommand=…` et affichage des variables d’environnement demandés',
    'Chemins sensibles : clés de Claude, jeton GitHub CLI, navigateurs Linux et historiques de commandes protégés, aussi derrière un lien symbolique (skills et `fs_files` du serveur MCP)',
    'Installation de l’app : vérifie à la fin que la passerelle répond vraiment ; `--port N` si le port 8787 est réservé par Windows (Hyper-V, WSL2, Docker) ; le gardien réessaie au démarrage ; `fs-cli app-diagnostic` nomme la vraie cause d’« Impossible de joindre 127.0.0.1:8787 » (passerelle lancée à la main, port réservé, passerelle bloquée, raccourci désactivé)',
    'Passerelle : plus de conversation perdue quand une réflexion coupe la réponse, images comptées à leur vrai poids (fini le compactage à chaque capture), recherche web de l’app sur un fil renouvelé chaque jour, Échap avant l’envoi respecté',
    'CLI : une commande qui lance un programme en fond ne bloque plus l’outil sous Windows ; fins de ligne et encodage des fichiers gardés ; réglages `/intent off` et `/import off` enfin retenus ; Ctrl+C pendant les pauses ; demandes de code plus jamais prises pour `/compare`, `/compact` ou `/usage`',
    'Extension VS Code : un message tapé pendant le démarrage de FS-CLI attend au lieu d’être perdu, plus de blocage de l’éditeur pendant la recherche de FS-CLI',
  ] },
  { version: '3.63.4', items: [
    'App Claude avec GPT : plus aucune conversation créée en plus quand GPT refuse (mesuré : GPT refuse aussi une conversation neuve amorcée par un résumé, ça ne faisait que gaspiller ton quota). Le message clair reste ; avec Claude, la reprise dans un fil neuf est gardée (elle marche)',
  ] },
  { version: '3.63.3', items: [
    'App Claude avec GPT : la demande part seule dès le premier envoi, sans le contexte que GPT refusait (mesuré en vrai dans Cowork : terminal lancé 5 fois sur 5, contre 0 sur 3 avant pour GPT-6.2 Sol)',
    'GPT qui refuse quand même (« je n’ai pas de terminal propre ») : reconnu, puis message clair qui conseille un modèle Claude dans le sélecteur ; jamais de changement de modèle à ta place',
    'Passage de Claude à GPT dans une conversation : fil France Student neuf avec le résumé quand des notes faites pour Claude empêchaient GPT d’utiliser les outils',
    'Pare-feu : le résumé d’une conversation reprise ne recopie plus les commandes qu’il refuse ; s’il bloque quand même, le contexte de travail repart avec ta demande',
    'L’app n’est plus redémarrée en arrière-plan plus d’une fois toutes les 10 minutes ; `fs-cli app-diagnostic` montre les dernières erreurs de France Student et les dernières demandes',
    'Terminal : un skill ouvert par le modèle s’affiche « Skill(nom) »',
  ] },
  { version: '3.63.2', items: [
    'App Claude : quand France Student est occupé ou injoignable, la passerelle réessaie d’elle-même (2 s, 6 s, 15 s) au lieu de renvoyer l’erreur tout de suite ; si c’est la conversation elle-même que France Student n’arrive plus à traiter, la demande repart dans une conversation neuve avec le résumé',
    'L’erreur « France Student est occupé » dit maintenant pourquoi : connexion coupée, délai dépassé, erreur du serveur, trop de demandes',
    '`fs-cli app-diagnostic` teste la connexion à France Student et distingue réseau coupé, pare-feu et panne du serveur',
  ] },
  { version: '3.63.1', items: [
    'Refus « le chat France Student ne peut pas servir de moteur à FS-CLI » : corrigé à la source. Les notes que FS-CLI joint aux demandes (dossier changé, interruption, guide ou serveur MCP qui correspond) portaient son nom, et ce nom faisait refuser GPT (testé en vrai : refus 3 fois sur 3 avec, 0 sur 3 sans)',
    'App Claude : le bac à sable de Cowork et Code a enfin accès au réseau (recherche par commande, pip, npm, plugins). Avant, l’app coupait tout et verrouillait le bac à sable de Claude Code. Relance `fs-cli app-install` une fois pour l’avoir',
    '`fs-cli app-install --reseau tout | aucun | hote1,hote2` pour choisir ce que le bac à sable peut joindre (tout par défaut)',
  ] },
  { version: '3.63.0', items: [
    'App Claude : la passerelle se relance toute seule si elle s’arrête (plantage, processus tué), en 1 à 2 secondes, et la cause est notée. Fini « Impossible de joindre 127.0.0.1:8787 » qui reste',
    '`fs-cli app-diagnostic` : l’état du branchement de l’app en clair (réglages, modèles, passerelle, démarrage automatique, derniers arrêts) ; `fs-cli app-diagnostic --reparer` relance la passerelle et répare un démarrage qui pointe vers un Node déplacé',
    'Modèles du compte absents du sélecteur de l’app (GPT après un simple `fs-cli update`) : c’est dit dans la ligne d’état de l’app et à la fin de `fs-cli update`, avec la commande (`fs-cli app-install`)',
    'Pare-feu : un fichier refusé pour une ligne (commande système, balise script) arrive au modèle sans cette ligne, au lieu d’être remplacé en entier par « contenu non transmis »',
    'Erreur « 429 … upstream rate limit » : nouvel essai automatique et message clair (c’est France Student qui est saturé, pas ton quota)',
    '« délègue ça à 3 agents », « répartis le travail entre des agents » lancent l’équipe d’agents',
  ] },
  { version: '3.62.2', items: [
    'App Claude : « Impossible de joindre 127.0.0.1:8787 » : `Ctrl+Alt+R` (ou `fs-cli app-refresh`) relance la passerelle si elle s’est arrêtée',
    'Pare-feu : un fichier remplacé par « contenu non transmis » n’est plus noté comme déjà lu (la relecture répondait « fichier inchangé » sans jamais l’avoir envoyé)',
    '`fs-cli app-install` dit clairement quand la liste des modèles du compte n’a pas pu être lue (sélecteur sans GPT)',
  ] },
  { version: '3.62.1', items: [
    'App Claude : les modèles GPT et Ministral apparaissent vraiment dans le sélecteur (en 3.62.0, l’app les retirait d’elle-même à cause de leur nom). Refais `fs-cli update` puis `fs-cli app-install`',
  ] },
  { version: '3.62.0', items: [
    'App Claude : les modèles GPT et Ministral de ton compte sont dans le sélecteur de modèles, à côté des Claude (avec le menu Effort pour GPT). Plus besoin de /fs-modele. Relance `fs-cli app-install` une fois pour les avoir',
  ] },
  { version: '3.61.3', items: [
    'Retour à l’app officielle (`fs-cli app-uninstall`) : ne remet plus d’anciens réglages FS-CLI pris par erreur pour ceux d’avant (l’app restait sur France Student et cherchait une passerelle de test). Une installation ne les sauvegarde plus non plus',
  ] },
  { version: '3.61.2', items: [
    'Linux : `fs-cli app-install` ferme vraiment l’app Claude quand elle tournait en mode normal, avant de la relancer (avant, elle était juste remise au premier plan et ne prenait pas les réglages France Student)',
  ] },
  { version: '3.61.1', items: [
    'App Claude : la mémoire marche aussi dans Cowork. Le modèle sait maintenant où sont tes notes et en écrit tout seul quand tu lui dis de retenir quelque chose ou qu’il apprend une préférence durable ; tes notes sont jointes à chaque conversation, y compris celles déjà ouvertes',
  ] },
  { version: '3.61.0', items: [
    'Mac et Linux : installation en une commande (installer-fs-cli.sh, page des versions) ; `fs-cli update` relance la passerelle de l’app Claude sur la nouvelle version (LaunchAgent, systemd)',
    'App Claude : la recherche web de France Student est active dans toutes tes conversations (comme le globe du site : le modèle cherche quand il en a besoin, la recherche s’affiche dans le bloc replié) ; `fs-cli gateway --fs-web=off` pour la couper. L’outil de recherche propre à l’app reste coupé en mode tiers sauf avec un fournisseur à clé : `fs-cli app-install --recherche-web tavily:<clé>` (ou brave, exa)',
    'App Claude et `fs claude` : la réflexion des modèles GPT s’affiche repliée, comme celle de Claude',
    'App Claude : la mémoire automatique marche, comme avec l’abonnement officiel. Les tâches de mémoire que l’app lance en arrière-plan sont confiées à France Student dans un seul fil « mémoire » (une conversation du quota en tout), et tes notes (MEMORY.md) sont jointes à chaque nouvelle conversation. `fs-cli gateway --fs-memoire=off` pour la couper ; dans `fs claude`, `--fs-memoire` pour l’activer',
  ] },
  { version: '3.60.0', items: [
    'App Claude sur macOS (Apple Silicon et Intel) et Linux : `fs-cli app-install` branche l’app de bureau sur France Student comme sur Windows (réglages gérés de l’app, passerelle au démarrage de la session, connecteurs, skills, conversations synchronisées) ; retour avec `fs-cli app-uninstall` ou le lanceur « Revenir à Claude officiel ». Nouveau : dis-nous si quelque chose coince',
    'macOS et Linux : `fs-cli app-refresh` synchronise et relance l’app tout de suite (le Ctrl+Alt+R de Windows)',
  ] },
  { version: '3.59.1', items: [
    'Conversation qui refusait : le fil France Student neuf ne reprend plus aucune réponse du modèle depuis son premier refus (il reprenait sa position : « je ne changerai pas d’avis »), seulement tes demandes et les actions faites ; la note de ton connecteur (Blender…) repart avec',
  ] },
  { version: '3.59.0', items: [
    'App Claude et `fs claude` : « améliore mon site avec 3 agents » lance vraiment 3 sous-agents en parallèle (un par fichier), chacun dans sa conversation France Student, puis le modèle relit le tout. Le découpage est fait par FS-CLI, le modèle ne voit jamais « lance des agents » (il refusait)',
    'Avec GPT, les agents travaillent avec Claude Sonnet (GPT refuse les tâches d’une équipe) ; ta conversation garde GPT',
    'Une conversation où le modèle a refusé les outils (GPT par consigne, ou Claude qui s’alignait sur GPT) continue dans l’app, mais son fil France Student repart à neuf au message suivant, résumé en tête sans les refus. Vaut aussi pour tes conversations d’avant : plus besoin d’en ouvrir une nouvelle',
    'Sous-agents : le plafond (3) compte les agents en cours, plus tous ceux de la session',
  ] },
  { version: '3.58.1', items: [
    'App Claude : tes conversations France Student arrivent toutes seules, même sur un PC où l’app n’en a encore aucune (plus besoin de `fs-cli app-sync`)',
    'App Claude : « Revenir à Claude officiel (FS-CLI) » dans le menu Démarrer remet l’app officielle en un clic, avec tes conversations Claude d’avant (jamais mélangées)',
  ] },
  { version: '3.58.0', items: [
    'App Claude : les plugins officiels d’Anthropic dans Répertoire › Plugins (relance `fs-cli app-install` une fois pour les avoir)',
    'App Claude : les images générées par GPT s’affichent dans la conversation (avant : « aucune réponse »)',
    'App Claude : GPT ne refuse plus tout quand tu nommes un connecteur (Blender, Roblox…), il te dit de prendre un modèle Claude pour ça',
    'App Claude : une conversation supprimée dans l’app ne revient plus ; `fs-cli app-sync --supprimer-sur-le-site oui` la supprime aussi sur le site',
    '`fs-cli app-sync` dit quoi faire quand l’app n’a encore aucune conversation',
  ] },
  { version: '3.57.3', items: [
    'Longues conversations : résumées automatiquement à 100 000 jetons, pour consommer beaucoup moins de budget (`fs claude` et app Claude)',
  ] },
  { version: '3.57.2', items: [
    'Installation en un double-clic : installer-fs-cli.cmd (page des versions) installe tout : Node.js si besoin, FS-CLI, la connexion à ton compte, le panneau dans tes éditeurs, l’app Claude si tu veux, et « Mettre à jour FS-CLI » dans le menu Démarrer',
    '`fs-cli update` met aussi à jour l’app Claude : la passerelle repart sur la nouvelle version et les commandes /fs-… sont rafraîchies. Plus besoin de relancer `fs-cli app-install`',
  ] },
  { version: '3.57.1', items: [
    'App Claude : la passerelle démarre tout de suite après `fs-cli app-install` (avant, seulement au redémarrage de Windows), et relancer l’installation garde les modèles que tu as ajoutés toi-même',
    'App Claude : changer de modèle ne glisse plus son nom dans ton message suivant',
    'Conversation reprise (importée dans l’app, /fs-reprendre) : un refus de GPT ne la déplace plus dans une nouvelle conversation, elle reste où elle est',
  ] },
  { version: '3.57.0', items: [
    'Erreur 400 « Input tag \'compaction\' » réglée : quand France Student a résumé une conversation avec GPT ou Haiku et que Claude Opus ou Sonnet ne peut plus la relire, FS-CLI repart tout seul dans une nouvelle conversation avec la fin de l’ancienne (terminal, panneau, MCP). Dans `fs claude`, la conversation continue avec le modèle qui sait la relire',
    'Projets : toutes les conversations d’un projet sont listées (avant, seulement les 50 premières)',
    '`fs claude` : un skill ou un serveur MCP qui correspond à ta demande est proposé au modèle (« fais un PowerPoint » → skill pptx, « un appartement sur leboncoin » → MCP leboncoin), une fois par conversation, sans alourdir les autres messages',
    'Nouveau, expérimental (Windows) : `fs-cli app-install` branche l’app Claude de bureau sur France Student : modèles Claude, Cowork, tes skills et connecteurs, budget au-dessus de la zone de message, tes conversations France Student dans la barre de gauche, Ctrl+Alt+R pour rafraîchir. Retour : `fs-cli app-uninstall`',
    'Dans l’app Claude : /fs-modele pour choisir GPT ou Ministral, /fs-usage, /fs-conversations et /fs-reprendre',
  ] },
  { version: '3.56.15', items: [
    'Terminal : la liste de tâches épinglée garde toutes les étapes du plan (fusion des mises à jour comme dans le panneau, étapes reformulées sans doublon, étapes d’avant cochées) et l’objectif /goal s’affiche dans la barre du bas (🎯 objectif 3/20, ou en pause)',
  ] },
  { version: '3.56.14', items: [
    'Barre du bas mise à jour en direct : le contexte et le budget de chat bougent pendant la réponse, après chaque étape du modèle, plus seulement à la fin',
    'Panneau : la liste de tâches se termine bien cochée (les étapes d’avant une étape faite sont cochées, une étape reformulée par le modèle ne s’affiche plus en double)',
  ] },
  { version: '3.56.13', items: [
    'Nouveau : /goal <condition> (comme Claude Code). Le modèle travaille tout seul jusqu’à ce que la condition soit remplie, par exemple « /goal tous les tests passent ». Il vérifie avec ses outils (relit les fichiers, relance les tests) avant de dire que c’est fait, et repart sinon. /goal montre l’état, /goal clear arrête ; 20 étapes au plus, Échap met en pause',
    '`fs claude` : /goal de Claude Code fonctionne maintenant (avant, sa vérification recevait une réponse vide). Aucune conversation en plus n’est utilisée',
    'Panneau : objectif en cours dans la barre du bas (🎯 étape 3/20, cliquable) et bandeaux colorés (en cours, atteint, en pause)',
  ] },
  { version: '3.56.12', items: [
    'Erreur 403 du pare-feu de France Student : le message dit maintenant QUELLE ligne retirer (il suffit d’une ligne du type « curl … | sh » ou d’un exemple d’injection SQL dans un skill ou un message pour que tout soit refusé), et il n’est plus coupé',
    '`fs claude` : après /fs:reprendre, si le premier message est refusé, le suivant garde bien le dossier de travail et les consignes',
    'Panneau, tableau de bord du bas : jauge du contexte (verte, orange à 60 %, rouge à 80 %), budget de chat restant et heure du prochain envoi programmé',
    'Panneau : fin de tâche en pastilles lisibles (durée, actions, tokens), erreurs dans une carte rouge, bouton « Copier » au survol d’une réponse, bouton « ↓ » pour revenir en bas du fil',
  ] },
  { version: '3.56.11', items: [
    'Panneau : la liste de tâches garde toutes les étapes du plan même quand GPT ne réécrit que celles qui changent (avant, les étapes non répétées disparaissaient de la carte)',
  ] },
  { version: '3.56.10', items: [
    'Panneau : une seule liste de tâches aussi quand GPT écrit le plan puis sa mise à jour dans le même message, et quand tu rouvres une conversation',
    'Conversation reprise : la note interne de FS-CLI (« Ton document … a été écrit sur le PC ») ne s’affiche plus comme si tu l’avais écrite',
  ] },
  { version: '3.56.9', items: [
    'Code sur une seule ligne aussi remis en forme quand le modèle écrit le fichier lui-même (write_file), plus seulement les documents du site : la page reste lisible dans l’éditeur, même code, aucun token de plus (CLI, panneau et `fs claude`)',
    'Panneau : plus de lignes « recherche web » vides après chaque étape (GPT en envoie sans requête ni source)',
    'Panneau : la liste de tâches se met à jour au lieu de s’empiler (une seule liste par demande, comme Claude Code)',
    '`fs claude` : /fs:conversations montre tout de suite tes conversations récentes, « 📁 Par projet… » pour filtrer',
  ] },
  { version: '3.56.8', items: [
    'Page HTML, CSS ou JS créée par le modèle sur une seule ligne (souvent GPT, illisible dans l’éditeur) : remise sur plusieurs lignes et indentée avant d’être écrite, sans rien changer au code et sans aucun token de plus (CLI et `fs claude`)',
  ] },
  { version: '3.56.7', items: [
    'Panneau : les actions d’affilée sont rangées dans un bloc repliable, comme Claude Code (« En train d’exécuter une commande · 2 min 58 s » pendant le travail, puis « 2 fichiers modifiés, 1 commande · 3 min 06 s › » une fois fini, clic pour rouvrir)',
  ] },
  { version: '3.56.6', items: [
    'Erreur 403 du pare-feu de France Student qui revenait en boucle : FS-CLI dit maintenant si c’est ton RÉSEAU (VPN, réseau d’école…) ou le CONTENU de ta demande qui est bloqué, et renvoie tout seul la demande sans le contexte qu’il y joint quand c’est ce contexte qui gêne (CLI et `fs claude`)',
  ] },
  { version: '3.56.5', items: [
    'Panneau de l’éditeur façon Claude Code : liste de tâches en carte (coche, roue qui tourne, cercle pointillé), fichiers en ligne compacte « Modifié real_lib.py +135 −8 › » / « Créé lookdev_nuit.py +43 › » (diff au clic), temps écoulé en direct sur l’action en cours',
    'Commande longue (rendu vidéo, build…) : on voit ses DERNIÈRES lignes en direct (la progression) au lieu des premières, et les print() de Python s’affichent tout de suite',
    'Arrêt d’une commande en cours (Échap) : elle est vraiment arrêtée, et le modèle sait depuis combien de temps elle tournait (fini « le rendu n’a pas démarré »)',
  ] },
  { version: '3.56.4', items: [
    '`fs-cli` se lance tel quel dans PowerShell, cmd et Git Bash, même sur un Windows neuf qui bloque les scripts PowerShell (« l’exécution de scripts est désactivée ») : aucun réglage de sécurité à changer',
    'Dossier de travail : choisir ton dossier personnel (ou un autre dossier très large) ne tourne plus en boucle ; nouvelle option « Oui, toujours pour ce dossier » ; sélecteur fermé sans choix : la question revient au lieu de quitter',
    '`/skills` montre enfin tes skills (~/.claude/skills, Codex, plugins…) et pas seulement les 5 profils de FS-CLI ; `/skills <mot>` pour chercher, `/skill <nom>` pour en désactiver un',
  ] },
  { version: '3.56.3', items: [
    'Formules mathématiques lisibles : le LaTeX des réponses (\\(\\pi_\\theta\\), \\frac, \\sum…) s’affiche en symboles (π_θ, a/b, ∑) dans le terminal et le panneau de l’éditeur, au lieu du code brut',
    'Document créé « sur le site » par le modèle sans nom de fichier (souvent avec GPT) : une copie est écrite dans ton dossier au lieu de rester sur le site, aussi dans `fs claude`',
  ] },
  { version: '3.56.2', items: [
    'Installé depuis un clone git : `/update` (ou le clic sur le badge de version) fait le `git pull` tout seul puis réinstalle le panneau ; tes fichiers modifiés ne sont jamais écrasés',
  ] },
  { version: '3.56.1', items: [
    '`fs claude` : ses sessions ne se mélangent plus à celles de ton vrai Claude Code (liste de VS Code, `/resume`) ; tes réglages, skills, commandes, plugins et serveurs MCP restent partagés ; `fs claude --resume` retrouve les siennes ; `--fs-historique commun` pour l’ancien fonctionnement',
  ] },
  { version: '3.56.0', items: [
    'Plus fiable : si la connexion coupe en pleine réponse (Wi-Fi, veille, longue réflexion), FS-CLI se rattache à la réponse au lieu de s’arrêter, sans rien renvoyer ni refaire deux fois (CLI et `fs claude`)',
    'Les refus « 400 / 409 » que France Student envoie au milieu d’une réponse sont reconnus et réparés tout seuls ; conversation occupée (résumé en cours) : FS-CLI attend et réessaie',
    'Plus de 32 actions dans un même tour : plus d’erreur, leurs résultats passent quand même',
    '`/plus-tard [heure] <demande>` : envoie ta demande à la remise à zéro du budget ou à l’heure choisie (FS-CLI ouvert, PC allumé)',
    '`/bug` : un rapport prêt à coller sur Discord (version, système, modèle, dernières erreurs), copié dans le presse-papiers, sans aucune clé ni conversation',
    'Pare-feu de France Student qui bloque un fichier lu (ex. un SKILL.md) dans `fs claude` : la demande continue avec une note au lieu de s’arrêter',
    '« tu vois mes mcp ? » : le modèle reçoit la liste de tes serveurs MCP ; `fs claude` prévient au lancement que les GPT refusent souvent le mode agent',
  ] },
  { version: '3.55.4', items: [
    'Fin de réponse : le vrai nombre de tokens relus par le modèle (mesuré par France Student, cache compris) au lieu du « 4↑ » qui ne comptait que le hors-cache',
    'Pendant l’attente, comme Claude Code : durée depuis le début de ta demande et tokens reçus en direct (« 12 s · ↓ 340 tokens »)',
  ] },
  { version: '3.55.3', items: [
    '`/theme ` + espace : aperçu en direct aussi dans la petite liste (pastille de couleur, le thème change au survol), un seul Entrée pour valider ; pareil pour `/mode` et `/effort`',
  ] },
  { version: '3.55.2', items: [
    '`/theme` : aperçu en direct, le thème change pendant que tu bouges avec les flèches (réponse, cadre et barre du bas montrés), Échap revient à l’ancien',
    '`/model` : une seule commande, avec le menu à flèches classé du plus puissant au moins puissant (`/models` fait la même chose)',
  ] },
  { version: '3.55.1', items: [
    'Barre du bas : le budget de chat restant (la limite du site qui bloque les messages) à côté du contexte restant, aussi en fin de réponse ; jaune à 25 %, rouge à 10 %',
  ] },
  { version: '3.55.0', items: [
    'Consommation réduite : environ un tiers de contexte en moins par session (mesuré en vrai, même résultat)',
    'Sorties de commandes trop longues : lignes répétées regroupées, erreurs et avertissements toujours gardés (un build bavard passe de 12 000 à 1 300 caractères) ; sorties de tests condensées',
    'Liste de tâches : le modèle n’écrit plus que les étapes qui changent, FS-CLI affiche toujours la liste complète à jour',
    'Le modèle sait que tes commandes passent par PowerShell (fini les « && » qui échouent sous Windows PowerShell 5.1)',
  ] },
  { version: '3.54.4', items: [
    '/resume : toutes tes conversations dans chaque onglet (avant : 14 au plus), la liste défile aux flèches',
  ] },
  { version: '3.54.3', items: [
    '`/effort` : réglette ← → comme dans Claude Code ; `/model`, `/mode` et `/theme` sans valeur ouvrent un menu à flèches ; après l’espace, les valeurs possibles sont proposées',
    'Réponses du modèle comme dans Claude Code : « ● » en tête, texte passé à la ligne proprement (plus de mots coupés au bord), retrait aligné, listes et tableaux alignés',
    'Accueil du terminal : les nouveautés passent à la ligne au lieu d’être coupées avec « … » ; plus de doubles lignes vides ni de ligne vide en fin de diff',
  ] },
  { version: '3.54.2', items: [
    '`fs-cli update` sous Windows : le panneau des éditeurs s’installe (avant : « C:\\Program n’est pas reconnu »)',
  ] },
  { version: '3.54.1', items: [
    'Menu de `/fs:conversations` et de `--fs-conversations` plus lisible : titres sans étiquette technique, 2e ligne = modèle et date',
  ] },
  { version: '3.54.0', items: [
    '`fs-cli claude` utilise tes serveurs MCP (Roblox Studio, Blender, leboncoin…) : nomme le serveur dans ta demande, le modèle appelle ses outils via fs-mcp',
    'Serveurs MCP gardés par défaut dans `fs-cli claude` (`--fs-mcp=off` pour les couper) ; GPT Astra refuse les MCP, prends un modèle Claude',
  ] },
  { version: '3.53.0', items: [
    'Plus jamais de changement de modèle à ta place : quand le modèle refuse les outils, un menu te propose de relancer avec Claude Sonnet ou Opus (ou rien)',
    '`/team` avec GPT Astra : tu choisis le modèle des agents (Sonnet, Opus ou Astra quand même) ; ta conversation garde le sien',
    '`fs-cli claude` : après un refus, la passerelle te dit de choisir un autre modèle avec /model au lieu de basculer seule sur Sonnet',
  ] },
  { version: '3.52.2', items: [
    'GPT Astra : quand il refuse les outils, la demande part tout de suite chez Claude Sonnet (la « précision » ne le faisait jamais changer d’avis, une requête de gagnée)',
    '`/team` (ou « lance multi agent ») avec GPT Astra : les agents travaillent avec Claude Sonnet, Astra refusant les tâches d’une équipe d’agents',
  ] },
  { version: '3.52.1', items: [
    '`fs-cli claude` te prévient aussi quand une nouvelle version sort (comme FS-CLI et le bouton ⬆ du panneau) : `fs-cli update` pour tout mettre à jour',
    'Pare-feu de France Student (403) : nouvel essai tout seul ; s’il refuse le contenu d’un fichier lu, le modèle reçoit « contenu non transmis » et la demande continue au lieu de s’arrêter',
  ] },
  { version: '3.52.0', items: [
    '`fs-cli update` : tout se met à jour en une commande (FS-CLI, `fs-cli claude` et le panneau de tes éditeurs)',
    '`fs-cli claude --fs-conversations` : menu à flèches, tes projets du site puis leurs conversations (5 visibles, ça défile)',
    '`/fs:conversations` dans Claude Code : choix aux flèches (projets, puis conversations 3 par page avec « Suivantes ▸ ») ; toutes tes conversations, projets compris',
  ] },
  { version: '3.51.0', items: [
    'Dans `fs-cli claude` : `/fs:conversations` liste tes conversations France Student, `/fs:reprendre 3` continue la n° 3 ici, sans relancer Claude Code',
    'Ces commandes ne coûtent ni requête au modèle ni conversation ; le modèle se souvient de la conversation reprise',
  ] },
  { version: '3.50.0', items: [
    '`fs-cli claude --fs-conversations` : reprends dans Claude Code une conversation du site France Student (liste, tu tapes le numéro) ; avec `--fs-projet`, celles du projet',
    '`fs-cli claude --fs-conversation "TP nmap"` : directement par un mot du titre ; le modèle se souvient de tout, aucune nouvelle conversation créée',
  ] },
  { version: '3.49.2', items: [
    '`fs-cli claude --fs-projet <id>` et `/projet <id>` : l\'identifiant trouve le projet (avant : un projet nommé comme l\'identifiant était créé)',
  ] },
  { version: '3.49.1', items: [
    'Erreur 403 : la vraie raison donnée par France Student est affichée (avant : « token invalide ? », souvent faux) ; pare-feu Cloudflare reconnu et expliqué',
    'Erreur 401 : « reconnecte-toi avec fs-cli --login » directement dans le message',
  ] },
  { version: '3.49.0', items: [
    '`fs-cli claude --fs-garder --model gpt-6-astra --fs-projet "Mon projet"` : tes options sont enregistrées, ensuite `fs-cli claude` tout court suffit',
    '`fs-cli claude --fs-garder` seul montre tes réglages, `--fs-oublier` les efface',
  ] },
  { version: '3.48.2', items: [
    'GPT-6 Astra avec la recherche web : quand OpenAI échoue juste après la recherche (erreur 502), la demande repart toute seule sans recherche web',
  ] },
  { version: '3.48.1', items: [
    '`fs-cli claude` : quand GPT-6 Astra met le site dans le panneau du site France Student, il est écrit dans le dossier demandé (ou le chemin cité par le modèle)',
    'Plus de « C’est fait » quand l’écriture du fichier a été refusée : la passerelle dit ce qui n’a pas été écrit',
  ] },
  { version: '3.48.0', items: [
    'Claude Code avec ton compte France Student : `fs-cli claude` (le modèle FS, les outils et l\'interface de Claude Code)',
    '`fs-cli gateway` : la passerelle seule, pour brancher Claude Code lancé à la main ou depuis VS Code',
    'Tes serveurs MCP sont coupés dans `fs-cli claude` (le modèle FS ne s’en sert pas) : `--fs-mcp` pour les garder',
    'Attention : `fs-cli claude` lance désormais Claude Code ; pour envoyer le mot « claude » comme demande, tape `fs-cli -- claude`',
  ] },
  { version: '3.47.1', items: [
    'On voit le modèle travailler : « recherche sur le web… », « le modèle écrit un document · 12,4k caractères »',
    'Recherches web affichées (requête et nombre de sources), marqueurs « citeturn… » retirés du texte',
    'Listes de tâches qui se collaient (« …aperçu.- [x] étape ») remises à la ligne',
    'Site créé par le modèle : « OFFGRID — index.html » écrit dans index.html, page sans nom → index.html',
  ] },
  { version: '3.47.0', items: [
    'Un fichier existant jamais lu n\'est plus écrasé à l\'aveugle : le modèle le lit d\'abord',
    'Recherche plus intelligente : casse ignorée en minuscules, .gitignore respecté, plus de blocage',
    'Projets : chaque conversation reçoit les instructions de SON projet ; /team reçoit le contexte',
    'IDE : questions en file sans voler le clavier, « Demander à FS-CLI » ouvre le panneau',
    'Terminal : ↑ dans un long message, emojis, Ctrl+O complet, fs -p sans codes couleur',
    'MCP : une conversation par dossier pour fs_agent, nouvelle clé prise en compte, aide si GPT refuse',
  ] },
  { version: '3.46.2', items: [
    'Moins de tokens : sélection de l\'IDE, pages web et outils MCP envoyés une seule fois par conversation',
    'Index des skills un tiers plus léger ; conversation du MCP renouvelée au-delà de 60 000 tokens',
    'Limite d\'étapes : le modèle ne refait plus des actions déjà faites',
    'Coupure réseau : FS-CLI ne reste plus bloqué ; /new repart vraiment de zéro',
    'Terminal : menus trop grands défilent (Annuler toujours visible), Échap ×2 pour effacer la saisie (↑ la rend)',
    'IDE : une confirmation ne se cache plus derrière une fenêtre',
  ] },
  { version: '3.46.1', items: [
    'Recherche dans les fichiers : les .env et clés ne sont plus jamais lus ni envoyés',
    'Fichiers en Latin-1 / Windows-1252 (CSV d\'Excel…) et UTF-16 modifiés sans abîmer les accents',
    'Menus : « 10 » choisit bien l\'option 10 (Entrée valide), /rewind présélectionne « Annuler »',
    'Deux confirmations en même temps (/team) ne bloquent plus le CLI',
    'Hors ligne, /resume ne cache plus de conversations (celles cachées à tort réapparaissent)',
    'IDE : le fichier ouvert ne change plus le dossier où le modèle écrit',
  ] },
  { version: '3.46.0', items: [
    'Mac : coller une image marche (Ctrl+V), photos .heic converties, couleurs correctes dans Terminal',
    'Mac/Linux : plus de blocage quand une commande lance un sous-processus ; serveurs bien arrêtés',
    'Mac : installation sans sudo, /doctor qui vérifie Rosetta et npm, panneau qui trouve Node depuis le Dock',
    'L\'index des skills s\'ouvre sans demander de confirmation',
    'Moins de faux « refus » détectés (plus de requêtes ni de conversations gâchées)',
    'run_command dans un autre dossier : jugé pour ce dossier, confirmation hors du projet',
  ] },
  { version: '3.45.2', items: [
    'Mac : raccourcis du Mac (Ctrl+V pour coller une image, Cmd+Maj+P), page Chrome ouverte dans Chrome',
    'Fermer le Terminal arrête proprement les serveurs lancés par l\'agent',
    'Sécurité Mac : confirmation pour AppleScript, launchctl, trousseau… ; disque externe entier jamais approuvé',
  ] },
  { version: '3.45.1', items: [
    'fs-cli --install-mcp : aussi VS Code (Copilot), opencode, Cursor, Claude Desktop, Windsurf, Gemini CLI',
  ] },
  { version: '3.45.0', items: [
    'GPT ne refuse plus de travailler (« moteur d\'un agent externe ») : 1er message allégé',
    'Skills : la liste est ouverte par le modèle quand il en a besoin (≈ 6 500 tokens de moins)',
    'Si GPT refuse quand même : nouvel essai tout seul dans une conversation neuve',
  ] },
  { version: '3.44.1', items: [
    'Skills : plus de skill hors sujet joint par mot-clé, le modèle choisit d\'après les descriptions',
  ] },
  { version: '3.44.0', items: [
    '/resume : onglets Ce dossier · Tous · Projets (← →), comme dans l\'IDE',
    'MCP : le code que le modèle met dans le panneau du site est renvoyé en entier',
    'Documents du site mis à jour par le modèle : relus et écrits dans ton dossier',
  ] },
  { version: '3.43.0', items: [
    '/resume : conversations et projets au clavier, comme dans l\'IDE',
    'Quoi de neuf à l\'accueil (terminal et IDE), /nouveautes pour tout voir',
  ] },
  { version: '3.42.0', items: [
    'Dossier de travail affiché en direct au-dessus de la saisie',
    'Lancé depuis ton dossier perso : ton dernier dossier proposé en 1er',
    'Un chemin de dossier tapé seul : FS-CLI demande quoi en faire',
  ] },
  { version: '3.41.0', items: [
    'Fichiers mis par le modèle dans le panneau du site : écrits dans ton dossier',
    'Supprimer un projet sans perdre ses conversations (/projet supprimer, ✕ dans l\'IDE)',
    '--projet <nom> : range les conversations d\'une exécution dans un projet',
  ] },
  { version: '3.40.0', items: ['Le modèle voit tous tes skills et ouvre celui qu\'il lui faut'] },
  { version: '3.39.0', items: ['Mode « tout autoriser » pour la session (/mode tout)'] },
  { version: '3.38.0', items: ['Supprimer une conversation depuis l\'horloge (✕), toujours confirmé'] },
  { version: '3.37.0', items: ['Revenir à un message (↺) et palette de réglages dans l\'IDE', '/update en un clic'] },
];

/** les n nouveautés les plus récentes → [{ version, text }] */
export function latestNews(n = 3) {
  return WHATS_NEW.flatMap(v => v.items.map(text => ({ version: v.version, text }))).slice(0, n);
}
