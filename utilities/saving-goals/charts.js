// Small hand-rolled SVG charts: stacked area (smooth or step) and multi-line.
// Each chart gets a legend, a recessive grid, and a crosshair tooltip.
const Charts = (() => {
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const HEIGHT = 260;
  const M = { top: 10, right: 14, bottom: 26, left: 56 };
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  const configs = new WeakMap();
  const observer = new ResizeObserver(entries => {
    for (const e of entries) {
      const cfg = configs.get(e.target);
      if (cfg && Math.abs(e.contentRect.width - (cfg._w || 0)) > 1) draw(e.target, cfg);
    }
  });

  function el(tag, attrs = {}, parent) {
    const n = document.createElementNS(SVG_NS, tag);
    for (const k in attrs) n.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(n);
    return n;
  }

  function niceStep(raw) {
    if (raw <= 0) return 1;
    const p = 10 ** Math.floor(Math.log10(raw));
    const n = raw / p;
    return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p;
  }

  function compactMoney(v) {
    const a = Math.abs(v);
    if (a >= 1e6) return '$' + +(v / 1e6).toFixed(1) + 'M';
    if (a >= 1e3) return '$' + +(v / 1e3).toFixed(a >= 1e5 ? 0 : 1) + 'K';
    return '$' + Math.round(v);
  }

  // Pick x-axis label positions: Januaries for long spans, every few months for short ones.
  function xTicks(labels, width) {
    const n = labels.length;
    const maxLabels = Math.max(2, Math.floor(width / 70));
    const out = [];
    if (n <= 30) {
      const step = Math.max(1, Math.ceil(n / maxLabels));
      for (let i = 0; i < n; i += step) {
        const d = labels[i];
        out.push({ i, text: `${MONTHS[d.m]} '${String(d.y).slice(2)}` });
      }
      return out;
    }
    const jans = [];
    labels.forEach((d, i) => { if (d.m === 0) jans.push(i); });
    const yearStep = Math.max(1, Math.ceil(jans.length / maxLabels));
    jans.forEach((i, k) => { if (k % yearStep === 0) out.push({ i, text: String(labels[i].y) }); });
    return out;
  }

  function render(container, cfg) {
    configs.set(container, cfg);
    observer.observe(container);
    draw(container, cfg);
  }

  function draw(container, cfg) {
    const { labels, series, type = 'stack', step = false, fmt, titleFor, note } = cfg;
    const width = Math.max(280, container.clientWidth || 600);
    cfg._w = width;
    container.innerHTML = '';

    // Legend (always present for 2+ series; identity is never color alone).
    if (series.length > 1) {
      const legend = document.createElement('div');
      legend.className = 'chart-legend';
      for (const s of series) {
        const item = document.createElement('span');
        item.innerHTML = `<i class="key ${type === 'line' ? 'line' : ''}" style="background:${s.color}"></i>`;
        item.appendChild(document.createTextNode(s.name));
        legend.appendChild(item);
      }
      container.appendChild(legend);
    }

    const n = labels.length;
    const iw = width - M.left - M.right;
    const ih = HEIGHT - M.top - M.bottom;

    // Stack values when needed.
    let layers;
    let maxY = 0;
    if (type === 'stack') {
      const base = new Array(n).fill(0);
      layers = series.map(s => {
        const lo = base.slice();
        const hi = s.values.map((v, i) => (base[i] += v || 0));
        return { lo, hi };
      });
      maxY = Math.max(0, ...base);
    } else {
      for (const s of series) for (const v of s.values) if (v != null && v > maxY) maxY = v;
    }

    const stepY = niceStep(maxY / 4 || 1);
    const topY = Math.max(stepY, Math.ceil(maxY / stepY) * stepY);
    const xDomain = step ? n : Math.max(1, n - 1);
    const x = i => M.left + (i / xDomain) * iw;
    const y = v => M.top + ih - (v / topY) * ih;

    const svg = el('svg', { viewBox: `0 0 ${width} ${HEIGHT}`, height: HEIGHT, role: 'img', 'aria-label': cfg.ariaLabel || '' });
    container.appendChild(svg);

    // Grid + y ticks.
    const grid = el('g', {}, svg);
    for (let v = 0; v <= topY + 1e-9; v += stepY) {
      el('line', { x1: M.left, x2: width - M.right, y1: y(v), y2: y(v), stroke: v === 0 ? 'var(--axis)' : 'var(--grid)', 'stroke-width': 1, 'shape-rendering': 'crispEdges' }, grid);
      const t = el('text', { x: M.left - 8, y: y(v) + 4, 'text-anchor': 'end' }, grid);
      t.textContent = compactMoney(v);
    }
    for (const tk of xTicks(labels, iw)) {
      const t = el('text', { x: x(step ? tk.i + 0.5 : tk.i), y: HEIGHT - 6, 'text-anchor': 'middle' }, grid);
      t.textContent = tk.text;
    }

    const marks = el('g', {}, svg);
    if (type === 'stack') {
      layers.forEach((L, si) => {
        const top = [];
        const bot = [];
        for (let i = 0; i < n; i++) {
          if (step) {
            top.push([x(i), y(L.hi[i])], [x(i + 1), y(L.hi[i])]);
            bot.push([x(i), y(L.lo[i])], [x(i + 1), y(L.lo[i])]);
          } else {
            top.push([x(i), y(L.hi[i])]);
            bot.push([x(i), y(L.lo[i])]);
          }
        }
        const d = 'M' + top.map(p => p.join(',')).join('L') + 'L' + bot.reverse().map(p => p.join(',')).join('L') + 'Z';
        el('path', { d, fill: series[si].color, 'fill-opacity': 0.9 }, marks);
        // 2px surface gap along each layer's top edge separates neighbours.
        if (si < layers.length - 1) {
          el('path', { d: 'M' + top.map(p => p.join(',')).join('L'), fill: 'none', stroke: 'var(--surface-1)', 'stroke-width': 1.5, 'stroke-linejoin': 'round' }, marks);
        }
      });
    } else {
      series.forEach(s => {
        let d = '';
        let pen = false;
        let last = -1;
        s.values.forEach((v, i) => {
          if (v == null) { pen = false; return; }
          d += (pen ? 'L' : 'M') + x(i) + ',' + y(v);
          pen = true;
          last = i;
        });
        el('path', { d, fill: 'none', stroke: s.color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }, marks);
        if (last >= 0 && s.endDot) {
          el('circle', { cx: x(last), cy: y(s.values[last]), r: 4.5, fill: s.color, stroke: 'var(--surface-1)', 'stroke-width': 2 }, marks);
        }
      });
    }

    // Hover layer: crosshair + tooltip.
    const hover = el('g', { visibility: 'hidden', 'pointer-events': 'none' }, svg);
    const vline = el('line', { y1: M.top, y2: M.top + ih, stroke: 'var(--text-muted)', 'stroke-width': 1 }, hover);
    const dots = series.map(s => el('circle', { r: 4, fill: s.color, stroke: 'var(--surface-1)', 'stroke-width': 2 }, hover));

    const tip = document.createElement('div');
    tip.className = 'chart-tip';
    container.appendChild(tip);

    const hit = el('rect', { x: M.left, y: M.top, width: iw, height: ih, fill: 'transparent' }, svg);

    function show(evt) {
      const rect = svg.getBoundingClientRect();
      const px = ((evt.clientX - rect.left) / rect.width) * width;
      let i = step ? Math.floor(((px - M.left) / iw) * n) : Math.round(((px - M.left) / iw) * xDomain);
      i = Math.max(0, Math.min(n - 1, i));
      const cx = x(step ? i + 0.5 : i);
      vline.setAttribute('x1', cx);
      vline.setAttribute('x2', cx);
      hover.setAttribute('visibility', 'visible');

      let rows = '';
      let total = 0;
      let shown = 0;
      const order = type === 'stack' ? series.map((_, k) => k).reverse() : series.map((_, k) => k);
      for (const k of order) {
        const s = series[k];
        const v = s.values[i];
        const yv = type === 'stack' ? layers[k].hi[i] : v;
        if (v == null || (type === 'stack' && !v)) { dots[k].setAttribute('visibility', 'hidden'); continue; }
        dots[k].setAttribute('visibility', 'visible');
        dots[k].setAttribute('cx', cx);
        dots[k].setAttribute('cy', y(yv));
        total += v;
        shown++;
        rows += `<div class="t-row"><i class="swatch" style="background:${s.color}"></i>${escapeHtml(s.name)}<span class="v">${fmt(v)}</span></div>`;
      }
      if (!shown) rows = '<div class="t-row">Nothing saved</div>';
      if (type === 'stack' && shown > 1) rows += `<div class="t-row t-total">Total<span class="v">${fmt(total)}</span></div>`;
      tip.innerHTML = `<div class="t-title">${escapeHtml(titleFor(i))}</div>${rows}`;

      const crect = container.getBoundingClientRect();
      const left = rect.left - crect.left + (cx / width) * rect.width;
      const tw = tip.offsetWidth;
      const tipX = left + 14 + tw > crect.width ? left - 14 - tw : left + 14;
      tip.style.left = Math.max(0, tipX) + 'px';
      tip.style.top = (svg.offsetTop + M.top) + 'px';
      tip.classList.add('show');
    }
    function hide() {
      hover.setAttribute('visibility', 'hidden');
      tip.classList.remove('show');
    }
    hit.addEventListener('pointermove', show);
    hit.addEventListener('pointerdown', show);
    hit.addEventListener('pointerleave', hide);

    if (note) {
      const p = document.createElement('div');
      p.className = 'chart-note';
      p.textContent = note;
      container.appendChild(p);
    }
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  return { render, escapeHtml };
})();
