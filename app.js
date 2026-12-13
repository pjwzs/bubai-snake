/* 玉米蛇记录 · app.js
 * 纯前端、零依赖。数据存 localStorage，可一键同步到电脑上的 data.json。
 * 记录类型：feed 喂食 / weight 体重 / shed 蜕皮 / poop 排泄 / note 备注
 */
(function () {
  'use strict';

  var KEY = 'cornsnake.v2';
  var APP_VERSION = '1.1.0';
  var SERVER = location.protocol === 'http:' || location.protocol === 'https:';
  // 是否接上了本文件夹的小服务器（有 /api/*）。放公网静态托管时没有，走纯本地模式。
  var API = false;
  var DEBUG = /[?&]debug\b/.test(location.search);

  /* ---------------- 基础工具 ---------------- */

  function $(s, r) { return (r || document).querySelector(s); }
  function $$(s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function n1(v) {
    var r = Math.round(v * 10) / 10;
    return r % 1 === 0 ? String(r) : r.toFixed(1);
  }
  function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }

  function ymd(d) {
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  function todayStr() { return ymd(new Date()); }
  function parseYMD(s) {
    var p = String(s || '').split('-').map(Number);
    if (p.length !== 3 || !p[0] || !p[1] || !p[2]) return new Date(NaN);
    return new Date(p[0], p[1] - 1, p[2]);
  }
  function validDate(s) { return /^\d{4}-\d{2}-\d{2}$/.test(s || '') && !isNaN(parseYMD(s).getTime()); }
  function daysBetween(a, b) { return Math.round((parseYMD(b) - parseYMD(a)) / 86400000); }
  function addDays(s, n) {
    var d = parseYMD(s); d.setDate(d.getDate() + n); return ymd(d);
  }
  var WD = ['日', '一', '二', '三', '四', '五', '六'];
  function weekday(s) { return '周' + WD[parseYMD(s).getDay()]; }
  function fmtMD(s) { var p = s.split('-'); return Number(p[1]) + '月' + Number(p[2]) + '日'; }
  function fmtYMD(s) { var p = s.split('-'); return p[0] + '年' + Number(p[1]) + '月' + Number(p[2]) + '日'; }
  function fmtYM(s) { var p = s.split('-'); return p[0] + ' 年 ' + Number(p[1]) + ' 月'; }
  function byDate(a, b) {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1;
    return (a.createdAt || 0) - (b.createdAt || 0);
  }
  function sum(a) { return a.reduce(function (x, y) { return x + y; }, 0); }
  function avg(a) { return a.length ? sum(a) / a.length : 0; }

  /* ---------------- 数据模型 ---------------- */

  function defaultState() {
    var t = todayStr();
    return {
      version: 2,
      snake: {
        name: '不白',
        species: '玉米蛇',
        birth: '2026-08-12',
        sex: '',
        morph: '',
        home: '',
        note: ''
      },
      feedInterval: 5,
      records: [{
        id: uid(), kind: 'weight', date: t, weight: 8, note: '初始体重',
        createdAt: Date.now()
      }],
      settings: {
        theme: 'auto',
        autoSave: true,
        backupWarnDays: 14,
        lastBackupAt: null
      },
      ui: { tab: 'home', filter: 'all' }
    };
  }

  function normalize(p) {
    var d = defaultState();
    if (!p || typeof p !== 'object') return d;
    var s = {
      version: 2,
      snake: Object.assign({}, d.snake, (p.snake && typeof p.snake === 'object') ? p.snake : {}),
      feedInterval: isNum(Number(p.feedInterval)) && Number(p.feedInterval) > 0 ? Number(p.feedInterval) : d.feedInterval,
      records: Array.isArray(p.records) ? p.records.filter(function (r) {
        return r && validDate(r.date) && ['feed', 'weight', 'shed', 'poop', 'note'].indexOf(r.kind) >= 0;
      }).map(function (r) {
        r.id = r.id || uid();
        r.createdAt = r.createdAt || 0;
        return r;
      }) : d.records,
      settings: Object.assign({}, d.settings, (p.settings && typeof p.settings === 'object') ? p.settings : {}),
      ui: Object.assign({}, d.ui, (p.ui && typeof p.ui === 'object') ? p.ui : {})
    };
    if (['auto', 'light', 'dark'].indexOf(s.settings.theme) < 0) s.settings.theme = 'auto';
    if (['home', 'log', 'chart', 'settings'].indexOf(s.ui.tab) < 0) s.ui.tab = 'home';
    return s;
  }

  var HAD_LOCAL = false;
  var S;
  try {
    var raw = localStorage.getItem(KEY);
    if (raw) { S = normalize(JSON.parse(raw)); HAD_LOCAL = true; }
  } catch (e) { console.warn('读取本地数据失败', e); }
  if (!S) S = defaultState();

  var saveTimer = null;
  function persist(opts) {
    try { localStorage.setItem(KEY, JSON.stringify(S)); }
    catch (e) { toast('本地保存失败：' + e.message); }
    if (API && S.settings.autoSave) scheduleServerSave();
    if (opts && opts.render) render();
  }

  /* ---------------- 与电脑文件同步 ---------------- */

  function scheduleServerSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(function () { pushToServer(true); }, 900);
  }

  var pushing = null;
  function pushToServer(silent) {
    if (!API) { toast('这个打开方式不支持写入电脑文件'); return Promise.resolve(false); }
    if (pushing) return pushing;
    pushing = fetch('api/save', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(S)
    }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }).then(function (j) {
      S.settings.lastBackupAt = todayStr();
      localStorage.setItem(KEY, JSON.stringify(S));
      if (!silent) toast('已保存到 data.json');
      render();
      return true;
    }).catch(function (e) {
      if (!silent) toast('保存失败：' + e.message);
      return false;
    }).then(function (v) {
      pushing = null;
      return v;
    });
    return pushing;
  }

  function pullFromServer() {
    if (!API) { toast('这个打开方式读不到电脑文件'); return Promise.resolve(null); }
    return fetch('api/load', { cache: 'no-store' }).then(function (r) {
      if (r.status === 404) return null;
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }).catch(function (e) {
      console.warn('读取 data.json 失败', e);
      return null;
    });
  }

  /* ---------------- 主题 ---------------- */

  var mqDark = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  function applyTheme() {
    var t = S.settings.theme || 'auto';
    document.documentElement.setAttribute('data-theme', t);
    var dark = t === 'dark' || (t === 'auto' && mqDark && mqDark.matches);
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', dark ? '#14100D' : '#FBF6EF');
  }
  if (mqDark && mqDark.addEventListener) {
    mqDark.addEventListener('change', function () { if (S.settings.theme === 'auto') applyTheme(); });
  }

  /* ---------------- toast ---------------- */

  var toastTimer = null;
  function toast(msg) {
    var el = $('#toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove('show'); }, 2200);
  }

  /* ---------------- 派生数据 ---------------- */

  function recs(kind) {
    return S.records.filter(function (r) { return kind ? r.kind === kind : true; }).sort(byDate);
  }
  function feeds() { return recs('feed'); }
  function eatenFeeds() { return feeds().filter(function (r) { return r.result !== 'refused'; }); }
  function weights() { return recs('weight').filter(function (r) { return isNum(r.weight); }); }

  function lastWeight() {
    var w = weights();
    return w.length ? w[w.length - 1] : null;
  }
  function lastFeed() {
    var f = eatenFeeds();
    return f.length ? f[f.length - 1] : null;
  }
  function feedGaps() {
    var f = eatenFeeds(), out = [];
    for (var i = 1; i < f.length; i++) {
      out.push({ d: daysBetween(f[i - 1].date, f[i].date), date: f[i].date });
    }
    return out;
  }
  function avgGap() {
    var g = feedGaps();
    return g.length ? avg(g.map(function (x) { return x.d; })) : 0;
  }
  function nextFeedDate() {
    var lf = lastFeed();
    if (!lf) return null;
    var iv = avgGap() || S.feedInterval;
    return addDays(lf.date, Math.round(iv));
  }
  function ageText(birth) {
    if (!validDate(birth)) return '';
    var b = parseYMD(birth), t = parseYMD(todayStr());
    if (t < b) return '';
    var months = (t.getFullYear() - b.getFullYear()) * 12 + (t.getMonth() - b.getMonth());
    if (t.getDate() < b.getDate()) months--;
    if (months < 0) months = 0;
    var anchor = new Date(b.getFullYear(), b.getMonth() + months, b.getDate());
    var days = Math.round((t - anchor) / 86400000);
    if (months < 1) return days + ' 天';
    return months + ' 个月' + (days > 0 ? ' ' + days + ' 天' : '');
  }
  function isPoop(r) { return r.kind === 'poop' || (r.kind === 'feed' && !!r.poop); }
  function isShed(r) { return r.kind === 'shed' || (r.kind === 'feed' && !!r.shed); }

  /* ---------------- 记录展示 ---------------- */

  var KIND_LABEL = { feed: '喂食', weight: '体重', shed: '蜕皮', poop: '排泄', note: '备注' };

  var ICONS = {
    feed: '<path d="M4.5 12.6h15a7.5 7.5 0 0 1-15 0z"/><path d="M9.4 9.4h5.2"/>',
    weight: '<path d="M6.3 9.7v4.6M9.2 7.9v8.2M14.8 7.9v8.2M17.7 9.7v4.6"/><path d="M9.2 12h5.6"/>',
    shed: '<path d="M4.6 8.6c3.6 0 3.6 7.2 7.4 7.2s3.8-7.2 7.4-7.2"/><path d="M4.6 17.6h4.6"/>',
    poop: '<path d="M12 4.8c3 4.1 4.6 6.5 4.6 8.8a4.6 4.6 0 0 1-9.2 0c0-2.3 1.6-4.7 4.6-8.8z"/>',
    note: '<path d="M5.4 8.6h13.2M5.4 12h13.2M5.4 15.4h8.2"/>',
    snake: '<path d="M5 7c3.2 0 3.2 6.4 7 6.4s3.6-6.4 7-6.4"/><circle cx="7.2" cy="5.4" r=".9"/>'
  };

  function icon(kind) {
    return '<svg viewBox="0 0 24 24" aria-hidden="true">' + (ICONS[kind] || ICONS.note) + '</svg>';
  }

  function fmtShort(s) {
    var p = s.split('-');
    return Number(p[1]) + '.' + Number(p[2]) + ' ' + weekday(s);
  }

  function view_of(r) {
    var title = KIND_LABEL[r.kind] || '记录';
    var meta = '';
    var note = r.note || '';
    var cls = '';

    if (r.kind === 'feed') {
      if (r.result === 'refused') { title = '拒食'; cls = 'is-refuse'; }
      else if (r.result === 'partial') { title = '喂食 · 只吃一部分'; }
      var bits = [];
      if (r.prey) bits.push(r.prey + (r.size ? '（' + r.size + '）' : ''));
      if (isNum(r.preyWeight) && r.preyWeight) bits.push(r.preyWeight + ' g');
      if (r.poop) bits.push('同时排泄');
      if (r.shed) bits.push('同时蜕皮');
      meta = bits.join(' · ');
    } else if (r.kind === 'weight') {
      meta = (isNum(r.weight) ? n1(r.weight) + ' g' : '—') + (isNum(r.length) && r.length ? ' · ' + n1(r.length) + ' cm' : '');
    } else if (r.kind === 'shed') {
      meta = r.quality || '完整';
    } else if (r.kind === 'poop') {
      meta = r.state || '';
    } else {
      meta = '';
      note = r.text || '';
    }

    return { title: title, meta: meta, note: note, cls: cls };
  }

  function itemHTML(r) {
    var v = view_of(r);
    var note = v.note ? '<span class="inote">' + esc(v.note) + '</span>' : '';
    var meta = v.meta ? '<span class="im">' + esc(v.meta) + '</span>' : '';
    return '<button class="item ' + v.cls + '" data-kind="' + r.kind + '" data-act="edit" data-id="' + r.id + '">' +
      '<span class="ic">' + icon(r.kind) + '</span>' +
      '<span class="ib">' +
      '<span class="it"><b>' + esc(v.title) + '</b><time>' + fmtShort(r.date) + '</time></span>' +
      meta + note +
      '</span></button>';
  }

  /* ---------------- 图表 ---------------- */

  function emptyBox(kind, title, desc) {
    return '<div class="empty"><div class="mark">' + icon(kind) + '</div><h3>' + esc(title) + '</h3><p>' + esc(desc) + '</p></div>';
  }

  // 把轴范围修成整齐的刻度（1/2/2.5/5 × 10^n），避免出现 22.3 这种刻度
  function niceScale(min, max, maxTicks) {
    maxTicks = maxTicks || 4;
    if (!(max > min)) { max = min + 1; }
    var span = max - min;
    var base = Math.pow(10, Math.floor(Math.log(span / maxTicks) / Math.LN10));
    var mults = [1, 2, 2.5, 5, 10];
    var step = base * 10;
    for (var i = 0; i < mults.length; i++) {
      if (span / (base * mults[i]) <= maxTicks) { step = base * mults[i]; break; }
    }
    return {
      lo: Math.floor(min / step) * step,
      hi: Math.ceil(max / step) * step,
      step: step
    };
  }

  function weightChart() {
    var pts = weights();
    if (!pts.length) return emptyBox('weight', '还没有体重记录', '记下体重，这里会画出增重曲线');

    var W = 340, H = 196, P = { l: 34, r: 16, t: 20, b: 24 };
    var iw = W - P.l - P.r, ih = H - P.t - P.b;
    var vals = pts.map(function (p) { return p.weight; });
    var vmin = Math.min.apply(null, vals), vmax = Math.max.apply(null, vals);
    if (vmax - vmin < 0.5) { vmax += 1; vmin = Math.max(0, vmin - 1); }
    var pad = (vmax - vmin) * 0.16;
    var ns = niceScale(vmin - pad, vmax + pad, 3);
    vmin = ns.lo; vmax = ns.hi;

    function X(i) { return pts.length === 1 ? P.l + iw / 2 : P.l + iw * i / (pts.length - 1); }
    function Y(v) { return P.t + ih - (v - vmin) / (vmax - vmin) * ih; }

    var g = '';
    for (var tv = vmin; tv <= vmax + 1e-9; tv += ns.step) {
      var y = Y(tv);
      g += '<line class="grid" x1="' + P.l + '" y1="' + y.toFixed(1) + '" x2="' + (W - P.r) + '" y2="' + y.toFixed(1) + '"/>';
      g += '<text x="' + (P.l - 8) + '" y="' + (y + 3).toFixed(1) + '" text-anchor="end">' + n1(tv) + '</text>';
    }

    var line = '', area = '';
    pts.forEach(function (p, i) {
      line += (i ? 'L' : 'M') + X(i).toFixed(1) + ',' + Y(p.weight).toFixed(1) + ' ';
    });
    if (pts.length > 1) {
      area = '<path class="area" d="' + line + 'L' + X(pts.length - 1).toFixed(1) + ',' + (P.t + ih) + ' L' + X(0).toFixed(1) + ',' + (P.t + ih) + ' Z"/>';
    }

    var dots = '';
    pts.forEach(function (p, i) {
      var last = i === pts.length - 1;
      dots += '<circle class="' + (last ? 'dot-last' : 'dot') + '" cx="' + X(i).toFixed(1) + '" cy="' + Y(p.weight).toFixed(1) + '" r="' + (last ? 3.4 : 2.2) + '"/>';
      if (last) {
        var ly = Y(p.weight) - 9;
        dots += '<text class="vlabel" x="' + X(i).toFixed(1) + '" y="' + (ly < 12 ? Y(p.weight) + 15 : ly).toFixed(1) + '" text-anchor="middle">' + n1(p.weight) + ' g</text>';
      }
    });

    var labels = '<text x="' + P.l + '" y="' + (H - 4) + '" text-anchor="start">' + pts[0].date.slice(5).replace('-', '.') + '</text>';
    if (pts.length > 1) {
      labels += '<text x="' + (W - P.r) + '" y="' + (H - 4) + '" text-anchor="end">' + pts[pts.length - 1].date.slice(5).replace('-', '.') + '</text>';
    }
    if (pts.length >= 5) {
      var mi = Math.floor((pts.length - 1) / 2);
      labels += '<text x="' + X(mi).toFixed(1) + '" y="' + (H - 4) + '" text-anchor="middle">' + pts[mi].date.slice(5).replace('-', '.') + '</text>';
    }

    return '<svg class="chart" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="体重曲线">' +
      g + area + '<path class="line" d="' + line.trim() + '"/>' + dots + labels + '</svg>';
  }

  function intervalChart() {
    var gaps = feedGaps();
    if (gaps.length < 1) return emptyBox('note', '还画不出喂食间隔', '连着记两次喂食，这里就会出现间隔柱状图');

    var bars = gaps.slice(-12);
    var W = 340, H = 164, P = { l: 28, r: 12, t: 18, b: 22 };
    var iw = W - P.l - P.r, ih = H - P.t - P.b;
    var maxV = Math.max.apply(null, bars.map(function (b) { return b.d; }));
    var target = S.feedInterval;
    var ns = niceScale(0, Math.max(maxV + 1, target + 1), 3);
    var top = ns.hi;

    var slot = iw / bars.length;
    var bw = Math.min(slot * 0.6, 22);
    var out = '';
    for (var tv = 0; tv <= top + 1e-9; tv += ns.step) {
      var y = P.t + ih - ih * tv / top;
      out += '<line class="grid" x1="' + P.l + '" y1="' + y.toFixed(1) + '" x2="' + (W - P.r) + '" y2="' + y.toFixed(1) + '"/>';
      out += '<text x="' + (P.l - 8) + '" y="' + (y + 3).toFixed(1) + '" text-anchor="end">' + n1(tv) + '</text>';
    }

    bars.forEach(function (b, i) {
      var x = P.l + slot * i + (slot - bw) / 2;
      var h = ih * b.d / top;
      out += '<rect class="bar' + (b.d > target + 2 ? ' over' : '') + '" x="' + x.toFixed(1) + '" y="' + (P.t + ih - h).toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + Math.max(h, 1).toFixed(1) + '" rx="1.5"/>';
      out += '<text x="' + (x + bw / 2).toFixed(1) + '" y="' + (P.t + ih - h - 5).toFixed(1) + '" text-anchor="middle">' + n1(b.d) + '</text>';
    });

    out += '<text x="' + P.l + '" y="' + (H - 4) + '" text-anchor="start">' + bars[0].date.slice(5).replace('-', '.') + '</text>';
    out += '<text x="' + (W - P.r) + '" y="' + (H - 4) + '" text-anchor="end">' + bars[bars.length - 1].date.slice(5).replace('-', '.') + '</text>';

    return '<svg class="chart" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="喂食间隔">' + out + '</svg>';
  }

  /* ---------------- 渲染：外壳 ---------------- */

  function render() {
    renderAppbar();
    renderTabs();
    var fn = { home: viewHome, log: viewLog, chart: viewChart, settings: viewSettings }[S.ui.tab] || viewHome;
    $('#view').innerHTML = fn();
    document.title = (S.snake.name || '玉米蛇') + ' · 玉米蛇记录';
  }

  function renderAppbar() {
    var lw = lastWeight();
    var sub = [S.snake.species || '玉米蛇', ageText(S.snake.birth)].filter(Boolean).join(' · ');
    $('#appbar').innerHTML =
      '<div class="ab-left">' +
      '<div class="ab-name">' + esc(S.snake.name || '未命名') + '</div>' +
      '<div class="ab-sub">' + esc(sub) + '</div>' +
      '</div>' +
      (lw ? '<div class="ab-right"><div class="v"><b>' + n1(lw.weight) + '</b><i>g</i></div><span>最近体重</span></div>' : '');
  }

  function renderTabs() {
    $$('#tabbar .tab').forEach(function (b) {
      b.classList.toggle('active', b.dataset.tab === S.ui.tab);
    });
  }

  /* ---------------- 视图：概览 ---------------- */

  function statusCard() {
    var lf = lastFeed();
    if (!lf) {
      return '<section class="hero none">' +
        '<div class="eyebrow">Next feed · 下次喂食</div>' +
        '<div class="hero-num"><span class="n t">还没有记录</span></div>' +
        '<div class="hero-meta">记下第一次喂食，这里会自动算周期</div>' +
        '</section>';
    }
    var iv = Math.round(avgGap() || S.feedInterval);
    var next = addDays(lf.date, iv);
    var over = daysBetween(next, todayStr());
    var cls = over < 0 ? 'ok' : over === 0 ? 'due' : 'late';

    var body;
    if (over === 0) {
      body = '<div class="hero-num"><span class="n t">今天该喂</span></div>';
    } else if (over < 0) {
      body = '<div class="hero-num"><span class="n">' + (-over) + '</span><span class="u">天后</span></div>';
    } else {
      body = '<div class="hero-num"><span class="n">' + over + '</span><span class="u">天超期</span></div>';
    }

    var meta = '上次 ' + fmtMD(lf.date) + '（' + weekday(lf.date) + '）· 平均 ' + iv + ' 天';

    return '<section class="hero ' + cls + '">' +
      '<div class="eyebrow">Next feed · 下次喂食</div>' +
      body +
      '<div class="hero-meta">' + meta + '</div>' +
      '</section>';
  }

  function backupBanner() {
    if (S.records.length < 3) return '';
    var last = S.settings.lastBackupAt;
    var warnDays = S.settings.backupWarnDays || 14;
    var first = S.records.slice().sort(byDate)[0].date;
    var days = last ? daysBetween(last, todayStr()) : daysBetween(first, todayStr());
    if (days < warnDays) return '';
    var msg = last ? '已经 ' + days + ' 天没备份了' : '已经 ' + days + ' 天没备份过';
    return '<div class="banner">' +
      '<div class="b-body"><b>' + msg + '</b><p>' +
      (API ? '点一下写进电脑的 data.json' : '导出成文件存到电脑或网盘') +
      '</p></div>' +
      '<button class="btn sm line" data-act="' + (API ? 'save-server' : 'export-json') + '">备份</button></div>';
  }

  function homeStats() {
    var g = feedGaps();
    var avgv = g.length ? avg(g.map(function (x) { return x.d; })) : (S.feedInterval || 0);
    var thisMonth = todayStr().slice(0, 7);
    var mFeed = feeds().filter(function (r) {
      return r.date.slice(0, 7) === thisMonth && r.result !== 'refused';
    }).length;
    var ws = weights();
    var gain = ws.length > 1 ? ws[ws.length - 1].weight - ws[0].weight : null;

    return '<div class="statrow">' +
      '<div class="st"><i>平均间隔</i><b>' + n1(avgv) + '<span>天</span></b></div>' +
      '<div class="st"><i>本月喂食</i><b>' + mFeed + '<span>次</span></b></div>' +
      '<div class="st"><i>累计增重</i><b>' + (gain === null ? '—' : (gain >= 0 ? '+' : '') + n1(gain)) + (gain === null ? '' : '<span>g</span>') + '</b></div>' +
      '</div>';
  }

  function viewHome() {
    var recent = S.records.slice().sort(byDate).reverse().slice(0, 5);
    var recentHTML = recent.length
      ? '<div class="block"><div class="list">' + recent.map(itemHTML).join('') + '</div></div>'
      : '<div class="block">' + emptyBox('snake', '欢迎，' + (S.snake.name || '新朋友'), '点下面的按钮记第一次喂食或体重') + '</div>';

    return '' +
      statusCard() +
      '<div class="quick">' +
      '<button class="btn primary" data-act="add" data-kind="feed">记一次喂食</button>' +
      '<button class="btn line" data-act="add" data-kind="weight">记体重</button>' +
      '</div>' +
      backupBanner() +
      homeStats() +
      '<div class="sec-head"><h2>最近动态</h2>' +
      (S.records.length > 5 ? '<button class="link" data-act="tab" data-tab="log">全部 ' + S.records.length + ' 条 →</button>' : '') +
      '</div>' +
      recentHTML;
  }

  /* ---------------- 视图：记录 ---------------- */

  var FILTERS = [
    { k: 'all', t: '全部' },
    { k: 'feed', t: '喂食' },
    { k: 'weight', t: '体重' },
    { k: 'shed', t: '蜕皮' },
    { k: 'poop', t: '排泄' }
  ];

  function viewLog() {
    var f = S.ui.filter || 'all';
    var tabs = '<div class="tabs">' + FILTERS.map(function (x) {
      return '<button class="' + (f === x.k ? 'on' : '') + '" data-act="filter" data-f="' + x.k + '">' + x.t + '</button>';
    }).join('') + '</div>';

    var list = S.records.slice().sort(byDate).reverse().filter(function (r) {
      if (f === 'all') return true;
      if (f === 'feed') return r.kind === 'feed';
      if (f === 'poop') return isPoop(r);
      if (f === 'shed') return isShed(r);
      return r.kind === f;
    });

    if (!list.length) {
      return tabs + '<div class="block">' + emptyBox('note', '这里还是空的', '点下面的 + 添加第一条记录') + '</div>';
    }

    var html = '', lastMonth = '';
    list.forEach(function (r) {
      var m = r.date.slice(0, 7);
      if (m !== lastMonth) {
        lastMonth = m;
        html += '<div class="month">' + fmtYM(r.date + '-01') + '</div>';
      }
      html += itemHTML(r);
    });

    return tabs + '<div class="block"><div class="list">' + html + '</div></div>';
  }

  /* ---------------- 视图：曲线 ---------------- */

  function blockHead(title, right) {
    return '<div class="block-head"><h3>' + esc(title) + '</h3><span>' + esc(right) + '</span></div>';
  }

  function viewChart() {
    var ws = weights();
    var fs = feeds();
    var refused = fs.filter(function (r) { return r.result === 'refused'; }).length;
    var shedN = S.records.filter(isShed).length;
    var poopN = S.records.filter(isPoop).length;
    var trend = '';

    if (ws.length > 1) {
      var first = ws[0], last = ws[ws.length - 1];
      var days = daysBetween(first.date, last.date);
      if (days > 0) {
        var perMonth = (last.weight - first.weight) / days * 30.4;
        trend = '<p class="note">从 ' + fmtMD(first.date) + ' 的 <b>' + n1(first.weight) + ' g</b> 长到 ' +
          fmtMD(last.date) + ' 的 <b>' + n1(last.weight) + ' g</b>，折合每月 <b>' +
          (perMonth >= 0 ? '+' : '') + n1(perMonth) + ' g</b>。' +
          (perMonth < 0 ? '体重在掉，注意检查环境和是否拒食。' : '') + '</p>';
      }
    }

    return '' +
      '<section class="block">' +
      blockHead('体重曲线 · Weight', ws.length + ' 次记录') +
      weightChart() +
      '<div style="height:14px"></div>' +
      '</section>' +
      trend +
      '<section class="block">' +
      blockHead('喂食间隔 · Interval', '目标 ' + S.feedInterval + ' 天') +
      intervalChart() +
      '<p class="note" style="font-size:11.5px;padding:10px 0 14px">橙色 = 比目标间隔超出 2 天以上</p>' +
      '</section>' +
      '<div class="statrow six">' +
      '<div class="st"><i>总喂食</i><b>' + fs.length + '<span>次</span></b></div>' +
      '<div class="st"><i>拒食</i><b>' + refused + '<span>次</span></b></div>' +
      '<div class="st"><i>蜕皮</i><b>' + shedN + '<span>次</span></b></div>' +
      '<div class="st"><i>排泄</i><b>' + poopN + '<span>次</span></b></div>' +
      '<div class="st"><i>最重</i><b>' + (ws.length ? n1(Math.max.apply(null, ws.map(function (x) { return x.weight; }))) : '—') + (ws.length ? '<span>g</span>' : '') + '</b></div>' +
      '<div class="st"><i>日龄</i><b style="font-size:15px;letter-spacing:0">' + (ageText(S.snake.birth) || '—') + '</b></div>' +
      '</div>' +
      '<button class="btn ghost block" data-act="export-csv">导出 CSV 给 Excel</button>';
  }

  /* ---------------- 视图：设置 ---------------- */

  function viewSettings() {
    var sn = S.snake;
    var modeText = API
      ? (S.settings.autoSave ? '连着电脑上的服务器 · 自动写 data.json' : '连着电脑上的服务器 · 手动保存')
      : (SERVER ? '网页版 · 数据只存在这台设备' : '本地文件 · 数据只存在这台设备');

    return '' +
      '<section class="sec">' +
      '<div class="eyebrow">Profile · 档案</div>' +
      '<form id="profile-form">' +
      '<label class="field"><span class="label">名字</span><input class="input" name="name" value="' + esc(sn.name) + '" maxlength="20" required></label>' +
      '<div class="row2">' +
      '<label class="field"><span class="label">生日</span><input class="input" type="date" name="birth" value="' + esc(sn.birth) + '"></label>' +
      '<label class="field"><span class="label">品种</span><input class="input" name="species" value="' + esc(sn.species) + '" placeholder="玉米蛇"></label>' +
      '</div>' +
      '<div class="row2">' +
      '<label class="field"><span class="label">性别</span><select class="select" name="sex">' +
      ['', '公', '母', '未确定'].map(function (o) {
        return '<option value="' + o + '"' + (sn.sex === o ? ' selected' : '') + '>' + (o || '未填') + '</option>';
      }).join('') + '</select></label>' +
      '<label class="field"><span class="label">品系</span><input class="input" name="morph" value="' + esc(sn.morph) + '" placeholder="原色 / 雪白"></label>' +
      '</div>' +
      '<label class="field"><span class="label">备注</span><input class="input" name="note" value="' + esc(sn.note) + '" placeholder="到家日、来源等"></label>' +
      '<button class="btn line block" type="submit" style="margin-top:6px">保存档案</button>' +
      '</form>' +
      '</section>' +

      '<section class="sec">' +
      '<div class="eyebrow">Feeding · 喂食节奏</div>' +
      '<div class="setrow">' +
      '<div><div class="sr-t">目标间隔</div><div class="sr-d">幼体约 5-7 天，成体约 10-14 天</div></div>' +
      '<div class="setval">' +
      '<input class="input" id="interval-input" type="number" min="1" max="90" step="1" value="' + S.feedInterval + '" style="width:44px;text-align:center;font-family:var(--serif);font-size:17px">' +
      '<span style="font-size:10px;letter-spacing:.1em;color:var(--muted)">天</span></div>' +
      '</div>' +
      '<div class="setrow">' +
      '<div><div class="sr-t">平均实际间隔</div><div class="sr-d">根据已记录的喂食自动计算</div></div>' +
      '<span class="sr-v">' + (feedGaps().length ? n1(avgGap()) + ' 天' : '—') + '</span>' +
      '</div>' +
      '<button class="btn line block sm" data-act="save-interval" style="margin:16px 0 4px">保存间隔</button>' +
      '</section>' +

      '<section class="sec">' +
      '<div class="eyebrow">Appearance · 外观</div>' +
      '<div class="seg" style="margin-top:14px">' +
      ['auto', 'light', 'dark'].map(function (t) {
        var label = { auto: '跟随系统', light: '浅色', dark: '深色' }[t];
        return '<label><input type="radio" name="theme" value="' + t + '"' + (S.settings.theme === t ? ' checked' : '') +
          ' data-act="set-theme"><span>' + label + '</span></label>';
      }).join('') +
      '</div></section>' +

      '<section class="sec">' +
      '<div class="eyebrow">Data · 数据</div>' +
      '<div class="setrow"><div><div class="sr-t">存储方式</div><div class="sr-d">' + esc(modeText) + '</div></div></div>' +
      (API ? '<div class="setrow"><div><div class="sr-t">自动保存到电脑</div><div class="sr-d">每次改动 1 秒后写入 data.json</div></div>' +
        '<button class="switch' + (S.settings.autoSave ? ' on' : '') + '" data-act="toggle-autosave" aria-label="自动保存开关"></button></div>' : '') +
      '<div class="setrow"><div><div class="sr-t">已记录</div><div class="sr-d">共 ' + S.records.length + ' 条 · 最后备份 ' +
      (S.settings.lastBackupAt ? fmtMD(S.settings.lastBackupAt) : '从未') + '</div></div></div>' +
      '<div class="btnrow" style="margin-top:18px">' +
      (API ? '<button class="btn line sm" data-act="save-server">保存到电脑</button>' : '') +
      '<button class="btn line sm" data-act="export-json">导出备份</button>' +
      '</div>' +
      '<div class="btnrow">' +
      (API ? '<button class="btn line sm" data-act="load-server">从电脑读取</button>' : '') +
      '<button class="btn line sm" data-act="import-json">导入备份</button>' +
      '</div>' +
      '<div class="btnrow">' +
      '<button class="btn line sm" data-act="export-csv">导出 CSV</button>' +
      '<button class="btn sm danger" data-act="clear-all">清空记录</button>' +
      '</div>' +
      '</section>' +

      '<section class="sec">' +
      '<div class="eyebrow">About · 关于</div>' +
      '<p class="about">' +
      '玉米蛇记录 v' + APP_VERSION + '　纯本地运行，不联网、不上传。<br>' +
      '打开方式：' + (API ? '电脑上的服务器（' + esc(location.host) + '）' : (SERVER ? '网页版' : '本地文件')) + '。<br>' +
      '数据只存在这个浏览器里，清缓存会丢，记得偶尔导出备份。<br>' +
      '把页面加到手机主屏幕，就能像 App 一样用。' +
      '</p></section>';
  }

  /* ---------------- 弹层 ---------------- */

  var closeTimer = null;

  function openSheet(title, body) {
    var root = $('#sheet-root');
    clearTimeout(closeTimer);

    // 已经开着一个弹层：直接换内容，别关掉再开
    var live = $('.sheet', root);
    if (live && live.classList.contains('show')) {
      $('.sheet-head h3', live).textContent = title;
      $('.sheet-body', live).innerHTML = body;
      $('.sheet-body', live).scrollTop = 0;
      document.body.classList.add('no-scroll');
      return;
    }

    root.innerHTML =
      '<div class="sheet-backdrop" data-act="close-sheet"></div>' +
      '<div class="sheet" role="dialog" aria-modal="true">' +
      '<div class="sheet-grip"></div>' +
      '<div class="sheet-head"><h3>' + esc(title) + '</h3>' +
      '<button class="x-btn" data-act="close-sheet" aria-label="关闭">✕</button></div>' +
      '<div class="sheet-body">' + body + '</div>' +
      '</div>';
    document.body.classList.add('no-scroll');
    requestAnimationFrame(function () {
      var b = $('.sheet-backdrop', root), s = $('.sheet', root);
      if (b) b.classList.add('show');
      if (s) s.classList.add('show');
    });
  }

  function closeSheet() {
    var root = $('#sheet-root');
    if (!root) return;
    var s = $('.sheet', root), b = $('.sheet-backdrop', root);
    if (s) s.classList.remove('show');
    if (b) b.classList.remove('show');
    document.body.classList.remove('no-scroll');
    clearTimeout(closeTimer);
    closeTimer = setTimeout(function () { root.innerHTML = ''; }, 300);
  }

  var confirmFn = null;
  function openConfirm(title, desc, okText, fn) {
    confirmFn = fn;
    openSheet(title,
      '<p style="color:var(--ink-2);font-size:13.5px;margin-bottom:20px">' + esc(desc) + '</p>' +
      '<div class="sheet-actions">' +
      '<button class="btn ghost" data-act="close-sheet">取消</button>' +
      '<button class="btn danger" data-act="confirm-yes">' + esc(okText) + '</button>' +
      '</div>');
  }

  function quickSheet() {
    function row(kind, title, sub) {
      return '<button class="qbtn" data-act="add" data-kind="' + kind + '">' +
        '<span class="qi">' + icon(kind) + '</span>' +
        '<span><b>' + title + '</b><i>' + sub + '</i></span>' +
        '<span class="arrow">›</span></button>';
    }
    openSheet('记点什么',
      '<div class="qlist">' +
      row('feed', '喂食', '吃了没、吃了什么') +
      row('weight', '体重', '称重用克记') +
      row('shed', '蜕皮', '完整 / 断成几截 / 卡皮') +
      row('poop', '排泄', '正常 / 偏稀 / 未消化') +
      row('note', '备注', '换水、清理、任何想记的') +
      '</div>' +
      '<button class="btn ghost block" style="margin-top:16px" data-act="close-sheet">取消</button>');
  }

  /* ---------------- 表单 ---------------- */

  function fieldDate(v) {
    return '<label class="field"><span class="label">日期</span>' +
      '<input class="input" type="date" name="date" value="' + esc(v || todayStr()) + '" required></label>';
  }

  function seg(name, opts, cur) {
    return '<div class="seg" style="margin-bottom:13px">' + opts.map(function (o) {
      return '<label><input type="radio" name="' + name + '" value="' + o.v + '"' +
        (o.v === cur ? ' checked' : '') + '><span>' + o.t + '</span></label>';
    }).join('') + '</div>';
  }

  function formHTML(kind, r) {
    var html = buildForm(kind, r || {});
    if (r && r.id) {
      html = html.replace('<form id="rec-form"', '<form id="rec-form" data-id="' + esc(r.id) + '"');
    }
    return html;
  }

  function buildForm(kind, r) {
    r = r || {};
    var date = r.date || todayStr();
    var note = '<label class="field" style="margin-top:13px"><span class="label">备注</span>' +
      '<textarea class="textarea" name="note" placeholder="有什么特别的？可留空">' + esc(r.note || '') + '</textarea></label>';

    if (kind === 'feed') {
      var res = r.result || 'eaten';
      return '<form id="rec-form" data-kind="feed">' +
        fieldDate(date) +
        '<span class="label">结果</span>' +
        seg('result', [{ v: 'eaten', t: '吃掉了' }, { v: 'partial', t: '吃一部分' }, { v: 'refused', t: '拒食' }], res) +
        '<div class="row2">' +
        '<label class="field"><span class="label">饵料</span><select class="select" name="prey">' +
        ['乳鼠', '小白鼠', '成鼠', '其他'].map(function (o) {
          return '<option' + ((r.prey || '乳鼠') === o ? ' selected' : '') + '>' + o + '</option>';
        }).join('') + '</select></label>' +
        '<label class="field"><span class="label">规格</span><input class="input" name="size" value="' + esc(r.size || '') + '" placeholder="粉红 / 小号"></label>' +
        '</div>' +
        '<label class="field"><span class="label">饵料重量（g）</span>' +
        '<input class="input" type="number" name="preyWeight" inputmode="decimal" step="0.1" min="0" value="' + (isNum(r.preyWeight) ? r.preyWeight : '') + '" placeholder="可选"></label>' +
        '<label class="checkline"><input type="checkbox" name="poop"' + (r.poop ? ' checked' : '') + '><span>同时排泄了</span></label>' +
        '<label class="checkline"><input type="checkbox" name="shed"' + (r.shed ? ' checked' : '') + '><span>同时蜕皮了</span></label>' +
        note +
        formButtons(r) + '</form>';
    }

    if (kind === 'weight') {
      return '<form id="rec-form" data-kind="weight">' +
        fieldDate(date) +
        '<label class="field"><span class="label">体重（g）</span>' +
        '<input class="input" type="number" name="weight" inputmode="decimal" step="0.1" min="0" value="' + (isNum(r.weight) ? r.weight : '') + '" placeholder="例如 8" required autofocus></label>' +
        '<label class="field"><span class="label">体长（cm，可选）</span>' +
        '<input class="input" type="number" name="length" inputmode="decimal" step="0.1" min="0" value="' + (isNum(r.length) ? r.length : '') + '"></label>' +
        note + formButtons(r) + '</form>';
    }

    if (kind === 'shed') {
      return '<form id="rec-form" data-kind="shed">' + fieldDate(date) +
        '<span class="label">蜕得怎么样</span>' +
        seg('quality', [{ v: '完整', t: '完整' }, { v: '断成几截', t: '断成几截' }, { v: '卡皮', t: '卡皮' }], r.quality || '完整') +
        note + formButtons(r) + '</form>';
    }

    if (kind === 'poop') {
      return '<form id="rec-form" data-kind="poop">' + fieldDate(date) +
        '<span class="label">状态</span>' +
        seg('state', [{ v: '正常', t: '正常' }, { v: '偏稀', t: '偏稀' }, { v: '未消化', t: '未消化' }], r.state || '正常') +
        note + formButtons(r) + '</form>';
    }

    return '<form id="rec-form" data-kind="note">' + fieldDate(date) +
      '<label class="field"><span class="label">内容</span>' +
      '<textarea class="textarea" name="text" placeholder="换水、清理、称重前喂食…" required>' + esc(r.text || '') + '</textarea></label>' +
      formButtons(r) + '</form>';
  }

  function formButtons(r) {
    return '<div class="sheet-actions" style="margin-top:16px">' +
      (r.id ? '<button class="btn danger" type="button" data-act="del" data-id="' + r.id + '">删除</button>' : '') +
      '<button class="btn primary" type="submit">' + (r.id ? '保存修改' : '保存') + '</button>' +
      '</div>';
  }

  var TITLES = { feed: '喂食', weight: '体重', shed: '蜕皮', poop: '排泄', note: '备注' };

  function openRecord(kind, rec) {
    openSheet((rec ? '编辑 · ' : '记一笔 · ') + (TITLES[kind] || ''), formHTML(kind, rec));
  }

  /* ---------------- 保存 / 删除 ---------------- */

  function formVal(fd, k) {
    var v = fd.get(k);
    return v == null ? '' : String(v).trim();
  }
  function numVal(fd, k) {
    var v = formVal(fd, k);
    if (v === '') return null;
    var n = Number(v);
    return isFinite(n) ? n : null;
  }

  function saveRecord(form) {
    var kind = form.dataset.kind;
    var fd = new FormData(form);
    var date = formVal(fd, 'date');
    if (!validDate(date)) { toast('日期不对'); return; }

    var id = form.dataset.id || '';
    var prev = id ? S.records.filter(function (r) { return r.id === id; })[0] : null;
    var rec;

    if (kind === 'feed') {
      rec = {
        kind: 'feed', date: date,
        result: formVal(fd, 'result') || 'eaten',
        prey: formVal(fd, 'prey'),
        size: formVal(fd, 'size'),
        preyWeight: numVal(fd, 'preyWeight'),
        poop: !!fd.get('poop'),
        shed: !!fd.get('shed'),
        note: formVal(fd, 'note')
      };
    } else if (kind === 'weight') {
      var w = numVal(fd, 'weight');
      if (w == null || w <= 0) { toast('填一个有效体重'); return; }
      rec = { kind: 'weight', date: date, weight: w, length: numVal(fd, 'length'), note: formVal(fd, 'note') };
    } else if (kind === 'shed') {
      rec = { kind: 'shed', date: date, quality: formVal(fd, 'quality') || '完整', note: formVal(fd, 'note') };
    } else if (kind === 'poop') {
      rec = { kind: 'poop', date: date, state: formVal(fd, 'state') || '正常', note: formVal(fd, 'note') };
    } else {
      var text = formVal(fd, 'text');
      if (!text) { toast('写点什么吧'); return; }
      rec = { kind: 'note', date: date, text: text, note: '' };
    }

    if (prev) {
      Object.assign(prev, rec);
      prev.id = id;
    } else {
      rec.id = uid();
      rec.createdAt = Date.now();
      S.records.push(rec);
    }
    persist({ render: true });
    closeSheet();
    toast(prev ? '已更新' : '已记下');
  }

  function deleteRecord(id) {
    var r = S.records.filter(function (x) { return x.id === id; })[0];
    if (!r) return;
    openConfirm('删除这条记录？', fmtYMD(r.date) + ' 的' + (KIND_LABEL[r.kind] || '记录') + '，删了就找不回来了。', '删除', function () {
      S.records = S.records.filter(function (x) { return x.id !== id; });
      persist({ render: true });
      closeSheet();
      toast('已删除');
    });
  }

  /* ---------------- 导入导出 ---------------- */

  function download(name, text, mime) {
    var blob = new Blob([text], { type: mime || 'application/octet-stream' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url; a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(url); a.remove(); }, 1500);
  }

  function exportJSON() {
    var payload = {
      app: 'cornsnake-record',
      version: APP_VERSION,
      exportedAt: new Date().toISOString(),
      data: S
    };
    download('玉米蛇-备份-' + todayStr() + '.json', JSON.stringify(payload, null, 2), 'application/json');
    S.settings.lastBackupAt = todayStr();
    persist();
    render();
    toast('备份已导出');
  }

  function csvCell(v) {
    var s = v == null ? '' : String(v);
    if (/[",\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  function exportCSV() {
    var head = ['日期', '类型', '结果', '饵料', '规格', '饵料重量(g)', '体重(g)', '体长(cm)', '同时排泄', '同时蜕皮', '备注'];
    var rows = [head];
    S.records.slice().sort(byDate).forEach(function (r) {
      var v = view_of(r);
      rows.push([
        r.date,
        KIND_LABEL[r.kind] || r.kind,
        r.kind === 'feed' ? ({ eaten: '吃掉了', partial: '吃一部分', refused: '拒食' }[r.result] || '') : (r.quality || r.state || ''),
        r.prey || '',
        r.size || '',
        isNum(r.preyWeight) ? r.preyWeight : '',
        isNum(r.weight) ? r.weight : '',
        isNum(r.length) ? r.length : '',
        r.kind === 'feed' ? (r.poop ? '是' : '') : (r.kind === 'poop' ? '是' : ''),
        r.kind === 'feed' ? (r.shed ? '是' : '') : (r.kind === 'shed' ? '是' : ''),
        r.note || r.text || ''
      ]);
    });
    var csv = '\ufeff' + rows.map(function (row) { return row.map(csvCell).join(','); }).join('\r\n');
    download('玉米蛇-记录-' + todayStr() + '.csv', csv, 'text/csv;charset=utf-8');
    toast('CSV 已导出');
  }

  function importJSON() {
    var inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = '.json,application/json';
    inp.onchange = function () {
      var f = inp.files && inp.files[0];
      if (!f) return;
      var fr = new FileReader();
      fr.onload = function () {
        try {
          var j = JSON.parse(String(fr.result));
          var d = j && j.data ? j.data : j;
          if (!d || !Array.isArray(d.records)) throw new Error('不是这个软件的备份文件');
          openConfirm('覆盖当前数据？', '备份里有 ' + d.records.length + ' 条记录，导入后会替换现在的 ' + S.records.length + ' 条。', '导入', function () {
            S = normalize(d);
            persist({ render: true });
            closeSheet();
            toast('已导入 ' + S.records.length + ' 条');
          });
        } catch (e) {
          toast('导入失败：' + e.message);
        }
      };
      fr.readAsText(f);
    };
    inp.click();
  }

  /* ---------------- 事件 ---------------- */

  document.addEventListener('click', function (e) {
    var el = e.target.closest ? e.target.closest('[data-act]') : null;
    if (!el) return;
    var act = el.getAttribute('data-act');

    if (act === 'tab') {
      S.ui.tab = el.dataset.tab;
      persist({ render: true });
      window.scrollTo({ top: 0 });
      return;
    }
    if (act === 'quickadd') { quickSheet(); return; }
    if (act === 'close-sheet') { closeSheet(); return; }
    if (act === 'add') { openRecord(el.dataset.kind); return; }
    if (act === 'edit') {
      var rec = S.records.filter(function (r) { return r.id === el.dataset.id; })[0];
      if (rec) openRecord(rec.kind, rec);
      return;
    }
    if (act === 'del') { deleteRecord(el.dataset.id); return; }
    if (act === 'confirm-yes') { var fn = confirmFn; confirmFn = null; if (fn) fn(); return; }
    if (act === 'filter') { S.ui.filter = el.dataset.f; persist({ render: true }); return; }
    if (act === 'save-server') { pushToServer(false); return; }
    if (act === 'load-server') { loadFromServerPrompt(); return; }
    if (act === 'export-json') { exportJSON(); return; }
    if (act === 'export-csv') { exportCSV(); return; }
    if (act === 'import-json') { importJSON(); return; }
    if (act === 'clear-all') {
      openConfirm('清空所有记录？', '共 ' + S.records.length + ' 条，清空后无法恢复。建议先导出备份。', '清空', function () {
        S.records = [];
        persist({ render: true });
        closeSheet();
        toast('已清空');
      });
      return;
    }
    if (act === 'toggle-autosave') {
      S.settings.autoSave = !S.settings.autoSave;
      persist({ render: true });
      toast(S.settings.autoSave ? '已开启自动保存' : '已关闭自动保存');
      return;
    }
    if (act === 'save-interval') {
      var iv = Number($('#interval-input').value);
      if (!(iv >= 1 && iv <= 90)) { toast('填 1-90 之间的天数'); return; }
      S.feedInterval = Math.round(iv);
      persist({ render: true });
      toast('目标间隔 ' + S.feedInterval + ' 天');
      return;
    }
  });

  document.addEventListener('change', function (e) {
    var el = e.target;
    if (el && el.getAttribute && el.getAttribute('data-act') === 'set-theme') {
      S.settings.theme = el.value;
      applyTheme();
      persist();
      toast('外观：' + ({ auto: '跟随系统', light: '浅色', dark: '深色' }[el.value]));
    }
  });

  document.addEventListener('submit', function (e) {
    var f = e.target;
    if (!f || !f.id) return;
    e.preventDefault();

    if (f.id === 'rec-form') { saveRecord(f); return; }

    if (f.id === 'profile-form') {
      var fd = new FormData(f);
      S.snake.name = String(fd.get('name') || '').trim() || S.snake.name;
      S.snake.birth = String(fd.get('birth') || '');
      S.snake.species = String(fd.get('species') || '').trim();
      S.snake.sex = String(fd.get('sex') || '');
      S.snake.morph = String(fd.get('morph') || '').trim();
      S.snake.note = String(fd.get('note') || '').trim();
      persist({ render: true });
      toast('档案已保存');
    }
  });

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') closeSheet();
  });

  function loadFromServerPrompt() {
    pullFromServer().then(function (d) {
      if (!d) { toast('电脑上还没有 data.json'); return; }
      var nd = normalize(d);
      openConfirm('从电脑读取？', 'data.json 里有 ' + nd.records.length + ' 条记录，会覆盖现在的 ' + S.records.length + ' 条。', '读取', function () {
        S = nd;
        S.ui.tab = 'settings';
        persist({ render: true });
        closeSheet();
        toast('已读取 ' + nd.records.length + ' 条');
      });
    });
  }

  /* ---------------- 错误提示 ---------------- */

  window.addEventListener('error', function (ev) {
    if (DEBUG) {
      var box = document.getElementById('__debug');
      if (!box) {
        box = document.createElement('div');
        box.id = '__debug';
        box.style.cssText = 'position:fixed;left:0;right:0;bottom:0;z-index:999;background:#b3261e;color:#fff;font:12px monospace;padding:8px;max-height:40vh;overflow:auto;white-space:pre-wrap';
        document.body.appendChild(box);
      }
      box.textContent += (ev.message || 'error') + ' @' + (ev.filename || '') + ':' + (ev.lineno || '') + '\n';
    }
  });

  /* ---------------- 启动 ---------------- */

  function boot() {
    applyTheme();
    render();

    if ('serviceWorker' in navigator && SERVER) {
      navigator.serviceWorker.register('sw.js').catch(function (e) { console.warn('SW 注册失败', e); });
    }

    // manifest 只在 http(s) 下挂，file:// 挂了会被浏览器当跨域报错
    if (SERVER && !document.querySelector('link[rel="manifest"]')) {
      var ml = document.createElement('link');
      ml.rel = 'manifest';
      ml.href = 'manifest.json';
      document.head.appendChild(ml);
    }

    // 探测有没有本地小服务器（/api/ping）。只在局域网/本机地址上试，公网托管直接跳过，
    // 免得控制台多一条 404。
    if (!SERVER) return;
    if (!isPrivateHost()) return;
    probeApi().then(function (ok) {
      API = ok;
      if (!API) return;
      if (!HAD_LOCAL) {
        pullFromServer().then(function (d) {
          if (!d) { render(); return; }
          S = normalize(d);
          try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) {}
          render();
          toast('已从电脑读取 ' + S.records.length + ' 条记录');
        });
      } else {
        render();
      }
    });
  }

  function isPrivateHost() {
    var h = location.hostname;
    if (h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]') return true;
    if (/^10\./.test(h) || /^192\.168\./.test(h)) return true;
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true;
    if (/\.local$/i.test(h)) return true;
    return false;
  }

  function probeApi() {
    var ctrl = window.AbortController ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, 1500);
    return fetch('api/ping', { cache: 'no-store', signal: ctrl ? ctrl.signal : undefined })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) { clearTimeout(timer); return !!(j && j.ok); })
      .catch(function () { clearTimeout(timer); return false; });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();