/* 主题切换：dark（默认）/ light。放在 <head> 里最先执行，避免闪屏。
 * 颜色都在 tech.css 顶部的两张色表里；图表和画布的颜色由各自脚本监听 "themechange" 后换。 */
(function () {
  "use strict";
  var KEY = "ads_board_theme", root = document.documentElement, want;   // want：最后一次要切到的主题，动画期间页面可能还没换过来
  function saved() { try { return localStorage.getItem(KEY) === "light" ? "light" : "dark"; } catch (e) { return "dark"; } }
  function apply(t) {
    want = t;
    root.setAttribute("data-theme", t);
    document.querySelectorAll("[data-theme-toggle]").forEach(label);
    window.dispatchEvent(new Event("themechange"));
  }
  function label(btn) {
    var s = window.THEME.isLight() ? "切换到深色主题" : "切换到白色主题";
    btn.title = s; btn.setAttribute("aria-label", s);
  }
  window.THEME = { isLight: function () { return root.getAttribute("data-theme") === "light"; } };
  root.setAttribute("data-theme", want = saved());

  // 新主题从按钮处以圆形扩散铺满全屏；不支持的浏览器直接切换
  function toggle(e) {
    var t = want = want === "light" ? "dark" : "light", b = e.currentTarget.getBoundingClientRect();
    try { localStorage.setItem(KEY, t); } catch (err) {}
    if (!document.startViewTransition || window.matchMedia("(prefers-reduced-motion: reduce)").matches) { apply(t); return; }
    var x = b.left + b.width / 2, y = b.top + b.height / 2;
    var r = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
    document.startViewTransition(function () { apply(want); }).ready.then(function () {
      root.animate({ clipPath: ["circle(0 at " + x + "px " + y + "px)", "circle(" + r + "px at " + x + "px " + y + "px)"] },
        { duration: 650, easing: "cubic-bezier(.4,0,.2,1)", pseudoElement: "::view-transition-new(root)" });
    }).catch(function () {});
  }
  document.addEventListener("DOMContentLoaded", function () {
    document.querySelectorAll("[data-theme-toggle]").forEach(function (btn) { label(btn); btn.addEventListener("click", toggle); });
  });
  window.addEventListener("storage", function (e) { if (e.key === KEY) apply(saved()); });   // 多个标签页同步
})();
