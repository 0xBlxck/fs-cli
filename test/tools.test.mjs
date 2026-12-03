// Outils : commandes dont un petit-fils garde les tubes, processus tués par un signal, fins de ligne et encodage conservés
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';

process.env.FS_CLI_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'fscli-tools-'));
const { TOOLS, runProc, formatProc, procDisplay, decodeText, hideConsoleLaunch } = await import('../src/tools.js');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fscli-tools-ws-'));
const ctx = { cwd: dir, undo: [], allowOverwrite: true };

test('commande finie dont un petit-fils garde les tubes (Start-Process -NoNewWindow, start /b, « & ») : l\'outil rend la main', async () => {
  // le processus lancé démarre un petit-fils qui hérite de sa sortie, puis se termine tout de suite
  const script = "const c = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'inherit' }); console.log('PETIT-FILS ' + c.pid); process.exit(0);";
  const t0 = Date.now();
  const r = await runProc({ file: process.execPath, args: ['-e', script], cwd: dir, timeoutMs: 60_000 });
  const pid = Number((r.out.match(/PETIT-FILS (\d+)/) || [])[1]);
  try { if (pid) process.kill(pid); } catch {}                         // nettoyage du petit-fils du test
  assert.ok(Date.now() - t0 < 10_000, `rendu après ${Date.now() - t0} ms`);
  assert.equal(r.code, 0); assert.ok(pid > 0, r.out);
});

test('Ctrl+C sur une commande : rendu au plus tard ~2 s après, même si des tubes restent ouverts', async () => {
  const ac = new AbortController();
  const t0 = Date.now();
  setTimeout(() => ac.abort(), 300);
  const r = await runProc({ file: process.execPath, args: ['-e', 'setTimeout(() => {}, 30000)'], cwd: dir, timeoutMs: 60_000, signal: ac.signal });
  assert.equal(r.aborted, true);
  assert.ok(Date.now() - t0 < 8000, `rendu après ${Date.now() - t0} ms`);
});

test('processus tué par un signal : « tué par SIGSEGV », jamais « code de sortie 0 »', async () => {
  const out = formatProc({ out: 'boum', code: null, signal: 'SIGSEGV' }, { timeoutS: 60 });
  assert.match(out, /\[tué par SIGSEGV\]/); assert.doesNotMatch(out, /code de sortie 0/);
  assert.equal(procDisplay({ code: null, signal: 'SIGKILL' }), 'tué par SIGKILL');
  assert.doesNotMatch(formatProc({ out: '', code: null, signal: null }, { timeoutS: 60 }), /code de sortie 0|aucune sortie, code 0/);
  assert.match(formatProc({ out: '', code: 2, signal: null }, { timeoutS: 60 }), /\[code de sortie 2\]/);
  if (process.platform !== 'win32') {
    const r = await runProc({ file: process.execPath, args: ['-e', "process.kill(process.pid, 'SIGSEGV')"], cwd: dir, timeoutMs: 30_000 });
    assert.equal(r.signal, 'SIGSEGV'); assert.match(formatProc(r, { timeoutS: 30 }), /tué par SIGSEGV/);
  }
});

test('Windows : Start-Process -NoNewWindow → fenêtre cachée (le processus ne garde plus les tubes)', () => {
  if (process.platform !== 'win32') return;
  assert.equal(hideConsoleLaunch('Start-Process node -ArgumentList "srv.js" -NoNewWindow; echo ok'), 'Start-Process node -ArgumentList "srv.js" -WindowStyle Hidden; echo ok');
  assert.equal(hideConsoleLaunch('cmd /c start /b node srv.js'), 'cmd /c start /b node srv.js');
});

test('edit_file, fins de ligne mixtes : old_text tel quel trouvé ; new_text prend les fins de ligne de la zone', async () => {
  const fp = path.join(dir, 'mixte.txt');
  fs.writeFileSync(fp, 'a\r\nb\r\nc\nd\ne\r\n');
  let r = await TOOLS.edit_file.run({ path: 'mixte.txt', old_string: 'c\nd', new_string: 'C\nD\nD2' }, ctx);
  assert.equal(r.ok, true, r.output);
  assert.equal(fs.readFileSync(fp, 'utf8'), 'a\r\nb\r\nC\nD\nD2\ne\r\n');
  r = await TOOLS.edit_file.run({ path: 'mixte.txt', old_string: 'a\nb', new_string: 'A\nB\nB2' }, ctx);   // zone en CRLF
  assert.equal(r.ok, true, r.output);
  assert.equal(fs.readFileSync(fp, 'utf8'), 'A\r\nB\r\nB2\r\nC\nD\nD2\ne\r\n');
});

test('write_file sur un fichier existant : CRLF, Latin-1 et UTF-16 conservés', async () => {
  const crlf = path.join(dir, 'w-crlf.txt');
  fs.writeFileSync(crlf, 'un\r\ndeux\r\n');
  assert.equal((await TOOLS.write_file.run({ path: 'w-crlf.txt', content: 'un\ndeux\ntrois\n' }, ctx)).ok, true);
  assert.equal(fs.readFileSync(crlf, 'utf8'), 'un\r\ndeux\r\ntrois\r\n');

  const lf = path.join(dir, 'w-lf.txt');
  fs.writeFileSync(lf, 'un\ndeux\r\n');                                  // pas entièrement CRLF : texte tel quel
  await TOOLS.write_file.run({ path: 'w-lf.txt', content: 'x\ny\n' }, ctx);
  assert.equal(fs.readFileSync(lf, 'utf8'), 'x\ny\n');

  const latin = path.join(dir, 'w-latin.csv');
  fs.writeFileSync(latin, Buffer.from('nom;ville\ncafé;Orléans\n', 'latin1'));
  await TOOLS.write_file.run({ path: 'w-latin.csv', content: 'nom;ville\ncrème;Nîmes\n' }, ctx);
  assert.equal(decodeText(fs.readFileSync(latin)).enc, 'latin1');
  assert.equal(fs.readFileSync(latin).toString('latin1'), 'nom;ville\ncrème;Nîmes\n');

  const u16 = path.join(dir, 'w-u16.txt');
  fs.writeFileSync(u16, Buffer.concat([Buffer.from([0xFF, 0xFE]), Buffer.from('été\r\n', 'utf16le')]));
  await TOOLS.write_file.run({ path: 'w-u16.txt', content: 'hiver\nprintemps\n' }, ctx);
  const d = decodeText(fs.readFileSync(u16));
  assert.equal(d.enc, 'utf16le'); assert.equal(d.text, 'hiver\r\nprintemps\r\n');

  const fresh = path.join(dir, 'w-neuf.txt');                             // nouveau fichier : UTF-8, texte tel quel
  await TOOLS.write_file.run({ path: 'w-neuf.txt', content: 'é\n' }, ctx);
  assert.equal(fs.readFileSync(fresh, 'utf8'), 'é\n');
});
