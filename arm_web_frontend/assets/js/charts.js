/* =======================================================================
   轻量图表库（原生 SVG，无第三方依赖）
   sparkline / line / stackedBars / bars / donut / gauge
   ======================================================================= */
window.Charts = (function () {
  'use strict';

  const NS = 'http://www.w3.org/2000/svg';
  function el(tag, attrs) {
    const n = document.createElementNS(NS, tag);
    for (const k in attrs) n.setAttribute(k, attrs[k]);
    return n;
  }
  function makeSvg(w, h, cls) {
    const svg = el('svg', { viewBox: '0 0 ' + w + ' ' + h, preserveAspectRatio: 'xMidYMid meet' });
    if (cls) svg.setAttribute('class', cls);
    return svg;
  }
  function smoothPath(pts) {
    if (!pts.length) return '';
    let d = 'M' + pts[0][0] + ',' + pts[0][1];
    for (let i = 1; i < pts.length; i++) {
      const p0 = pts[i - 1], p1 = pts[i];
      const cx = (p0[0] + p1[0]) / 2;
      d += ' C' + cx + ',' + p0[1] + ' ' + cx + ',' + p1[1] + ' ' + p1[0] + ',' + p1[1];
    }
    return d;
  }
  function animateDraw(path) {
    try {
      const len = path.getTotalLength();
      path.style.setProperty('--len', len);
      path.style.strokeDasharray = len;
      path.style.strokeDashoffset = len;
      path.style.transition = 'stroke-dashoffset 1.2s cubic-bezier(.22,.61,.36,1)';
      requestAnimationFrame(() => { path.style.strokeDashoffset = '0'; });
      // 兜底：动画帧被节流时保证曲线可见
      setTimeout(() => { path.style.strokeDashoffset = '0'; }, 1400);
    } catch (e) { /* 忽略 */ }
  }
  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); }

  /* ------------------------------ 迷你趋势线 ------------------------------ */
  function sparkline(node, data, color) {
    if (!node) return;
    clear(node);
    if (!Array.isArray(data) || data.length < 2) return;   // 无数据时不绘制
    const w = 200, h = 34, pad = 3;
    const max = Math.max.apply(null, data.concat([1]));
    const min = Math.min.apply(null, data.concat([0]));
    const span = (max - min) || 1;
    const pts = data.map((v, i) => [
      pad + (i * (w - pad * 2)) / Math.max(1, data.length - 1),
      h - pad - ((v - min) / span) * (h - pad * 2)
    ]);
    const svg = makeSvg(w, h);
    const gid = 'sg' + Math.random().toString(36).slice(2, 8);
    const defs = el('defs');
    const lg = el('linearGradient', { id: gid, x1: '0', y1: '0', x2: '0', y2: '1' });
    lg.appendChild(el('stop', { offset: '0%', 'stop-color': color, 'stop-opacity': '.35' }));
    lg.appendChild(el('stop', { offset: '100%', 'stop-color': color, 'stop-opacity': '0' }));
    defs.appendChild(lg);
    svg.appendChild(defs);

    const d = smoothPath(pts);
    svg.appendChild(el('path', { d: d + ' L' + pts[pts.length - 1][0] + ',' + h + ' L' + pts[0][0] + ',' + h + ' Z', fill: 'url(#' + gid + ')' }));
    const line = el('path', { d: d, class: 'line-path', stroke: color });
    svg.appendChild(line);
    const last = pts[pts.length - 1];
    const dot = el('circle', { cx: last[0], cy: last[1], r: 2.6, fill: color });
    dot.style.opacity = '0';
    dot.style.transition = 'opacity .4s .9s';
    svg.appendChild(dot);
    node.appendChild(svg);
    animateDraw(line);
    requestAnimationFrame(() => { dot.style.opacity = '1'; });
  }

  /* ------------------------------ 折线图 ------------------------------ */
  function line(node, opts) {
    if (!node) return;
    clear(node);
    const W = 720, H = 240, L = 42, R = 14, T = 16, B = 30;
    const labels = opts.labels || [];
    const data = opts.data || [];
    if (!data.length) return;                              // 无数据时不绘制
    const color = opts.color || '#22d3ee';
    const max = Math.max.apply(null, data.concat([1])) * 1.15;
    const min = opts.min != null ? opts.min : 0;
    const span = (max - min) || 1;
    const svg = makeSvg(W, H);

    for (let i = 0; i <= 4; i++) {
      const y = T + ((H - T - B) * i) / 4;
      svg.appendChild(el('line', { x1: L, y1: y, x2: W - R, y2: y, class: 'grid-line' }));
      const t = el('text', { x: L - 8, y: y + 3, class: 'axis-text', 'text-anchor': 'end' });
      t.textContent = (max - (span * i) / 4).toFixed(opts.fixed != null ? opts.fixed : 1);
      svg.appendChild(t);
    }
    labels.forEach((lb, i) => {
      if (labels.length > 12 && i % Math.ceil(labels.length / 8) !== 0) return;
      const x = L + (i * (W - L - R)) / Math.max(1, labels.length - 1);
      const t = el('text', { x: x, y: H - 8, class: 'axis-text', 'text-anchor': 'middle' });
      t.textContent = lb;
      svg.appendChild(t);
    });

    const pts = data.map((v, i) => [
      L + (i * (W - L - R)) / Math.max(1, data.length - 1),
      T + (H - T - B) * (1 - (v - min) / span)
    ]);
    const d = smoothPath(pts);
    const gid = 'ln' + Math.random().toString(36).slice(2, 8);
    const defs = el('defs');
    const lg = el('linearGradient', { id: gid, x1: '0', y1: '0', x2: '0', y2: '1' });
    lg.appendChild(el('stop', { offset: '0%', 'stop-color': color, 'stop-opacity': '.28' }));
    lg.appendChild(el('stop', { offset: '100%', 'stop-color': color, 'stop-opacity': '0' }));
    defs.appendChild(lg);
    svg.appendChild(defs);
    svg.appendChild(el('path', { d: d + ' L' + pts[pts.length - 1][0] + ',' + (H - B) + ' L' + pts[0][0] + ',' + (H - B) + ' Z', fill: 'url(#' + gid + ')' }));
    const lp = el('path', { d: d, class: 'line-path', stroke: color });
    svg.appendChild(lp);
    pts.forEach((p, i) => {
      const c = el('circle', { cx: p[0], cy: p[1], r: 2.8, fill: '#0b1220', stroke: color, 'stroke-width': 1.8 });
      c.style.opacity = '0';
      c.style.transition = 'opacity .35s ' + (0.6 + i * 0.05) + 's';
      const tt = el('title');
      tt.textContent = labels[i] + '：' + data[i].toFixed(opts.fixed != null ? opts.fixed : 1);
      c.appendChild(tt);
      svg.appendChild(c);
      requestAnimationFrame(() => { c.style.opacity = '1'; });
    });
    node.appendChild(svg);
    animateDraw(lp);
  }

  /* --------------------------- 堆叠柱状图 --------------------------- */
  function stackedBars(node, opts) {
    if (!node) return;
    clear(node);
    const W = 720, H = 240, L = 42, R = 14, T = 16, B = 30;
    const labels = opts.labels || [];
    const series = opts.series || [];
    const totals = labels.map((_, i) => series.reduce((s, sr) => s + (sr.data[i] || 0), 0));
    const max = Math.max.apply(null, totals.concat([1])) * 1.18;
    const svg = makeSvg(W, H);

    for (let i = 0; i <= 4; i++) {
      const y = T + ((H - T - B) * i) / 4;
      svg.appendChild(el('line', { x1: L, y1: y, x2: W - R, y2: y, class: 'grid-line' }));
      const t = el('text', { x: L - 8, y: y + 3, class: 'axis-text', 'text-anchor': 'end' });
      t.textContent = Math.round(max - (max * i) / 4);
      svg.appendChild(t);
    }

    const slot = (W - L - R) / Math.max(1, labels.length);
    const bw = Math.min(30, slot * 0.62);
    labels.forEach((lb, i) => {
      const cx = L + slot * i + slot / 2;
      const t = el('text', { x: cx, y: H - 8, class: 'axis-text', 'text-anchor': 'middle' });
      t.textContent = lb;
      svg.appendChild(t);
      let acc = 0;
      series.forEach(sr => {
        const v = sr.data[i] || 0;
        if (!v) return;
        const h = ((H - T - B) * v) / max;
        const y = H - B - acc - h;
        const rect = el('rect', {
          x: cx - bw / 2, y: H - B, width: bw, height: 0,
          rx: 3, fill: sr.color, class: 'bar-rect', opacity: '.92'
        });
        const tt = el('title');
        tt.textContent = lb + ' · ' + sr.name + '：' + v + ' 件';
        rect.appendChild(tt);
        svg.appendChild(rect);
        requestAnimationFrame(() => {
          rect.setAttribute('y', y);
          rect.setAttribute('height', h);
        });
        acc += h;
      });
    });
    node.appendChild(svg);
  }

  /* ------------------------------ 柱状图 ------------------------------ */
  function bars(node, data, opts) {
    opts = opts || {};
    if (!node) return;
    clear(node);
    const W = 640, H = 220, L = 34, R = 12, T = 16, B = 34;
    const max = Math.max.apply(null, data.map(d => d.value).concat([1])) * 1.2;
    const svg = makeSvg(W, H);
    for (let i = 0; i <= 4; i++) {
      const y = T + ((H - T - B) * i) / 4;
      svg.appendChild(el('line', { x1: L, y1: y, x2: W - R, y2: y, class: 'grid-line' }));
      const t = el('text', { x: L - 8, y: y + 3, class: 'axis-text', 'text-anchor': 'end' });
      t.textContent = Math.round(max - (max * i) / 4);
      svg.appendChild(t);
    }
    const slot = (W - L - R) / Math.max(1, data.length);
    const bw = Math.min(56, slot * 0.5);
    data.forEach((d, i) => {
      const cx = L + slot * i + slot / 2;
      const h = ((H - T - B) * d.value) / max;
      const y = H - B - h;
      const rect = el('rect', { x: cx - bw / 2, y: H - B, width: bw, height: 0, rx: 5, fill: d.color, class: 'bar-rect', opacity: '.9' });
      const tt = el('title');
      tt.textContent = d.name + '：' + d.value;
      rect.appendChild(tt);
      svg.appendChild(rect);
      requestAnimationFrame(() => { rect.setAttribute('y', y); rect.setAttribute('height', h); });

      const lb = el('text', { x: cx, y: H - 12, class: 'axis-text', 'text-anchor': 'middle' });
      lb.textContent = d.name;
      svg.appendChild(lb);
      const vl = el('text', { x: cx, y: y - 6, class: 'axis-text', 'text-anchor': 'middle', fill: d.color });
      vl.textContent = d.value;
      vl.style.opacity = '0';
      vl.style.transition = 'opacity .4s .7s';
      svg.appendChild(vl);
      requestAnimationFrame(() => { vl.style.opacity = '1'; });
    });
    node.appendChild(svg);
  }

  /* ------------------------------ 环形图 ------------------------------ */
  function donut(node, data, opts) {
    opts = opts || {};
    if (!node) return;
    clear(node);
    const total = data.reduce((s, d) => s + d.value, 0) || 1;
    const size = 168, r = 62, sw = 17, c = 2 * Math.PI * r;
    const wrap = document.createElement('div');
    wrap.className = 'donut';
    const svg = makeSvg(size, size);
    svg.setAttribute('viewBox', '0 0 ' + size + ' ' + size);
    svg.appendChild(el('circle', { cx: size / 2, cy: size / 2, r: r, fill: 'none', stroke: 'rgba(148,163,184,.14)', 'stroke-width': sw }));

    let acc = 0;
    data.forEach(d => {
      const len = (d.value / total) * c;
      const seg = el('circle', {
        cx: size / 2, cy: size / 2, r: r, fill: 'none',
        stroke: d.color, 'stroke-width': sw, 'stroke-linecap': 'butt',
        'stroke-dasharray': '0 ' + c, 'stroke-dashoffset': -acc
      });
      seg.style.transition = 'stroke-dasharray 1.1s cubic-bezier(.22,.61,.36,1)';
      const tt = el('title');
      tt.textContent = d.name + '：' + d.value + '（' + ((d.value / total) * 100).toFixed(1) + '%）';
      seg.appendChild(tt);
      svg.appendChild(seg);
      const target = len + ' ' + (c - len);
      requestAnimationFrame(() => { seg.setAttribute('stroke-dasharray', target); });
      acc += len;
    });
    wrap.appendChild(svg);

    const center = document.createElement('div');
    center.className = 'donut-center';
    center.innerHTML = '<div class="dv num">' + (opts.centerValue != null ? opts.centerValue : total) + '</div>' +
      '<div class="dl">' + (opts.centerLabel || '总数') + '</div>';
    wrap.appendChild(center);

    const legend = document.createElement('div');
    legend.className = 'donut-legend';
    data.forEach(d => {
      const it = document.createElement('div');
      it.className = 'dl-item';
      it.innerHTML = '<span class="dot" style="background:' + d.color + '"></span>' +
        '<span class="n">' + d.name + '</span>' +
        '<span class="v num">' + d.value + '</span>' +
        '<span class="p num">' + ((d.value / total) * 100).toFixed(1) + '%</span>';
      legend.appendChild(it);
    });

    node.appendChild(wrap);
    node.appendChild(legend);
  }

  /* ------------------------------ 仪表盘 ------------------------------ */
  function gauge(value, max, color, label, unit) {
    const size = 96, r = 38, sw = 9;
    const c = 2 * Math.PI * r;
    const pct = Math.max(0, Math.min(1, value / max));
    const wrap = document.createElement('div');
    wrap.className = 'gauge';
    const svg = makeSvg(size, size);
    svg.style.transform = 'rotate(-90deg)';
    svg.appendChild(el('circle', { cx: size / 2, cy: size / 2, r: r, fill: 'none', stroke: 'rgba(148,163,184,.14)', 'stroke-width': sw, 'stroke-linecap': 'round' }));
    const seg = el('circle', {
      cx: size / 2, cy: size / 2, r: r, fill: 'none', stroke: color, 'stroke-width': sw,
      'stroke-linecap': 'round', 'stroke-dasharray': '0 ' + c
    });
    seg.style.transition = 'stroke-dasharray 1.1s cubic-bezier(.22,.61,.36,1)';
    svg.appendChild(seg);
    requestAnimationFrame(() => { seg.setAttribute('stroke-dasharray', (c * pct) + ' ' + (c - c * pct)); });

    const v = document.createElement('div');
    v.className = 'gv num';
    v.textContent = (Math.round(value * 10) / 10) + (unit || '%');
    const l = document.createElement('div');
    l.className = 'gl';
    l.textContent = label;

    wrap.appendChild(svg);
    wrap.appendChild(v);
    wrap.appendChild(l);
    return wrap;
  }

  return { sparkline, line, stackedBars, bars, donut, gauge, clear };
})();
