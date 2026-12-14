(function () {
  const Q = QwirkleScoring;
  const COLOR_HEX = ['#e53935', '#fb8c00', '#fdd835', '#43a047', '#1e88e5', '#8e24aa'];
  const COLOR_NAME = ['red', 'orange', 'yellow', 'green', 'blue', 'purple'];
  const SHAPE_NAME = ['circle', 'square', 'diamond', 'clover', 'starburst', 'cross'];
  const STORE = 'qwirkle-scorer-v1';
  const NS = 'http://www.w3.org/2000/svg';

  let state = load() || { phase: 'setup' };
  let pending = [];      // tiles placed this turn, not yet committed
  let selected = null;   // {c,s} chosen from the dock
  let selC = 0, selS = null; // dock picker state
  let ui = null;         // in-page confirmation: {kind:'exchange'|'end'|'abandon', n, who}
  let goOut = false;     // player says this play uses their last tile (for when the app's hand count has drifted)
  let menuOpen = false;  // actions + log panel replaces the board
  const app = document.getElementById('app');

  function load() { try { return JSON.parse(localStorage.getItem(STORE)); } catch (e) { return null; } }
  function save() { try { localStorage.setItem(STORE, JSON.stringify(state)); } catch (e) { /* ignore */ } }

  function el(tag, props, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (k === 'class') n.className = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else if (v !== false && v != null) n.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) if (kid != null) n.append(kid);
    return n;
  }

  function svg(tag, attrs) {
    const n = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    return n;
  }

  function tileSVG(c, s) {
    const f = COLOR_HEX[c];
    const root = svg('svg', { viewBox: '0 0 100 100', role: 'img', 'aria-label': COLOR_NAME[c] + ' ' + SHAPE_NAME[s] });
    const add = (tag, a) => root.append(svg(tag, Object.assign({ fill: f }, a)));
    if (s === 0) add('circle', { cx: 50, cy: 50, r: 34 });
    else if (s === 1) add('rect', { x: 17, y: 17, width: 66, height: 66, rx: 4 });
    else if (s === 2) add('polygon', { points: '50,10 90,50 50,90 10,50' });
    else if (s === 3) {
      for (const [x, y] of [[50, 30], [50, 70], [30, 50], [70, 50]]) add('circle', { cx: x, cy: y, r: 20 });
      add('rect', { x: 32, y: 32, width: 36, height: 36 });
    } else if (s === 4) {
      const pts = [];
      for (let i = 0; i < 16; i++) {
        const r = i % 2 ? 18 : 42, a = (Math.PI * i) / 8 - Math.PI / 2;
        pts.push((50 + r * Math.cos(a)).toFixed(1) + ',' + (50 + r * Math.sin(a)).toFixed(1));
      }
      add('polygon', { points: pts.join(' ') });
    } else {
      const g = svg('g', { transform: 'rotate(45 50 50)' });
      g.append(svg('rect', { x: 39, y: 10, width: 22, height: 80, fill: f }), svg('rect', { x: 10, y: 39, width: 80, height: 22, fill: f }));
      root.append(g);
    }
    return root;
  }

  // ---------- game flow ----------
  function newGame(players, starter) {
    state = {
      phase: 'play', players: players.map(p => ({ name: p.name, score: 0, hand: Q.HAND })),
      current: starter, board: [], bag: Q.TOTAL_TILES - Q.HAND * players.length,
      passes: 0, log: [], undo: [], turn: 1,
    };
    pending = []; selected = null; view = null;
    save(); render();
  }

  function snapshot() {
    const { undo, ...rest } = state;
    state.undo.push(JSON.stringify(rest));
  }

  function nextPlayer() { state.current = (state.current + 1) % state.players.length; state.turn++; }

  function commitPlay() {
    const res = Q.evaluateMove(state.board, pending);
    const p = state.players[state.current];
    if (!res.ok || pending.length > p.hand) return;
    snapshot();
    p.score += res.score;
    state.board.push(...pending);
    const n = pending.length;
    const draw = Math.min(n, state.bag);
    state.bag -= draw; p.hand += draw - n;
    if (goOut) p.hand = 0;
    let note = p.name + ' played ' + n + ' tile' + (n > 1 ? 's' : '') + ': +' + res.score +
      (res.qwirkles ? ' (' + (res.qwirkles > 1 ? res.qwirkles + ' ' : '') + 'QWIRKLE!)' : '');
    state.passes = 0;
    goOut = false;
    if (p.hand === 0) {
      p.score += Q.GO_OUT_BONUS;
      note += ' — went out first, +' + Q.GO_OUT_BONUS + ' bonus';
      state.phase = 'over';
    } else nextPlayer();
    state.log.push(note);
    pending = []; menuOpen = false; save(); render();
  }

  function exchange(v) {
    const p = state.players[state.current];
    if (!(v >= 1 && v <= Math.min(p.hand, state.bag))) return;
    snapshot();
    state.log.push(p.name + ' exchanged ' + v + ' tile' + (v > 1 ? 's' : '') + ' (+0)');
    state.passes = 0; nextPlayer(); pending = []; ui = null; save(); render();
  }

  function pass() {
    snapshot();
    state.log.push(state.players[state.current].name + ' passed (+0)');
    state.passes++; nextPlayer(); pending = []; save(); render();
  }

  // End the game. `who` is the index of the player who went out (+6 bonus), or null when nobody can play.
  function endGame(who) {
    snapshot();
    if (who == null) state.log.push('Game ended — no more legal plays.');
    else {
      const p = state.players[who];
      p.score += Q.GO_OUT_BONUS; p.hand = 0;
      state.log.push(p.name + ' went out: +' + Q.GO_OUT_BONUS + ' bonus. Game over.');
    }
    state.phase = 'over'; ui = null; pending = []; menuOpen = false; save(); render();
  }

  function undoTurn() {
    if (!state.undo.length) return;
    const prev = JSON.parse(state.undo.pop());
    state = Object.assign(prev, { undo: state.undo });
    pending = []; goOut = false; save(); render();
  }

  // ---------- views ----------
  function renderSetup() {
    const names = state.names || ['Player 1', 'Player 2'];
    const lens = state.lens || names.map(() => 1);
    const manual = state.starter == null ? 'auto' : String(state.starter);
    const sync = () => {
      state.names = [...app.querySelectorAll('.nm')].map((i, k) => i.value || 'Player ' + (k + 1));
      state.lens = [...app.querySelectorAll('.ln')].map(i => Math.min(6, Math.max(1, parseInt(i.value, 10) || 1)));
    };
    const autoStarter = () => lens.indexOf(Math.max(...lens));
    const rows = names.map((n, i) => el('div', { class: 'setup-row' },
      el('input', { class: 'nm', value: n, 'aria-label': 'Player ' + (i + 1) + ' name', maxlength: 20 }),
      el('input', { class: 'ln', type: 'number', min: 1, max: 6, value: lens[i], 'aria-label': 'Longest starting line for player ' + (i + 1) })));
    const sel = el('select', { id: 'starter' }, el('option', { value: 'auto' }, 'Automatic (longest line wins)'),
      names.map((n, i) => el('option', { value: i, selected: manual === String(i) }, n)));
    sel.addEventListener('change', () => { sync(); state.starter = sel.value === 'auto' ? null : +sel.value; save(); render(); });
    app.replaceChildren(el('section', { class: 'card' },
      el('h2', {}, 'New game (2–4 players)'),
      el('p', {}, 'Each player draws 6 tiles. Enter each player’s longest set of tiles sharing one color or shape (all different in the other) — the highest goes first and must play that set.'),
      el('div', { class: 'setup-row' }, el('strong', {}, 'Name'), el('strong', {}, 'Start line (1–6)')),
      rows,
      el('div', { class: 'row' },
        el('button', { disabled: names.length >= 4, onclick: () => { sync(); state.names.push('Player ' + (names.length + 1)); state.lens.push(1); render(); } }, 'Add player'),
        el('button', { disabled: names.length <= 2, onclick: () => { sync(); state.names.pop(); state.lens.pop(); state.starter = null; render(); } }, 'Remove player')),
      el('p', {}, 'First player: ', sel, manual === 'auto' ? ' → ' + names[autoStarter()] : ''),
      el('button', { class: 'primary', onclick: () => {
        sync();
        const st = state.starter != null ? state.starter : state.lens.indexOf(Math.max(...state.lens));
        newGame(state.names.map(name => ({ name })), st);
      } }, 'Start game')));
    app.querySelectorAll('.ln,.nm').forEach(i => i.addEventListener('change', () => { sync(); save(); render(); }));
  }

  let cs = window.innerWidth < 520 ? 46 : 56;           // board cell size in px (zoom)
  let view = null;       // {x0, y0, left, top} of the last rendered board, to keep the view steady as it grows
  const MARGIN = 3;      // empty rows/columns kept around the tiles so the grid grows ahead of play

  function renderBoard(extra) {
    const all = state.board.concat(pending);
    const xs = all.map(t => t.x), ys = all.map(t => t.y);
    const x0 = Math.min(-4, ...xs) - MARGIN, x1 = Math.max(4, ...xs) + MARGIN;
    const y0 = Math.min(-4, ...ys) - MARGIN, y1 = Math.max(4, ...ys) + MARGIN;
    const grid = el('div', { class: 'board', style: 'grid-template-columns:repeat(' + (x1 - x0 + 1) + ',var(--cs))' });
    const at = new Map(state.board.map(t => [t.x + ',' + t.y, t]));
    const pend = new Map(pending.map(t => [t.x + ',' + t.y, t]));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const k = x + ',' + y, t = at.get(k) || pend.get(k);
      const cell = el('button', { class: 'cell' + (at.has(k) ? ' tile' : '') + (pend.has(k) ? ' tile pending' : '') + (x === 0 && y === 0 ? ' origin' : ''), 'aria-label': 'Space ' + x + ',' + y, disabled: at.has(k) || state.phase === 'over' });
      if (t) cell.append(tileSVG(t.c, t.s));
      cell.addEventListener('click', () => {
        if (pend.has(k)) pending = pending.filter(p => p.x + ',' + p.y !== k);
        else if (selected) pending.push({ x, y, c: selected.c, s: selected.s });
        render();
      });
      grid.append(cell);
    }
    const zoom = d => () => { cs = Math.min(96, Math.max(28, cs + d)); render(); };
    const wrap = el('div', { class: 'boardwrap', style: '--cs:' + cs + 'px' }, grid);
    const bar = el('div', { class: 'row boardbar' },
      el('button', { onclick: zoom(-8), 'aria-label': 'Zoom out' }, '−'),
      el('button', { onclick: zoom(8), 'aria-label': 'Zoom in' }, '+'),
      el('small', {}, (x1 - x0 + 1) + ' × ' + (y1 - y0 + 1) + ' grid'), extra);
    // keep the viewport steady: restore scroll, shifted if the grid grew up/left; centre on first draw
    requestAnimationFrame(() => {
      if (view) {
        wrap.scrollLeft = view.left + (view.x0 - x0) * cs;
        wrap.scrollTop = view.top + (view.y0 - y0) * cs;
      } else {
        wrap.scrollLeft = (wrap.scrollWidth - wrap.clientWidth) / 2;
        wrap.scrollTop = (wrap.scrollHeight - wrap.clientHeight) / 2;
      }
      view = { x0, y0, left: wrap.scrollLeft, top: wrap.scrollTop };
    });
    wrap.addEventListener('scroll', () => { view = { x0, y0, left: wrap.scrollLeft, top: wrap.scrollTop }; });
    // render() reads prior scroll from `view`, which the scroll listener keeps current
    return el('div', { class: 'boardcol' }, bar, wrap);
  }

  function renderPlay() {
    const over = state.phase === 'over';
    const p = state.players[state.current];
    const res = pending.length ? Q.evaluateMove(state.board, pending) : null;
    let tooMany = pending.length > p.hand;
    const used = new Map();
    for (const t of state.board.concat(pending)) used.set(t.c * 6 + t.s, (used.get(t.c * 6 + t.s) || 0) + 1);

    const board = state.board.length === 0 && !pending.length
      ? 'First play: lay a line of tiles sharing a color or a shape (no repeats). Each tile scores 1.' : '';

    const players = el('div', { class: 'players' }, state.players.map((pl, i) =>
      el('div', { class: 'player' + (i === state.current && !over ? ' active' : '') },
        el('strong', {}, pl.name), el('div', { class: 'score' }, pl.score),
        el('small', {}, pl.hand + ' tiles in hand'))));

    // two-step picker (color, then shape) keeps the dock short enough for a phone
    const colors = el('div', { class: 'pick colors' }, COLOR_HEX.map((hex, c) =>
      el('button', { class: 'swatch' + (selC === c ? ' sel' : ''), style: 'background:' + hex, disabled: over,
        'aria-label': COLOR_NAME[c], 'aria-pressed': selC === c, onclick: () => { selC = c; selected = selS == null ? null : { c, s: selS }; render(); } })));
    const shapes = el('div', { class: 'pick shapes' }, SHAPE_NAME.map((nm, s) => {
      const left = Q.COPIES - (used.get(selC * 6 + s) || 0);
      const on = selected && selected.c === selC && selected.s === s;
      return el('button', { class: 'pal' + (on ? ' sel' : ''), disabled: left <= 0 || over, 'aria-label': COLOR_NAME[selC] + ' ' + nm + ', ' + left + ' left', 'aria-pressed': !!on,
        onclick: () => { selS = s; selected = { c: selC, s }; render(); } }, tileSVG(selC, s), el('b', {}, left));
    }));

    let msg;
    if (over) {
      const top = Math.max(...state.players.map(x => x.score));
      const w = state.players.filter(x => x.score === top).map(x => x.name);
      msg = el('div', { class: 'banner' }, '🏆 ' + (w.length > 1 ? 'Tie: ' + w.join(' & ') : w[0] + ' wins') + ' with ' + top + ' points!');
    } else if (!pending.length) msg = el('div', { class: 'msg' }, board || p.name + ': pick a color and shape below, then tap board spaces.');
    else if (tooMany) msg = el('div', { class: 'msg bad' }, p.name + ' only has ' + p.hand + ' tiles in hand.');
    else if (!res.ok) msg = el('div', { class: 'msg bad' }, res.error);
    else msg = el('div', { class: 'msg good' }, '+' + res.score + ' points' + (res.qwirkles ? ' — QWIRKLE!' : '') +
      (pending.length === p.hand && state.bag === 0 ? ' (+' + Q.GO_OUT_BONUS + ' for going out)' : ''));

    const canPlay = res && res.ok && !tooMany;
    const autoOut = pending.length === p.hand && state.bag === 0;
    const actions = over
      ? el('div', { class: 'row actions' }, el('button', { onclick: undoTurn, disabled: !state.undo.length }, 'Undo last turn'), el('button', { class: 'primary', onclick: () => { state = { phase: 'setup' }; save(); render(); } }, 'New game'))
      : el('div', { class: 'row actions' },
        el('button', { disabled: Math.min(p.hand, state.bag) < 1, onclick: () => { ui = { kind: 'exchange', n: 1 }; menuOpen = false; render(); } }, 'Exchange tiles'),
        el('button', { onclick: pass }, 'Pass'),
        el('button', { disabled: !state.undo.length, onclick: undoTurn }, 'Undo last turn'),
        el('button', { onclick: () => { ui = { kind: 'end', who: 'none' }; menuOpen = false; render(); } }, 'End game…'));

    // Shown with a valid play so a player can declare their last tile even if the app's hand count is off.
    const outBox = canPlay && !autoOut && state.bag <= Q.HAND
      ? el('label', { class: 'outbox' }, el('input', { type: 'checkbox', id: 'goOut', checked: goOut, onchange: e => { goOut = e.target.checked; render(); } }),
        ' This was my last tile: go out, +' + Q.GO_OUT_BONUS + ' and end the game') : null;

    const dock = over ? null : el('section', { class: 'dock' },
      msg, outBox, colors, shapes,
      el('div', { class: 'row dockbtns' },
        el('button', { class: 'primary', disabled: !canPlay, onclick: commitPlay }, goOut || autoOut ? 'Score & go out' : 'Score turn'),
        el('button', { disabled: !pending.length, onclick: () => { pending = []; goOut = false; render(); } }, 'Clear')));

    const logCard = el('div', {}, el('h2', {}, 'Log'),
      el('ol', { class: 'log' }, state.log.slice().reverse().map(l => el('li', {}, l))));
    const toggle = el('button', { class: 'menubtn', onclick: () => { menuOpen = !menuOpen; render(); } }, menuOpen ? 'Back to board' : 'Actions & log');
    const boardCard = menuOpen
      ? el('section', { class: 'card grow' }, el('div', { class: 'row boardbar' }, toggle), el('div', { class: 'panel' }, actions, logCard))
      : el('section', { class: 'card grow' }, renderBoard(toggle), over ? msg : null, over ? actions : null);

    app.replaceChildren(
      el('section', { class: 'card' }, players,
        el('p', { class: 'baginfo' }, el('small', {}, 'Bag: ' + state.bag + ' tiles · Turn ' + state.turn + (over ? '' : ' · ' + p.name + ' to play')))),
      boardCard,
      dock);
  }

  function confirmBar() {
    if (!ui) return null;
    const cancel = el('button', { onclick: () => { ui = null; render(); } }, 'Cancel');
    if (ui.kind === 'exchange') {
      const p = state.players[state.current], max = Math.min(p.hand, state.bag);
      if (max < 1) { ui = null; return null; }
      const sel = el('select', { id: 'exN', 'aria-label': 'Tiles to exchange' },
        Array.from({ length: max }, (_, i) => el('option', { value: i + 1, selected: ui.n === i + 1 }, String(i + 1))));
      sel.addEventListener('change', () => { ui.n = +sel.value; });
      return el('section', { class: 'card confirm' }, el('span', {}, p.name + ' exchanges '), sel, el('span', {}, ' tile(s) (scores 0).'),
        el('button', { class: 'primary', onclick: () => exchange(ui.n) }, 'Exchange'), cancel);
    }
    if (ui.kind === 'end') {
      const sel = el('select', { id: 'endWho', 'aria-label': 'Who went out' },
        el('option', { value: 'none', selected: ui.who === 'none' }, 'Nobody (no plays left)'),
        state.players.map((pl, i) => el('option', { value: i, selected: String(ui.who) === String(i) }, pl.name + ' went out (+' + Q.GO_OUT_BONUS + ')')));
      sel.addEventListener('change', () => { ui.who = sel.value; });
      return el('section', { class: 'card confirm' }, el('span', {}, 'End the game:'), sel,
        el('button', { class: 'primary', onclick: () => endGame(ui.who === 'none' ? null : +ui.who) }, 'End game'), cancel);
    }
    const go = () => { state = { phase: 'setup' }; pending = []; ui = null; menuOpen = false; save(); render(); };
    return el('section', { class: 'card confirm' }, el('span', {}, 'Abandon this game and start a new one?'), el('button', { class: 'primary', onclick: go }, 'Yes'), cancel);
  }

  function render() {
    document.documentElement.classList.toggle('playing', state.phase !== 'setup');
    state.phase === 'setup' ? renderSetup() : renderPlay();
    const bar = confirmBar();
    if (bar) app.prepend(bar);
  }

  document.getElementById('newGame').addEventListener('click', () => {
    if (state.phase === 'setup') return;
    ui = { kind: 'abandon' }; render();
  });
  render();
})();
