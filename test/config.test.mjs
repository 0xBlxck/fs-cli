// Réglages persistants : clés relues au démarrage, saveCfg qui ne piétine pas un autre processus, écritures atomiques
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const CONFIG = pathToFileURL(path.join(ROOT, 'src', 'config.js')).href;

/** exécute `code` dans un processus neuf (config.js lit le fichier au chargement) avec FS_CLI_HOME = home */
function run(home, code) {
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `import * as C from ${JSON.stringify(CONFIG)};\n${code}`],
    { env: { ...process.env, FS_CLI_HOME: home, FS_AGENT_ID: '' }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}
const tmpHome = () => fs.mkdtempSync(path.join(os.tmpdir(), 'fscli-cfg-'));

test('/intent off, /import off et l\'astuce VS Code « une seule fois » sont relus au lancement suivant', () => {
  const home = tmpHome();
  assert.equal(run(home, 'console.log(JSON.stringify([C.cfg.intents, C.cfg.importTools, C.cfg.vscodeTip]))'), '[true,true,false]');
  run(home, 'C.cfg.intents = false; C.cfg.importTools = false; C.cfg.vscodeTip = true; C.saveCfg();');
  assert.equal(run(home, 'console.log(JSON.stringify([C.cfg.intents, C.cfg.importTools, C.cfg.vscodeTip]))'), '[false,false,true]');
});

test('saveCfg n\'écrase pas les clés écrites entre-temps par un autre processus (passerelle, serveur MCP)', () => {
  const home = tmpHome();
  run(home, 'C.saveCfg();');                                               // fichier initial
  // processus A chargé AVANT l'écriture de B ; B écrit mcpChat ; A change ensuite le thème puis enregistre tout
  const out = run(home, `
    import fs from 'node:fs';
    const f = C.FILES.cfg;
    const other = JSON.parse(fs.readFileSync(f, 'utf8'));
    other.mcpChat = { id: 'abc', title: 'du MCP' }; other.cleEtrangere = 'gardée';
    fs.writeFileSync(f, JSON.stringify(other));
    C.cfg.theme = 'vert'; C.saveCfg();
    const disk = JSON.parse(fs.readFileSync(f, 'utf8'));
    console.log(JSON.stringify([disk.theme, disk.mcpChat && disk.mcpChat.id, disk.cleEtrangere]));
    console.log(fs.readdirSync(C.HOME_DIR).filter(n => n.endsWith('.tmp')).length);`);
  assert.deepEqual(out.split('\n'), ['["vert","abc","gardée"]', '0']);
});

test('sessions : écriture atomique, aucun fichier temporaire laissé', () => {
  const home = tmpHome();
  const out = run(home, `
    import fs from 'node:fs';
    C.upsertSession({ chatId: 'c1', title: 'un' }); C.upsertSession({ chatId: 'c2', title: 'deux' });
    C.markSessionsGone(['c1']);
    console.log(JSON.stringify(C.loadSessions().map(s => [s.chatId, !!s.gone])));
    console.log(fs.readdirSync(C.HOME_DIR).filter(n => n.endsWith('.tmp')).length);`);
  assert.deepEqual(out.split('\n'), ['[["c2",false],["c1",true]]', '0']);
});
