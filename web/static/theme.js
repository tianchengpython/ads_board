/* ROI 看板 · 黑夜模式(2026-12-11 用户)。所有页面在 <head> 里尽早引入:<script src="./theme.js"></script>
 *
 * 机制(不逐页手改几百处硬编码颜色):
 *   1) html[data-theme=dark] + 覆盖 :root 设计变量(--bg/--panel/--ink...)为深色调色板;
 *   2) 遍历本页所有同源样式表,把含【硬编码颜色】的规则自动生成一份 html[data-theme=dark] 前缀的深色版
 *      (浅底→深底、深字→浅字、浅边框→深边框;饱和的品牌色/状态色保持),之后新插入的 <style>/<link> 同样处理;
 *   3) JS 拼出来的行内 style 颜色同样换算(MutationObserver),切回白天按记录原值还原;
 *   4) ECharts 是 canvas 画的,CSS 改不了 → 对图表内层做 invert+hue-rotate(色相不变、明暗翻转);
 *   5) 选择记在 localStorage(roi_theme);首页切换后,内嵌 iframe 各页通过 storage 事件同步。
 * 对外:window.ROI_THEME.get()/set("dark"|"light")/toggle();切换时派发 "roi-theme" 事件。
 */
(function () {
  "use strict";
  if (window.ROI_THEME) return;
  var KEY = "roi_theme";
  var root = document.documentElement;
  var DARK_SEL = 'html[data-theme="dark"]';
  // 本脚本自身地址(带 ?v=)；内嵌页若没引 theme.js(旧缓存/发布漏文件)时由父页同源注入同一份
  var SELF_SRC = (document.currentScript && document.currentScript.src) || "theme.js";
  var SWITCH_CLASS = "roi-theme-switching";

  function saved() { try { return localStorage.getItem(KEY) === "dark" ? "dark" : "light"; } catch (e) { return "light"; } }
  var cur = saved();
  if (cur === "dark") root.setAttribute("data-theme", "dark");

  // ---------------- 1. 深色调色板 + 少量需要手工指定的组件 ----------------
  var BASE_CSS = [
    DARK_SEL + "{color-scheme:dark;",
    "--bg:#0f141d;--panel:#171e2b;--ink:#e6eaf2;--ink-2:#b4bdcc;--muted:#7f8a9d;",
    "--line:#263042;--line-2:#2e3a4f;--brand:#6d86ff;--brand-soft:#1e2748;",
    "--blue:#5b93ff;--blue-2:#2d4f86;--purple:#a283f8;--purple-2:#4a3d78;",
    "--green:#32c787;--green-2:#1f7a52;--amber:#f5a524;--red:#f2675d;",
    "--shadow:0 1px 2px rgba(0,0,0,.35);--shadow-lg:0 6px 20px rgba(0,0,0,.40);",
    "background:#0f141d}",
    DARK_SEL + " body{background-color:#0f141d}",
    // 背景是 var(--ink)(深色块)+白字的组件:--ink 在黑夜变浅 → 改回深底
    DARK_SEL + " .btn-reset{background:#2b3548!important;color:#e6eaf2!important}",
    DARK_SEL + " .btn-reset:hover{background:#36425a!important}",
    DARK_SEL + " .ovtip-pop{background:#253047!important;color:#e6eaf2!important;border:1px solid #34405a}",
    // 原生控件、滚动条
    DARK_SEL + " input," + DARK_SEL + " select," + DARK_SEL + " textarea{color-scheme:dark}",
    DARK_SEL + " ::placeholder{color:#6f7a8d!important}",
    DARK_SEL + " ::-webkit-scrollbar-thumb{background:#334057}",
    DARK_SEL + " ::-webkit-scrollbar-track{background:transparent}",
    // ECharts canvas/tooltip:明暗翻转、色相保持
    // 只翻转第一层(canvas 容器);tooltip 是同级 HTML 浮层,走行内颜色换算,深色 tooltip 不会被翻成白的
    DARK_SEL + " [_echarts_instance_]>div:first-child{filter:invert(.9) hue-rotate(180deg)}",
    // 没写背景色的输入框:浏览器 dark 默认是灰色(#3b3b3b),统一成深底;:where 零优先级,页面自己写的背景优先
    ":where(html[data-theme=\"dark\"]) :where(input:not([type=checkbox]):not([type=radio]):not([type=range]),select,textarea){background-color:#121925;color:#e6eaf2;border-color:#2e3a4f}",
    // 商品图片保持原样
    DARK_SEL + " img{filter:none}",
    // 内嵌 iframe(利润/本土等子页):未绘制前别露白底
    DARK_SEL + " iframe{background:#0f141d!important;color-scheme:dark}",
    // 切主题的一瞬间禁用过渡:避免 background/border 用 var() 的组件(利润看板 KPI 卡、店铺按钮等)
    // 因过渡重算卡在浅色中间值,整块保持白色。
    ".roi-theme-switching *,.roi-theme-switching *::before,.roi-theme-switching *::after{transition:none!important}",
    // 主题切换按钮
    ".roi-theme-btn{display:inline-grid;place-items:center;width:34px;height:34px;flex:0 0 34px;border-radius:9px;",
    "border:1px solid var(--line-2,#e6e9f0);background:var(--panel,#fff);color:var(--ink-2,#475467);cursor:pointer;",
    "padding:0;transition:.15s}",
    ".roi-theme-btn:hover{color:var(--brand,#4361ff);border-color:var(--brand,#4361ff)}",
    ".roi-theme-btn svg{width:17px;height:17px}",
    ".roi-theme-btn .ic-sun{display:none}",
    DARK_SEL + " .roi-theme-btn .ic-sun{display:block}",
    DARK_SEL + " .roi-theme-btn .ic-moon{display:none}",
    ".roi-theme-float{position:fixed;right:16px;bottom:64px;z-index:70;box-shadow:0 6px 18px rgba(16,24,40,.14)}"
  ].join("\n");
  var baseStyle = document.createElement("style");
  baseStyle.id = "roiThemeBase";
  baseStyle.setAttribute("data-roi-theme", "1");
  baseStyle.textContent = BASE_CSS;
  (document.head || root).appendChild(baseStyle);

  // ---------------- 2. 颜色换算 ----------------
  var NAMED = { white: [255, 255, 255], black: [0, 0, 0] };
  function parseColor(s) {
    s = s.trim().toLowerCase();
    if (NAMED[s]) return NAMED[s].concat([1]);
    var m;
    if (s.charAt(0) === "#") {
      var h = s.slice(1);
      if (h.length === 3 || h.length === 4) h = h.split("").map(function (c) { return c + c; }).join("");
      if (h.length !== 6 && h.length !== 8) return null;
      return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16),
        h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1];
    }
    if ((m = s.match(/^rgba?\(([^)]*)\)$/))) {
      var p = m[1].split(/[\s,\/]+/).filter(Boolean);
      if (p.length < 3) return null;
      var a = p.length > 3 ? (p[3].indexOf("%") > 0 ? parseFloat(p[3]) / 100 : parseFloat(p[3])) : 1;
      return [parseFloat(p[0]), parseFloat(p[1]), parseFloat(p[2]), a];
    }
    return null;
  }
  function rgb2hsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    var mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, h = 0, s = 0, d = mx - mn;
    if (d) {
      s = l > .5 ? d / (2 - mx - mn) : d / (mx + mn);
      h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
      h /= 6;
    }
    return [h, s, l];
  }
  function hsl2rgb(h, s, l) {
    function f(p, q, t) {
      if (t < 0) t += 1; if (t > 1) t -= 1;
      if (t < 1 / 6) return p + (q - p) * 6 * t;
      if (t < 1 / 2) return q;
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
      return p;
    }
    if (!s) return [l * 255, l * 255, l * 255];
    var q = l < .5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
    return [f(p, q, h + 1 / 3) * 255, f(p, q, h) * 255, f(p, q, h - 1 / 3) * 255];
  }
  function fmt(rgb, a) {
    var r = Math.round(rgb[0]), g = Math.round(rgb[1]), b = Math.round(rgb[2]);
    return a >= 1 ? "rgb(" + r + ", " + g + ", " + b + ")" : "rgba(" + r + ", " + g + ", " + b + ", " + (+a.toFixed(3)) + ")";
  }
  // kind: bg=背景/阴影 fg=文字/图标 bd=边框。输出落在各自"稳定区间",重复换算不再变化(幂等)。
  function mapColor(str, kind) {
    var c = parseColor(str);
    if (!c || c[3] === 0) return str;
    var hsl = rgb2hsl(c[0], c[1], c[2]), h = hsl[0], s = hsl[1], l = hsl[2];
    var vivid = s > .6 && l >= .42 && l <= .72;           // 品牌/状态色:保持
    if (kind === "fg") {
      if (l >= .6 || vivid && l >= .5) return str;
      var nl = 1 - l;
      nl = s > .4 ? Math.min(Math.max(nl, .64), .8) : Math.min(Math.max(nl, .64), .92);
      return fmt(hsl2rgb(h, s > .4 ? Math.min(s, .85) : Math.min(s, .25), nl), c[3]);
    }
    if (vivid || l < .55) return str;
    var base = kind === "bd" ? .2 : .11, nl2 = base + (1 - l) * .5;
    var ns = s < .12 ? .22 : Math.min(s, .5);
    var nh = s < .12 ? 0.6 : h;                            // 中性灰白 → 偏蓝的深石板色
    return fmt(hsl2rgb(nh, ns, nl2), c[3]);
  }
  var COLOR_RE = /#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)|\b(?:white|black)\b/g;
  var PROP_KIND = {
    "color": "fg", "fill": "fg", "stroke": "fg", "caret-color": "fg", "text-decoration-color": "fg",
    "outline-color": "bd", "column-rule-color": "bd",
    "border-top-color": "bd", "border-right-color": "bd", "border-bottom-color": "bd", "border-left-color": "bd",
    "border-block-start-color": "bd", "border-block-end-color": "bd",
    "border-inline-start-color": "bd", "border-inline-end-color": "bd",
    "background-color": "bg", "background-image": "bg", "box-shadow": "bg", "text-shadow": "bg"
  };
  function mapValue(val, kind) {
    if (!val || /url\(/i.test(val)) return null;          // 背景图(含 data:svg 下拉箭头)不动
    var out = val.replace(COLOR_RE, function (m) { return mapColor(m, kind); });
    return out === val ? null : out;
  }
  // 把一个 style 声明块换算成深色声明文本;无需改动返回 ""。
  // 有任一颜色被换算时,同块里其它颜色属性(含 var(--x))也原样带上:派生表按原顺序排列,
  // 这样"前面 .x{background:#fff}、后面 .x{background:var(--brand)}"这类同优先级覆盖关系在黑夜下仍成立。
  var copyAll = true;
  // 含 var() 的简写(background/border...)展开后长属性取值为空,需按简写原样带上
  var VAR_SHORTHANDS = ["background", "border", "border-color", "border-top", "border-right", "border-bottom",
    "border-left", "outline"];
  function darkDecls(style) {
    var parts = [], changed = false;
    for (var i = 0; i < style.length; i++) {
      var p = style[i], kind = PROP_KIND[p];
      if (!kind) continue;
      var v = style.getPropertyValue(p), nv = mapValue(v, kind);
      if (nv) changed = true;
      if (!v) continue;
      parts.push(p + ":" + (nv || v) + (style.getPropertyPriority(p) ? " !important" : ""));
    }
    if (copyAll) {
      for (var j = 0; j < VAR_SHORTHANDS.length; j++) {
        var sv = style.getPropertyValue(VAR_SHORTHANDS[j]);
        if (sv && sv.indexOf("var(") >= 0)
          parts.push(VAR_SHORTHANDS[j] + ":" + sv + (style.getPropertyPriority(VAR_SHORTHANDS[j]) ? " !important" : ""));
      }
    }
    return changed || copyAll && parts.length ? parts.join(";") : "";
  }

  // ---------------- 3. 样式表 → 深色派生规则 ----------------
  function splitSelectors(sel) {
    var out = [], depth = 0, start = 0;
    for (var i = 0; i < sel.length; i++) {
      var ch = sel.charAt(i);
      if (ch === "(" || ch === "[") depth++;
      else if (ch === ")" || ch === "]") depth--;
      else if (ch === "," && !depth) { out.push(sel.slice(start, i)); start = i + 1; }
    }
    out.push(sel.slice(start));
    return out.map(function (s) { return s.trim(); }).filter(Boolean);
  }
  function prefixSel(s) {
    // 用 :where() 不抬高优先级:派生规则排在最后,只覆盖【同优先级】原规则,不会盖过更具体的原规则(如 .btn.primary)
    if (/^:root\b/.test(s)) return s.replace(/^:root/, ':root:where([data-theme="dark"])');
    if (/^html\b/i.test(s)) return s.replace(/^html/i, 'html:where([data-theme="dark"])');
    return ':where(html[data-theme="dark"]) ' + s;
  }
  function buildRules(rules, out) {
    for (var i = 0; i < rules.length; i++) {
      var r = rules[i];
      if (r.type === 1) {                                   // CSSStyleRule
        var d = darkDecls(r.style);
        if (d) out.push(splitSelectors(r.selectorText).map(prefixSel).join(",") + "{" + d + "}");
      } else if (r.type === 4) {                            // @media
        var inner = [];
        buildRules(r.cssRules, inner);
        if (inner.length) out.push("@media " + r.media.mediaText + "{" + inner.join("\n") + "}");
      } else if (r.type === 12) {                           // @supports
        var inner2 = [];
        buildRules(r.cssRules, inner2);
        if (inner2.length) out.push("@supports " + r.conditionText + "{" + inner2.join("\n") + "}");
      }
    }
  }
  var done = typeof WeakSet !== "undefined" ? new WeakSet() : null;
  var derived = document.createElement("style");
  derived.id = "roiThemeDerived";
  derived.setAttribute("data-roi-theme", "1");
  function processSheets() {
    var list = document.styleSheets, chunks = [];
    for (var i = 0; i < list.length; i++) {
      var sh = list[i], node = sh.ownerNode;
      if (node && node.getAttribute && node.getAttribute("data-roi-theme")) continue;
      if (done && done.has(sh)) continue;
      var rules;
      try { rules = sh.cssRules; } catch (e) { continue; }   // 跨域样式表读不了,跳过
      if (!rules) continue;
      if (done) done.add(sh);
      buildRules(rules, chunks);
    }
    // 保证派生规则在文档里排最后(页面有写在 <body> 里的 <style>,同优先级按先后,必须压过它们)
    var host = document.body || document.head || root;
    if (chunks.length) derived.appendChild(document.createTextNode(chunks.join("\n") + "\n"));
    if (chunks.length && !derived.parentNode) host.appendChild(derived);
    if (derived.parentNode && (derived.parentNode !== host || host.lastElementChild !== derived)) host.appendChild(derived);
  }

  // ---------------- 4. 行内 style 颜色 ----------------
  var ORIG = "data-th-orig";
  // canvas 容器(已 CSS 翻转)里的元素不换算,否则会被翻两次;tooltip 浮层照常换算
  function inChart(el) {
    var host = el.closest && el.closest("[_echarts_instance_]");
    if (!host || host === el) return false;
    var first = host.firstElementChild;
    return !!(first && (first === el || first.contains(el)));
  }
  function mapInline(el) {
    if (!el.style || !el.style.length || inChart(el)) return;
    var raw = el.getAttribute("style") || "";
    COLOR_RE.lastIndex = 0;
    if (!COLOR_RE.test(raw)) { COLOR_RE.lastIndex = 0; return; }
    COLOR_RE.lastIndex = 0;
    var rec = {};
    try { rec = JSON.parse(el.getAttribute(ORIG) || "{}"); } catch (e) { rec = {}; }
    var todo = [];
    for (var i = 0; i < el.style.length; i++) {
      var p = el.style[i], kind = PROP_KIND[p];
      if (!kind) continue;
      var v = el.style.getPropertyValue(p), prev = rec[p];
      if (prev && prev[1] === v) continue;                  // 已是我们换算过的值
      var nv = mapValue(v, kind);
      if (!nv || nv === v) continue;
      rec[p] = [v, nv];                                     // 页面 JS 新写的值 → 以它为原值
      todo.push(p);
    }
    if (!todo.length) return;
    for (var k = 0; k < todo.length; k++) {
      var q = todo[k];
      el.style.setProperty(q, rec[q][1], el.style.getPropertyPriority(q));
      rec[q][1] = el.style.getPropertyValue(q);             // 记浏览器序列化后的值,下次比较才准(防循环)
    }
    el.setAttribute(ORIG, JSON.stringify(rec));
  }
  function restoreInline(el) {
    var rec;
    try { rec = JSON.parse(el.getAttribute(ORIG) || "{}"); } catch (e) { rec = {}; }
    for (var k in rec) if (el.style.getPropertyValue(k) === rec[k][1]) el.style.setProperty(k, rec[k][0], el.style.getPropertyPriority(k));
    el.removeAttribute(ORIG);
  }
  function scan(node) {
    if (!node || node.nodeType !== 1) return;
    if (node.hasAttribute("style")) mapInline(node);
    var els = node.querySelectorAll("[style]");
    for (var i = 0; i < els.length; i++) mapInline(els[i]);
  }

  // ---------------- 4.5 内嵌 iframe 同步(含旧缓存页兜底) ----------------
  // 子页若没引 theme.js(浏览器缓存了改造前的 HTML / 发布漏文件),同源注入本脚本,父页怎么黑子页就怎么黑。
  function injectThemeInto(fr, doc) {
    if (fr.getAttribute("data-roi-theme-injected")) return;
    fr.setAttribute("data-roi-theme-injected", "1");
    var s = doc.createElement("script");
    s.src = SELF_SRC;
    s.async = true;
    s.onload = function () {
      try { var w = fr.contentWindow; if (w && w.ROI_THEME && w.ROI_THEME.get() !== cur) w.ROI_THEME.set(cur, false); } catch (e) {}
    };
    (doc.head || doc.documentElement).appendChild(s);
  }
  function syncFrame(fr) {
    if (!fr || fr.tagName !== "IFRAME") return;
    var w, d;
    try { w = fr.contentWindow; d = fr.contentDocument; } catch (e) { return; }   // 跨域:只跳过
    if (!w || !d) return;
    var href = ""; try { href = d.URL || ""; } catch (e) {}
    if (!href || href === "about:blank") return;                                  // 还没真正加载
    try {
      if (w.ROI_THEME) {
        if (w.ROI_THEME.get() !== cur) w.ROI_THEME.set(cur, false);
        return;
      }
    } catch (e) { return; }
    if (cur === "dark") injectThemeInto(fr, d);
  }
  function bindFrame(fr) {
    if (!fr || fr.tagName !== "IFRAME" || fr.getAttribute("data-roi-frame-bound")) return;
    fr.setAttribute("data-roi-frame-bound", "1");
    fr.addEventListener("load", function () {
      fr.removeAttribute("data-roi-theme-injected");   // 换了新文档:允许重新判断/注入
      syncFrame(fr);
    });
  }
  function syncFrames() {
    var fr = document.querySelectorAll("iframe");
    for (var i = 0; i < fr.length; i++) { bindFrame(fr[i]); syncFrame(fr[i]); }
  }

  var mo = null, pending = false;
  function onMut(muts) {
    if (cur !== "dark") return;
    var sheetsChanged = false;
    for (var i = 0; i < muts.length; i++) {
      var m = muts[i];
      if (m.type === "attributes") { mapInline(m.target); continue; }
      for (var j = 0; j < m.addedNodes.length; j++) {
        var n = m.addedNodes[j];
        if (n.nodeType !== 1) continue;
        if (n.tagName === "IFRAME") { bindFrame(n); syncFrame(n); continue; }
        if ((n.tagName === "STYLE" || n.tagName === "LINK") && !n.getAttribute("data-roi-theme")) {
          sheetsChanged = true;
          if (n.tagName === "LINK") n.addEventListener("load", processSheets);
        } else scan(n);
      }
    }
    if (sheetsChanged && !pending) { pending = true; setTimeout(function () { pending = false; processSheets(); }, 0); }
  }
  function startObserver() {
    if (mo || !window.MutationObserver) return;
    mo = new MutationObserver(onMut);
    mo.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["style"] });
  }

  // ---------------- 5. 切换 ----------------
  function charts() {
    // ECharts tooltip 之类的 HTML 颜色在 setOption 里写死;canvas 用 CSS filter 已处理,这里通知各页自行重绘(可选)
    try { window.dispatchEvent(new CustomEvent("roi-theme", { detail: cur })); } catch (e) {}
  }
  function apply(t, persist) {
    cur = t === "dark" ? "dark" : "light";
    if (persist) { try { localStorage.setItem(KEY, cur); } catch (e) {} }
    try { root.classList.add(SWITCH_CLASS); } catch (e) {}
    if (cur === "dark") {
      root.setAttribute("data-theme", "dark");
      processSheets();
      if (document.body) scan(document.body);
      startObserver();
    } else {
      root.removeAttribute("data-theme");
      var els = document.querySelectorAll("[" + ORIG + "]");
      for (var i = 0; i < els.length; i++) restoreInline(els[i]);
    }
    // 同步到内嵌 iframe(同源;storage 事件也会通知,这里直接调更及时);旧缓存子页没引 theme.js 时同源注入
    syncFrames();
    charts();
    // 过渡只在这一帧禁用(避免 var() 背景卡在浅色中间值),下一轮事件循环后恢复
    setTimeout(function () { try { root.classList.remove(SWITCH_CLASS); } catch (e) {} }, 80);
  }
  window.addEventListener("storage", function (e) { if (e.key === KEY) apply(e.newValue === "dark" ? "dark" : "light", false); });

  var SVG_MOON = '<svg class="ic-moon" viewBox="0 0 20 20" fill="none"><path d="M16.5 12.2A6.8 6.8 0 017.8 3.5a6.8 6.8 0 108.7 8.7z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>';
  var SVG_SUN = '<svg class="ic-sun" viewBox="0 0 20 20" fill="none"><circle cx="10" cy="10" r="3.6" stroke="currentColor" stroke-width="1.6"/><path d="M10 1.8v2M10 16.2v2M1.8 10h2M16.2 10h2M4.2 4.2l1.4 1.4M14.4 14.4l1.4 1.4M4.2 15.8l1.4-1.4M14.4 5.6l1.4-1.4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';
  function decorate(btn) {
    if (btn.getAttribute("data-roi-theme-bound")) return;
    btn.setAttribute("data-roi-theme-bound", "1");
    btn.classList.add("roi-theme-btn");
    if (!btn.innerHTML.trim()) btn.innerHTML = SVG_MOON + SVG_SUN;
    btn.title = "切换白天 / 黑夜模式";
    btn.setAttribute("aria-label", "切换白天 / 黑夜模式");
    btn.addEventListener("click", function (e) { e.preventDefault(); apply(cur === "dark" ? "light" : "dark", true); });
  }
  function initButtons() {
    var btns = document.querySelectorAll("[data-theme-toggle]");
    for (var i = 0; i < btns.length; i++) decorate(btns[i]);
    var embedded = false;
    try { embedded = window.self !== window.top || /[?&]embed=1\b/.test(location.search); } catch (e) { embedded = true; }
    // 独立打开、页面自己没放切换按钮 → 右下角放一个悬浮按钮(内嵌时由首页统一切换)
    if (!btns.length && !embedded && document.body) {
      var b = document.createElement("button");
      b.type = "button";
      b.className = "roi-theme-float";
      b.setAttribute("data-theme-toggle", "");
      document.body.appendChild(b);
      decorate(b);
    }
  }

  function boot() {
    initButtons();
    if (cur === "dark") apply("dark", false);
    else syncFrames();          // 白天也绑定 load 监听,切黑时懒加载的 iframe 才能同步
  }
  if (cur === "dark") { try { processSheets(); } catch (e) {} }   // 尽早处理已加载的样式,减少闪白
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot); else boot();
  window.addEventListener("load", function () { if (cur === "dark") processSheets(); });

  window.ROI_THEME = {
    get: function () { return cur; },
    set: function (t, persist) { apply(t, persist !== false); },
    toggle: function () { apply(cur === "dark" ? "light" : "dark", true); }
  };
})();
