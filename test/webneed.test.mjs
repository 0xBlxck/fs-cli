// Recherche web proposée à GPT seulement quand la demande en a besoin (src/webneed.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { needsWeb, webFor } from '../src/webneed.js';

const NO = [
  'Lance node --version puis npm --version dans ton terminal',
  'Lis le fichier notes.txt du dossier courant et corrige la faute d\'orthographe',
  'corrige le bug ligne 42', 'mets le site en ligne', 'cherche la fonction foo dans le projet',
  'https://localhost:3000 marche pas', 'http://127.0.0.1:8787/health répond 500', 'le serveur web plante', 'ajoute un bouton Google login',
  'écris un commentaire en ligne 12', 'lance-le en ligne de commande', 'mets à jour le changelog',
  'calcule le prix total du panier dans cart.js', 'ajoute la date du jour dans le footer',
  'refactor la fonction de recherche', 'add a search bar', 'dev moi un site', '', '   ', null, undefined,
];
const YES = [
  'quelles sont les actualité du jour ?', 'actualité', 'Actualités tech', 'dernière version de node ?',
  'cherche sur internet le prix du btc', 'lis https://nodejs.org/en', 'va sur www.example.com', 'météo à Paris',
  'quel est le prix de l\'iPhone 17', 'regarde sur npm si le paquet existe', 'what\'s the latest version of react',
  'search the web for vite 7 changes', 'qui a gagné, score du match PSG OM', 'donne moi des sources',
  'vérifie en ligne si cette API existe', 'google-le', 'quoi de neuf en 2026 pour TypeScript', 'ÉCRIS la doc officielle',
  'cours du bitcoin', 'release date of GTA 6', 'how much does Copilot cost',
];
const REFUSED = [
  'sans chercher sur le web, explique les closures', 'pas de recherche web, dis-moi juste',
  'quelle est la dernière version de node ? sans faire de recherche', 'latest version of react, don\'t search',
  'actualité du jour mais ne va pas sur internet', 'without searching, what is the latest version of vite',
];

test('needsWeb : demandes de code ou de fichiers → non (adresses locales, « en ligne de commande », « prix total du panier »…)', () => {
  for (const t of NO) assert.equal(needsWeb(t), false, String(t));
});

test('needsWeb : actualité, versions, prix, météo, liens publics, recherche demandée → oui (accents et majuscules compris)', () => {
  for (const t of YES) assert.equal(needsWeb(t), true, t);
});

test('needsWeb : « sans chercher », « pas de recherche web », « don\'t search » priment sur le reste', () => {
  for (const t of REFUSED) assert.equal(needsWeb(t), false, t);
});

test('webFor : off → jamais ; Claude → toujours ; GPT en auto → seulement si besoin ; « toujours » → GPT compris', () => {
  assert.equal(webFor(false, { openai: true, need: true }), false);
  assert.equal(webFor(undefined, { openai: false }), false);
  assert.equal(webFor(true, { openai: false, need: false }), true);
  assert.equal(webFor(true, { openai: true, need: false }), false);
  assert.equal(webFor(true, { openai: true, need: true }), true);
  assert.equal(webFor(true, { auto: false, openai: true, need: false }), true);
  assert.equal(webFor(true, { auto: undefined, openai: true, need: false }), false, 'auto par défaut');
  assert.equal(webFor(true), true, 'sans précision : comme avant (Claude)');
});
