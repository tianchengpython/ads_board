/* daterange.js —— 自绘「区间 + 快捷」日期选择器
 * 纯 JS、无依赖、ES5 写法(可 node --check);月份一律【纯数字】渲染(2026年 11月),
 * 不用原生 <input type="date">(其日历按浏览器语言显示英文月份)。
 * 两个看板(ROI index / 利润 lirun)共用,各页 <script src="./daterange.js"> 先于自己的 JS 引入。
 *
 * 用法:
 *   var picker = window.makeDateRangePicker({
 *     mount: el,                 // 渲染容器(弹层内的一个 div,内容会被组件接管)
 *     getRange: function(){ return {from:'2026-11-01', to:'2026-11-03'}; },  // 打开时预填
 *     getBounds: function(){ return {min:'2026-01-01', max:'2026-11-03'}; }, // 可选,超界日期灰掉
 *     shortcuts: [{label:'近7天', value:'7'}, ...],  // 左侧快捷列(可空)
 *     onShortcut: function(value){ ... },            // 点快捷(value 原样回传)
 *     onRange: function(from,to){ ... }              // 选完自定义区间(两端 'YYYY-MM-DD',已排序)
 *   });
 *   picker.open(); picker.close(); picker.isOpen(); picker.refresh();
 */
(function (global) {
  "use strict";
  function pad(n) { return (n < 10 ? "0" : "") + n; }
  function fmt(d) { return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); }
  function parseD(s) {
    if (!s) return null;
    var p = String(s).split("-");
    if (p.length < 3) return null;
    var d = new Date(+p[0], (+p[1]) - 1, +p[2]);
    return isNaN(d.getTime()) ? null : d;
  }
  function ymd(d) { return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }
  function addMonth(d, n) { return new Date(d.getFullYear(), d.getMonth() + n, 1); }
  function cmp(a, b) { return a.getTime() - b.getTime(); }
  var WK = ["一", "二", "三", "四", "五", "六", "日"];   // 周一起头

  function create(cfg) {
    cfg = cfg || {};
    var mount = cfg.mount;
    if (!mount) return null;

    var opened = false;
    var sel = [];        // 已选 Date,0~2 个
    var hover = null;    // 悬停预览的 Date(选了 1 端时)
    var view = null;     // 左侧可见月(该月 1 号的 Date)

    function bounds() {
      var b = (cfg.getBounds && cfg.getBounds()) || {};
      return { min: b.min ? parseD(b.min) : null, max: b.max ? parseD(b.max) : null };
    }
    function disabled(d) {
      var b = bounds();
      if (b.min && cmp(d, b.min) < 0) return true;
      if (b.max && cmp(d, b.max) > 0) return true;
      return false;
    }
    function initView() {
      var r = (cfg.getRange && cfg.getRange()) || {};
      var f = parseD(r.from), t = parseD(r.to);
      sel = [];
      // 预填起止都入(即便同一天):首次点击一律「重置为新起点」而非补齐成区间
      if (f) sel.push(ymd(f));
      if (t) sel.push(ymd(t));
      var base = t || f || new Date();
      view = new Date(base.getFullYear(), base.getMonth(), 1);
      // 若起止跨月,让左月对齐起始月,范围两端尽量都可见
      if (f && t) {
        var span = (t.getFullYear() - f.getFullYear()) * 12 + (t.getMonth() - f.getMonth());
        if (span >= 1) view = new Date(f.getFullYear(), f.getMonth(), 1);
      }
      hover = null;
    }

    function monthCells(first) {
      var y = first.getFullYear(), m = first.getMonth();
      var lead = (new Date(y, m, 1).getDay() + 6) % 7;   // 周一起头的前置空格
      var days = new Date(y, m + 1, 0).getDate();
      var cells = [], i;
      for (i = 0; i < lead; i++) cells.push(null);
      for (i = 1; i <= days; i++) cells.push(new Date(y, m, i));
      while (cells.length % 7) cells.push(null);
      return cells;
    }
    function inRange(d) {
      if (sel.length === 1 && hover) {
        var a = sel[0], b = hover;
        if (cmp(a, b) > 0) { var t = a; a = b; b = t; }
        return cmp(d, a) > 0 && cmp(d, b) < 0;
      }
      if (sel.length === 2) return cmp(d, sel[0]) > 0 && cmp(d, sel[1]) < 0;
      return false;
    }
    // 返回 "s"(起点) / "e"(终点) / ""
    function edge(d) {
      if (sel.length === 2) {
        if (cmp(d, sel[0]) === 0) return "s";
        if (cmp(d, sel[1]) === 0) return "e";
        return "";
      }
      if (sel.length === 1) {
        if (cmp(d, sel[0]) === 0) return "s";
        if (hover && cmp(d, hover) === 0) return cmp(hover, sel[0]) >= 0 ? "e" : "s";
      }
      return "";
    }

    function render() {
      var scs = cfg.shortcuts || [], i;
      var h = '<div class="drp">';
      if (scs.length) {
        h += '<div class="drp-side">';
        for (i = 0; i < scs.length; i++) h += '<button type="button" class="drp-sc" data-sc="' + i + '">' + scs[i].label + '</button>';
        h += '</div>';
      }
      h += '<div class="drp-main"><div class="drp-cal">';
      for (var mi = 0; mi < 2; mi++) {
        var md = addMonth(view, mi);
        h += '<div class="drp-month"><div class="drp-hd">';
        h += (mi === 0) ? '<button type="button" class="drp-nav" data-nav="-1">‹</button>' : '<span class="drp-nav-ph"></span>';
        h += '<span class="drp-title">' + md.getFullYear() + '年 ' + (md.getMonth() + 1) + '月</span>';
        h += (mi === 1) ? '<button type="button" class="drp-nav" data-nav="1">›</button>' : '<span class="drp-nav-ph"></span>';
        h += '</div><div class="drp-wk">';
        for (i = 0; i < 7; i++) h += '<span>' + WK[i] + '</span>';
        h += '</div><div class="drp-grid">';
        var cells = monthCells(md);
        for (i = 0; i < cells.length; i++) {
          var d = cells[i];
          if (!d) { h += '<span class="drp-cell empty"></span>'; continue; }
          var cls = "drp-cell";
          if (disabled(d)) cls += " dis";
          else if (inRange(d)) cls += " in";
          var e = edge(d);
          if (e === "s") cls += " sel start";
          else if (e === "e") cls += " sel end";
          h += '<span class="' + cls + '" data-d="' + fmt(d) + '">' + d.getDate() + '</span>';
        }
        h += '</div></div>';
      }
      h += '</div>';   // .drp-cal
      var a = sel.length ? fmt(sel[0]) : "—";
      var b = sel.length === 2 ? fmt(sel[1]) : (sel.length === 1 ? "…" : "—");
      h += '<div class="drp-foot"><span class="drp-sel">' + a + ' ~ ' + b + '</span></div>';
      h += '</div></div>';
      mount.innerHTML = h;
    }

    function pickDay(str) {
      var d = parseD(str);
      if (!d || disabled(d)) return;
      if (sel.length !== 1) { sel = [d]; hover = null; render(); return; }
      // 第二次点击 → 成区间,排序后回调并关闭
      var a = sel[0], b = d;
      if (cmp(a, b) > 0) { var t = a; a = b; b = t; }
      sel = [a, b]; render();
      if (cfg.onRange) cfg.onRange(fmt(a), fmt(b));
    }

    // 事件委托(只绑一次,render 重建 innerHTML 不受影响)
    mount.addEventListener("click", function (e) {
      var sc = e.target.closest && e.target.closest(".drp-sc[data-sc]");
      if (sc) { var idx = +sc.getAttribute("data-sc"); var it = (cfg.shortcuts || [])[idx]; if (it && cfg.onShortcut) cfg.onShortcut(it.value); return; }
      var nv = e.target.closest && e.target.closest(".drp-nav[data-nav]");
      if (nv) { view = addMonth(view, +nv.getAttribute("data-nav")); render(); return; }
      var cell = e.target.closest && e.target.closest(".drp-cell[data-d]");
      if (cell && !cell.classList.contains("dis")) { pickDay(cell.getAttribute("data-d")); return; }
    });
    mount.addEventListener("mouseover", function (e) {
      if (sel.length !== 1) return;
      var cell = e.target.closest && e.target.closest(".drp-cell[data-d]");
      if (!cell || cell.classList.contains("dis")) return;
      var d = parseD(cell.getAttribute("data-d"));
      if (d && (!hover || cmp(d, hover) !== 0)) { hover = d; render(); }
    });
    mount.addEventListener("mouseleave", function () {
      if (sel.length === 1 && hover) { hover = null; render(); }
    });

    function open() { opened = true; initView(); render(); }
    function close() { opened = false; }

    return {
      open: open,
      close: close,
      isOpen: function () { return opened; },
      refresh: render
    };
  }

  global.makeDateRangePicker = create;
})(window);
