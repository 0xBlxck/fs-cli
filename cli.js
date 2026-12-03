#!/usr/bin/env node
// Point d'entrée de FS-CLI (commande fs-cli, panneau des éditeurs, passerelle de l'app Claude, serveur MCP).
// Le programme est dans main.js ; ce fichier ne dépend que de src/selfheal.js (Node seul) : si une mise à jour coupée en
// route a laissé des fichiers de deux versions, FS-CLI se réinstalle tout seul puis relance la même commande.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runEntry } from './src/selfheal.js';

const here = path.dirname(fileURLToPath(import.meta.url));
await runEntry(() => import('./main.js'), { root: here, script: fileURLToPath(import.meta.url) });
