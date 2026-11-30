// Recherche web de l'app Claude en mode tiers (src/gateway/websearch.js) : entrée « serveur de recherche intégré » à clé, choix.
import test from 'node:test';
import assert from 'node:assert/strict';
import './gateway-helpers.mjs';   // pose FS_CLI_HOME avant tout import de src/

const W = await import('../src/gateway/websearch.js');

test('webSearchServer : Brave, Tavily, Exa avec leur en-tête de clé ; fs (France Student cherche) et off → aucune entrée ; jamais de fournisseur local (https exigé par l\'app)', () => {
  assert.deepEqual(W.webSearchServer({ provider: 'brave', key: 'BSA' }), { name: 'Recherche web (Brave Search)', server: 'websearch', provider: 'brave', headers: { 'X-Subscription-Token': 'BSA' } });
  assert.deepEqual(W.webSearchServer({ provider: 'tavily', key: 'tvly-1' }).headers, { Authorization: 'Bearer tvly-1' });
  assert.deepEqual(W.webSearchServer({ provider: 'exa', key: 'k' }).headers, { 'x-api-key': 'k' });
  assert.equal(W.webSearchServer('fs'), null);
  assert.equal(W.webSearchServer('off'), null);
  assert.equal(W.webSearchServer(undefined), null);
  assert.equal(W.webSearchServer({ provider: 'bing', key: 'k' }), null);
  assert.equal(W.webSearchServer({ provider: 'custom', customUrl: 'http://127.0.0.1:8787/websearch' }), null, 'l\'app refuse une adresse http : « customUrl: must use https »');
});

test('parseWebSearchChoice : fs, off, fournisseur:clé ; le reste refusé ; résumé lisible', () => {
  assert.equal(W.parseWebSearchChoice('fs'), 'fs');
  assert.equal(W.parseWebSearchChoice('France Student'), 'fs');
  assert.equal(W.parseWebSearchChoice('off'), 'off');
  assert.equal(W.parseWebSearchChoice('non'), 'off');
  assert.deepEqual(W.parseWebSearchChoice('tavily:tvly-abc'), { provider: 'tavily', key: 'tvly-abc' });
  assert.deepEqual(W.parseWebSearchChoice('Brave = BSAxyz'), { provider: 'brave', key: 'BSAxyz' });
  assert.equal(W.parseWebSearchChoice('google:k'), null);
  assert.equal(W.parseWebSearchChoice(''), null);
  assert.match(W.webSearchSummary('fs'), /par France Student dans la conversation/);
  assert.match(W.webSearchSummary({ provider: 'tavily', key: 'k' }), /Tavily \(ta clé\)/);
});
