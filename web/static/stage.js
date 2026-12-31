/* 全息核心：看板里是 左侧广告花费 → 旋转粒子球 → 右侧各店 GMV；登录页用同一套画面展示指标链路。
 * 文字和数值是 DOM，这里只画球体、分层底座和光束；光束粗细、光点数量按节点 data-share（真实占比）决定。 */
(function () {
  "use strict";
  var stage = document.getElementById("stage"), cv = document.getElementById("stageCv"), g = cv.getContext("2d");
  var REDUCED = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var DPR = Math.min(window.devicePixelRatio || 1, 2), W = 0, H = 0, cx = 0, cy = 0, R = 0, beams = [], seen = true;
  // 花费=品红、GMV=蓝，与 KPI 卡和趋势图同色。白底不能叠加发光，另用一套更深的颜色和普通叠放
  var LOOK = {
    dark: { in: [224, 95, 200], out: [40, 165, 255], blend: "lighter", ring: "70,180,255", rise: "90,200,255", fill: "60,180,255",
      halo: "40,140,255", haloA: .36, orbit: "rgba(120,200,255,.20)", head: "#fff", dim: "3,12,30", dimA: .90, front: .55, back: .20 },
    light: { in: [209, 63, 180], out: [22, 119, 230], blend: "source-over", ring: "30,120,235", rise: "20,140,240", fill: "80,165,255",
      halo: "90,170,255", haloA: .42, orbit: "rgba(30,110,220,.28)", head: "#0b57c2", dim: "255,255,255", dimA: .94, front: .75, back: .28 }
  };
  var P, IN, OUT;
  function look() { P = LOOK[THEME.isLight() ? "light" : "dark"]; IN = P.in; OUT = P.out; }
  look();
  function mix(k, a) {
    k = Math.max(0, Math.min(1, k));
    return "rgba(" + IN.map(function (v, i) { return Math.round(v + (OUT[i] - v) * k); }).join(",") + "," + a + ")";
  }

  // 球面均匀撒点
  var pts = [], N = 900;
  for (var i = 0; i < N; i++) {
    var y = 1 - 2 * (i + .5) / N, r = Math.sqrt(1 - y * y), a = i * 2.399963;
    pts.push([Math.cos(a) * r, y, Math.sin(a) * r]);
  }

  function layout() {
    var box = stage.getBoundingClientRect(), core = document.getElementById("stageCore").getBoundingClientRect();
    if (!box.width) return;
    W = box.width; H = box.height;
    cv.width = W * DPR; cv.height = H * DPR;
    cx = core.left - box.left + core.width / 2; cy = core.top - box.top + core.height / 2;
    beams = [];
    var free = W;
    [["#stageIn .nd", true], ["#stageOut .nd", false]].forEach(function (side) {
      var els = stage.querySelectorAll(side[0]);
      Array.prototype.forEach.call(els, function (el, k) {
        var b = el.getBoundingClientRect(), x = side[1] ? b.right - box.left : b.left - box.left;
        free = Math.min(free, Math.abs(cx - x));
        beams.push({ into: side[1], x: x, y: b.top - box.top + b.height / 2, k: k - (els.length - 1) / 2,
                     share: +el.getAttribute("data-share") || 0 });
      });
    });
    R = Math.max(46, Math.min(free * .70, core.height * .5, +stage.getAttribute("data-max-r") || 160));
    beams.forEach(function (b) {
      var dy = b.k * R * .34, dx = Math.sqrt(Math.max(0, R * R - dy * dy)) * 1.04;
      b.ex = cx + (b.into ? -dx : dx); b.ey = cy + dy; b.mx = (b.x + b.ex) / 2;
    });
  }
  function bez(b, t) {     // t: 0=节点端 1=球端
    var u = 1 - t;
    return [u * u * u * b.x + 3 * u * u * t * b.mx + 3 * u * t * t * b.mx + t * t * t * b.ex,
            u * u * u * b.y + 3 * u * u * t * b.y + 3 * u * t * t * b.ey + t * t * t * b.ey];
  }

  function drawBeams(t) {
    beams.forEach(function (b, bi) {
      if (!b.share) return;
      var col = b.into ? 0 : 1, grad = g.createLinearGradient(b.x, 0, b.ex, 0);
      grad.addColorStop(0, mix(col, .10)); grad.addColorStop(1, mix(col, .55));
      g.strokeStyle = grad;
      [[1.5 + b.share * 26, .35], [1.2, 1]].forEach(function (s) {
        g.globalAlpha = s[1]; g.lineWidth = s[0];
        g.beginPath(); g.moveTo(b.x, b.y); g.bezierCurveTo(b.mx, b.y, b.mx, b.ey, b.ex, b.ey); g.stroke();
      });
      g.globalAlpha = 1;
      var n = 1 + Math.round(b.share * 9);
      for (var i = 0; i < n; i++) {
        var p = (t * .28 + i / n + bi * .13) % 1;
        for (var s = 0; s < 9; s++) {                 // 光点 + 拖尾
          var q = p - s * .014; if (q < 0) break;
          var c = bez(b, b.into ? q : 1 - q), z = 2.5 - s * .2;
          g.fillStyle = s ? mix(col, (.8 * (1 - s / 9)).toFixed(2)) : (P === LOOK.light ? mix(col, 1) : "#fff");
          g.beginPath(); g.arc(c[0], c[1], Math.max(.5, z), 0, 6.2832); g.fill();
        }
      }
    });
  }
  function drawBase(t) {
    var top = cy + R * 1.16;
    // 底座升起的光柱
    for (var q = 0; q < 26; q++) {
      var qa = q / 26 * 6.2832 + t * .12, qx = cx + Math.cos(qa) * R * .6, qy = top + Math.sin(qa) * R * .145;
      var qh = R * (.28 + .3 * Math.abs(Math.sin(q * 2.1 + t * 1.3))), ray = g.createLinearGradient(0, qy, 0, qy - qh);
      ray.addColorStop(0, "rgba(" + P.rise + ",.50)"); ray.addColorStop(1, "rgba(" + P.rise + ",0)");
      g.strokeStyle = ray; g.lineWidth = 1.4; g.beginPath(); g.moveTo(qx, qy); g.lineTo(qx, qy - qh); g.stroke();
    }
    // 五层圆盘，亮度自下而上逐层传递，相邻层反向旋转
    for (var i = 4; i >= 0; i--) {
      var rx = R * (.62 + i * .21), ry = rx * .24, y = top + i * R * .115, dir = i % 2 ? -1 : 1;
      var lit = Math.pow(Math.max(0, Math.sin(t * 2.2 + i * .9)), 2);
      g.strokeStyle = "rgba(" + P.ring + "," + (.20 + .5 * lit).toFixed(2) + ")"; g.lineWidth = 1;
      g.beginPath(); g.ellipse(cx, y, rx, ry, 0, 0, 6.2832); g.stroke();
      if (!i) { g.fillStyle = "rgba(" + P.fill + "," + (.16 + .2 * lit).toFixed(2) + ")"; g.fill(); }
      g.lineWidth = 2.2;
      for (var k = 0; k < 3; k++) {
        var a = t * .5 * dir + k * 2.0944 + i;
        g.strokeStyle = mix(k / 2, (.45 + .5 * lit).toFixed(2));
        g.beginPath(); g.ellipse(cx, y, rx, ry, 0, a, a + .55); g.stroke();
      }
    }
    // 自底座升起的光环
    for (var u = 0; u < 3; u++) {
      var f = (t * .22 + u / 3) % 1, w = R * (.62 + .36 * f);
      g.strokeStyle = "rgba(" + P.rise + "," + (.45 * Math.sin(f * Math.PI)).toFixed(2) + ")"; g.lineWidth = 1;
      g.beginPath(); g.ellipse(cx, top - f * R * .95, w, w * .2, 0, 0, 6.2832); g.stroke();
    }
  }
  function drawGlobe(t) {
    var halo = g.createRadialGradient(cx, cy, R * .5, cx, cy, R * 1.45);
    halo.addColorStop(0, "rgba(" + P.halo + "," + P.haloA + ")"); halo.addColorStop(1, "rgba(" + P.halo + ",0)");
    g.fillStyle = halo; g.beginPath(); g.arc(cx, cy, R * 1.45, 0, 6.2832); g.fill();
    // 外圈刻度
    for (var i = 0; i < 72; i++) {
      var a = i / 72 * 6.2832 + t * .08, l = i % 6 ? 4 : 9, r0 = R * 1.17;
      g.strokeStyle = mix((Math.cos(a) + 1) / 2, i % 6 ? .35 : .9); g.lineWidth = i % 6 ? 1 : 1.6;
      g.beginPath(); g.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
      g.lineTo(cx + Math.cos(a) * (r0 + l), cy + Math.sin(a) * (r0 + l)); g.stroke();
    }
    // 粒子球：左侧品红渐变到右侧蓝，对应“花费进、GMV 出”
    var cs = Math.cos(t * .35), sn = Math.sin(t * .35), ct = Math.cos(.38), st = Math.sin(.38);
    pts.forEach(function (p) {
      var x = p[0] * cs + p[2] * sn, z = -p[0] * sn + p[2] * cs, y = p[1] * ct - z * st; z = p[1] * st + z * ct;
      var edge = Math.sqrt(x * x + y * y), al = (z > 0 ? P.front : P.back) + (1 - P.front) * Math.pow(edge, 4), s = (z > 0 ? 2 : 1.3) * Math.max(1, R / 125);
      g.fillStyle = mix((x + 1) / 2, al.toFixed(2));
      g.fillRect(cx + x * R - s / 2, cy + y * R - s / 2, s, s);
    });
    // 三条轨道 + 卫星
    for (var o = 0; o < 3; o++) {
      var rot = o * 1.0472 + .3, rx = R * 1.1, ry = R * .34, ang = t * (.7 + o * .18) + o * 2;
      g.strokeStyle = P.orbit; g.lineWidth = 1;
      g.beginPath(); g.ellipse(cx, cy, rx, ry, rot, 0, 6.2832); g.stroke();
      g.strokeStyle = mix(o / 2, .9); g.lineWidth = 1.8;
      g.beginPath(); g.ellipse(cx, cy, rx, ry, rot, ang - .5, ang); g.stroke();
      var ox = Math.cos(ang) * rx, oy = Math.sin(ang) * ry;
      g.fillStyle = P.head; g.beginPath();
      g.arc(cx + ox * Math.cos(rot) - oy * Math.sin(rot), cy + ox * Math.sin(rot) + oy * Math.cos(rot), 2.2, 0, 6.2832); g.fill();
    }
    // 压暗球心，保证上面的数字清晰
    g.globalCompositeOperation = "source-over";
    var dim = g.createRadialGradient(cx, cy, 0, cx, cy, R * .95);
    dim.addColorStop(0, "rgba(" + P.dim + "," + P.dimA + ")"); dim.addColorStop(.55, "rgba(" + P.dim + ",.50)"); dim.addColorStop(1, "rgba(" + P.dim + ",0)");
    g.fillStyle = dim; g.beginPath(); g.arc(cx, cy, R * .95, 0, 6.2832); g.fill();
  }
  function draw(t) {
    if (!W) return;
    g.setTransform(DPR, 0, 0, DPR, 0, 0); g.clearRect(0, 0, W, H);
    g.globalCompositeOperation = P.blend;
    drawBase(t); drawBeams(t); drawGlobe(t);
  }

  // 预警列表：多于可见行数时逐条上滚，鼠标悬停暂停
  var list = document.getElementById("alertList");
  function roll() {
    var first = list.firstElementChild;
    if (!first || list.matches(":hover") || list.contains(document.activeElement) || list.scrollHeight <= list.clientHeight + 2) return;
    var h = first.offsetHeight;
    first.style.transition = "margin-top .5s ease, opacity .5s ease"; first.style.marginTop = -h + "px"; first.style.opacity = 0;
    setTimeout(function () {
      if (first.parentNode !== list) return;         // 期间切了筛选，列表已重建
      first.removeAttribute("style"); list.appendChild(first);
    }, 520);
  }

  window.STAGE = { refresh: function () { layout(); if (REDUCED) draw(1); } };
  window.addEventListener("themechange", function () { look(); if (REDUCED) draw(1); });
  new ResizeObserver(window.STAGE.refresh).observe(stage);
  layout();
  if (REDUCED) return;
  if (list) setInterval(roll, 3200);
  new IntersectionObserver(function (es) { seen = es[es.length - 1].isIntersecting; }).observe(stage);
  requestAnimationFrame(function loop(now) { if (seen) draw(now / 1000); requestAnimationFrame(loop); });
})();
