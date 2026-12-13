// Outils différés de l'app (ToolSearch) : la passerelle les charge en local avant d'envoyer la demande (src/gateway/toolsearch.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import './gateway-helpers.mjs';   // pose FS_CLI_HOME avant tout import de src/

const T = await import('../src/gateway/toolsearch.js');

// rappel tel que Claude Code 2.1.207 l'envoie (relevé le 13/12)
const REMINDER = `<system-reminder>
The following deferred tools are now available via ToolSearch. Their schemas are NOT loaded — calling them directly will fail with InputValidationError. Use ToolSearch with query "select:<name>[,<name>...]" to load tool schemas before calling them:
TodoWrite
WebFetch
mcp__Canva__generate-design
mcp__Canva__search-designs

The following MCP servers are still connecting — their tools (typically named mcp__<server>__*) are not yet available but will appear shortly:
deepwiki

If the user's request might be served by one of these servers, call ToolSearch.
</system-reminder>`;
const SEARCH = { name: 'ToolSearch', input_schema: { type: 'object', properties: { query: { type: 'string' }, max_results: { type: 'number' } }, required: ['query'] } };
const msgs = text => [{ role: 'user', content: [{ type: 'text', text }] }, { role: 'system', content: REMINDER }];

test('lecture du rappel : outils différés et serveurs encore en connexion', () => {
  assert.deepEqual(T.deferredInfo(msgs('x')), { tools: ['TodoWrite', 'WebFetch', 'mcp__Canva__generate-design', 'mcp__Canva__search-designs'], connecting: ['deepwiki'] });
  assert.deepEqual(T.deferredInfo([{ role: 'user', content: 'rien' }]), { tools: [], connecting: [] });
});

test('plan de recherche : connecteur nommé (différé ou en connexion), panneau des tâches, jamais deux fois ; rien sans ToolSearch', () => {
  const tools = [SEARCH, { name: 'Read' }];
  assert.deepEqual(T.searchPlan({ messages: msgs('x'), tools: [{ name: 'Read' }], text: 'avec canva' }), [], 'app sans ToolSearch : rien');
  assert.deepEqual(T.searchPlan({ messages: msgs('x'), tools, text: 'fais une affiche avec canva' }), [
    { key: 'app', query: 'select:TodoWrite', max: 1 },
    { key: 'mcp:Canva', query: 'select:mcp__Canva__generate-design,mcp__Canva__search-designs', max: 2 },
  ]);
  assert.deepEqual(T.searchPlan({ messages: msgs('x'), tools, text: 'avec deepwiki lis ce dépôt', done: ['app'] }), [{ key: 'mcp:deepwiki', query: '+deepwiki', max: 50 }], 'serveur en connexion : recherche par nom');
  assert.deepEqual(T.searchPlan({ messages: msgs('x'), tools, text: 'avec canva', done: ['app', 'mcp:Canva'] }), [], 'déjà cherché');
  assert.deepEqual(T.searchPlan({ messages: msgs('x'), tools: [...tools, { name: 'mcp__Canva__generate-design' }], text: 'avec canva', done: ['app'] }), [], 'déjà chargé');
  assert.deepEqual(T.searchPlan({ messages: msgs('x'), tools, text: 'avec canva', connectors: false }).map(p => p.key), ['app'], 'GPT : pas les connecteurs du PC');
});
