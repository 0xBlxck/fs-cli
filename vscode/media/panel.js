// Panneau de chat FS-CLI (webview). Reçoit les événements de « fs-cli --stdio » via l'extension.
// Tout texte venant du modèle ou des commandes est échappé : aucun HTML de l'extérieur n'est interprété.
(() => {
  'use strict';
  const vscode = acquireVsCodeApi();

  // ── utilitaires DOM ──
  const h = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const esc = s => String(s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const post = m => vscode.postMessage(m);
  // plateforme donnée par l'extension (sinon navigator.platform) : raccourcis Mac (Cmd) au lieu de Ctrl
  const PLAT = document.body.dataset.platform || (/^Mac/.test(navigator.platform) ? 'darwin' : /^Win/.test(navigator.platform) ? 'win32' : 'linux');
  const IS_MAC = PLAT === 'darwin';
  /** textes du CLI : raccourcis de l'éditeur traduits pour Mac (Ctrl+C / Ctrl+O du terminal restent tels quels) */
  const macKeys = t => !IS_MAC ? t : String(t ?? '')
    .replace(/Ctrl\+Maj\+P/g, 'Cmd+Maj+P').replace(/Ctrl\+Shift\+P/g, 'Cmd+Shift+P').replace(/Ctrl\+Alt\+([A-Z])\b/g, 'Cmd+Option+$1')
    .replace(/Win\+Maj\+S/g, 'Cmd+Ctrl+Maj+4').replace(/\b(Ctrl|Alt)\+V\b/g, 'Cmd+V');
  const ICON = {
    plus: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M8 3v10M3 8h10"/></svg>',
    slash: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><rect x="2.5" y="2.5" width="11" height="11" rx="2"/><path d="M9.8 5L6.2 11"/></svg>',
    send: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2"><path d="M8 13V3M3.5 7.5L8 3l4.5 4.5"/></svg>',
    stop: '<svg viewBox="0 0 16 16" fill="currentColor"><rect x="4" y="4" width="8" height="8" rx="1.5"/></svg>',
    hist: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><circle cx="8" cy="8" r="5.8"/><path d="M8 4.8V8l2.2 1.6"/></svg>',
    neu: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M13.5 8.5V13a1 1 0 01-1 1H3a1 1 0 01-1-1V3.5a1 1 0 011-1h4.5"/><path d="M11 2.5l2.5 2.5L8 10.5H5.5V8z"/></svg>',
    ctx: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.2" width="12" height="12"><rect x="2.5" y="4.5" width="8" height="9" rx="1"/><path d="M5.5 4.5V3a.5.5 0 01.5-.5h7a.5.5 0 01.5.5v8a.5.5 0 01-.5.5h-2.5"/></svg>',
  };
  const MODE_UI = { auto: '⚡ Auto', edits: '✎ Modifs auto', ask: '✋ Confirmer', plan: '◇ Plan', bypass: '⚠ Tout autoriser' };
  const CMD_DESC = {
    '/new': 'nouvelle conversation', '/resume': 'reprendre une conversation', '/model': 'changer de modèle', '/mode': 'changer de mode',
    '/goal': 'objectif : continuer jusqu’à ce que ce soit fait', '/plan': 'une demande en lecture seule', '/changes': 'fichiers modifiés : diff, annuler', '/rewind': 'revenir avant une demande', '/undo': 'annuler la dernière modification',
    '/usage': 'consommation du compte', '/context': 'taille du contexte', '/compact': 'résumer pour libérer du contexte', '/messages': 'réafficher les messages',
    '/team': 'plusieurs agents sur une tâche', '/compare': 'deux modèles, même question', '/navigateur': 'piloter le navigateur', '/mcp': 'serveurs MCP',
    '/skills': 'skills installés', '/remember': 'retenir une info', '/memory': 'mémoire', '/init': 'créer FSCLI.md', '/doctor': 'vérifier l\'installation',
    '/help': 'toutes les commandes', '/status': 'état de la session', '/web': 'recherche web on/off · auto (GPT seulement si utile) · toujours', '/copy': 'copier la dernière réponse', '/image': 'joindre une image',
    '/search': 'recherche web', '/fetch': 'lire une page web', '/history': 'conversations récentes', '/permissions': 'règles de sécurité', '/think': 'afficher le raisonnement',
  };

  // ── état ──
  const S = { models: [], modes: [], commands: [], status: {}, busy: false, ctx: null, ctxOn: true, ai: null, tool: null, explore: null, spin: null, tasks: [], tasksMin: false, menu: null, started: false };

  // ── structure ──
  const app = document.getElementById('app');
  const head = h('div', 'head');
  const title = h('div', 'title', 'FS-CLI');
  const btnHist = h('button', 'icon-btn'); btnHist.innerHTML = ICON.hist; btnHist.title = 'Conversations précédentes';
  const btnNew = h('button', 'icon-btn'); btnNew.innerHTML = ICON.neu; btnNew.title = 'Nouvelle conversation';
  const btnMcp = h('button', 'icon-btn'); btnMcp.innerHTML = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M6 2v3M10 2v3M4.5 5h7v2.5a3.5 3.5 0 01-7 0zM8 11v3"/></svg>'; btnMcp.title = 'Serveurs MCP';
  btnMcp.onclick = () => { if (!S.busy) post({ type: 'command', text: '/mcp' }); };
  const btnUse = h('button', 'icon-btn'); btnUse.innerHTML = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M2.5 13.5h11M4.5 11V8M8 11V4.5M11.5 11V6.5"/></svg>'; btnUse.title = 'Compte & consommation';
  btnUse.onclick = () => post({ type: 'command', text: '/usage' });     // même pendant une réponse : s'ouvre dans une fenêtre
  const btnAgents = h('button', 'icon-btn'); btnAgents.innerHTML = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><rect x="1.5" y="6" width="4" height="4" rx="1"/><rect x="10.5" y="1.5" width="4" height="3.5" rx="1"/><rect x="10.5" y="6.25" width="4" height="3.5" rx="1"/><rect x="10.5" y="11" width="4" height="3.5" rx="1"/><path d="M5.5 8h2.5M8 3.25v9.5M8 3.25h2.5M8 8h2.5M8 12.75h2.5"/></svg>'; btnAgents.title = 'Agents de l\'équipe';
  btnAgents.hidden = true; btnAgents.onclick = () => agOpen(null);
  const btnUpd = h('button', 'upd'); btnUpd.hidden = true; btnUpd.onclick = () => post({ type: 'command', text: '/update' });
  head.append(title, btnUpd, btnAgents, btnUse, btnMcp, btnHist, btnNew);
  const log = h('div', 'log');
  const tasksEl = h('div', 'tasks'); tasksEl.hidden = true;
  const composer = h('div', 'composer');
  const flash = h('div', 'flash'); flash.style.opacity = '0';
  const box = h('div', 'box');
  const ctxbar = h('div', 'ctxbar');
  const chip = h('div', 'chip'); chip.title = 'Joint au message — clic pour ne pas l\'envoyer';
  ctxbar.append(chip); ctxbar.hidden = true;
  const ta = h('textarea'); ta.rows = 1; ta.placeholder = 'Demande quelque chose à FS-CLI…  (/ pour les commandes)';
  const tools = h('div', 'tools');
  const bPlus = h('button', 'icon-btn'); bPlus.innerHTML = ICON.plus; bPlus.title = 'Joindre des fichiers ou images';
  const bSlash = h('button', 'icon-btn'); bSlash.innerHTML = ICON.slash; bSlash.title = 'Actions et réglages';
  const bModel = h('button', 'pill model', '…'); bModel.title = 'Modèle';
  const bMode = h('button', 'pill', MODE_UI.auto); bMode.title = 'Mode (Maj+Tab)';
  const bSend = h('button', 'send'); bSend.innerHTML = ICON.send; bSend.title = 'Envoyer (Entrée)';
  tools.append(bPlus, bSlash, bModel, h('div', 'spacer'), bMode, bSend);
  box.append(ctxbar, ta, tools);
  const foot = h('div', 'foot'); const footL = h('span', 'fdir'); const footR = h('span'); foot.append(footL, footR);
  footL.onclick = e => {                                               // changer à tout moment où l'IA travaille et où elle écrit
    e.stopPropagation();                                               // sinon le clic remonte et referme aussitôt le menu
    if (S.busy) return showFlash('attends la fin de la réponse');
    const st = S.status || {};
    const items = [
      { label: 'Changer de dossier de travail…', desc: st.cwd || '', act: () => post({ type: 'pickFolder', purpose: 'cwd' }) },
      { label: 'Écrire les fichiers dans un autre dossier…', desc: 'même hors du workspace', act: () => post({ type: 'pickFolder', purpose: 'target' }) },
    ];
    if (st.target) items.push({ label: 'Écrire de nouveau dans le dossier de travail', desc: 'oublier ' + st.target, act: () => post({ type: 'command', text: '/target clear' }) });
    openMenu(items, it => it.act());
  };
  composer.append(flash, box, foot);
  app.append(head, log, tasksEl, composer);

  // ── défilement : reste en bas si on y était ──
  let stick = true;
  // bouton « ↓ » : apparaît dès qu'on a remonté le fil ; un point signale du nouveau contenu arrivé entre-temps
  const bDown = h('button', 'to-bottom'); bDown.innerHTML = '<svg viewBox="0 0 16 16" width="14" height="14"><path d="M8 3v9M4 8.5 8 12.5l4-4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  bDown.title = 'Revenir en bas'; bDown.hidden = true;
  bDown.onclick = () => { stick = true; log.scrollTop = log.scrollHeight; bDown.hidden = true; bDown.classList.remove('fresh'); };
  composer.prepend(bDown);
  log.addEventListener('scroll', () => {
    stick = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
    bDown.hidden = stick;
    if (stick) bDown.classList.remove('fresh');
  });
  const toBottom = () => { if (stick) log.scrollTop = log.scrollHeight; else bDown.classList.add('fresh'); };
  const add = el => {
    if (!el._acts) { actsClose(); S.seq = []; }                        // autre chose que des actions (texte, question…) : le bloc d'actions se referme
    if (S.spin && S.spin.el.parentNode === log) log.insertBefore(el, S.spin.el); else log.append(el);
    welcomeOff(); toBottom(); return el;
  };

  // ── bloc d'actions repliable, comme Claude Code : les actions d'affilée (commandes, fichiers, lectures, réflexion) dans un
  // seul cadre ; pendant le travail, son titre dit ce qui se passe (« En train d'exécuter une commande · 2 min 58 s ») ;
  // une fois fini, il se replie en une ligne de résumé (« 2 fichiers modifiés, 1 commande · 3 min 06 s › ») ──
  S.seq = []; S.acts = null;
  function actLabel(ev) {
    const f = String(firstPath(ev.detail) || '').split(/[\\/]/).pop();
    switch (ev.name) {
      case 'shell': case 'python': return 'En train d’exécuter une commande';
      case 'edit_file': return `Modification de ${f}`;
      case 'write_file': return `Écriture de ${f}`;
      case 'read_file': return `Lecture de ${f}`;
      case 'list_dir': case 'grep': case 'glob': return 'Recherche dans les fichiers';
      case 'web_search': case 'fetch_url': return 'Recherche sur le web';
      default: return ev.tag === 'MCP' ? `Outil ${ev.label || 'MCP'}` : (ev.label || ev.name || 'Action en cours');
    }
  }
  function actsSummary(body) {
    const tools = [...body.querySelectorAll('.tool')];
    const n = k => tools.filter(k).length;
    const plural = (c, one, many) => `${c} ${c > 1 ? many : one}`;
    const parts = [];
    const mod = n(t => t.dataset.tool === 'edit_file' || (t.dataset.tool === 'write_file' && t.querySelector('b')?.textContent !== 'Créé'));
    const cre = n(t => t.dataset.tool === 'write_file' && t.querySelector('b')?.textContent === 'Créé');
    const cmd = n(t => t.dataset.tool === 'shell' || t.dataset.tool === 'python');
    const rd = n(t => ['read_file', 'list_dir', 'grep', 'glob'].includes(t.dataset.tool));
    const web = n(t => ['web_search', 'fetch_url'].includes(t.dataset.tool));
    const other = tools.length - mod - cre - cmd - rd - web;
    if (mod) parts.push(plural(mod, 'fichier modifié', 'fichiers modifiés'));
    if (cre) parts.push(plural(cre, 'fichier créé', 'fichiers créés'));
    if (cmd) parts.push(plural(cmd, 'commande', 'commandes'));
    if (rd) parts.push(plural(rd, 'lecture', 'lectures'));
    if (web) parts.push(plural(web, 'recherche web', 'recherches web'));
    if (other > 0) parts.push(plural(other, 'autre action', 'autres actions'));
    return { text: parts.join(', ') || 'Actions', errors: n(t => t.classList.contains('err')) };
  }
  function actsClose() {
    const g = S.acts; if (!g) return;
    S.acts = null;
    clearInterval(g.timer);
    g.el.classList.remove('running');
    const s = actsSummary(g.body);
    g.label.textContent = s.text;
    if (s.errors) g.label.append(h('span', 'acts-err', ` · ${s.errors} en échec`));
    const ms = Date.now() - g.t0;
    g.elapsed.textContent = ms >= 1000 ? dur(ms) : '';
    g.body.hidden = true; g.el.classList.remove('open');
  }
  /** une action (outil ou réflexion) : seule, elle va dans le fil ; dès la 2e d'affilée, toutes passent dans un bloc */
  function addAct(el, label) {
    el._acts = true;
    if (S.acts) { S.acts.body.append(el); if (label) S.acts.label.textContent = label; toBottom(); return el; }
    const prev = (S.seq || []).filter(x => x.isConnected && x.parentNode === log);
    const tools = prev.filter(x => x.classList.contains('tool')).length + (el.classList.contains('tool') ? 1 : 0);
    if (tools < 2) { add(el); S.seq.push(el); return el; }
    const g = { el: h('div', 'tl acts running open'), t0: (prev[0] && prev[0]._t0) || Date.now() };
    g.el._acts = true;
    const head = h('div', 'acts-h');
    const dots = h('span', 'dots'); for (let i = 0; i < 4; i++) dots.append(h('i'));
    g.label = h('span', 'acts-l', label || 'Actions en cours');
    g.elapsed = h('span', 'el');
    head.append(dots, g.label, g.elapsed, h('span', 'chev', '›'));
    g.body = h('div', 'acts-b');
    head.onclick = () => { g.body.hidden = !g.body.hidden; g.el.classList.toggle('open', !g.body.hidden); toBottom(); };
    g.el.append(head, g.body);
    log.insertBefore(g.el, prev[0]);
    for (const x of prev) g.body.append(x);
    g.body.append(el);
    g.timer = setInterval(() => { g.elapsed.textContent = dur(Date.now() - g.t0); }, 1000);
    g.elapsed.textContent = dur(Date.now() - g.t0);
    S.acts = g; S.seq = [];
    toBottom();
    return el;
  }

  // ── accueil ──
  let welcome = null;
  function showWelcome() {
    log.textContent = ''; welcome = h('div', 'welcome');
    welcome.innerHTML = '<h1>FS-CLI</h1><div>L\'agent France Student AI dans ton éditeur. Il lit et modifie ton projet ; tu valides ce qui est sensible.</div>';
    const logo = h('img', 'logo'); logo.src = document.body.dataset.logo || ''; logo.alt = 'France Student'; welcome.prepend(logo);
    const tips = h('div', 'tips');
    for (const [t, d] of [['Explique-moi ce projet', 'il lit les fichiers et résume'], ['Corrige les erreurs de ce fichier', 'sélectionne du code : il est joint au message'], ['/plan ajoute une page de contact', 'il propose un plan avant de toucher aux fichiers']]) {
      const tip = h('div', 'tip', t); tip.append(h('small', null, d));
      tip.onclick = () => { ta.value = t; autosize(); ta.focus(); };
      tips.append(tip);
    }
    welcome.append(tips);
    if (S.whatsNew && S.whatsNew.length) {                              // « Quoi de neuf », comme l'accueil de Claude Code
      const news = h('div', 'news');
      news.append(h('div', 'nh', 'Quoi de neuf' + (S.version ? ' · v' + S.version : '')));
      const ul = h('ul');
      for (const n of S.whatsNew.slice(0, 3)) ul.append(h('li', null, String(n.text || '')));
      news.append(ul);
      const more = h('div', 'nmore', '/nouveautes pour tout voir'); more.onclick = () => post({ type: 'command', text: '/nouveautes' });
      news.append(more);
      welcome.append(news);
    }
    log.append(welcome);
  }
  function welcomeOff() { if (welcome) { welcome.remove(); welcome = null; } }

  // ── markdown (sous-ensemble GFM), toujours échappé ──
  // « Copier » relit le code dans le DOM (textContent) : rien n'est gardé à côté, donc rien ne s'accumule à chaque image du flux
  function inline(src) {
    const keep = [];
    const stash = html => `\u0000${keep.push(html) - 1}\u0000`;
    let s = String(src).replace(/`([^`\n]+)`/g, (_, code) => {
      const isPath = /^[\w./\\:-]+\.[A-Za-z0-9]{1,8}(:\d+)?$/.test(code) && /[/\\.]/.test(code);
      return stash(isPath ? `<code><a data-path="${esc(code)}">${esc(code)}</a></code>` : `<code>${esc(code)}</code>`);
    });
    // formules LaTeX (\( … \), $ … $) → texte Unicode (media/latex.js), à l'abri des règles d'italique
    if (window.FsLatex) s = window.FsLatex.replaceMath(s, (t, block) => stash(`<span class="${block ? 'math math-block' : 'math'}">${esc(t)}</span>`));
    s = s.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, t, u) => stash(`<a data-url="${esc(u)}" title="${esc(u)}">${esc(t)}</a>`));
    s = s.replace(/https?:\/\/[^\s<>()"']+[^\s<>()"'.,;:!?]/g, u => stash(`<a data-url="${esc(u)}">${esc(u)}</a>`));
    s = esc(s);
    s = s.replace(/\*\*([^*\n]+?)\*\*|__([^_\n]+?)__/g, (_, a, b) => `<strong>${a || b}</strong>`);
    s = s.replace(/(^|[^*\w])\*([^*\n]+?)\*(?!\w)/g, '$1<em>$2</em>').replace(/(^|[^_\w])_([^_\n]+?)_(?!\w)/g, '$1<em>$2</em>');
    s = s.replace(/~~([^~\n]+?)~~/g, '<del>$1</del>');
    return s.replace(/\u0000(\d+)\u0000/g, (_, i) => keep[+i]);
  }
  function md(src, streaming) {
    const L = String(src).replace(/\r/g, '').split('\n');
    let out = '', para = [], i = 0;
    const flush = () => { if (para.length) { out += `<p>${para.map(inline).join('<br>')}</p>`; para = []; } };
    while (i < L.length) {
      const l = L[i];
      const fence = l.match(/^\s*(`{3,}|~{3,})\s*([^\s`]*)\s*(.*)$/);
      if (fence) {
        flush();
        const tick = fence[1], body = []; i++;
        while (i < L.length && !(L[i].trim().startsWith(tick[0].repeat(tick.length)) && /^\s*[`~]+\s*$/.test(L[i]))) body.push(L[i++]);
        const closed = i < L.length; i++;
        const name = [fence[2], fence[3]].filter(Boolean).join(' ');
        out += `<div class="code"><div class="bar"><span>${esc(name || 'code')}</span><button data-copy="1">Copier</button></div><pre><code>${esc(body.join('\n'))}${!closed && streaming ? '' : ''}</code></pre></div>`;
        continue;
      }
      const mathEnd = window.FsLatex && window.FsLatex.mathBlockStart(l);
      if (mathEnd) {                                   // formule sur plusieurs lignes (\[ … \] ou $$ … $$)
        flush();
        const body = [l.trim().slice(2)]; i++;
        while (i < L.length && !L[i].includes(mathEnd)) body.push(L[i++]);
        if (i < L.length) { body.push(L[i].slice(0, L[i].indexOf(mathEnd))); i++; }
        out += `<div class="math math-block">${esc(window.FsLatex.latexToText(body.join('\n')))}</div>`;
        continue;
      }
      let m;
      if ((m = l.match(/^(#{1,6})\s+(.*)$/))) { flush(); const n = Math.min(4, m[1].length); out += `<h${n}>${inline(m[2])}</h${n}>`; i++; continue; }
      if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(l)) { flush(); out += '<hr>'; i++; continue; }
      if (/^\s*>/.test(l)) { flush(); const q = []; while (i < L.length && /^\s*>/.test(L[i])) q.push(L[i++].replace(/^\s*>\s?/, '')); out += `<blockquote>${md(q.join('\n'))}</blockquote>`; continue; }
      if (l.includes('|') && i + 1 < L.length && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(L[i + 1])) {
        flush();
        const cells = r => r.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(x => x.trim());
        const hd = cells(l); i += 2;
        let t = '<table><thead><tr>' + hd.map(x => `<th>${inline(x)}</th>`).join('') + '</tr></thead><tbody>';
        while (i < L.length && L[i].includes('|') && L[i].trim()) { t += '<tr>' + cells(L[i]).map(x => `<td>${inline(x)}</td>`).join('') + '</tr>'; i++; }
        out += t + '</tbody></table>'; continue;
      }
      if (/^\s*([-*+]|\d+[.)])\s+/.test(l)) {
        flush();
        const items = [];
        while (i < L.length) {
          const mm = L[i].match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
          if (mm) { items.push({ ind: mm[1].replace(/\t/g, '    ').length, ord: /\d/.test(mm[2]), text: mm[3] }); i++; continue; }
          if (L[i].trim() && /^\s{2,}/.test(L[i]) && items.length) { items[items.length - 1].text += '\n' + L[i].trim(); i++; continue; }
          break;
        }
        const stack = [];
        // liste de tâches du modèle ([ ] à faire, [~] / [>] / [-] en cours, [x] fait) : carte façon Claude Code
        // (cercle pointillé, roue qui tourne, coche) ; avant, « [~] » s'affichait tel quel
        const TASK_RE = /^\[([ xX~>-])\]\s+(.*)$/s;
        const card = items.length > 0 && items.every(it => TASK_RE.test(it.text));
        for (const it of items) {
          while (stack.length && it.ind < stack[stack.length - 1].ind) out += `</li></${stack.pop().tag}>`;
          const top = stack[stack.length - 1];
          if (!top || it.ind > top.ind) { const tag = it.ord && !card ? 'ol' : 'ul'; stack.push({ ind: it.ind, tag }); out += card ? `<${tag} class="task-card">` : `<${tag}>`; }
          else out += '</li>';
          const task = it.text.match(TASK_RE);
          const st = task ? (/[xX]/.test(task[1]) ? 'done' : task[1] === ' ' ? 'todo' : 'doing') : '';
          out += task ? `<li class="task tk ${st}"><span class="ic ${st}"></span><span class="tx">${inline(task[2])}</span>` : `<li>${it.text.split('\n').map(inline).join('<br>')}`;
        }
        while (stack.length) out += `</li></${stack.pop().tag}>`;
        continue;
      }
      if (!l.trim()) { flush(); i++; continue; }
      para.push(l); i++;
    }
    flush();
    return out;
  }

  // ── ANSI (lignes d'information du CLI) → DOM, couleurs via CSSOM (aucun style en ligne) ──
  const BASIC = ['#555', '#f06969', '#3fb950', '#d29922', '#58a6ff', '#bc8cff', '#39c5cf', '#ccc'];
  function ansi(text) {
    const frag = document.createDocumentFragment();
    let st = {};
    const re = /\x1b\[([0-9;]*)m/g; let last = 0, m;
    const emit = s => { if (!s) return; const sp = h('span', [st.b && 'b', st.i && 'i', st.s && 's', st.d && 'd'].filter(Boolean).join(' ') || null, s); if (st.fg) sp.style.color = st.fg; if (st.bg) sp.style.background = st.bg; frag.append(sp); };
    while ((m = re.exec(text))) {
      emit(text.slice(last, m.index)); last = re.lastIndex;
      const p = m[1] ? m[1].split(';').map(Number) : [0];
      for (let k = 0; k < p.length; k++) {
        const v = p[k];
        if (v === 0) st = {}; else if (v === 1) st.b = 1; else if (v === 2) st.d = 1; else if (v === 3) st.i = 1; else if (v === 9) st.s = 1;
        else if (v === 22) { st.b = 0; st.d = 0; } else if (v === 23) st.i = 0; else if (v === 29) st.s = 0; else if (v === 39) st.fg = null; else if (v === 49) st.bg = null;
        else if ((v === 38 || v === 48) && p[k + 1] === 2) { const col = `rgb(${p[k + 2]},${p[k + 3]},${p[k + 4]})`; if (v === 38) st.fg = col; else st.bg = col; k += 4; }
        else if ((v === 38 || v === 48) && p[k + 1] === 5) k += 2;
        else if (v >= 30 && v <= 37) st.fg = BASIC[v - 30]; else if (v >= 90 && v <= 97) st.fg = BASIC[v - 90];
      }
    }
    emit(text.slice(last).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, ''));
    return frag;
  }

  // ── réponse du modèle (flux) ──
  let raf = 0, rafSlow = false;                                         // rafSlow : rendu programmé par setTimeout (longue réponse)
  const SLOW_RENDER = 20000;                                           // au-delà, le markdown entier n'est ré-analysé que ~10 fois par seconde
  function cancelRender() { if (raf) { if (rafSlow) clearTimeout(raf); else cancelAnimationFrame(raf); raf = 0; } }
  function renderAI(final) {
    raf = 0;
    if (!S.ai) return;
    S.ai.el.innerHTML = md(S.ai.text, !final) || '';
    if (!final) S.ai.el.classList.add('cursor'); else S.ai.el.classList.remove('cursor');
    toBottom();
  }
  function aiText(delta) {
    thinkEnd();
    if (!S.ai) { S.ai = { el: add(h('div', 'tl msg-ai')), text: '' }; S.tool = null; }
    S.ai.text += delta;
    if (raf) return;
    rafSlow = S.ai.text.length > SLOW_RENDER;
    raf = rafSlow ? setTimeout(() => renderAI(false), 100) : requestAnimationFrame(() => renderAI(false));
  }
  function aiEnd() {
    if (!S.ai) return;
    cancelRender();
    if (!S.ai.text.trim()) S.ai.el.remove(); else { renderAI(true); S.ai.el.dataset.md = S.ai.text; keepLastTaskCard(S.ai.el, S.ai.text); }
    S.ai = null;
  }
  // bouton « Copier » d'une réponse : un seul bouton, posé sur la réponse survolée (il copie le texte d'origine, mise en forme comprise)
  const bCopyMsg = h('button', 'msg-copy', 'Copier'); bCopyMsg.title = 'Copier cette réponse';
  bCopyMsg.onclick = e => {
    e.stopPropagation();
    post({ type: 'copy', text: bCopyMsg.parentNode?.dataset?.md || '' });
    bCopyMsg.textContent = 'Copié ✓'; setTimeout(() => { bCopyMsg.textContent = 'Copier'; }, 1500);
  };
  log.addEventListener('mouseover', e => {
    const m = e.target?.closest?.('.msg-ai');
    if (m && m.dataset.md && !m.classList.contains('cursor') && bCopyMsg.parentNode !== m) m.append(bCopyMsg);
  });
  /** fin de tâche (« 4 min 46 s · 3 outils · 4 requêtes · 219.2k↑ 2.2k↓ tok · ctx 21% · budget 89 % ») → pastilles */
  function turnStats(line) {
    const el = h('div', 'turn-stats');
    const parts = String(line).split(/\s+·\s+/).map(s => s.trim()).filter(Boolean);
    parts.forEach((p, i) => {
      let cls = 'ts', text = p, title = '';
      const ctx = p.match(/^ctx (\d+)\s*%$/), bud = p.match(/^budget ([\d.,]+)\s*%$/), tok = /tok$/.test(p);
      if (i === 0) { cls += ' time'; title = 'Durée de la tâche'; }
      else if (ctx) { const n = Number(ctx[1]); cls += n >= 80 ? ' err' : n >= 60 ? ' warn' : ''; text = `contexte ${n} %`; title = 'Mémoire de la conversation utilisée'; }
      else if (bud) { const n = parseFloat(bud[1].replace(',', '.')); cls += n <= 10 ? ' err' : n <= 25 ? ' warn' : ''; title = 'Budget de messages restant sur cette conversation'; }
      else if (tok) { text = p.replace(/\s*tok$/, '').replace(/\./g, ','); title = 'Tokens : ↑ lus par le modèle, ↓ écrits par le modèle'; }
      else if (/outils?$/.test(p)) text = p.replace(/outils?$/, m => (m === 'outil' ? 'action' : 'actions'));
      const s = h('span', cls, text); if (title) s.title = title;
      el.append(s);
    });
    add(el);
  }
  /** ligne de /goal → bandeau : bleu (objectif, vérification), vert (atteint), orange (en pause, impossible) */
  function goalLine(text) {
    const kind = /^Objectif atteint/.test(text) ? 'ok' : /^(Objectif impossible|objectif en pause|pas atteint|le modèle ne dit pas|vérification)/i.test(text) ? 'warn' : 'info';
    const el = h('div', 'goal-line ' + kind);
    el.append(h('span', 'gi', kind === 'ok' ? '✓' : '🎯'), h('span', 'gt', macKeys(text)));
    add(el);
  }
  /** erreur du CLI : carte rouge lisible (le message entier, qui dit quoi faire), plus une ligne grise perdue dans le fil */
  function errorCard(message) {
    const el = h('div', 'tl err errcard');
    el.append(h('b', null, 'Erreur'), h('div', 'em', macKeys(message)));
    add(el);
  }
  /** nouvelle liste de tâches : elle REMPLACE celle d'avant dans la même demande (une seule liste à jour, comme Claude Code) ;
   *  le message d'avant est réaffiché sans ses lignes de tâches, ou retiré s'il ne contenait qu'elles */
  const TASK_LINE = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+\[[ xX~>-]\][ \t]+.*(?:\n|$)/gm;
  /** blocs de lignes de tâches d'un texte (une liste = lignes de tâches consécutives, lignes vides permises) */
  function taskBlocks(text) {
    const lines = String(text).split('\n'), blocks = [];
    let cur = null;
    lines.forEach((l, i) => {
      const m = l.match(/^[ \t]*(?:[-*+]|\d+[.)])[ \t]+\[[ xX~>-]\][ \t]+(.*)$/);
      if (m) {
        const key = m[1].trim().toLowerCase();
        if (cur && cur.seen.has(key)) cur = null;                 // la même étape revient : c'est la liste mise à jour, pas la suite
        if (!cur) blocks.push(cur = { from: i, to: i, seen: new Set() });
        cur.to = i; cur.seen.add(key);
      } else if (l.trim()) cur = null;
    });
    return { lines, blocks };
  }
  const TASK_ITEM = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+\[([ xX~>-])\][ \t]+(.*)$/;
  /** liste à jour = ancienne liste, statuts mis à jour par la nouvelle, étapes nouvelles à la fin
   *  (GPT ne réécrit souvent que les étapes qui changent : « [x] B, [~] C » sans A → A doit rester affichée) */
  const taskWords = s => String(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').split(/[^a-z0-9]+/).filter(w => w.length > 2);
  /** même étape reformulée (« Tester … et inspecter les captures » → « Tester … et vérifier les captures ») */
  function sameTask(a, b) {
    if (a.key === b.key) return true;
    const A = taskWords(a.text), B = taskWords(b.text);
    if (A.length < 2 || B.length < 2) return false;
    const common = A.filter(w => B.includes(w)).length;
    return A.slice(0, 2).join(' ') === B.slice(0, 2).join(' ') && common / Math.max(A.length, B.length) >= 0.6;
  }
  function mergeTasks(old, upd) {
    const out = old.map(t => ({ ...t }));
    let lastDone = -1;
    for (const t of upd) {
      let i = out.findIndex(o => o.key === t.key);
      if (i < 0) i = out.findIndex(o => sameTask(o, t));
      if (i >= 0) Object.assign(out[i], { mark: t.mark, text: t.text, key: t.key });   // reformulée : le nouveau texte remplace l'ancien
      else { out.push({ ...t }); i = out.length - 1; }
      if (/[xX]/.test(t.mark)) lastDone = Math.max(lastDone, i);
    }
    // une étape cochée → celles d'avant aussi (vu : GPT ne recoche pas les premières, la carte finissait à moitié vide)
    for (let i = 0; i < lastDone; i++) if (!/[xX-]/.test(out[i].mark)) out[i].mark = 'x';
    return out;
  }
  function keepLastTaskCard(el, text) {
    if (!/class="task-card"/.test(el.innerHTML)) return;
    // liste précédente de la même demande (déjà fusionnée)
    let prevList = [];
    for (let p = el.previousElementSibling; p && !p.classList.contains('msg-user'); p = p.previousElementSibling) {
      if (p.dataset.tasklist) { try { prevList = JSON.parse(p.dataset.tasklist); } catch {} break; }
    }
    // une seule liste par message, fusionnée avec les précédentes ; elle prend la place de la dernière liste écrite
    const { lines, blocks } = taskBlocks(text);
    let list = prevList;
    for (const b of blocks) list = mergeTasks(list, lines.slice(b.from, b.to + 1).map(l => l.match(TASK_ITEM)).filter(Boolean)
      .map(m => ({ mark: m[1], text: m[2].trim(), key: m[2].trim().toLowerCase() })));
    if (blocks.length) {
      const last = blocks.at(-1), drop = new Set(blocks.flatMap(b => Array.from({ length: b.to - b.from + 1 }, (_, k) => b.from + k)));
      const merged = list.map(t => `- [${t.mark}] ${t.text}`);
      const next = lines.flatMap((l, i) => (i === last.from ? merged : drop.has(i) ? [] : [l])).join('\n').replace(/\n{3,}/g, '\n\n');
      if (next !== text) { text = next; el.innerHTML = md(text, false) || ''; }
    }
    el.dataset.md = text; el.dataset.tasks = '1'; el.dataset.tasklist = JSON.stringify(list);
    for (let prev = el.previousElementSibling; prev && !prev.classList.contains('msg-user'); ) {
      const before = prev.previousElementSibling;
      if (prev.dataset.tasks && prev.dataset.md != null) {
        const rest = prev.dataset.md.replace(TASK_LINE, '').replace(/\n{3,}/g, '\n\n').trim();
        if (!rest) prev.remove();
        else { prev.innerHTML = md(rest, false) || ''; prev.dataset.md = rest; delete prev.dataset.tasks; }
      }
      prev = before;
    }
  }

  // ── actions de l'agent : style « fil » (puce + nom de l'outil en gras + boîte IN / OUT), comme Claude Code ──
  const TOOL_NAME = { python: 'Python', read_file: 'Read', write_file: 'Write', edit_file: 'Edit', list_dir: 'List', grep: 'Grep', glob: 'Glob', fetch_url: 'Fetch', web_search: 'Search' };
  const PATH_TOOLS = new Set(['read_file', 'write_file', 'edit_file', 'list_dir']);
  const IN_TOOLS = new Set(['shell', 'python']);
  function firstPath(detail) { const m = String(detail || '').match(/^"([^"]+)"|^(\S+)/); return m ? (m[1] || m[2]) : ''; }
  function shellName() { const s = String(S.shell || ''); return /powershell|pwsh/i.test(s) ? 'PowerShell' : /bash|zsh|sh\b/i.test(s) ? 'Bash' : /cmd/i.test(s) ? 'Cmd' : 'Shell'; }
  function lastContent() { let el = log.lastElementChild; if (S.spin && el === S.spin.el) el = el.previousElementSibling; return el; }

  /** boîte IN / OUT : texte replié sur 3 lignes avec fondu, clic pour tout voir */
  function ioBox(t) {
    if (!t.box) { t.box = h('div', 'io'); t.el.append(t.box); }
    return t.box;
  }
  function ioRow(t, kind) {
    const box = ioBox(t);
    let row = box.querySelector(`.io-row.${kind}`);
    if (!row) {
      row = h('div', 'io-row ' + kind);
      const pre = h('pre', 'io-text');
      row.append(h('span', 'io-k', kind === 'in' ? 'IN' : 'OUT'), pre);
      row.onclick = () => { if (pre.scrollHeight > pre.clientHeight + 2 || row.classList.contains('open')) row.classList.toggle('open'); };
      if (kind === 'in') box.prepend(row); else box.append(row);
    }
    return row;
  }
  function setIo(t, kind, text, { append = false, error = false } = {}) {
    const row = ioRow(t, kind), pre = row.querySelector('pre');
    if (append) pre.textContent += (pre.textContent ? '\n' : '') + text; else pre.textContent = text;
    if (error) row.classList.add('error');
    row.classList.toggle('long', pre.textContent.split('\n').length > 3 || pre.textContent.length > 400);
    // sortie en direct : le cadre replié montre les DERNIÈRES lignes (la progression), pas les premières (vu : un rendu de
    // 10 min dont l'avancement restait caché sous la 1re ligne ; l'utilisateur, croyant tout bloqué, l'a arrêté)
    if (append) { row.classList.add('live'); pre.scrollTop = pre.scrollHeight; }
    toBottom();
  }

  /** durée lisible : « 12 s », « 2 min 58 s » */
  const dur = ms => { const s = Math.max(0, Math.round(ms / 1000)); return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`; };
  // fichiers : une ligne compacte façon Claude Code (« Modification real_lib.py » puis « Modifié real_lib.py +135 −8 › »)
  const EDIT_RUNNING = { write_file: 'Écriture en cours', edit_file: 'Modification' };

  function toolStart(ev) {
    aiEnd(); thinkEnd();
    const el = h('div', 'tl tool running');
    const head = h('div', 'th');
    const mcp = ev.tag === 'MCP';
    const name = mcp ? 'MCP' : ev.name === 'shell' ? shellName() : (EDIT_RUNNING[ev.name] || TOOL_NAME[ev.name] || ev.label || ev.name);
    if (EDIT_RUNNING[ev.name]) el.classList.add('editrow');
    head.append(h('b', null, name));
    const p = PATH_TOOLS.has(ev.name) ? firstPath(ev.detail) : '';
    if (p) {
      const a = h('a', 'tp', p); a.title = 'Ouvrir ' + p;
      a.onclick = e => { e.stopPropagation(); post({ type: 'openFile', path: p }); };
      head.append(' ', a);
      const rest = String(ev.detail || '').slice(String(ev.detail || '').indexOf(p) + p.length).trim();
      if (rest) head.append(' ', h('span', 'td', rest));
    } else if (mcp) head.append(' ', h('span', 'td', ev.label));
    else if (!IN_TOOLS.has(ev.name) && ev.detail) head.append(' ', h('span', 'td', ev.detail));
    el.append(head);
    const t = { el, head, name: ev.name, path: p, box: null, t0: Date.now(), timer: 0 };
    // temps écoulé en direct (« 2 min 58 s ») : on voit que ça travaille, même sans sortie (vu : rendu arrêté faute de signe de vie)
    const elapsed = h('span', 'el');
    head.append(elapsed);
    t.elapsed = elapsed;
    t.timer = setInterval(() => { const ms = Date.now() - t.t0; if (ms >= 2000) elapsed.textContent = dur(ms); }, 1000);
    S.tool = t;
    el.dataset.tool = ev.name; el._t0 = t.t0;
    addAct(el, actLabel(ev));
    const input = mcp ? ev.detail : IN_TOOLS.has(ev.name) ? (ev.raw || ev.detail) : '';
    if (input) setIo(t, 'in', input);
  }
  function toolOut(text, error, append) {
    const t = S.tool;
    if (!t) { const p = h('div', 'print'); p.textContent = text; add(p); return; }
    const row = t.box?.querySelector('.io-row.out');
    if (!append && row && row.querySelector('pre').textContent && !error) return;     // sortie déjà affichée en direct
    setIo(t, 'out', text, { append, error });
  }
  function toolDone(ok) {
    const t = S.tool; if (!t) return;
    t.el.classList.remove('running'); t.el.classList.add(ok ? 'ok' : 'err');
    clearInterval(t.timer);
    if (t.elapsed) { const ms = Date.now() - t.t0; t.elapsed.textContent = ms >= 3000 ? dur(ms) : ''; }   // durée gardée pour les actions longues
  }
  function note(text, kind) {
    const t = S.tool;
    if (t && t.box && !t.box.querySelector('.io-row.out') && kind !== 'red' && kind !== 'yellow' && IN_TOOLS.has(t.name)) { setIo(t, 'out', text); return; }
    if (t && (kind === 'dim' || !kind) && !IN_TOOLS.has(t.name)) { t.el.querySelector('.th').append(' ', h('span', 'td', '· ' + text)); return; }
    text = macKeys(text);
    const n = h('div', 'tnote ' + (kind || ''), text);
    if (t) { t.el.append(n); toBottom(); } else { const w = h('div', 'tl'); w.append(n); add(w); }
  }
  function diff(ev) {
    const t = S.tool;
    const d = h('div', 'diff');
    const dh = h('div', 'dh');
    dh.append(h('span', 'a', `+${ev.added}`), ' ', h('span', 'r', `−${ev.removed}`));
    if (t && t.path) { const a = h('a', null, 'ouvrir le diff dans l\'éditeur'); a.onclick = () => post({ type: 'openDiff', path: t.path }); dh.append(h('span', 'sp'), a); }
    const body = h('div', 'body');
    for (const l of ev.lines || []) {
      if (!l) { body.append(h('div', 'gap', '⋮')); continue; }
      const row = h('div', 'l' + (l.t === '+' ? ' add' : l.t === '-' ? ' del' : ''));
      row.append(h('span', 'n', String(l.n ?? '')), h('span', 's', l.t === ' ' ? '' : l.t), h('span', null, l.line));
      body.append(row);
    }
    d.append(dh, body);
    // écriture / modification : « Créé lookdev_nuit.py +43 › » ou « Modifié real_lib.py +135 −8 › » ; le diff se déplie au clic
    if (t && EDIT_RUNNING[t.name] && t.head) {
      const created = t.name === 'write_file' && !ev.removed && (ev.lines || []).every(l => !l || l.t === '+');
      t.head.querySelector('b').textContent = created ? 'Créé' : 'Modifié';
      const cnt = h('span', 'cnt');
      if (ev.added) cnt.append(h('span', 'a', `+${ev.added}`));
      if (ev.removed) cnt.append(h('span', 'r', `−${ev.removed}`));
      t.head.insertBefore(cnt, t.elapsed || null);
      t.head.append(h('span', 'chev', '›'));
      d.hidden = true;
      t.head.onclick = () => { d.hidden = !d.hidden; t.el.classList.toggle('open', !d.hidden); toBottom(); };
    }
    if (t) { t.el.append(d); toBottom(); } else { const w = h('div', 'tl'); w.append(d); add(w); }
  }

  // ── raisonnement du modèle : « Thinking… » puis « Thought for 12s » (clic pour le lire) ──
  function thinking(delta) {
    if (!S.think) {
      aiEnd();
      const el = h('div', 'tl think running');
      const head = h('div', 'th'); const lab = h('span', null, 'Thinking…');
      head.append(lab);
      const body = h('pre', 'think-body'); body.hidden = true;
      head.onclick = () => { body.hidden = !body.hidden; toBottom(); };
      el.append(head, body);
      S.think = { el, lab, body, t0: Date.now() };
      addAct(el, null);                                                  // réflexion entre deux actions : dans le même bloc
    }
    S.think.body.textContent += delta;
  }
  function thinkEnd() {
    const k = S.think; if (!k) return;
    S.think = null;
    k.el.classList.remove('running');
    const s = Math.max(1, Math.round((Date.now() - k.t0) / 1000));
    k.lab.textContent = `Thought for ${s}s`;
  }

  function endExplore() { thinkEnd(); }

  // ── bilan des fichiers ──
  function changes(files) {
    aiEnd(); endExplore();
    const el = h('div', 'tl ok changes');
    const add_ = files.reduce((n, f) => n + (f.added || 0), 0), rem = files.reduce((n, f) => n + (f.removed || 0), 0);
    const ch = h('div', 'ch'); ch.append(h('span', null, `Fichiers modifiés · ${files.length}`), h('span', 'a', add_ ? `+${add_}` : ''), h('span', 'r', rem ? `−${rem}` : ''));
    el.append(ch);
    for (const f of files) {
      const row = h('div', 'f'); row.dataset.path = f.path;
      const p = h('span', 'p', (f.created ? '＋ ' : '✎ ') + (f.rel && !f.rel.startsWith('..') ? f.rel : f.path)); p.title = 'Voir le diff dans l\'éditeur';
      p.onclick = () => post({ type: 'openDiff', path: f.path });
      const u = h('button', 'undo', 'Annuler'); u.title = f.created ? 'Retirer ce fichier (il part dans la corbeille de FS-CLI)' : 'Remettre ce fichier dans son état d\'avant';
      u.onclick = () => post({ type: 'undoFile', path: f.path });
      row.append(p, h('span', 'a', f.binary ? '' : f.added ? `+${f.added}` : ''), h('span', 'r', f.removed ? `−${f.removed}` : ''), u);
      el.append(row);
    }
    add(el);
  }

  // ── questions (confirmations, menus) : une seule carte affichée à la fois, les suivantes attendent leur tour ──
  // Une carte ne prend pas le clavier pendant qu'on écrit un message, et ignore les touches tapées juste après son apparition.
  const ASKQ = [];                                                     // cartes sans réponse, dans l'ordre d'arrivée ; ASKQ[0] est affichée
  const ASK_GUARD_MS = 600;
  const askHead = () => ASKQ[0] || null;
  function askPush(card) { ASKQ.push(card); if (ASKQ.length === 1) askShow(); else askMore(); }
  function askShow() {
    const c = ASKQ[0]; if (!c) return;
    closeOverlays();                                                   // une question ne se cache jamais derrière une fenêtre (Agents, Skills, Consommation…)
    aiEnd(); endExplore();
    const typing = document.activeElement === ta && !!ta.value.trim();
    c.t0 = Date.now(); add(c.el); askMore();
    if (!typing) c.focus();
    else showFlash('question en attente : clique dessus ou appuie sur Tab');
  }
  function askMore() {
    const c = ASKQ[0]; if (!c) return;
    const n = ASKQ.length - 1;
    c.more.hidden = n <= 0;
    c.more.textContent = n > 0 ? `+ ${n} autre${n > 1 ? 's' : ''} question${n > 1 ? 's' : ''} en attente` : '';
  }
  /** carte répondue (text = ce qui reste dans le fil) ou annulée : retirée de la file, la suivante s'affiche */
  function askClose(card, text) {
    const i = ASKQ.indexOf(card); if (i < 0) return false;
    ASKQ.splice(i, 1);
    if (i === 0 || text) {
      card.el.className = 'tl answered'; card.el.removeAttribute('tabindex');
      card.el.textContent = text || '✗ question annulée';
      if (i > 0) add(card.el);                                         // répondue depuis la barre du diff avant d'être affichée
    }
    if (i === 0) { if (ASKQ.length) askShow(); else ta.focus(); } else askMore();
    return true;
  }
  /** le CLI s'est arrêté : plus personne n'attend ces réponses */
  function askCancelAll() { for (const c of ASKQ.slice(1)) askClose(c); if (ASKQ[0]) askClose(ASKQ[0]); }
  /** relance demandée (bouton d'une notice, même ancienne) : l'ancien processus est tué, ses questions n'attendent plus rien */
  const postRestart = type => { askCancelAll(); post({ type }); };
  /** fil effacé (/new, conversation reprise) : la question en cours reste visible */
  function askReattach() { const c = askHead(); if (c && !c.el.isConnected) add(c.el); }
  function selectCard(ev) {
    const el = h('div', 'ask'); el.tabIndex = 0;
    const danger = /^⚠/.test(String(ev.title || ''));                 // action sensible : pas de chiffre, seulement ↑↓ + Entrée ou un clic
    el.append(h('div', 'q', ev.title));
    if (ev.detail) el.append(h('div', 'detail', ev.detail));
    if (ev.proposal) {                                                  // modification de fichier : diff ouvert dans l'éditeur (actuel ↔ proposé)
      const pl = h('div', 'detail');
      const a = h('a', null, ev.proposal.created ? 'voir le nouveau fichier dans l\'éditeur' : 'voir le diff proposé dans l\'éditeur');
      a.onclick = e => { e.stopPropagation(); post({ type: 'openProposal', id: ev.id }); };
      pl.append(a); el.append(pl);
    }
    const opts = h('div', 'opts'); el.append(opts);
    let sel = Math.max(0, ev.defaultIndex || 0);
    const btns = ev.options.map((o, i) => { const b = h('button', 'opt'); b.append(h('span', 'k', String(i + 1)), h('span', null, o)); b.onclick = () => answer(i); opts.append(b); return b; });
    const paint = () => btns.forEach((b, i) => b.classList.toggle('sel', i === sel));
    paint();
    el.append(h('div', 'hint', (danger ? '↑↓ puis Entrée · Échap pour refuser · chiffres désactivés (action sensible)' : '↑↓ puis Entrée · 1-9 · Échap pour refuser') + (ev.proposal ? ' · ou ✓ / ✗ en haut du diff' : '')));
    const more = h('div', 'hint more'); more.hidden = true; el.append(more);
    const answer = (i, fromEditor = false) => {                       // fromEditor : déjà transmis au CLI par l'extension
      if (!ASKQ.includes(card)) return;
      if (!fromEditor) post({ type: 'select', id: ev.id, index: i == null ? -1 : i });
      askClose(card, i == null || !ev.options[i] ? '✗ refusé' : `${/^(Refuser|Non|Annuler|Plus tard)\b/.test(ev.options[i]) ? '✗' : '✓'} ${ev.options[i]}`);   // « Non, et dire quoi faire… », « Annuler » = refus
    };
    const card = { el, more, id: ev.id, t0: 0, answer, focus: () => el.focus(), key: e => {
      if (Date.now() - card.t0 < ASK_GUARD_MS) return false;           // touche tapée avant d'avoir pu lire la carte : ignorée
      if (e.key === 'ArrowDown') { sel = (sel + 1) % btns.length; paint(); }
      else if (e.key === 'ArrowUp') { sel = (sel - 1 + btns.length) % btns.length; paint(); }
      else if (e.key === 'Enter') answer(sel);
      else if (e.key === 'Escape') answer(null);
      else if (!danger && /^[1-9]$/.test(e.key) && +e.key <= btns.length) answer(+e.key - 1);
      else return false;
      e.preventDefault(); return true;
    } };
    askPush(card);
  }
  function askCard(ev) {
    const el = h('div', 'ask');
    el.append(h('div', 'q', ev.label || 'Réponse :'));
    const inp = h('input'); el.append(inp);
    const more = h('div', 'hint more'); more.hidden = true; el.append(more);
    const done = v => { if (!ASKQ.includes(card)) return; post({ type: 'ask', id: ev.id, text: v }); askClose(card, `✓ ${v || '(vide)'}`); };
    inp.onkeydown = e => {
      if ((e.key === 'Enter' || e.key === 'Escape') && Date.now() - card.t0 < ASK_GUARD_MS) { e.preventDefault(); return; }   // Entrée du message d'avant : pas une réponse vide
      if (e.key === 'Enter') { e.preventDefault(); done(inp.value); } else if (e.key === 'Escape') { e.preventDefault(); done(''); }
    };
    const card = { el, more, id: ev.id, t0: 0, answer: null, focus: () => inp.focus(), key: () => false };
    askPush(card);
  }
  document.addEventListener('keydown', e => {
    const c = askHead();
    if (e.defaultPrevented || !c) return;                              // touche déjà traitée (ex. Entrée qui envoie un message) : jamais une réponse
    if (document.activeElement === c.el || document.activeElement === document.body) c.key(e);
  });

  // ── indicateur d'attente ──
  const FRAMES = ['·', '✢', '✳', '✶', '✻', '✽', '✻', '✶', '✳', '✢'];
  function spinner(label) {
    if (!label) { if (S.spin) { clearInterval(S.spin.timer); S.spin.el.remove(); S.spin = null; } return; }
    if (!S.spin) {
      const el = h('div', 'tl spin'); const f = h('span', 'f', '✻'); const l = h('b'); const t = h('span', 't');
      el.append(f, l, t);
      S.spin = { el, f, l, t, i: 0, t0: S.spinT0 || Date.now() };
      S.spin.timer = setInterval(() => { const s = S.spin; if (!s) return; s.f.textContent = FRAMES[Math.floor(s.i++ / 1.5) % FRAMES.length]; const sec = Math.floor((Date.now() - s.t0) / 1000); s.t.textContent = `${sec < 60 ? sec + ' s' : Math.floor(sec / 60) + ' min ' + (sec % 60) + ' s'} · Échap pour interrompre`; }, 90);
      log.append(el);
    }
    S.spin.l.textContent = label; toBottom();
  }

  // ── tâches ──
  function renderTasks() {
    const L = S.tasks || [];
    tasksEl.hidden = !L.length;
    if (!L.length) return;
    tasksEl.textContent = '';
    tasksEl.classList.toggle('min', S.tasksMin);
    const done = L.filter(t => t.state === 'done').length;
    const th = h('div', 'th'); th.append(h('span', null, `Tâches · ${done}/${L.length}`), h('span', null, S.tasksMin ? '▴' : '▾'));
    th.onclick = () => { S.tasksMin = !S.tasksMin; renderTasks(); };
    tasksEl.append(th);
    for (const t of L) { const st = t.state === 'done' ? 'done' : t.state === 'doing' ? 'doing' : 'todo'; const r = h('div', 't ' + (t.state || '')); r.append(h('span', 'ic ' + st), h('span', null, t.text)); tasksEl.append(r); }
  }

  // ── barre d'état ──
  function renderStatus() {
    const st = S.status;
    title.textContent = st.title ? st.title : 'FS-CLI';
    bModel.textContent = st.model || '…';
    { const prov = PROVIDERS.find(p => p.test({ provider: '', name: st.model || '' })); if (prov) { const ic = h('span', 'mic'); ic.innerHTML = prov.icon; bModel.prepend(ic); } }
    bMode.textContent = MODE_UI[st.mode] || st.mode || '';
    bMode.className = 'pill mode-' + (st.mode || 'auto');
    const dir = String(st.cwd || '').split(/[\\/]/).filter(Boolean).pop() || '';
    const tgt = String(st.target || '').split(/[\\/]/).filter(Boolean).pop() || '';
    footL.textContent = [dir ? `📁 ${dir}` : '', tgt ? `✎ écrit dans ${tgt}` : '', st.project ? `◆ projet ${st.project}` : ''].filter(Boolean).join('  ·  ');
    footL.title = `Dossier de travail : ${st.cwd || '?'}${st.target ? `\nFichiers écrits dans : ${st.target}` : ''}\nCliquer pour changer`;
    // tableau de bord : envoi programmé, budget de chat restant, jauge du contexte (vert, puis orange à 60 %, rouge à 80 %)
    footR.textContent = '';
    if (st.goal && st.goal.condition) {
      const gl = h('span', 'hud-i goal' + (st.goal.paused ? ' paused' : ''), `🎯 ${st.goal.paused ? 'en pause' : st.goal.iterations ? `${st.goal.iterations}/${st.goal.max || 20}` : 'objectif'}`);
      gl.title = `Objectif (/goal) : « ${st.goal.condition} »${st.goal.paused ? '\nEn pause : envoie un message pour reprendre' : ''}\nCliquer pour voir l’état · /goal clear pour arrêter`;
      gl.onclick = () => post({ type: 'command', text: '/goal' });
      footR.append(gl);
    }
    if (st.scheduled) { const s = h('span', 'hud-i', `⏰ ${st.scheduled}`); s.title = 'Envoi programmé (/plus-tard pour voir ou annuler)'; footR.append(s); }
    if (typeof st.budget === 'number') {
      const b = h('span', 'hud-i' + (st.budget <= 10 ? ' err' : st.budget <= 25 ? ' warn' : ''), `budget ${st.budget > 0 && st.budget < 1 ? st.budget.toFixed(1).replace('.', ',') : Math.round(st.budget)} %`);
      b.title = 'Budget de messages restant sur cette conversation (limite du site). À 0 %, ouvre une nouvelle conversation.';
      footR.append(b);
    }
    if (typeof st.ctx === 'number') {
      const p = Math.max(0, Math.min(100, Math.round(st.ctx)));
      const g = h('span', 'hud-i gauge' + (p >= 80 ? ' err' : p >= 60 ? ' warn' : ''));
      const bar = h('i', 'gbar'); const fill = h('i', 'gfill'); fill.style.width = p + '%'; bar.append(fill);
      g.append(bar, h('span', null, `contexte ${p} %`));
      g.title = `Mémoire de la conversation utilisée : ${p} %.${p >= 60 ? ' /compact la résume pour libérer de la place.' : ''}`;
      footR.append(g);
    }
  }
  function setBusy(b) {
    S.busy = b;
    bSend.innerHTML = b ? ICON.stop : ICON.send; bSend.title = b ? 'Interrompre (Échap)' : 'Envoyer (Entrée)';
    ta.placeholder = b ? 'Ajouter un message à la file…  (/usage s\'ouvre tout de suite)' : 'Demande quelque chose à FS-CLI…  (/ pour les commandes)';   // comme Claude Code : « Queue another message… »
    if (b) { S.spinT0 = Date.now(); const q = log.querySelector('.msg-user.queued'); if (q) q.classList.remove('queued'); }
    else { spinner(null); aiEnd(); thinkEnd(); S.tool = null; actsClose(); S.seq = []; }
  }
  let flashT = 0;
  function showFlash(text) { flash.textContent = macKeys(text); flash.style.opacity = '1'; clearTimeout(flashT); flashT = setTimeout(() => { flash.style.opacity = '0'; }, 3500); }

  function notice(text, kind, buttons) {
    const n = h('div', 'notice ' + (kind || '')); n.append(h('div', null, macKeys(text)));
    if (buttons?.length) { const b = h('div', 'btns'); for (const [label, fn, sec] of buttons) { const x = h('button', 'btn' + (sec ? ' sec' : ''), label); x.onclick = fn; b.append(x); } n.append(b); }
    add(n);
  }

  // ── menus (commandes, modèles, modes) ──
  function closeMenu() { if (S.menu) { S.menu.el.remove(); S.menu = null; } }
  function openMenu(items, onPick, { filter = null } = {}) {
    closeMenu();
    if (!items.length) return;
    const el = h('div', 'menu');
    let sel = Math.max(0, items.findIndex(x => x.cur));
    const rows = items.map((it, i) => {
      if (it.section) { const s = h('div', 'sec'); if (it.icon) { const ic = h('span', 'mic'); ic.innerHTML = it.icon; s.append(ic); } s.append(it.section); el.append(s); return null; }
      const r = h('div', 'mi' + (it.cur ? ' cur' : '')); if (it.icon) { const ic = h('span', 'mic'); ic.innerHTML = it.icon; r.append(ic); } r.append(h('span', null, it.label)); if (it.desc) r.append(h('span', 'd', it.desc));
      r.onmousedown = e => { e.preventDefault(); closeMenu(); onPick(it); };
      el.append(r); return r;
    });
    const pickable = rows.map((r, i) => (r ? i : -1)).filter(i => i >= 0);
    if (!rows[sel]) sel = pickable[0];
    const paint = () => rows.forEach((r, i) => r && r.classList.toggle('sel', i === sel));
    paint();
    S.menu = { el, filter, key: e => {
      const k = pickable.indexOf(sel);
      if (e.key === 'ArrowDown') { sel = pickable[(k + 1) % pickable.length]; paint(); rows[sel].scrollIntoView({ block: 'nearest' }); }
      else if (e.key === 'ArrowUp') { sel = pickable[(k - 1 + pickable.length) % pickable.length]; paint(); rows[sel].scrollIntoView({ block: 'nearest' }); }
      else if (e.key === 'Enter' || e.key === 'Tab') { const it = items[sel]; closeMenu(); onPick(it); }
      else if (e.key === 'Escape') closeMenu();
      else return false;
      e.preventDefault(); return true;
    } };
    composer.append(el);
  }
  function slashMenu() {
    const m = ta.value.match(/^\/(\S*)$/);
    if (!m) { if (S.menu?.filter) closeMenu(); return; }
    const q = m[1].toLowerCase();
    const list = (S.commands.length ? S.commands : Object.keys(CMD_DESC)).filter(c => c.slice(1).toLowerCase().startsWith(q));
    list.sort((a, b) => (CMD_DESC[b] ? 1 : 0) - (CMD_DESC[a] ? 1 : 0));
    if (!list.length) return closeMenu();
    openMenu(list.slice(0, 40).map(c => ({ label: c, desc: CMD_DESC[c] || '' })), it => { ta.value = it.label + ' '; autosize(); ta.focus(); }, { filter: true });
  }
  // logos des fournisseurs (Simple Icons, CC0 ; les marques appartiennent à leurs propriétaires) — utilisés seulement pour identifier les modèles
  const PROVIDERS = [
    { key: 'anthropic', name: 'Anthropic', test: m => /anthropic|claude/i.test(m.provider + ' ' + m.name), icon: "<svg viewBox=\"0 0 24 24\" width=\"14\" height=\"14\" fill=\"#D97757\"><path d=\"m4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z\"/></svg>" },
    { key: 'openai', name: 'OpenAI', test: m => /openai|gpt|\bo\d/i.test(m.provider + ' ' + m.name), icon: "<svg viewBox=\"0 0 24 24\" width=\"14\" height=\"14\" fill=\"currentColor\"><path d=\"M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z\"/></svg>" },
    { key: 'google', name: 'Google', test: m => /google|gemini/i.test(m.provider + ' ' + m.name), icon: "<svg viewBox=\"0 0 24 24\" width=\"14\" height=\"14\" fill=\"#4F8DF7\"><path d=\"M11.04 19.32Q12 21.51 12 24q0-2.49.93-4.68.96-2.19 2.58-3.81t3.81-2.55Q21.51 12 24 12q-2.49 0-4.68-.93a12.3 12.3 0 0 1-3.81-2.58 12.3 12.3 0 0 1-2.58-3.81Q12 2.49 12 0q0 2.49-.96 4.68-.93 2.19-2.55 3.81a12.3 12.3 0 0 1-3.81 2.58Q2.49 12 0 12q2.49 0 4.68.96 2.19.93 3.81 2.55t2.55 3.81\"/></svg>" },
  ];
  const ctxLabel = n => (!n ? '' : n >= 1e6 ? `${n / 1e6} M` : `${Math.round(n / 1000)} k`);
  /** du plus puissant au moins puissant : Claude Fable > Opus > Sonnet > Haiku ; GPT : Astra (phare), puis la version la plus récente, Sol > Terra > Luna */
  function modelRank(name) {
    const n = String(name || '').toLowerCase(), ver = parseFloat((n.match(/(\d+(?:\.\d+)?)/) || [])[1]) || 0;
    const claude = ['fable', 'opus', 'sonnet', 'haiku'].findIndex(k => n.includes(k));
    if (claude >= 0) return [claude, -ver, 0];
    const tier = ['astra', 'sol', 'terra', 'luna'].findIndex(k => n.includes(k));
    return [tier === 0 ? 0 : 1, -ver, tier < 0 ? 9 : tier];
  }
  const byPower = (a, b) => { const x = modelRank(a.name), y = modelRank(b.name); for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] - y[i]; return 0; };
  function modelMenu() {
    if (S.menu && !S.menu.filter) return closeMenu();
    const items = [], used = new Set();
    for (const p of [...PROVIDERS, { key: 'autres', name: 'Autres', test: () => true, icon: '' }]) {
      const group = S.models.filter(m => !used.has(m.id) && p.test(m)).sort(byPower);
      if (!group.length) continue;
      group.forEach(m => used.add(m.id));
      items.push({ section: p.name });
      for (const m of group) items.push({ label: m.name, id: m.id, icon: p.icon, desc: m.contextWindow ? `contexte ${ctxLabel(m.contextWindow)}` : '', cur: String(m.id) === String(S.status.modelId) });
    }
    openMenu(items, it => post({ type: 'setModel', id: it.id }));
  }
  function modeMenu() {
    if (S.menu && !S.menu.filter) return closeMenu();
    const modes = S.modes.length ? S.modes : Object.keys(MODE_UI).map(id => ({ id }));
    const items = modes.map(m => ({ label: MODE_UI[m.id] || m.id, desc: (m.desc || '').replace(/^mode [^:]+:\s*/, ''), id: m.id, cur: m.id === S.status.mode }));
    items.push({ label: '⚠ Tout autoriser…', desc: 'aucune confirmation, pour cette session (risqué)', id: 'bypass', cur: S.status.mode === 'bypass' });
    openMenu(items, it => it.id === 'bypass' ? (S.status.mode !== 'bypass' && post({ type: 'command', text: '/mode tout' })) : post({ type: 'setMode', mode: it.id }));
  }
  function cycleMode() {
    const ids = (S.modes.length ? S.modes.map(m => m.id) : Object.keys(MODE_UI));
    const next = ids[(ids.indexOf(S.status.mode) + 1) % ids.length];
    post({ type: 'setMode', mode: next });
  }

  // ── saisie ──
  function autosize() { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, window.innerHeight * 0.4) + 'px'; }
  function send() {
    const text = ta.value;
    if (!text.trim()) return;
    if (/^\s*\/(usage|mcp|resume|sessions|history|skills|commands)\s*$/i.test(text) && (!S.busy || /^\s*\/usage\s*$/i.test(text))) {   // ces commandes ouvrent une fenêtre : rien dans le fil
      ta.value = ''; autosize(); closeMenu();
      if (/resume|sessions|history/i.test(text)) return histOpen();
      if (/skills|commands/i.test(text)) return skOpen();
      return post({ type: 'command', text: text.trim() });
    }
    closeMenu();
    const el = h('div', 'msg-user' + (S.busy ? ' queued' : ''), text);
    el.dataset.text = text;
    if (S.ctxOn && S.ctx && !/^\s*[/!]/.test(text)) el.append(h('div', 'ctx', '⧉ ' + chipText(S.ctx)));
    aiEnd(); endExplore(); S.tool = null;
    stick = true;
    add(h('div', 'when', new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })));
    add(el);
    post({ type: 'send', text });
    ta.value = ''; autosize();
  }
  ta.addEventListener('input', () => { autosize(); slashMenu(); });
  ta.addEventListener('keydown', e => {
    if (S.menu && S.menu.key(e)) return;
    if (e.key === 'Tab' && e.shiftKey) { e.preventDefault(); cycleMode(); return; }
    if (e.key === 'Tab' && askHead()) { e.preventDefault(); askHead().focus(); return; }   // question en attente : Tab va dessus (le message tapé reste)
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); return; }
    if (e.key === 'Escape' && S.busy) { e.preventDefault(); post({ type: 'interrupt' }); }
  });
  ta.addEventListener('blur', () => setTimeout(() => { if (document.activeElement !== ta && S.menu?.filter) closeMenu(); }, 150));
  ta.addEventListener('paste', e => {
    const items = [...(e.clipboardData?.items || [])].filter(i => i.kind === 'file' && /^image\//.test(i.type));
    if (!items.length) return;
    e.preventDefault();
    for (const it of items) {
      const f = it.getAsFile(); if (!f) continue;
      shrinkImage(f).then(img => {
        if (!img) return showFlash(tooBigMsg());
        const r = new FileReader();
        r.onload = () => {
          const data = String(r.result).split(',')[1] || '';
          if (data.length > IMG_B64_MAX) return showFlash(tooBigMsg());     // jamais en silence
          if (img !== f && img.w) showFlash(`image réduite à ${img.w}×${img.h} pour l'envoi`);
          post({ type: 'pasteImage', mime: img.type || f.type, data });
        };
        r.onerror = () => showFlash('image collée illisible : réessaie ou joins-la avec +');
        r.readAsDataURL(img);
      }, () => showFlash(tooBigMsg()));
    }
  });
  // ── grosse image collée (capture Retina 3456×2234, écran 5K…) : réduite avant l'envoi ──
  const IMG_B64_MAX = 14000000;                                        // limite de l'extension (~10 Mo)
  const IMG_RAW_MAX = 7500000;                                         // en dessous : envoyée telle quelle
  function tooBigMsg() { return 'image trop lourde (max 10 Mo) : capture plutôt une zone' + (IS_MAC ? ' (Cmd+Ctrl+Maj+4)' : PLAT === 'win32' ? ' (Win+Maj+S)' : ''); }
  async function shrinkImage(f) {
    if (f.size <= IMG_RAW_MAX) return f;
    if (typeof createImageBitmap !== 'function') return null;
    const bmp = await createImageBitmap(f);
    const k = Math.min(1, 2000 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(bmp.width * k)); c.height = Math.max(1, Math.round(bmp.height * k));
    const g = c.getContext('2d');
    g.drawImage(bmp, 0, 0, c.width, c.height);
    if (bmp.close) bmp.close();
    const blob = (type, q) => new Promise(res => c.toBlob(res, type, q));
    let out = await blob('image/png');
    if (!out || out.size > 5000000) {                                  // encore trop lourde : JPEG sur fond blanc
      g.globalCompositeOperation = 'destination-over'; g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
      out = await blob('image/jpeg', 0.9);
    }
    if (!out) return null;
    out.w = c.width; out.h = c.height;
    return out;
  }
  box.addEventListener('dragover', e => e.preventDefault());
  box.addEventListener('drop', e => {
    const uris = (e.dataTransfer?.getData('text/uri-list') || '').split(/\r?\n/).filter(u => /^file:/.test(u));
    if (!uris.length) return;
    e.preventDefault();
    const win = navigator.platform.startsWith('Win');
    const paths = uris.map(u => {
      try {
        const url = new URL(u); let p = decodeURIComponent(url.pathname);
        if (win) { p = p.replace(/^\/([a-zA-Z]:)/, '$1').replace(/\//g, '\\'); if (url.host) p = '\\\\' + url.host + p; }   // C:\… ou \\serveur\partage\…
        return p;
      } catch { return ''; }
    }).filter(Boolean);
    insert(paths.map(p => '@' + (p.includes(' ') ? `"${p}"` : p)).join(' ') + ' ');
  });
  function insert(text) { const s = ta.selectionStart ?? ta.value.length; ta.value = ta.value.slice(0, s) + text + ta.value.slice(ta.selectionEnd ?? s); ta.selectionStart = ta.selectionEnd = s + text.length; autosize(); ta.focus(); }

  bSend.onclick = () => (S.busy && !ta.value.trim() ? post({ type: 'interrupt' }) : send());
  bPlus.onclick = () => post({ type: 'pickFiles' });
  bSlash.onclick = e => { e.stopPropagation(); palOpen(); };
  bSlash.title = 'Actions et réglages';
  bModel.onclick = modelMenu;
  bMode.onclick = modeMenu;
  btnNew.onclick = () => { if (!S.busy) post({ type: 'send', text: '/new' }); };
  btnHist.onclick = histOpen;
  chip.onclick = () => post({ type: 'toggleContext' });
  document.addEventListener('click', e => {
    const a = e.target.closest('a[data-url], a[data-path], button[data-copy]');
    if (!a) { if (S.menu && !e.target.closest('.menu, .pill')) closeMenu(); return; }
    e.preventDefault();
    if (a.dataset.url) post({ type: 'openLink', url: a.dataset.url });
    else if (a.dataset.path) { const m = a.dataset.path.match(/^(.*?)(?::(\d+))?$/); post({ type: 'openFile', path: m[1], line: m[2] ? +m[2] : 0 }); }
    else if (a.dataset.copy) { post({ type: 'copy', text: a.closest('.code')?.querySelector('pre code')?.textContent || '' }); a.textContent = 'Copié ✓'; setTimeout(() => { a.textContent = 'Copier'; }, 1500); }
  });

  function chipText(c) { return c.start ? `${c.rel}:${c.start}-${c.end} · ${c.lines} ligne${c.lines > 1 ? 's' : ''}` : c.rel; }
  function renderChip() {
    ctxbar.hidden = !S.ctx;
    if (!S.ctx) return;
    chip.innerHTML = ICON.ctx; chip.append(h('span', null, chipText(S.ctx)));
    chip.classList.toggle('off', !S.ctxOn);
    chip.title = S.ctxOn ? 'Joint au message — clic pour ne pas l\'envoyer' : 'Non joint — clic pour le joindre';
  }

  // ── fenêtre « Serveurs MCP » (comme celle de Claude Code) ──
  const MCP_BADGE = {
    connecting: ['◐ Connexion…', 'b-wait'], connected: ['✓ Connecté', 'b-ok'], auth: ['⚠ Connexion requise', 'b-warn'], error: ['✗ Erreur', 'b-err'],
    disabled: ['○ Désactivé', 'b-off'], approve: ['? À autoriser', 'b-ask'], untrusted: ['? Projet à approuver', 'b-ask'], idle: ['◌ Non démarré', 'b-off'],
  };
  const MCP = { el: null, list: null, filter: null, data: null, open: new Set() };
  function mcpClose() { if (MCP.el) { MCP.el.remove(); MCP.el = null; ta.focus(); } }
  /** ferme toutes les fenêtres par-dessus le fil (Serveurs MCP, Agents, Skills, horloge, palette, cartes /usage, image agrandie) */
  function closeOverlays() {
    try { mcpClose(); agClose(); skClose(); histClose(); palClose(); } catch {}
    for (const m of document.querySelectorAll('.modal-bg')) m.remove();
  }
  function mcpPanel(ov) {
    MCP.data = ov;
    if (!MCP.el) {
      const ov_ = h('div', 'modal-bg'); ov_.onclick = e => { if (e.target === ov_) mcpClose(); };
      const card = h('div', 'modal');
      const top = h('div', 'mh'); top.append(h('div', 'mt', 'Serveurs MCP'));
      const ref = h('button', 'icon-btn', '↻'); ref.title = 'Actualiser'; ref.onclick = () => post({ type: 'mcpAction', action: 'refresh' });
      const x = h('button', 'icon-btn', '✕'); x.title = 'Fermer (Échap)'; x.onclick = mcpClose;
      top.append(ref, x);
      const f = h('input', 'mf'); f.placeholder = 'Filtrer les serveurs…'; f.oninput = mcpRender;
      f.onkeydown = e => { if (e.key === 'Escape') { e.preventDefault(); mcpClose(); } };
      const list = h('div', 'ml');
      card.append(top, f, list); ov_.append(card);
      document.body.append(ov_);
      MCP.el = ov_; MCP.list = list; MCP.filter = f;
      f.focus();
    }
    mcpRender();
  }
  function mcpStatus(r) {
    const s = MCP.data?.servers.find(x => x.name === r.name);
    if (!s) return;
    if (r.status !== 'error' && r.status !== 'auth') delete s.error;   // reconnecté : l'ancienne erreur disparaît (JSON ne transmet pas « error: undefined »)
    Object.assign(s, r);
    if (MCP.el) mcpRender();
  }
  function mcpRender() {
    if (!MCP.el || !MCP.data) return;
    const q = MCP.filter.value.trim().toLowerCase();
    const list = MCP.list; list.textContent = '';
    const servers = MCP.data.servers.filter(s => !q || s.name.toLowerCase().includes(q));
    const groups = [...new Set(servers.map(s => s.group))];
    for (const g of groups) {
      const items = servers.filter(s => s.group === g);
      list.append(h('div', 'mg', `${g === 'Claude Code' ? 'Claude Code' : g} (${items.length})`));
      for (const s of items) list.append(mcpRow(s));
    }
    const cloud = (MCP.data.cloud || []).filter(n => !q || n.toLowerCase().includes(q));
    if (cloud.length) {
      list.append(h('div', 'mg', `claude.ai (${cloud.length})`));
      list.append(h('div', 'mnote', 'Connecteurs de ton compte Claude : ils tournent chez Anthropic, pas sur ton PC. FS-CLI ne peut pas les utiliser.'));
      for (const n of cloud) {
        const row = h('div', 'mrow cloud');
        row.append(h('span', 'mn', n), h('span', 'badge b-off', 'Compte Claude'));
        list.append(row);
      }
    }
    if (!servers.length && !cloud.length) list.append(h('div', 'mnote', q ? 'Aucun serveur ne correspond.' : 'Aucun serveur MCP. Ajoute-en un avec /mcp add <nom> <commande|url> ou /mcp presets.'));
    if (MCP.data.error) list.append(h('div', 'mnote warn', '⚠ ' + MCP.data.error));
  }
  function mcpRow(s) {
    const wrap = h('div', 'mitem' + (MCP.open.has(s.name) ? ' open' : ''));
    const row = h('div', 'mrow');
    const [label, cls] = MCP_BADGE[s.status] || MCP_BADGE.idle;
    const badge = h('span', 'badge ' + cls, s.status === 'connected' && s.toolCount ? `✓ Connecté · ${s.toolCount}` : label);
    row.append(h('span', 'mn', s.name), badge);
    row.onclick = () => { if (MCP.open.has(s.name)) MCP.open.delete(s.name); else MCP.open.add(s.name); mcpRender(); };
    wrap.append(row);
    if (MCP.open.has(s.name)) {
      const d = h('div', 'mdet');
      d.append(h('div', 'mk', s.transport === 'http' ? 'URL' : 'Commande'), h('div', 'mv', s.target || '—'));
      if (s.source) d.append(h('div', 'mk', 'Source'), h('div', 'mv', s.source));
      if (s.description) d.append(h('div', 'mk', 'Rôle'), h('div', 'mv', s.description));
      if (s.error) d.append(h('div', 'mk', 'Erreur'), h('div', 'mv err', s.error));
      if (s.status === 'auth') d.append(h('div', 'mk', ''), h('div', 'mv', 'Ce serveur demande une connexion à ton compte. « Se connecter » ouvre sa page de connexion dans ton navigateur ; FS-CLI garde ensuite sa propre clé sur ton PC.'));
      if (s.loginUrl) { const a = h('a', null, 'la page de connexion ne s\'est pas ouverte ? clique ici'); a.onclick = e => { e.stopPropagation(); post({ type: 'openLink', url: s.loginUrl }); }; d.append(h('div', 'mk', ''), a); }
      if (s.tools?.length) {
        const tl = h('div', 'mtools');
        for (const t of s.tools) { const it = h('div', 'mtool'); it.append(h('span', 'mtn', t.name)); if (t.description) it.append(h('span', 'mtd', t.description)); tl.append(it); }
        d.append(h('div', 'mk', 'Outils'), tl);
      }
      const acts = h('div', 'macts');
      const btn = (label, action, sec) => { const b = h('button', 'btn' + (sec ? ' sec' : ''), label); b.onclick = e => { e.stopPropagation(); post({ type: 'mcpAction', action, name: s.name }); }; acts.append(b); };
      if (s.status === 'auth') btn('Se connecter', 'login');
      else if (s.status === 'approve') btn('Autoriser et connecter', 'approve');
      else if (s.status === 'untrusted') btn('Approuver les serveurs du projet', 'trust');
      else if (s.status !== 'disabled') btn(s.status === 'connected' ? 'Reconnecter' : 'Connecter', 'connect', s.status === 'connected');
      btn(s.status === 'disabled' ? 'Activer' : 'Désactiver', 'toggle', true);
      d.append(acts);
      wrap.append(d);
    }
    return wrap;
  }
  document.addEventListener('keydown', e => { if (MCP.el && e.key === 'Escape') { e.preventDefault(); mcpClose(); } });

  // ── carte d'infos (/usage…) : sections de lignes, barres de progression colorées selon le niveau ──
  function card(data) {
    const bg = h('div', 'modal-bg'); const close = () => { bg.remove(); document.removeEventListener('keydown', esc, true); ta.focus(); };
    const esc = e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } };
    bg.onclick = e => { if (e.target === bg) close(); };
    document.addEventListener('keydown', esc, true);
    const box = h('div', 'modal card-modal');
    const top = h('div', 'mh'); top.append(h('div', 'mt', data.title === 'Consommation' ? 'Compte & consommation' : (data.title || 'Infos')));
    const x = h('button', 'icon-btn', '✕'); x.title = 'Fermer (Échap)'; x.onclick = close; top.append(x);
    const el = h('div', 'card');
    box.append(top, el); bg.append(box);
    for (const sec of data.sections || []) {
      if (sec.title) el.append(h('div', 'cs', sec.title));
      for (const r of sec.rows || []) {
        const row = h('div', 'cr');
        row.append(h('div', 'cl', r.label));
        const v = h('div', 'cv' + (r.ok ? ' ok' : ''));
        if (typeof r.pct === 'number' && isFinite(r.pct)) {
          const p = Math.max(0, Math.min(100, r.pct));
          const top = h('div', 'bv'); top.append(h('b', null, `${Math.round(p)} %`), h('span', null, r.value || ''));
          const bar = h('div', 'bar' + (p > 90 ? ' crit' : p > 75 ? ' warn' : '')); const fill = h('i'); fill.style.width = p + '%'; bar.append(fill);
          v.append(top, bar);
        } else v.textContent = r.value || '';
        row.append(v);
        if (r.note) row.append(h('div', 'cn', r.note));
        el.append(row);
      }
    }
    if (data.footnote) el.append(h('div', 'cf', data.footnote));
    document.body.append(bg);
  }

  // ── sélecteur « Conversations » (horloge), comme celui de Claude Code : menu sous l'en-tête, onglets, recherche, titre + âge ──
  const HIST = { el: null, list: null, filter: null, data: null, timer: 0, tab: 'here' };
  function ago(t) {
    if (!t) return '';
    const s = Math.round((Date.now() - t) / 1000);
    if (s < 60) return 'maintenant';
    if (s < 3600) return `${Math.floor(s / 60)} min`;
    if (s < 86400) return `${Math.floor(s / 3600)} h`;
    return `${Math.floor(s / 86400)} j`;
  }
  function histClose() { if (HIST.el) { HIST.el.remove(); HIST.el = null; document.removeEventListener('mousedown', histOutside, true); ta.focus(); } }
  function histOutside(e) { if (HIST.el && !HIST.el.contains(e.target) && !btnHist.contains(e.target)) histClose(); }
  function histOpen() {
    if (HIST.el) return histClose();
    if (S.busy) return showFlash('attends la fin de la réponse');
    post({ type: 'historyOpen' });
    histShow({ sessions: null });                                       // ouvert tout de suite, la liste arrive (vérifiée sur le site)
    clearTimeout(HIST.timer);
    HIST.timer = setTimeout(() => { if (HIST.data === null) { histClose(); post({ type: 'command', text: '/resume' }); } }, 8000);   // ancien CLI : liste en texte
  }
  function histShow(ev) {
    if (ev.sessions) clearTimeout(HIST.timer);
    HIST.data = ev.sessions;
    HIST.partial = !!ev.partial;                                       // liste instantanée : la liste vérifiée suit
    if (ev.projects) { HIST.projects = ev.projects; HIST.normal = !!ev.normal; }
    if (!HIST.el) {
      const pop = h('div', 'pop');
      const tabs = h('div', 'ptabs');
      for (const [id, label] of [['here', 'Ce dossier'], ['all', 'Tous'], ['proj', 'Projets']]) {
        const b = h('button', 'ptab' + (HIST.tab === id ? ' on' : ''), label);
        b.onclick = () => { HIST.tab = id; HIST.proj = undefined; tabs.querySelectorAll('.ptab').forEach(x => x.classList.toggle('on', x === b)); histRender(); };
        tabs.append(b);
      }
      const f = h('input', 'pf'); f.placeholder = 'Rechercher…'; f.oninput = histRender;
      f.onkeydown = e => { if (e.key === 'Escape') { e.preventDefault(); histClose(); } if (e.key === 'Enter') HIST.list.querySelector('.prow')?.click(); };
      const list = h('div', 'plist');
      const nb = h('button', 'pnew', '＋ Nouvelle conversation'); nb.onclick = () => { histClose(); post({ type: 'command', text: '/new' }); };
      pop.append(tabs, f, list, nb);
      app.append(pop);
      HIST.el = pop; HIST.list = list; HIST.filter = f; f.focus();
      document.addEventListener('mousedown', histOutside, true);
    }
    histRender();
  }
  function histRender() {
    if (!HIST.el) return;
    const list = HIST.list; list.textContent = '';
    if (HIST.data === null) { list.append(h('div', 'pnote', 'Chargement…')); return; }
    const q = HIST.filter.value.trim().toLowerCase();
    if (HIST.tab === 'proj') return projRender(list, q);
    let items = HIST.data.filter(s => !q || s.title.toLowerCase().includes(q) || s.cwd.toLowerCase().includes(q));
    if (HIST.tab === 'here') items = items.filter(s => s.here);
    if (!items.length && HIST.partial && !q) { list.append(h('div', 'pnote', 'Chargement…')); return; }
    if (!items.length) { list.append(h('div', 'pnote', q ? 'Aucune conversation ne correspond.' : HIST.tab === 'here' ? 'Aucune conversation dans ce dossier (onglet « Tous » pour les autres).' : 'Aucune conversation enregistrée.')); return; }
    for (const s of items) {
      const row = h('div', 'prow' + (s.current ? ' cur' : ''));
      const dir = String(s.cwd || '').split(/[\\/]/).filter(Boolean).pop() || '';
      row.append(h('span', 'pt', s.title || '(sans titre)'), h('span', 'pa', ago(s.updatedAt)));
      row.title = [s.model, s.here ? '' : dir].filter(Boolean).join(' · ');
      row.onclick = () => { histClose(); if (!s.current) post({ type: 'resumeChat', chatId: s.chatId }); };
      row.append(delBtn(s));
      list.append(row);
    }
    if (HIST.partial) list.append(h('div', 'pnote', 'Mise à jour…'));
  }
  /** onglet « Projets » : les projets du site ; un projet ouvert montre ses conversations et permet d'y travailler */
  function projRender(list, q) {
    const P = HIST.projects;
    if (!P) { list.append(h('div', 'pnote', HIST.partial ? 'Chargement…' : 'Mets FS-CLI à jour pour voir tes projets ici.')); return; }
    const convs = id => HIST.data.filter(s => (id ? s.projectId === id : !s.projectId) && (!q || s.title.toLowerCase().includes(q)));
    if (HIST.proj === undefined) {
      const rows = [{ id: '', name: 'Conversations normales (aucun projet)', current: HIST.normal }, ...P].filter(p => !q || p.name.toLowerCase().includes(q));
      if (!rows.length) { list.append(h('div', 'pnote', 'Aucun projet ne correspond.')); return; }
      for (const p of rows) {
        const row = h('div', 'prow' + (p.current ? ' cur' : ''));
        const n = convs(p.id).length;
        row.append(h('span', 'pt', (p.id ? '▣ ' : '') + p.name), h('span', 'pa', (p.current ? 'par défaut · ' : '') + n + ' conv.'));
        if (p.id) {                                                     // croix au survol : FS-CLI demande toujours confirmation et protège les conversations
          const b = h('button', 'pdel', '✕'); b.title = 'Supprimer ce projet (confirmation demandée ; ses conversations peuvent être gardées)';
          b.onclick = e => { e.stopPropagation(); if (S.busy) return showFlash('attends la fin de la réponse'); histClose(); post({ type: 'deleteProject', id: p.id }); };
          row.append(b);
        }
        row.title = p.current ? 'Les nouvelles conversations vont ici' : 'Ouvrir';
        row.onclick = () => { HIST.proj = p.id; histRender(); };
        list.append(row);
      }
      if (HIST.partial) list.append(h('div', 'pnote', 'Mise à jour…'));
      return;
    }
    const p = HIST.proj ? P.find(x => x.id === HIST.proj) : { id: '', name: 'Conversations normales', current: HIST.normal };
    if (!p) { HIST.proj = undefined; return histRender(); }
    const back = h('div', 'prow'); back.append(h('span', 'pt', '← ' + p.name), h('span', 'pa', 'projets')); back.onclick = () => { HIST.proj = undefined; histRender(); };
    const use = h('div', 'prow'); use.append(h('span', 'pt', p.id ? '＋ Nouvelle conversation dans ce projet' : '＋ Nouvelle conversation hors projet'), h('span', 'pa', p.current ? 'projet par défaut' : ''));
    use.title = 'Seulement cette nouvelle conversation ' + (p.id ? 'est rangée dans ce projet' : 'est hors projet') + ' ; les suivantes reprennent le réglage par défaut (/projet)';
    use.onclick = () => { histClose(); post({ type: 'projectUse', id: p.id }); };
    list.append(back, use);
    const items = convs(p.id);
    if (!items.length) list.append(h('div', 'pnote', 'Aucune conversation dans ce projet.'));
    for (const s of items) {
      const row = h('div', 'prow' + (s.current ? ' cur' : ''));
      row.append(h('span', 'pt', s.title || '(sans titre)'), h('span', 'pa', ago(s.updatedAt)), delBtn(s));
      row.onclick = () => { histClose(); if (!s.current) post({ type: 'resumeChat', chatId: s.chatId }); };
      list.append(row);
    }
  }
  /** croix « ✕ » au survol : suppression (FS-CLI demande toujours confirmation) */
  function delBtn(s) {
    const b = h('button', 'pdel', '✕'); b.title = 'Supprimer cette conversation (définitif, aussi sur le site)';
    b.onclick = e => { e.stopPropagation(); if (S.busy) return showFlash('attends la fin de la réponse'); histClose(); post({ type: 'deleteChat', chatId: s.chatId, title: s.title }); };
    return b;
  }
  document.addEventListener('keydown', e => { if (HIST.el && e.key === 'Escape') { e.preventDefault(); histClose(); } });

  // ── bouton « Revenir ici » au survol d'un message (comme Claude Code) : fichiers d'avant ce message, puis le message revient dans la saisie ──
  function markMsg(ev) {
    const want = String(ev.text || '').slice(0, 40);
    const el = [...log.querySelectorAll('.msg-user')].find(m => !m.dataset.mark && m.dataset.text != null && m.dataset.text.replace(/\s+/g, ' ').trim().startsWith(want));
    if (!el) return;
    el.dataset.mark = ev.id;
    const b = h('button', 'rw', '↺'); b.title = 'Revenir à ce point : les fichiers reprennent leur état d\'avant ce message';
    b.onclick = e => { e.stopPropagation(); if (S.busy) return showFlash('attends la fin de la réponse'); post({ type: 'command', text: `/rewind @${ev.id}` }); };
    el.append(b);
  }

  // ── palette d'actions et de réglages (bouton « / ») ──
  const PAL = { el: null, list: null, filter: null, st: null };
  const short = p => String(p || '').split(/[\\/]/).filter(Boolean).slice(-2).join('/') || '';
  const EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh'];
  const EFFORT_FR = { none: 'aucun', minimal: 'minimal', low: 'faible', medium: 'moyen', high: 'élevé', xhigh: 'très élevé' };
  function palItems(st) {
    const cmd = t => post({ type: 'command', text: t });
    const fill = t => { ta.value = t; autosize(); ta.focus(); };
    return [
      { sec: 'Conversation' },
      { label: 'Revenir en arrière…', desc: 'fichiers d\'avant une demande', act: () => cmd('/rewind') },
      { label: 'Exporter la conversation', desc: 'Markdown', act: () => cmd('/export') },
      { label: 'Renommer la conversation…', act: () => fill('/rename ') },
      { label: 'Résumer pour libérer du contexte', act: () => cmd('/compact') },
      { label: 'Conversations précédentes', act: () => histOpen() },
      { label: 'Nouvelle conversation', act: () => cmd('/new') },
      { sec: 'Modèle' },
      { label: 'Changer de modèle…', desc: st?.model || S.status.model || '', act: () => modelMenu() },
      { label: 'Effort de réflexion (GPT)', kind: 'effort' },
      { label: 'Recherche web', kind: 'toggle', key: 'webSearch' },
      { label: 'GPT : web seulement si utile', kind: 'toggle', key: 'webAuto' },
      { label: 'Autre modèle si le modèle refuse', kind: 'toggle', key: 'refusalRecover' },
      { label: 'Compte & consommation…', act: () => cmd('/usage') },
      { sec: 'Travail' },
      { label: 'Mode…', desc: MODE_UI[st?.mode || S.status.mode] || '', act: () => modeMenu() },
      { label: 'Projet France Student…', desc: st?.project || S.status.project || 'aucun', act: () => { HIST.tab = 'proj'; HIST.proj = undefined; histOpen(); } },
      { label: 'Dossier de travail…', desc: short(st?.cwd || S.status.cwd), act: () => post({ type: 'pickFolder', purpose: 'cwd' }) },
      { label: 'Écrire les fichiers ailleurs…', desc: st?.target ? short(st.target) : 'même hors du workspace', act: () => post({ type: 'pickFolder', purpose: 'target' }) },
      { label: 'Résumé automatique', kind: 'toggle', key: 'autoCompact' },
      { sec: 'Outils' },
      { label: 'Serveurs MCP…', act: () => cmd('/mcp') },
      { label: 'Commandes & skills…', act: () => skOpen() },
      { label: 'Équipe d\'agents…', desc: '/team', act: () => fill('/team ') },
      { label: 'Le MCP demande où écrire', kind: 'toggle', key: 'mcpAskWhere' },
      { sec: 'FS-CLI' },
      { label: 'Mettre à jour FS-CLI…', desc: S.update ? `v${S.update.latest} disponible` : (st?.version ? 'v' + st.version : ''), act: () => cmd('/update') },
      { label: 'Diagnostic de l\'installation', desc: '/doctor', act: () => cmd('/doctor') },
      { label: 'Bip en fin de tâche', kind: 'toggle', key: 'sound' },
    ];
  }
  function palClose() { if (PAL.el) { PAL.el.remove(); PAL.el = null; document.removeEventListener('mousedown', palOutside, true); } }
  function palOutside(e) { if (PAL.el && !PAL.el.contains(e.target) && !bSlash.contains(e.target)) palClose(); }
  function palOpen() {
    if (PAL.el) return palClose();
    closeMenu(); if (HIST.el) histClose();
    post({ type: 'settingsOpen' });
    const pop = h('div', 'pop pal');
    const f = h('input', 'pf'); f.placeholder = 'Filtrer les actions…'; f.oninput = palRender;
    f.onkeydown = e => {
      if (e.key === 'Escape') { e.preventDefault(); palClose(); ta.focus(); }
      if (e.key === 'Enter') { e.preventDefault(); PAL.list.querySelector('.prow')?.click(); }
    };
    const list = h('div', 'plist');
    pop.append(f, list);
    app.append(pop);
    const r = app.getBoundingClientRect(), cr = composer.getBoundingClientRect();
    pop.style.top = 'auto'; pop.style.bottom = Math.max(8, r.bottom - cr.top + 6) + 'px'; pop.style.left = '10px'; pop.style.right = '10px'; pop.style.width = 'auto';
    PAL.el = pop; PAL.list = list; PAL.filter = f; f.focus();
    document.addEventListener('mousedown', palOutside, true);
    palRender();
  }
  function palRender() {
    if (!PAL.el) return;
    const st = PAL.st, q = PAL.filter.value.trim().toLowerCase();
    const list = PAL.list; list.textContent = '';
    let sec = null;
    for (const it of palItems(st)) {
      if (it.sec) { sec = it.sec; continue; }
      if (q && !(it.label + ' ' + (it.desc || '') + ' ' + sec).toLowerCase().includes(q)) continue;
      if (sec) { list.append(h('div', 'psec', sec)); sec = null; }
      const row = h('div', 'prow');
      row.append(h('span', 'pt', it.label));
      if (it.kind === 'toggle') {
        const on = !!st?.toggles?.[it.key];
        const sw = h('span', 'sw' + (on ? ' on' : '') + (st ? '' : ' wait'));
        row.append(sw);
        row.onclick = () => { if (!st) return; st.toggles[it.key] = !on; post({ type: 'setting', key: it.key, value: !on }); palRender(); };
      } else if (it.kind === 'effort') {
        const cur = st?.effort;
        row.append(h('span', 'pa', cur ? EFFORT_FR[cur] || cur : (st ? 'inconnu' : '…')));
        const seg = h('span', 'seg');
        EFFORTS.forEach((v, i) => {
          const b = h('button', EFFORTS.indexOf(cur) >= i ? 'on' : ''); b.title = `${EFFORT_FR[v]} (${v})`;
          b.onclick = e => { e.stopPropagation(); if (!st) return; st.effort = v; post({ type: 'setting', key: 'effort', value: v }); palRender(); };
          seg.append(b);
        });
        row.append(seg);
        row.title = 'Réglage de ton compte France Student (s\'applique aussi sur le site). Seuls les modèles GPT l\'utilisent.';
      } else {
        if (it.desc) row.append(h('span', 'pa', it.desc));
        row.onclick = () => { palClose(); it.act(); };
      }
      list.append(row);
    }
    if (!list.children.length) list.append(h('div', 'pnote', 'Aucune action ne correspond.'));
  }

  /** conversation reprise : on réaffiche ses messages */
  function transcript(ev) {
    S.ai = null; S.tool = null; S.think = null; agReset();
    log.textContent = ''; welcome = null;
    if (ev.older) add(h('div', 'hold', `… ${ev.older} message${ev.older > 1 ? 's' : ''} plus ancien${ev.older > 1 ? 's' : ''}`));
    for (const m of ev.messages || []) {
      if (m.role === 'user') add(h('div', 'msg-user', m.text));
      else { const el = h('div', 'tl msg-ai'); el.innerHTML = md(m.text, false); el.dataset.md = m.text; add(el); keepLastTaskCard(el, m.text); }
    }
    const n = h('div', 'print'); n.textContent = `↺ conversation reprise · ${ev.title || ''} · ${ev.model || ''}`; add(n);
    askReattach();
    stick = true; log.scrollTop = log.scrollHeight;
  }

  // ── fenêtre « Commandes & skills » (bouton « / »), comme « Slash commands » de Claude Code ──
  const SK = { el: null, list: null, filter: null, data: null, tab: 'skills' };
  const ktok = n => (n >= 1000 ? `≈ ${(n / 1000).toFixed(1).replace('.0', '').replace('.', ',')}k tokens` : `≈ ${n} tokens`);
  function skClose() { if (SK.el) { SK.el.remove(); SK.el = null; ta.focus(); } }
  function skOpen() {
    if (SK.el) return skClose();
    post({ type: 'skillsOpen' });
    skShow(null);
  }
  function skShow(data) {
    if (data) SK.data = data;
    if (!SK.el) {
      const bg = h('div', 'modal-bg'); bg.onclick = e => { if (e.target === bg) skClose(); };
      const card = h('div', 'modal');
      const top = h('div', 'mh'); top.append(h('div', 'mt', 'Commandes & skills'));
      const x = h('button', 'icon-btn', '✕'); x.title = 'Fermer (Échap)'; x.onclick = skClose; top.append(x);
      const tabs = h('div', 'ptabs sk-tabs');
      const f = h('input', 'mf'); f.placeholder = 'Filtrer…'; f.oninput = skRender;
      f.onkeydown = e => { if (e.key === 'Escape') { e.preventDefault(); skClose(); } };
      const list = h('div', 'ml');
      card.append(top, tabs, f, list); bg.append(card); document.body.append(bg);
      SK.el = bg; SK.list = list; SK.filter = f; SK.tabs = tabs; f.focus();
    }
    skRender();
  }
  function skRender() {
    if (!SK.el) return;
    const d = SK.data;
    const tabsDef = [['skills', 'Skills du PC', d?.skills?.length], ['commands', 'Commandes', d?.commands?.length], ['fs', 'France Student', d?.fs?.length]];
    SK.tabs.textContent = '';
    for (const [id, label, n] of tabsDef) {
      const b = h('button', 'ptab' + (SK.tab === id ? ' on' : ''), n == null ? label : `${label} (${n})`);
      b.onclick = () => { SK.tab = id; skRender(); };
      SK.tabs.append(b);
    }
    const list = SK.list; list.textContent = '';
    if (!d) { list.append(h('div', 'mnote', 'Chargement…')); return; }
    const q = SK.filter.value.trim().toLowerCase();
    const items = (d[SK.tab] || []).filter(x => !q || x.name.toLowerCase().includes(q) || String(x.label || '').toLowerCase().includes(q) || String(x.description || '').toLowerCase().includes(q));
    if (SK.tab === 'skills') list.append(h('div', 'mnote', 'La liste de tes skills actifs est mise à disposition du modèle, qui ouvre celui qu\'il lui faut ; ou appelle-les avec /nom. Désactivé = jamais proposé.'));
    if (SK.tab === 'commands' && !items.length && !q) list.append(h('div', 'mnote', 'Aucune commande perso. Crée un fichier ma-commande.md dans .fs-cli/commands/ (ou ~/.fs-cli/commands/) : il devient /ma-commande. Tes commandes de Claude Code (.claude/commands/) marchent aussi.'));
    if (SK.tab === 'fs') list.append(h('div', 'mnote', 'Compétences de France Student : celles activées sont jointes au début de chaque conversation.'));
    if (!items.length && q) list.append(h('div', 'mnote', 'Rien ne correspond.'));
    for (const it of items.slice(0, 300)) {
      const row = h('div', 'skrow');
      const main = h('div', 'skm');
      main.append(h('div', 'skn', SK.tab === 'fs' ? (it.label || it.name) : '/' + it.name));
      const meta = [it.source, it.tokens ? ktok(it.tokens) : ''].filter(Boolean).join(' · ');
      if (meta) main.append(h('div', 'skd', meta));
      if (it.description) main.title = it.description;
      if (SK.tab !== 'fs') main.onclick = () => { skClose(); ta.value = '/' + it.name + ' '; autosize(); ta.focus(); };
      else main.classList.add('noclick');
      row.append(main);
      if (SK.tab !== 'commands') {
        const t = h('button', 'sktog' + (it.enabled ? ' on' : ''), it.enabled ? 'On' : 'Off');
        t.title = it.enabled ? 'Désactiver' : 'Activer';
        t.onclick = () => post({ type: 'skillToggle', kind: SK.tab === 'fs' ? 'fs' : 'skill', name: it.name });
        row.append(t);
      }
      list.append(row);
    }
    if (items.length > 300) list.append(h('div', 'mnote', `… ${items.length - 300} de plus : affine avec le filtre`));
  }
  document.addEventListener('keydown', e => { if (SK.el && e.key === 'Escape') { e.preventDefault(); skClose(); } });

  // ── équipe d'agents (/team) : bloc « Agents » dans le fil + fenêtre « Agents » (arbre), comme l'« Agent map » de Claude Code ──
  const AG_STATE = { pending: ['·', 'en attente'], running: ['◐', 'en cours'], done: ['✓', 'terminé'], error: ['✗', 'erreur'], aborted: ['○', 'annulé'] };
  const AG_BADGE = { pending: 'b-off', running: 'b-wait', done: 'b-ok', error: 'b-err', aborted: 'b-off' };
  const TEAMS = new Map();
  const AGM = { el: null, team: null, sel: null, tabs: null, sub: null, tree: null, det: null };
  let agTimer = 0;
  const agSecs = ms => { const s = Math.max(0, ms || 0) / 1000; return s < 60 ? `${s.toFixed(1).replace('.', ',')} s` : `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`; };
  const agK = n => (n >= 1000 ? `${(n / 1000).toFixed(1).replace('.0', '').replace('.', ',')}k` : String(n));
  const agDur = a => (a.status === 'running' && a.t0 ? Date.now() - a.t0 : a.durationMs);
  function agMeta(a, { model = false, state = true } = {}) {
    const bits = [];
    if (state) bits.push(AG_STATE[a.status]?.[1] || a.status);
    if (model && a.model) bits.push(a.model);
    if (a.status !== 'pending' && agDur(a) != null) bits.push(agSecs(agDur(a)));
    if (a.tokens) bits.push(`${agK(a.tokens)} tokens`);
    else if (a.chars) bits.push(`${agK(a.chars)} car.`);
    return bits.join(' · ');
  }
  const agModeText = T => (T.mode === 'pool' ? `${T.parallel} en parallèle` : 'à la suite');
  function agTeamState(T) {
    const L = [...T.agents.values()];
    if (!T.done) return 'running';
    return L.every(a => a.status === 'done') ? 'done' : 'error';
  }

  function teamStart(ev) {
    aiEnd(); thinkEnd(); S.tool = null;
    const T = { id: ev.team, task: ev.task || '', mode: ev.mode, model: ev.model || '', count: ev.count || 0, parallel: ev.parallel || 1, t0: Date.now(), done: false, aborted: false,
      agents: new Map(), el: null, title: S.status.title || '', mainModel: S.status.model || '' };
    for (const a of ev.agents || []) T.agents.set(a.id, { id: a.id, name: a.name || a.id, task: a.task || '', files: a.files || [], model: T.model, status: 'pending', chars: 0, tokens: null, durationMs: null, output: '', summary: '' });
    T.el = h('div', 'tl agents running'); T.el.title = 'Ouvrir la vue des agents';
    T.el.onclick = () => agOpen(T.id);
    TEAMS.set(T.id, T); btnAgents.hidden = false;
    add(T.el); agRender(T);
    if (!agTimer) agTimer = setInterval(() => {                         // durées en direct
      let live = false;
      for (const X of TEAMS.values()) if (!X.done) { live = true; agRender(X); }
      if (!live) { clearInterval(agTimer); agTimer = 0; }
    }, 500);
  }
  function agentEv(ev) {
    const T = TEAMS.get(ev.team); if (!T) return;
    let a = T.agents.get(ev.id);
    if (!a) { a = { id: ev.id, name: ev.name || ev.id, task: '', files: [], model: T.model, status: 'pending', chars: 0, tokens: null, durationMs: null, output: '', summary: '' }; T.agents.set(ev.id, a); }
    if (ev.type === 'agentStart') Object.assign(a, { name: ev.name || a.name, task: ev.task || a.task, files: ev.files || a.files, model: ev.model || a.model, mode: ev.mode, slot: ev.slot, status: 'running', t0: Date.now() });
    else if (ev.type === 'agentUpdate') {
      if (ev.status && a.status !== 'aborted') a.status = ev.status;
      if (ev.chars != null) a.chars = ev.chars;
      if (ev.tokens != null) a.tokens = ev.tokens;
      if (ev.durationMs != null) { a.durationMs = ev.durationMs; if (a.status === 'running') a.t0 = Date.now() - ev.durationMs; }
    } else if (ev.type === 'agentDone') {
      Object.assign(a, { status: ev.aborted ? 'aborted' : ev.ok ? 'done' : 'error', summary: ev.summary || '', output: ev.output || '', outFiles: ev.files || [] });
      if (ev.tokens != null) a.tokens = ev.tokens;
      if (ev.durationMs != null) a.durationMs = ev.durationMs;
    }
    agRender(T);
  }
  function teamDone(ev) {
    const T = TEAMS.get(ev.team); if (!T) return;
    T.done = true; T.durationMs = ev.durationMs; T.aborted = !!ev.aborted;
    if (T.aborted) for (const a of T.agents.values()) if (a.status === 'pending' || a.status === 'running') { if (a.status === 'running') a.durationMs = agDur(a); a.status = 'aborted'; }
    agRender(T);
  }

  /** bloc du fil : une ligne par agent (icône, nom, état · durée · tokens) et le résultat en une ligne */
  function agRender(T) {
    const st = agTeamState(T);
    T.el.className = 'tl agents ' + (st === 'running' ? 'running' : st === 'done' ? 'ok' : 'err');
    T.el.textContent = '';
    const th = h('div', 'th');
    const L = [...T.agents.values()];
    th.append(h('b', null, 'Agents'), ' ', h('span', 'td', `${L.length} agent${L.length > 1 ? 's' : ''} · ${agModeText(T)}${T.model ? ' · ' + T.model : ''}`));
    const open = h('span', 'ag-open', 'Voir l\'arbre ›');
    th.append(open);
    T.el.append(th);
    const list = h('div', 'ag-list');
    for (const a of L) {
      const row = h('div', 'ag-row st-' + a.status);
      row.append(h('span', 'ag-i', AG_STATE[a.status]?.[0] || '·'), h('span', 'ag-n', a.name), h('span', 'ag-m', agMeta(a)));
      list.append(row);
      const line = a.status === 'done' || a.status === 'error' || a.status === 'aborted' ? a.summary : a.task;
      if (line) list.append(h('div', 'ag-sum' + (a.status === 'error' ? ' err' : ''), '⎿  ' + line));
    }
    T.el.append(list);
    if (T.done) {
      const okN = L.filter(a => a.status === 'done').length;
      T.el.append(h('div', 'ag-foot', `${T.aborted ? 'Interrompu' : 'Terminé'} en ${agSecs(T.durationMs)} · ${okN}/${L.length} réussi${okN > 1 ? 's' : ''}`));
    }
    toBottom();
    if (AGM.el && AGM.team === T.id) agModalRender();
  }

  // fenêtre « Agents » : la conversation principale à gauche, ses agents à droite ; clic sur un agent = sa tâche et sa réponse
  function agClose() { if (AGM.el) { AGM.el.remove(); AGM.el = null; ta.focus(); } }
  function agOpen(id) {
    const T = TEAMS.get(id) || [...TEAMS.values()].pop();
    if (!T) return;
    AGM.team = T.id;
    const L = [...T.agents.values()];
    if (!T.agents.has(AGM.sel)) AGM.sel = (L.find(a => a.status === 'running') || L[0])?.id || null;
    if (!AGM.el) {
      const bg = h('div', 'modal-bg'); bg.onclick = e => { if (e.target === bg) agClose(); };
      const card = h('div', 'modal ag-modal');
      const top = h('div', 'mh'); top.append(h('div', 'mt', 'Agents'));
      const x = h('button', 'icon-btn', '✕'); x.title = 'Fermer (Échap)'; x.onclick = agClose; top.append(x);
      AGM.tabs = h('div', 'ag-tabs'); AGM.sub = h('div', 'ag-sub');
      const body = h('div', 'ag-body');
      AGM.tree = h('div', 'ag-tree'); AGM.det = h('div', 'ag-det');
      body.append(AGM.tree, AGM.det);
      card.append(top, AGM.tabs, AGM.sub, body); bg.append(card); document.body.append(bg);
      AGM.el = bg; AGM.detKey = null;
    }
    agModalRender();
  }
  function agModalRender() {
    const T = TEAMS.get(AGM.team); if (!T || !AGM.el) return;
    const L = [...T.agents.values()];
    // plusieurs équipes dans la conversation : onglets
    AGM.tabs.textContent = '';
    const teams = [...TEAMS.values()];
    AGM.tabs.hidden = teams.length < 2;
    teams.forEach((X, i) => { const b = h('button', 'ptab' + (X.id === T.id ? ' on' : ''), `Équipe ${i + 1}`); b.onclick = () => { AGM.sel = null; AGM.detKey = null; agOpen(X.id); }; AGM.tabs.append(b); });
    const st = agTeamState(T);
    AGM.sub.textContent = '';
    AGM.sub.append(h('div', 'ag-task', T.task));
    AGM.sub.append(h('div', 'ag-stat', `${L.length} agent${L.length > 1 ? 's' : ''} · ${T.mode === 'pool' ? `${T.parallel} en parallèle, conversations réutilisées` : 'à la suite, dans la conversation courante'} · ` +
      (st === 'running' ? `en cours · ${agSecs(Date.now() - T.t0)}` : `${T.aborted ? 'interrompu' : 'terminé'} en ${agSecs(T.durationMs)}`)));
    // arbre
    AGM.tree.textContent = '';
    const root = h('div', 'ag-root');
    root.append(h('div', 'ag-rt', 'Conversation principale'));
    if (T.title) root.append(h('div', 'ag-rs', T.title));
    if (T.mainModel) root.append(h('div', 'ag-rm', T.mainModel));
    const br = h('div', 'ag-br');
    for (const a of L) {
      const node = h('div', 'ag-node st-' + a.status + (a.id === AGM.sel ? ' sel' : ''));
      const top = h('div', 'ag-nt'); top.append(h('span', 'ag-i', AG_STATE[a.status]?.[0] || '·'), h('span', 'ag-n', a.name), h('span', 'badge ' + (AG_BADGE[a.status] || 'b-off'), AG_STATE[a.status]?.[1] || a.status));
      node.append(top, h('div', 'ag-nm', agMeta(a, { model: true, state: false }) || 'en attente'));
      node.onclick = () => { AGM.sel = a.id; agModalRender(); };
      br.append(node);
    }
    AGM.tree.append(root, br);
    // détails de l'agent choisi (la sortie n'est réécrite que si elle change : le défilement est gardé)
    const a = T.agents.get(AGM.sel);
    if (!a) { AGM.det.textContent = ''; return; }
    if (AGM.detKey !== a.id) {
      AGM.detKey = a.id; AGM.det.textContent = '';
      AGM.dHead = h('div', 'ag-dh'); AGM.dGrid = h('div', 'mdet ag-grid');
      AGM.dTask = h('div', 'ag-dtask'); AGM.dOut = h('pre', 'ag-out');
      AGM.det.append(AGM.dHead, AGM.dGrid, h('div', 'ag-k', 'Tâche'), AGM.dTask, h('div', 'ag-k', 'Réponse'), AGM.dOut);
    }
    AGM.dHead.textContent = '';
    AGM.dHead.append(h('span', 'ag-n', a.name), h('span', 'badge ' + (AG_BADGE[a.status] || 'b-off'), AG_STATE[a.status]?.[1] || a.status));
    AGM.dGrid.textContent = '';
    const kv = (k, v, cls) => { if (v) AGM.dGrid.append(h('div', 'mk', k), h('div', 'mv' + (cls ? ' ' + cls : ''), v)); };
    kv('Modèle', a.model);
    kv('Conversation', a.slot === 'main' ? 'conversation principale' : a.slot ? `conversation ${a.slot} (réutilisée)` : '');
    kv('Durée', a.status !== 'pending' && agDur(a) != null ? agSecs(agDur(a)) : '');
    kv('Tokens', a.tokens ? agK(a.tokens) : a.chars ? `${agK(a.chars)} caractères reçus` : '');
    kv('Fichiers', (a.outFiles?.length ? a.outFiles : a.files).join(', '));
    if (a.status === 'error' || a.status === 'aborted') kv('Résultat', a.summary, 'err');
    if (AGM.dTask.textContent !== a.task) AGM.dTask.textContent = a.task || '—';
    const out = a.output || (a.status === 'pending' ? 'pas encore démarré' : a.status === 'running' ? 'réponse en cours…' : '(aucune réponse)');
    if (AGM.dOut.textContent !== out) AGM.dOut.textContent = out;
  }
  /** fin de la demande : une équipe restée « en cours » (CLI interrompu sans teamDone) est close */
  function agSettle() { for (const T of TEAMS.values()) if (!T.done) teamDone({ team: T.id, durationMs: Date.now() - T.t0, aborted: true }); }
  function agReset() { agClose(); TEAMS.clear(); btnAgents.hidden = true; }
  document.addEventListener('keydown', e => { if (AGM.el && e.key === 'Escape') { e.preventDefault(); agClose(); } });

  // ── messages de l'extension ──
  window.addEventListener('message', ({ data: m }) => {
    if (!m || typeof m !== 'object') return;
    if (m.type === 'context') { S.ctxOn = !!m.enabled; S.ctx = m.ctx || null; renderChip(); return; }
    if (m.type === 'insert') return insert(m.text);
    if (m.type === 'focusInput') { ta.focus(); return; }
    if (m.type === 'selectAnswered') { const c = ASKQ.find(x => x.id === m.id); if (c && c.answer) c.answer(m.index >= 0 ? m.index : null, true); return; }   // répondu depuis la barre du diff
    if (m.type === 'exit') {
      setBusy(false); S.started = false; askCancelAll();
      if (m.noFolder) return notice(m.message || 'Aucun dossier ouvert.', 'pre', [['Choisir un dossier…', () => post({ type: 'pickStartFolder' })], ['Utiliser le dossier personnel', () => postRestart('startHome'), true]]);
      if (m.notFound) return notice(m.message || 'FS-CLI introuvable.', 'error pre', [['Réessayer', () => postRestart('restart')], ['Installer FS-CLI', () => post({ type: 'installCli' }), true], ['Réglage fsCli.command', () => post({ type: 'openCliSetting' }), true]]);
      if (m.needLogin) return notice('FS-CLI n\'est pas encore connecté à ton compte France Student.', 'error', [['Se connecter', () => post({ type: 'login' })], ['Relancer', () => postRestart('restart'), true]]);
      return notice(`FS-CLI s'est arrêté${m.code != null && m.code !== 0 ? ` (code ${m.code})` : ''}.${m.message ? '\n' + m.message : ''}`, m.code ? 'error' : '', [['Relancer', () => postRestart('restart')]]);
    }
    if (m.type !== 'event') return;
    const ev = m.ev;
    switch (ev.type) {
      case 'thinking': thinking(ev.delta || ''); break;
      // nouveau processus (relancé sans « exit », ex. vieux bouton « Relancer ») : ses questions repartent de 1, les cartes de l'ancien sont mortes
      case 'ready': askCancelAll(); S.shell = ev.shell || ''; S.models = ev.models || []; S.modes = ev.modes || []; S.commands = ev.commands || []; S.whatsNew = Array.isArray(ev.whatsNew) ? ev.whatsNew : []; S.version = ev.version || ''; S.started = true; if (!log.querySelector('.msg-user, .msg-ai')) showWelcome(); break;
      case 'status': Object.assign(S.status, ev); renderStatus(); break;
      case 'busy': setBusy(!!ev.busy); if (!ev.busy) agSettle(); break;
      case 'spinner': spinner(ev.label); break;
      case 'text': aiText(ev.delta || ''); break;
      case 'textEnd': aiEnd(); break;
      case 'tool': toolStart(ev); break;
      case 'toolLive': toolOut(ev.line, false, true); break;
      case 'toolOutput': toolOut(ev.text, ev.error, false); break;
      case 'toolDone': toolDone(ev.ok); break;
      case 'note': note(ev.text, ev.kind); break;
      case 'diff': diff(ev); break;
      case 'tasks': S.tasks = ev.list || []; renderTasks(); break;
      case 'changes': changes(ev.files || []); break;
      case 'fileUndone': {
        const row = [...log.querySelectorAll('.changes .f')].find(r => r.dataset.path === ev.path);
        if (row) row.classList.add('undone');
        showFlash('✓ ' + (ev.message || 'fichier restauré'));
        break;
      }
      case 'select': selectCard(ev); break;                   // en file : affichée (par-dessus aucune fenêtre) quand vient son tour
      case 'selectCancelled': { const c = ASKQ.find(x => x.id === ev.id); if (c) askClose(c); break; }   // le CLI n'attend plus cette réponse (interruption)
      case 'mcpPanel': mcpPanel(ev); break;
      case 'models': if (Array.isArray(ev.models) && ev.models.length) S.models = ev.models; break;
      case 'card': card(ev); break;
      case 'image': {
        aiEnd(); thinkEnd();
        const el = h('div', 'tl ok genimg');
        if (ev.data && /^image\/(png|jpeg|webp|gif)$/.test(ev.mime)) {
          const src = `data:${ev.mime};base64,${ev.data}`;
          const im = h('img'); im.src = src; im.alt = ev.prompt || 'image générée'; im.title = 'Agrandir';
          im.onclick = () => { const bg = h('div', 'modal-bg lightbox'); const big = h('img'); big.src = src; bg.append(big); bg.onclick = () => bg.remove(); document.body.append(bg); };
          const bar = h('div', 'gbar');
          const save = h('button', 'btn sec', 'Enregistrer…'); save.onclick = () => post({ type: 'saveImage', data: ev.data, name: ev.name || 'image.png' });
          bar.append(save);
          if (ev.prompt) bar.append(h('span', 'gcap', ev.prompt.slice(0, 160)));
          el.append(im, bar);
        }
        add(el); break;
      }
      case 'teamStart': teamStart(ev); break;
      case 'agentStart': case 'agentUpdate': case 'agentDone': agentEv(ev); break;
      case 'teamDone': teamDone(ev); break;
      case 'skills': skShow(ev); break;
      case 'history': if (HIST.el) histShow(ev); break;               // fenêtre fermée entre-temps : on ne la rouvre pas
      case 'settings': PAL.st = ev; if (PAL.el) palRender(); break;
      case 'updateAvailable': S.update = ev; btnUpd.hidden = false; btnUpd.textContent = `⬆ v${ev.latest}`; btnUpd.title = `Nouvelle version de FS-CLI (tu as la v${ev.current}) : cliquer pour mettre à jour`; break;
      case 'turnMark': markMsg(ev); break;
      case 'restorePrompt': {
        log.querySelectorAll('.msg-user[data-mark]').forEach(m => { if (Number(m.dataset.mark) >= Number(ev.id || 0)) m.querySelector('.rw')?.remove(); });
        if (!ta.value.trim()) { ta.value = String(ev.text || ''); autosize(); }
        ta.focus(); break;
      }
      case 'transcript': transcript(ev); break;
      case 'mcpStatus': mcpStatus(ev); break;
      case 'mcpLoginUrl': mcpStatus({ name: ev.name, loginUrl: ev.url }); break;
      case 'ask': askCard(ev); break;
      case 'flash': showFlash(ev.text); break;
      case 'insert': insert(ev.text); break;
      case 'clear': S.ai = null; S.tool = null; S.think = null; agReset(); showWelcome(); askReattach(); break;
      case 'print': {
        const text = String(ev.text || '');
        const plain = text.replace(/\x1b\[[0-9;]*m/g, '');
        if (!plain.trim()) break;
        aiEnd();
        const stats = plain.match(/^\s*✻ Terminé en (.+?)\s*$/m);
        if (stats) { turnStats(stats[1]); break; }                  // fin de tâche : pastilles lisibles, plus une ligne grise brute
        const goal = plain.match(/^\s*🎯 ([\s\S]+?)\s*$/);
        if (goal) { goalLine(goal[1]); break; }                       // /goal : objectif fixé, vérification, atteint
        const err = plain.match(/^\s*Erreur\s*:\s*([\s\S]+?)\s*$/);
        if (err) { errorCard(err[1]); break; }
        const p = h('div', 'print'); p.append(ansi(macKeys(text).replace(/^\n+|\n+$/g, '').replace(/^ {2}/gm, ''))); add(p);
        break;
      }
    }
  });

  renderStatus(); showWelcome(); autosize();
  post({ type: 'ready' });
  ta.focus();
})();
