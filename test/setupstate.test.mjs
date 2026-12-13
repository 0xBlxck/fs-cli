// Fenêtre « FS-CLI : installation » : état élément par élément (src/setupstate.js) et fenêtre Windows (src/setupgui.js).
// Rien sur le réseau, aucune fenêtre affichée.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';

const S = await import('../src/setupstate.js');
const G = await import('../src/setupgui.js');

const base = (over = {}) => ({
  version: '3.64.10', nodeVersion: '24.1.0',
  checkUpdate: async () => ({ newer: false, latest: '3.64.10' }),
  account: async () => ({ ok: true, token: true }),
  editors: async () => [{ name: 'VS Code', ext: true }],
  app: async () => ({ present: true, branchee: true, passerelle: true, modeles: 12, manquants: [] }),
  gpt: async () => ({ enabled: true, running: true, inscrits: 2, cloudflared: true }),
  ...over,
});
const byId = s => Object.fromEntries(s.items.map(i => [i.id, i]));

test('installation : tout en place → que des ✓, aucune action', async () => {
  const s = await S.collectState(base());
  assert.deepEqual(s.items.map(i => i.id), ['node', 'fscli', 'compte', 'editeurs', 'app', 'gpt']);
  assert.ok(s.items.every(i => i.etat === 'ok' && !i.action), JSON.stringify(s.items));
  assert.match(S.stateText(s), /✓ App Claude de bureau +branchée · passerelle OK · 12 modèles/);
});

test('installation : chaque manque a son action de FS-CLI (mise à jour, connexion dans un terminal, panneau, app, passerelle, modèles)', async () => {
  let s = byId(await S.collectState(base({
    nodeVersion: '18.19.0',
    checkUpdate: async () => ({ newer: true, latest: '3.65.0' }),
    account: async () => ({ ok: false, token: true }),
    editors: async () => [{ name: 'VS Code', ext: true }, { name: 'Cursor', ext: false }],
    app: async () => ({ present: true, branchee: false }),
    gpt: async () => ({ userOff: true }),
  })));
  assert.equal(s.node.etat, 'alerte');
  assert.match(s.node.detail, /il faut la version 20/);
  assert.deepEqual(s.fscli.action.args, ['update']);
  assert.deepEqual([s.compte.etat, s.compte.detail, s.compte.action.console], ['manque', 'session expirée ou refusée', true], 'connexion : questions dans un terminal');
  assert.deepEqual([s.editeurs.etat, s.editeurs.action.args], ['manque', ['--vscode']]);
  assert.match(s.editeurs.detail, /✓ VS Code {3}✗ Cursor/);
  assert.deepEqual(s.app.action.args, ['app-install']);
  assert.deepEqual([s.gpt.etat, s.gpt.action.args], ['off', ['connecteurs-gpt', 'on']]);

  s = byId(await S.collectState(base({ app: async () => ({ present: true, branchee: true, passerelle: false, modeles: 12 }) })));
  assert.deepEqual([s.app.etat, s.app.action.args], ['alerte', ['app-diagnostic', '--reparer']]);
  s = byId(await S.collectState(base({ app: async () => ({ present: true, branchee: true, passerelle: true, modeles: 12, manquants: ['GPT-7 Sol'] }) })));
  assert.deepEqual([s.app.etat, s.app.action.label], ['alerte', 'Ajouter']);
  assert.match(s.app.detail, /GPT-7 Sol/);
});

test('installation : éléments facultatifs absents (pas d’éditeur, pas d’app) → gris, sans action ; une vérification qui plante ne casse rien', async () => {
  const s = byId(await S.collectState(base({
    editors: async () => [], app: async () => ({ present: false }),
    checkUpdate: async () => { throw new Error('pas de réseau'); }, gpt: async () => { throw new Error('x'); },
  })));
  assert.deepEqual([s.editeurs.etat, s.app.etat], ['off', 'off']);
  assert.ok(!s.editeurs.action && !s.app.action);
  assert.match(s.fscli.detail, /non vérifiée/);
  assert.equal(s.gpt.etat, 'ok', 'connecteurs pas encore activés : ils se branchent seuls');
});

test('fenêtre Windows : script sans « ${ » ni accent mal encodé, analysé sans erreur par PowerShell', { skip: process.platform !== 'win32' }, async () => {
  assert.doesNotMatch(G.WIN_SETUP_SCRIPT, /\$\{/);
  assert.match(G.WIN_SETUP_SCRIPT, /Ce qui est installé sur ce PC/);
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fscli-gui-')), 'f.ps1');
  fs.writeFileSync(file, '\ufeff' + G.WIN_SETUP_SCRIPT);
  const { spawnSync } = await import('node:child_process');
  const r = spawnSync('powershell.exe', ['-NoProfile', '-Command',
    `$e = $null; $t = $null; [void][System.Management.Automation.Language.Parser]::ParseFile('${file.replace(/'/g, "''")}', [ref]$t, [ref]$e); $e.Count`], { encoding: 'utf8', timeout: 60000 });
  assert.equal(r.stdout.trim(), '0', r.stderr);
});

test('fenêtre Windows : lancée par PowerShell (-STA, script en -Command), avec Node et cli.js par l’environnement ; code de sortie rendu', async () => {
  const calls = [];
  const run = (cmd, args, opts) => { calls.push({ cmd, args, opts }); const c = new EventEmitter(); setImmediate(() => c.emit('exit', 0)); return c; };
  assert.equal(await G.openSetupWindow({ node: 'C:\\node.exe', cli: 'C:\\fs\\cli.js', run, env: {} }), 0);
  assert.equal(calls[0].cmd, 'powershell.exe');
  assert.deepEqual(calls[0].args.slice(0, 3), ['-NoProfile', '-STA', '-Command']);
  assert.equal(calls[0].opts.env.FSCLI_NODE, 'C:\\node.exe');
  assert.equal(calls[0].opts.env.FSCLI_CLI, 'C:\\fs\\cli.js');
  const fail = (cmd, args, opts) => { const c = new EventEmitter(); setImmediate(() => c.emit('error', new Error('absent'))); return c; };
  assert.equal(await G.openSetupWindow({ cli: 'x', run: fail, env: {} }), 1);
});

test('fenêtres Windows (installation, accord des connecteurs) : sorties en tuyaux et fenêtre leurre, sinon elles restaient invisibles (13/12)', async () => {
  const R = await import('../src/remotemcp.js');
  assert.deepEqual(R.WIN_STDIO, ['ignore', 'pipe', 'pipe']);
  for (const script of [G.WIN_SETUP_SCRIPT, R.WIN_CONFIRM_SCRIPT]) {
    assert.match(script, /Opacity = 0/, 'leurre transparent');
    assert.ok(script.indexOf('Opacity = 0') < script.indexOf('ShowDialog'), 'leurre affiché AVANT la vraie fenêtre');
  }
  const calls = [];
  const run = (cmd, args, opts) => { calls.push(opts); const c = new EventEmitter(); setImmediate(() => c.emit('exit', 0)); return c; };
  await G.openSetupWindow({ cli: 'x', run, env: {} });
  assert.deepEqual(calls[0].stdio, ['ignore', 'pipe', 'pipe']);
  assert.equal(calls[0].windowsHide, true);
});
