/* =====================================================================
   DUSTLINE inventory screen (docs/INVENTORY.md sections 2, 3, 5).
   Draws containers (js/inventory.js) as cell grids or slot rows in two
   columns: the player (left) and what you have open (right: the truck's
   cab or bed, or a container you are searching).
   Mouse: drag to move (green cells: fits, red: does not), R rotates while
   dragging, drop on a matching stack to merge, Shift-drag splits a stack,
   Ctrl-click moves an item to the other column, right-click opens the
   item menu, drop on a hotbar slot to bind it (the item stays where it is),
   drop outside the panels to drop it on the ground.
   Items show their model icon (o.icon(id), drawn for rot 0); items without
   a model show a purple-black checker (the placeholder look).
   ===================================================================== */
import * as I from './inventory.js';

const CS = 44;   // cell size in px

export function createInvUI(o) {
  const { cat, root } = o;
  let L = [], R = [], hot = null, held = null, menu = null, tip = null, search = null, title = '', hoverInst = null;
  const el = (tag, cls, parent, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; if (parent) parent.appendChild(e); return e; };

  root.innerHTML = '';
  const panel = el('div', 'ivp', root), colL = el('div', 'ivcol', panel), colR = el('div', 'ivcol', panel);
  const foot = el('div', 'ivfoot', root, 'Drag to move · drag out to drop · R rotate · Shift-drag split · Ctrl-click move across · right-click for actions · 1-5 over an item: hotbar · E or Esc closes');
  const ghost = el('div', 'it ghost', root); ghost.style.display = 'none';
  const hl = el('div', 'ivhl', root); hl.style.display = 'none';
  root.addEventListener('contextmenu', (e) => e.preventDefault());

  const short = (d) => d.name.replace(/\s*\(.*\)$/, '');
  function itemDiv(inst, w, h, parent, rot = inst.rot, slot = false) {
    const d = cat.get(inst.id), icon = o.icon ? o.icon(inst.id) : null;
    const e = el('div', 'it' + (inst.found ? '' : ' hid') + (icon ? ' ic' + (w * h === 1 ? ' sm' : '') : ' nomodel'), parent);
    e.style.width = w * CS - 4 + 'px'; e.style.height = h * CS - 4 + 'px';
    if (icon && inst.found) {   // the icon is drawn upright (gridW x gridH); turned items turn it 90 degrees
      const im = el('img', slot ? 'fit' : '', e); im.src = icon; im.draggable = false;
      if (!slot) {
        const iw = d.gridW * CS - 4, ih = d.gridH * CS - 4;
        im.style.width = iw + 'px'; im.style.height = ih + 'px';
        im.style.left = ((w * CS - 4) - iw) / 2 + 'px'; im.style.top = ((h * CS - 4) - ih) / 2 + 'px';
        if (rot) im.style.transform = 'rotate(90deg)';
      }
    }
    if (inst.found) {
      el('span', 'nm', e, short(d));
      if (inst.n > 1) el('b', 'ct', e, '×' + inst.n);
      if (d.resource && inst.res != null) { const bar = el('i', 'fb', e); el('i', '', bar).style.width = Math.round(inst.res / d.resource.max * 100) + '%'; }
      const hk = hot ? hot.binds.indexOf(inst.uid) : -1;
      if (hk >= 0) el('u', 'hk', e, String(hk + 1));
    } else if (search && search.cur === inst) el('i', 'spin', e);
    e._inst = inst;
    return e;
  }
  let slotRow = null;
  function drawCont(c, col) {
    if (c.kind === 'slots') { if (!slotRow || slotRow.parentNode !== col) slotRow = el('div', 'ivrow', col); col = slotRow; }   // racks side by side
    else slotRow = null;
    const box = el('div', 'ivc', col), head = el('div', 'ivh', box);
    el('span', '', head, c.name);
    el('small', '', head, I.containerWeight(cat, c).toFixed(1) + ' kg');
    if (c.kind === 'grid') {
      const g = el('div', 'ivg', box); g.style.width = c.w * CS + 'px'; g.style.height = c.h * CS + 'px'; g._cont = c;
      for (const inst of c.items) { const [w, h] = I.dims(cat, inst), e = itemDiv(inst, w, h, g); e.style.left = inst.x * CS + 2 + 'px'; e.style.top = inst.y * CS + 2 + 'px'; e._cont = c; }
    } else {
      const row = el('div', 'ivs', box);
      c.items.forEach((inst, i) => {
        const s = el('div', 'slot', row); s._cont = c; s._slot = i;
        if (inst) { const e = itemDiv(inst, 2, 2, s, 0, true); e._cont = c; e.style.left = '2px'; e.style.top = '2px'; }
        else el('span', 'sl', s, c.tag.replace('_', ' '));
      });
    }
  }
  function drawHot(col) {
    if (!hot) return;
    const box = el('div', 'ivc', col); el('div', 'ivh', box, 'Hotbar');
    const row = el('div', 'ivhot', box);
    hot.binds.forEach((uid, i) => {
      const s = el('div', 'hs', row); s._hot = i;
      el('u', '', s, String(i + 1));
      const f = uid != null ? o.find(uid) : null;
      el('span', '', s, f ? short(cat.get(f.inst.id)) : '—');
      if (f && hot.hand === uid) s.classList.add('on');
    });
  }
  function draw() {
    colL.innerHTML = ''; colR.innerHTML = ''; slotRow = null;
    for (const c of L) drawCont(c, colL);
    drawHot(colL);
    if (title) el('div', 'ivt', colR, title);
    for (const c of R) drawCont(c, colR);
    if (search) { const left = search.grid.items.filter((x) => !x.found).length; el('div', 'ivsr', colR, left ? 'Searching… ' + left + ' left (moving stops the search)' : search.grid.items.length ? 'Searched' : 'Empty'); }
  }

  /* ---- what is under the pointer ---- */
  function target(x, y) {
    const els = document.elementsFromPoint(x, y);
    for (const e of els) {
      if (e._hot != null) return { hot: e._hot };
      if (e._slot != null) return { cont: e._cont, slot: e._slot };
      if (e._cont && e.classList.contains('ivg')) {
        const r = e.getBoundingClientRect();
        return { cont: e._cont, gx: (x - r.left) / CS, gy: (y - r.top) / CS, rect: r };
      }
    }
    return null;
  }
  function cellFor(t, inst, rot) {   // top-left cell when the held item is centred on the pointer
    const [w, h] = I.dims(cat, inst, rot);
    return [Math.round(t.gx - w / 2), Math.round(t.gy - h / 2)];
  }
  function showHl(t) {
    if (!held || !t || (!t.cont)) { hl.style.display = 'none'; return; }
    const c = t.cont, inst = held.inst;
    if (c.kind === 'slots') { hl.style.display = 'none'; return; }
    const [x, y] = cellFor(t, inst, held.rot), [w, h] = I.dims(cat, inst, held.rot);
    const merge = c.items.some((q) => I.canMerge(cat, q, inst) && q.found && x < q.x + I.dims(cat, q)[0] && q.x < x + w && y < q.y + I.dims(cat, q)[1] && q.y < y + h);
    const ok = merge || I.fits(cat, c, inst, x, y, held.rot);
    hl.style.display = ''; hl.className = 'ivhl ' + (ok ? 'ok' : 'no');
    hl.style.left = t.rect.left + Math.max(0, x) * CS + 'px'; hl.style.top = t.rect.top + Math.max(0, y) * CS + 'px';
    hl.style.width = Math.min(w, c.w - Math.max(0, x)) * CS + 'px'; hl.style.height = Math.min(h, c.h - Math.max(0, y)) * CS + 'px';
  }
  function setGhost() {
    const [w, h] = I.dims(cat, held.inst, held.rot);
    ghost.innerHTML = ''; const e = itemDiv(held.inst, w, h, ghost, held.rot); e.style.position = 'static';
    ghost.style.display = ''; ghost.style.width = w * CS + 'px'; ghost.style.height = h * CS + 'px';
  }
  function moveGhost(x, y) { const [w, h] = I.dims(cat, held.inst, held.rot); ghost.style.left = x - w * CS / 2 + 'px'; ghost.style.top = y - h * CS / 2 + 'px'; }

  /* ---- drag and drop ---- */
  root.addEventListener('pointerdown', (e) => {
    closeMenu();
    const ie = e.target.closest('.it'); if (!ie || !ie._inst || held) return;
    const inst = ie._inst, c = ie._cont;
    if (!inst.found) return;
    if (e.button === 2) { openMenu(inst, c, e.clientX, e.clientY); return; }
    if (e.button !== 0) return;
    if (e.ctrlKey || e.metaKey) { o.transfer(inst, c, L.includes(c) ? R : L); return; }
    let take = inst;
    if (e.shiftKey && inst.n > 1) take = I.splitHalf(inst);
    else I.remove(c, inst);
    held = { inst: take, from: c, x: inst.x, y: inst.y, rot: inst.rot, split: take !== inst ? inst : null };
    setGhost(); moveGhost(e.clientX, e.clientY); draw(); o.changed();
    root.setPointerCapture(e.pointerId);
  });
  root.addEventListener('pointermove', (e) => {
    if (held) { moveGhost(e.clientX, e.clientY); const t = target(e.clientX, e.clientY); showHl(t); ghost.classList.toggle('out', !t && outside(e.clientX, e.clientY)); return; }
    const ie = e.target.closest('.it'); hoverInst = ie && ie._inst && ie._inst.found ? ie._inst : null;
    showTip(hoverInst, e.clientX, e.clientY);
  });
  root.addEventListener('pointerup', (e) => {
    if (!held) return;
    const t = target(e.clientX, e.clientY), h = held; held = null; ghost.style.display = 'none'; ghost.classList.remove('out'); hl.style.display = 'none';
    let res = null;
    if (!t && outside(e.clientX, e.clientY)) { o.drop(h.inst); draw(); o.changed(); return; }   // dragged out of the panels: on the ground
    if (t && t.hot != null) { const uid = h.split ? h.split.uid : h.inst.uid; returnHeld(h); draw(); o.bind(t.hot, uid); return; }   // a pointer: the item goes back first
    else if (t && t.cont && t.cont.kind === 'slots') res = I.placeAt(cat, t.cont, h.inst, t.slot, 0, 0);
    else if (t && t.cont) { const [x, y] = cellFor(t, h.inst, h.rot); res = I.placeAt(cat, t.cont, h.inst, x, y, h.rot); }
    if (res === 'partial' || !res) returnHeld(h);
    draw(); o.changed();
  });
  const outside = (x, y) => !document.elementsFromPoint(x, y).some((q) => q.classList && (q.classList.contains('ivp') || q.classList.contains('ivm') || q.classList.contains('ivfoot')));
  function returnHeld(h) {   // back where it came from (or merged back into the stack it was split from)
    if (h.inst.n <= 0) return;
    if (h.split) { h.split.n += h.inst.n; return; }
    if (I.placeAt(cat, h.from, h.inst, h.x, h.y, h.rot) !== 'placed') I.insert(cat, h.from, h.inst) || o.drop(h.inst);
  }
  function keydown(e) {
    if (!o.isOpen()) return false;
    if (e.code === 'KeyR' && held) { held.rot = 1 - held.rot; setGhost(); return true; }
    const k = /^Digit([1-5])$/.exec(e.code);
    if (k && hoverInst) { o.bind(+k[1] - 1, hoverInst.uid); draw(); return true; }
    return e.code === 'KeyR';
  }

  /* ---- context menu and tooltip ---- */
  function openMenu(inst, c, x, y) {
    closeMenu();
    menu = el('div', 'ivm', root); menu.style.left = x + 'px'; menu.style.top = y + 'px';
    for (const a of o.actions(inst, c)) {
      const b = el('button', a.enabled ? '' : 'off', menu, a.label);
      if (a.note) el('small', '', b, a.note);
      if (a.enabled) b.addEventListener('click', () => { closeMenu(); a.run(); draw(); o.changed(); });
    }
  }
  function closeMenu() { if (menu) { menu.remove(); menu = null; } }
  function showTip(inst, x, y) {
    if (!inst) { if (tip) tip.style.display = 'none'; return; }
    const d = cat.get(inst.id);
    if (!tip) tip = el('div', 'ivtip', root);
    tip.style.display = ''; tip.style.left = x + 16 + 'px'; tip.style.top = y + 12 + 'px';
    const res = d.resource && inst.res != null ? `<br>${d.resource.type}: ${Math.round(inst.res * 10) / 10} / ${d.resource.max}` : '';
    const needs = d.needs ? `<br><em>Waits for: ${d.needs}</em>` : '';
    tip.innerHTML = `<b>${d.name}</b>${inst.n > 1 ? ' ×' + inst.n : ''}<br><span>${d.gridW}×${d.gridH} · ${I.itemWeight(cat, inst).toFixed(2)} kg</span>${res}<br>${d.notes || ''}${needs}`;
  }

  return {
    open(left, right, opts = {}) { L = left; R = right; hot = opts.hot || null; title = opts.title || ''; search = opts.search ? { grid: opts.search, t: 0, cur: null } : null; root.classList.remove('hide'); draw(); },
    close() { if (held) { const h = held; held = null; ghost.style.display = 'none'; hl.style.display = 'none'; returnHeld(h); } closeMenu(); if (tip) tip.style.display = 'none'; root.classList.add('hide'); search = null; L = []; R = []; },
    redraw: draw,
    keydown,
    /* progressive search: one hidden item at a time, each takes its searchTimeSec. Returns true while searching. */
    update(dt) {
      if (!search) return false;
      const next = search.grid.items.filter((x) => !x.found).sort((a, b) => a.y - b.y || a.x - b.x)[0];
      if (!next) { if (search.cur) { search.cur = null; draw(); } return false; }
      if (search.cur !== next) { search.cur = next; search.t = 0; draw(); }
      search.t += dt;
      if (search.t >= cat.get(next.id).searchTimeSec) { next.found = true; search.cur = null; draw(); o.changed(); }
      return true;
    },
    get holding() { return !!held; }
  };
}
