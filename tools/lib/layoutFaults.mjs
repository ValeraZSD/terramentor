// Layout faults measured from what a screen DRAWS (frames, text, icons), not
// from the invisible boxes around them. Runs in the page, on any screen:
//
//   page.evaluate(`(${layoutFaults})({ phone: true })`)
//
// Returns [{ kind, text, rect }], `rect` in page pixels. No fault, no entries.
//
//   ragged     a row that wrapped: one line leaves a hole at its end, the next one at its start
//   hole       in a phone-wide card, a line of only buttons or fields that stops short of the edge
//   orphan     2 to 5 buttons that broke over lines of different width, not centred
//   stacked    framed buttons under each other, of different widths, sharing one edge only
//   offcentre  an icon or a word off the middle of its small box, or of a button that centres its label
//   edge       two things under each other whose left edges miss by 3 to 8 px
//   lopsided   on a wide screen, content on the left and a third or more of the pane empty on the right
//
// WHY. A lone button that ends wherever its word does looks right in the code
// and in one language. What a reader sees is a hole beside it, and only the
// drawn screen has it. The usual fix is `ui/ActionLine`.
export const layoutFaults = (opts) => {
  const found = [];
  const seen = new Set(), lines0 = new Set();
  const CTRL = 'a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=tab],[role=switch],[role=menuitem],[role=radio],[role=checkbox]';
  const BTN = 'button,[role=button],a[href],input[type=button],input[type=submit],summary';
  const QUIET = 'button,[role=button]';   // a button with no frame (Cancel, Close) still stands in its row
  const words = (el) => (el.innerText || el.value || el.getAttribute('aria-label') || el.getAttribute('title') || '')
    .trim().replace(/\s+/g, ' ').slice(0, 40) || `<${el.tagName.toLowerCase()}>`;
  const alpha = (c) => { const m = /rgba?\(([^)]+)\)/.exec(c), q = /\/\s*([\d.]+)(%?)\s*\)$/.exec(c);
    if (q) return parseFloat(q[1]) / (q[2] ? 100 : 1);          // color(srgb ... / 0), oklch(... / 0)
    if (!m) return c === 'transparent' ? 0 : 1;
    const p = m[1].split(/[ ,/]+/).filter(Boolean); return p.length > 3 ? parseFloat(p[3]) : 1; };
  const shown = (el) => {
    if (el.checkVisibility && !el.checkVisibility({opacityProperty: true, visibilityProperty: true})) return false;
    const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1;
  };
  const inFlow = (el) => { const p = getComputedStyle(el).position; return p !== 'absolute' && p !== 'fixed'; };
  const framed = (el) => {
    const s = getComputedStyle(el);
    return (alpha(s.backgroundColor) > 0.05 || s.backgroundImage !== 'none') ||
      (parseFloat(s.borderLeftWidth) > 0 && parseFloat(s.borderTopWidth) > 0 && alpha(s.borderTopColor) > 0.05);
  };
  const cache = new Map();
  // the bounds of what is drawn inside el: frames, text, icons, fields
  const ink = (el) => {
    if (cache.has(el)) return cache.get(el);
    let box = null;
    const add = (r) => { if (r.width < 1 || r.height < 1) return;
      box = box ? {l: Math.min(box.l, r.left), t: Math.min(box.t, r.top), r: Math.max(box.r, r.right), b: Math.max(box.b, r.bottom)}
        : {l: r.left, t: r.top, r: r.right, b: r.bottom}; };
    if (shown(el)) {
      if (framed(el) || el.matches('svg,img,canvas,video,input,select,textarea,iframe,hr')) add(el.getBoundingClientRect());
      else for (const n of el.childNodes) {
        if (n.nodeType === 3 && n.textContent.trim()) {
          const g = document.createRange(); g.selectNodeContents(n);
          for (const r of g.getClientRects()) add(r);
        } else if (n.nodeType === 1 && inFlow(n)) {
          const k = ink(n); if (k) add({left: k.l, top: k.t, right: k.r, bottom: k.b, width: k.r - k.l, height: k.b - k.t});
        }
      }
    }
    cache.set(el, box);
    return box;
  };
  const say = (kind, text, boxes) => {
    const key = kind + text; if (seen.has(key)) return; seen.add(key);
    const l = Math.min(...boxes.map(b => b.l)), t = Math.min(...boxes.map(b => b.t));
    const r = Math.max(...boxes.map(b => b.r)), b = Math.max(...boxes.map(x => x.b));
    found.push({kind, text, rect: [Math.round(l + scrollX), Math.round(t + scrollY), Math.round(r - l), Math.round(b - t)]});
  };
  const inner = (el) => { const r = el.getBoundingClientRect(), s = getComputedStyle(el);
    return {l: r.left + parseFloat(s.borderLeftWidth) + parseFloat(s.paddingLeft), r: r.right - parseFloat(s.borderRightWidth) - parseFloat(s.paddingRight)}; };
  const linesOf = (items) => {
    const lines = [];
    for (const it of items) {
      const line = lines.find(L => Math.min(L.b, it.k.b) - Math.max(L.t, it.k.t) > 0.4 * Math.min(L.b - L.t, it.k.b - it.k.t));
      if (line) { line.items.push(it); line.l = Math.min(line.l, it.k.l); line.r = Math.max(line.r, it.k.r); line.t = Math.min(line.t, it.k.t); line.b = Math.max(line.b, it.k.b); }
      else lines.push({items: [it], l: it.k.l, r: it.k.r, t: it.k.t, b: it.k.b});
    }
    return lines.sort((a, b) => a.t - b.t);
  };
  const HOLE = 40;
  // with a dialog open, only the dialog: what is dimmed behind it is another state
  const modal = Array.from(document.querySelectorAll('dialog[open],[aria-modal=true]')).filter(shown).pop();
  const els = Array.from((modal || document.body).querySelectorAll('*')).filter(el => !el.closest('svg,.katex,table,pre,code,[aria-hidden=true]') && shown(el));

  for (const el of els) {
    const s = getComputedStyle(el);
    const wraps = s.display.includes('flex') && s.flexDirection.startsWith('row') && s.flexWrap !== 'nowrap';
    const flow = (s.display === 'block' || s.display === 'inline-block') && el.children.length > 1 &&
      Array.from(el.children).every(c => getComputedStyle(c).display.startsWith('inline')) &&
      !Array.from(el.childNodes).some(n => n.nodeType === 3 && n.textContent.trim());
    if (wraps || flow) {
      const items = Array.from(el.children).filter(c => shown(c) && inFlow(c)).map(c => ({el: c, k: ink(c)})).filter(i => i.k);
      const lines = linesOf(items);
      const box = inner(el), rtl = s.direction === 'rtl';
      if (lines.length > 1 && items.some(i => i.el.matches(CTRL) || i.el.querySelector(CTRL))) {
        for (let i = 1; i < lines.length; i++) {
          const a = lines[i - 1], b = lines[i];
          const aEnd = rtl ? a.l - box.l : box.r - a.r, aStart = rtl ? box.r - a.r : a.l - box.l;
          const bStart = rtl ? box.r - b.r : b.l - box.l;
          if (aEnd > HOLE && bStart > HOLE && aStart < HOLE)
            say('ragged', `"${words(a.items[0].el)}" and "${words(b.items[0].el)}" broke into two lines with no shared edge: ` +
              `${Math.round(aEnd)}px empty after the first, ${Math.round(bStart)}px before the second`, [a, b]);
        }
        const btns = items.filter(i => i.el.matches(BTN) && (framed(i.el) || i.el.matches(QUIET)));
        if (btns.length === items.length && items.length <= 5) {
          const spread = (f) => Math.max(...lines.map(f)) - Math.min(...lines.map(f));
          if ((spread(L => L.r) > 8 || spread(L => L.l) > 8) && spread(L => L.l + L.r) > 6 && items.every(i => i.k.b - i.k.t >= 32))
            say('orphan', `${items.length} buttons (${items.map(i => `"${words(i.el)}"`).join(', ')}) broke into lines of ` +
              lines.map(L => Math.round(L.r - L.l) + 'px').join(' and '), lines);
        }
      }
    }
    // things under each other in one column
    const column = s.display.includes('flex') ? s.flexDirection.startsWith('column') : (s.display === 'block' || s.display === 'grid');
    if (column && el.children.length > 1) {
      const kids = Array.from(el.children).filter(c => shown(c) && inFlow(c)).map(c => ({el: c, k: ink(c)})).filter(i => i.k);
      for (let i = 1; i < kids.length; i++) {
        const a = kids[i - 1], b = kids[i];
        if (b.k.t < a.k.b - 2 || b.k.t - a.k.b > 48) continue;               // side by side, or far apart
        if (a.el.matches(BTN) && b.el.matches(BTN) && framed(a.el) && framed(b.el)) {
          const dw = Math.abs((a.k.r - a.k.l) - (b.k.r - b.k.l));
          const centred = Math.abs((a.k.l + a.k.r) - (b.k.l + b.k.r)) < 3;
          if (dw > 8 && !centred) say('stacked', `"${words(a.el)}" ${Math.round(a.k.r - a.k.l)}px over "${words(b.el)}" ${Math.round(b.k.r - b.k.l)}px`, [a.k, b.k]);
        }
      }
    }
    // an icon or a word off the middle of its small button or badge
    const r = el.getBoundingClientRect();
    const small = r.width <= 64, label = el.matches(BTN) && (s.display.includes('flex') ? s.justifyContent === 'center' && !Array.from(el.children).some(c => parseFloat(getComputedStyle(c).flexGrow) > 0) : s.textAlign === 'center' && !el.children.length);
    if (framed(el) && r.height <= 64 && (small || label) && r.width >= 16 && r.height >= 16 && el.childNodes.length && !el.matches('input,select,textarea,svg,img')) {
      let k = null;
      for (const n of el.childNodes) {
        let q = null;
        if (n.nodeType === 1 && inFlow(n)) q = ink(n);
        else if (n.nodeType === 3 && n.textContent.trim()) { const g = document.createRange(); g.selectNodeContents(n); const b = g.getBoundingClientRect(); q = {l: b.left, t: b.top, r: b.right, b: b.bottom}; }
        if (q) k = k ? {l: Math.min(k.l, q.l), t: Math.min(k.t, q.t), r: Math.max(k.r, q.r), b: Math.max(k.b, q.b)} : q;
      }
      if (k) {
        const dx = (k.l + k.r - r.left - r.right) / 2, dy = (k.t + k.b - r.top - r.bottom) / 2;
        if ((Math.abs(dx) >= 2 || Math.abs(dy) >= 2) && k.l >= r.left && k.r <= r.right)
          say('offcentre', `"${words(el)}" sits ${dx.toFixed(1)}px across, ${dy.toFixed(1)}px down from the middle of its ${Math.round(r.width)}x${Math.round(r.height)} box`, [{l: r.left, t: r.top, r: r.right, b: r.bottom}]);
      }
    }
  }
  // a line of controls that stops short: the empty part reads as a hole
  const leaves = [];
  for (const el of els) {
    if (framed(el) || el.matches('img,canvas,video,input,select,textarea')) leaves.push({el, r: el.getBoundingClientRect()});
    for (const n of el.childNodes) if (n.nodeType === 3 && n.textContent.trim()) {
      const g = document.createRange(); g.selectNodeContents(n);
      for (const r of g.getClientRects()) leaves.push({el, r});
    }
  }
  for (const svg of (modal || document.body).querySelectorAll('svg')) if (shown(svg) && !svg.closest('.katex,table,pre,code')) leaves.push({el: svg, r: svg.getBoundingClientRect()});
  const FIELD = 'button,[role=button],a[href],input:not([type=checkbox]):not([type=radio]):not([type=range]),select,textarea';
  // the column the eye sees: what else is drawn in the same card or page, never past the card's own padding
  const lineBox = (el, r) => {
    let pane = el.parentElement;
    while (pane.parentElement && pane !== document.body && !(framed(pane) && pane.getBoundingClientRect().width > 200) && getComputedStyle(pane).position !== 'fixed') pane = pane.parentElement;
    const i = inner(pane), own = framed(pane) && pane !== document.body;
    let l = Infinity, right = -Infinity;
    for (const q of leaves) if (pane.contains(q.el) && q.el !== pane && (q.r.bottom <= r.top || q.r.top >= r.bottom) && q.r.width > 1) {
      l = Math.min(l, Math.max(q.r.left, i.l)); right = Math.max(right, Math.min(q.r.right, i.r)); }
    if (own && !(right - l > 0.6 * (i.r - i.l))) { l = i.l; right = i.r; }
    return right > l ? {l: Math.min(l, r.left), r: Math.max(right, r.right), el: pane} : null;
  };
  for (const el of els) {
    const r = el.getBoundingClientRect();
    if (!el.matches(FIELD) || !framed(el) || r.height < 32 || r.height > 72 || r.width < 72 || !words(el)) continue;
    if (el.closest('nav,[role=tablist],[role=toolbar],[role=radiogroup],[role=menu],[role=listbox]')) continue;
    if (Array.from(el.parentElement.children).filter(c => c.matches(FIELD) && framed(c)).length > 3) continue;   // chips wrap ragged
    const pane = lineBox(el, r);
    if (!pane || pane.r - pane.l > (opts.phone ? 480 : 340)) continue;
    let l = r.left, right = r.right, only = true;
    for (const q of leaves) {
      if (q.el === el || el.contains(q.el) || q.el.contains(el) || !pane.el.contains(q.el)) continue;
      if (Math.min(q.r.bottom, r.bottom) - Math.max(q.r.top, r.top) < 4 || q.r.right < pane.l || q.r.left > pane.r) continue;
      const c = q.el.closest(FIELD);
      if (!c || !framed(c) && !(c.matches(QUIET) && (c.innerText || '').trim())) { only = false; break; }
      const k = c.getBoundingClientRect(); l = Math.min(l, k.left); right = Math.max(right, k.right);
    }
    const gl = l - pane.l, gr = pane.r - right;
    const line = Math.round(r.top) + ':' + Math.round(pane.l);
    if (only && Math.max(gl, gr) > HOLE && Math.abs(gl - gr) > 8 && !lines0.has(line) && lines0.add(line))
      say('hole', `the line of "${words(el)}" is ${Math.round(right - l)}px of ${Math.round(pane.r - pane.l)}px: ${Math.round(Math.max(gl, gr))}px empty on the ${gl > gr ? 'left' : 'right'}`,
        [{l: pane.l, t: r.top, r: pane.r, b: r.bottom}]);
  }
  // the page's content against the pane it stands in, on a wide screen
  if (!opts.phone && innerWidth >= 1100 && !modal) {
    const main = document.querySelector('main,[role=main]') || document.body;
    const m = main.getBoundingClientRect();
    let l = Infinity, right = -Infinity;
    for (const el of main.querySelectorAll('*')) {
      if (!shown(el) || el.closest('nav,header,aside,footer,[role=dialog]') && main.contains(el.closest('nav,header,aside,footer,[role=dialog]'))) continue;
      const own = Array.from(el.childNodes).some(n => n.nodeType === 3 && n.textContent.trim());
      if (!own && !el.matches('svg,img,canvas,video,input,button')) continue;
      const g = document.createRange(); g.selectNodeContents(el);
      const q = own ? g.getBoundingClientRect() : el.getBoundingClientRect();
      if (q.width < 2 || q.bottom < 0 || q.top > innerHeight || q.right > m.right + 2) continue;
      l = Math.min(l, q.left); right = Math.max(right, q.right);
    }
    const rtl = getComputedStyle(main).direction === 'rtl';
    const gl = rtl ? m.right - right : l - m.left, gr = rtl ? l - m.left : m.right - right;
    if (isFinite(l) && gr > 0.3 * m.width && gr > 3 * Math.max(gl, 24))
      say('lopsided', `content hangs on one side: ${Math.round(gl)}px beside it there, ${Math.round(gr)}px empty on the other side of a ${Math.round(m.width)}px pane`, [{l: m.left, t: m.top, r: m.right, b: Math.min(m.bottom, innerHeight)}]);
  }
  // two things under each other whose left edges miss by a hair: 3 to 8 px reads as a slip, not as an indent
  for (const el of els) {
    const s = getComputedStyle(el);
    if (!(s.display.includes('flex') ? s.flexDirection.startsWith('column') : s.display === 'block') || el.children.length < 2 || s.textAlign === 'center' || s.alignItems === 'center') continue;
    const rtl = s.direction === 'rtl';
    const kids = Array.from(el.children).filter(c => shown(c) && inFlow(c)).map(c => ({el: c, k: ink(c)})).filter(i => i.k && i.k.b - i.k.t >= 10);
    // a bare icon button puts its icon in the middle of its touch area, not at an edge
    const bare = (i) => Array.from(i.el.querySelectorAll('svg')).some(g => { const c = g.closest(BTN); return c && !framed(c) && !(c.innerText || '').trim() && Math.abs(rtl ? g.getBoundingClientRect().right - i.k.r : g.getBoundingClientRect().left - i.k.l) < 1; });
    for (let i = 1; i < kids.length; i++) {
      const a = kids[i - 1], b = kids[i];
      if (b.k.t < a.k.b - 2 || b.k.t - a.k.b > 64) continue;
      const d = rtl ? a.k.r - b.k.r : b.k.l - a.k.l, away = Math.abs(d);
      if (away < 2.5 || away > 8.5 || Math.abs((a.k.l + a.k.r) - (b.k.l + b.k.r)) < 2.5 || bare(a) || bare(b)) continue;
      say('edge', `"${words(a.el)}" and "${words(b.el)}" under it start ${away.toFixed(1)}px apart`, [a.k, b.k]);
    }
  }
  // on a wide screen, a tall block that hangs on the left of its pane with nothing beside it
  if (!opts.phone && innerWidth >= 1100) for (const el of els) {
    const p = el.parentElement, r = el.getBoundingClientRect();
    if (p === null || !inFlow(el) || r.height < 200 || r.top > innerHeight) continue;
    const i = inner(p), w = i.r - i.l, rtl = getComputedStyle(p).direction === 'rtl';
    const gl = rtl ? i.r - r.right : r.left - i.l, gr = rtl ? r.left - i.l : i.r - r.right;
    if (w < 0.5 * innerWidth || gr < 0.3 * w || gr < 3 * Math.max(gl, 24)) continue;
    if (leaves.some(q => (rtl ? q.r.right <= r.left && q.r.left >= i.l - 2 : q.r.left >= r.right && q.r.right <= i.r + 2) && q.r.top < Math.min(r.bottom, innerHeight) - 4 && q.r.bottom > r.top + 4)) continue;
    say('lopsided', `"${words(el)}" hangs on one side: ${Math.round(r.width)}px of a ${Math.round(w)}px pane, ${Math.round(gr)}px empty beside it`, [{l: i.l, t: r.top, r: i.r, b: Math.min(r.bottom, innerHeight)}]);
  }
  return found;
};
