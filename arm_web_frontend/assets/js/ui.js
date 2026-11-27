/* =======================================================================
   通用 UI 工具：数字动画 / 提示 / 表格 / 分页 / 格式化
   ======================================================================= */
window.UI = (function () {
  'use strict';

  const $ = (s, root) => (root || document).querySelector(s);
  const $$ = (s, root) => Array.prototype.slice.call((root || document).querySelectorAll(s));

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
  }

  /* ------------------------------ 格式化 ------------------------------ */
  const pad = n => String(n).padStart(2, '0');

  function timeOf(isoStr) {
    const d = new Date(isoStr);
    return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
  }
  function dateTimeOf(isoStr) {
    const d = new Date(isoStr);
    return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
  }
  function nowClock() {
    const d = new Date();
    return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
  }
  const dur = ms => (ms / 1000).toFixed(1) + ' s';
  const pct = v => (Math.round(v * 10) / 10) + '%';

  /* ------------------------------ 数字滚动 ------------------------------ */
  function countTo(node, to, opt) {
    if (!node) return;
    opt = opt || {};
    const dec = opt.dec || 0;
    const durMs = opt.dur || 900;
    const unit = node.querySelector('.unit');
    const from = parseFloat(String(node.textContent).replace(/[^\d.\-]/g, '')) || 0;
    if (Math.abs(from - to) < 0.001 && unit) return;

    let finished = false;
    function write(v) {
      const txt = dec ? v.toFixed(dec) : Math.round(v).toLocaleString('en-US');
      if (unit) {
        node.textContent = txt;
        node.appendChild(unit);
      } else {
        node.textContent = txt + (opt.suffix || '');
      }
    }
    function finish() {
      if (finished) return;
      finished = true;
      write(to);
    }
    const t0 = (window.performance && performance.now) ? performance.now() : Date.now();
    function frame(t) {
      if (finished) return;
      const now = t || Date.now();
      const p = Math.max(0, Math.min(1, (now - t0) / durMs));
      const e = 1 - Math.pow(1 - p, 3);
      write(from + (to - from) * e);
      if (p < 1) requestAnimationFrame(frame); else finish();
    }
    requestAnimationFrame(frame);
    // 兜底：动画帧被节流（如后台标签页）时也要落到最终值
    setTimeout(finish, durMs + 250);
  }

  /* ------------------------------ Toast ------------------------------ */
  function toast(msg, type, icon) {
    const wrap = $('#toastWrap');
    if (!wrap) return;
    const t = document.createElement('div');
    t.className = 'toast ' + (type || '');
    t.innerHTML = '<span class="tdot"></span><span>' + esc(msg) + '</span>';
    wrap.appendChild(t);
    setTimeout(() => {
      t.classList.add('out');
      setTimeout(() => t.remove(), 400);
    }, 3200);
  }

  /* ------------------------------ 标签 ------------------------------ */
  function statusTag(s) {
    const map = { success: 'ok', failed: 'err', running: 'run', skipped: 'warn' };
    const name = { success: '成功', failed: '失败', running: '执行中', skipped: '跳过' };
    return '<span class="tag ' + (map[s] || '') + '"><span class="dot"></span>' + (name[s] || s) + '</span>';
  }
  function sourceTag(s) {
    const name = { auto: '自动分拣', voice: '语音指令', vla: 'VLA 智能操作', manual: '手动触发' };
    const cls = { auto: 'accent', voice: '', vla: '', manual: '' };
    return '<span class="tag ' + (cls[s] || '') + '">' + (name[s] || s) + '</span>';
  }
  function catDot(name, color) {
    return '<span style="display:inline-flex;align-items:center;gap:6px;">' +
      '<span class="dot" style="width:9px;height:9px;border-radius:3px;background:' + color + ';display:inline-block;"></span>' +
      esc(name) + '</span>';
  }

  /* ------------------------------ 表格 ------------------------------ */
  /**
   * cols: [{title, width, cls, html(row, i)}]
   */
  function renderTable(node, cols, rows, emptyText) {
    if (!node) return;
    let html = '<thead><tr>';
    cols.forEach(c => { html += '<th' + (c.width ? ' style="width:' + c.width + '"' : '') + '>' + esc(c.title) + '</th>'; });
    html += '</tr></thead><tbody>';
    if (!rows.length) {
      html += '<tr><td colspan="' + cols.length + '"><div class="table-empty">' + esc(emptyText || '暂无数据') + '</div></td></tr>';
    } else {
      rows.forEach((r, i) => {
        html += '<tr style="animation:fadeUp .4s var(--ease) ' + Math.min(i * 0.02, 0.4) + 's both">';
        cols.forEach(c => {
          html += '<td' + (c.cls ? ' class="' + c.cls + '"' : '') + '>' + c.html(r, i) + '</td>';
        });
        html += '</tr>';
      });
    }
    html += '</tbody>';
    node.innerHTML = html;
  }

  /* ------------------------------ 分页 ------------------------------ */
  function renderPager(node, opt) {
    if (!node) return;
    const total = Math.max(1, Math.ceil(opt.total / opt.size));
    const page = Math.min(Math.max(1, opt.page), total);
    let html = '<div class="pager">共 <b class="num">' + opt.total + '</b> 条 · 第 ' + page + ' / ' + total + ' 页</div>';
    html = '<div>共 <b class="num">' + opt.total + '</b> 条 · 第 <b class="num">' + page + '</b> / ' + total + ' 页</div><div class="pager-btns">';
    html += '<button class="pager-btn" data-p="1"' + (page === 1 ? ' disabled' : '') + '>«</button>';
    html += '<button class="pager-btn" data-p="' + (page - 1) + '"' + (page === 1 ? ' disabled' : '') + '>‹</button>';
    let start = Math.max(1, page - 2), end = Math.min(total, start + 4);
    start = Math.max(1, end - 4);
    for (let i = start; i <= end; i++) {
      html += '<button class="pager-btn' + (i === page ? ' active' : '') + '" data-p="' + i + '">' + i + '</button>';
    }
    html += '<button class="pager-btn" data-p="' + (page + 1) + '"' + (page === total ? ' disabled' : '') + '>›</button>';
    html += '<button class="pager-btn" data-p="' + total + '"' + (page === total ? ' disabled' : '') + '>»</button>';
    html += '</div>';
    node.innerHTML = html;
    $$('.pager-btn', node).forEach(b => {
      b.addEventListener('click', () => {
        const p = +b.dataset.p;
        if (!p || b.disabled) return;
        opt.onChange(p);
      });
    });
  }

  function downloadCsv(filename, headers, rows) {
    const esc2 = v => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
    const lines = [headers.map(esc2).join(',')];
    rows.forEach(r => lines.push(r.map(esc2).join(',')));
    const csv = '\ufeff' + lines.join('\r\n');
    const a = document.createElement('a');
    a.download = filename;
    if (typeof URL !== 'undefined' && URL.createObjectURL) {
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      a.href = URL.createObjectURL(blob);
      document.body.appendChild(a);
      a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
    } else {
      a.href = 'data:text/csv;charset=utf-8,' + encodeURIComponent(csv);
      document.body.appendChild(a);
      a.click();
      a.remove();
    }
  }

  return { $, $$, esc, timeOf, dateTimeOf, nowClock, dur, pct, countTo, toast, statusTag, sourceTag, catDot, renderTable, renderPager, downloadCsv };
})();
