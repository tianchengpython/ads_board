/* 动效。三件事：
 *   1) 背景：太空俯瞰地球——极光、星空、地平线辉光、城市灯光和城市间的航线；
 *   2) FX.flow(chart)：在 ECharts 图上叠一层画布，光点沿每条真实曲线依次流过，末端数据点有扩散环；
 *   3) FX.countUp(el)：数字滚动到位。
 * 系统开了「减少动态效果」时全部关闭；标签页隐藏或图表滚出屏幕时不绘制。 */
(function () {
  "use strict";
  var REDUCED = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var DPR = Math.min(window.devicePixelRatio || 1, 2);
  var FX = window.FX = { DRAW_MS: 1300, STEP_MS: 220, flow: function () {}, countUp: function () {} };
  if (REDUCED) { FX.DRAW_MS = 0; FX.STEP_MS = 0; }

  // ---------------- 背景：太空俯瞰地球 ----------------
  // 由远到近：极光色团 → 地球弧线与大气辉光 → 星空、流星、城市灯光、城市间航线。
  // 分三层画布省开销：极光很小、低频重画，由浏览器放大；地球只在尺寸或主题变化时画；只有最上层逐帧重画
  var bg = document.getElementById("fxBg"), bx = bg.getContext("2d"), W = 0, H = 0;
  var SKY = {
    dark: { aurora: [["36,96,255", .30], ["122,70,255", .24], ["0,190,230", .15]], star: "200,225,255", starA: .9,
      air: "70,165,255", airA: .60, land: ["70,160,255,.50", "20,70,170,.26", "5,16,40,.0"], rim: "190,235,255", rimA: .95,
      city: "255,214,150", city2: "130,215,255", route: "120,220,255", head: "#fff", blend: "lighter" },
    light: { aurora: [["90,170,255", .32], ["160,130,255", .18], ["70,215,240", .20]], star: "50,120,220", starA: .38,
      air: "255,255,255", airA: .95, land: ["70,150,250,.42", "120,185,255,.24", "190,220,255,.0"], rim: "255,255,255", rimA: 1,
      city: "20,100,220", city2: "110,80,220", route: "20,110,230", head: "#0b57c2", blend: "source-over" }
  };
  var sky, planet = layer(), mist = layer(), mx = mist.getContext("2d"), mistAt = -1;
  function layer() { var c = document.createElement("canvas"); c.className = "fx-layer"; c.setAttribute("aria-hidden", "true"); return c; }
  bg.parentNode.insertBefore(mist, bg); bg.parentNode.insertBefore(planet, bg);
  var PX, PY, PR, limb, SPAN = .60, SPIN = .012;        // 球心、半径、地平线高度；地表可见弧度、自转角速度
  var stars = [], cities = [], routes = [], meteor = null;
  function rnd(a, b) { return a + Math.random() * (b - a); }

  for (var ci = 0; ci < 34; ci++) {                     // 城市群：x 为经向位置，a 为离地平线的弧度
    var city = { x: rnd(-.42, .42), a: (ci + Math.random()) / 34 * SPAN, tone: Math.random() < .7, big: rnd(.5, 1), lamps: [] };
    cities.push(city);
    for (var li = 0, ln = 12 + city.big * 26; li < ln; li++) {
      var spread = Math.pow(Math.random(), 1.9), dir = Math.random() * 6.2832;
      city.lamps.push([Math.cos(dir) * spread, Math.sin(dir) * spread, rnd(.9, 2.1), rnd(.45, 1)]);
    }
  }
  for (var si = 0; si < 190; si++) stars.push({ x: Math.random(), y: Math.random(), z: Math.pow(Math.random(), 2.2), p: Math.random() * 6.2832 });

  // 地表点 → 屏幕。随自转从近处移向地平线后消失；返回 [x, y, 可见度, 纵向压扁比]
  function ground(x, a, t) {
    var q = ((a - t * SPIN) % SPAN + SPAN) % SPAN, r = Math.sqrt(1 - x * x), sy = PY - PR * r * Math.cos(q);
    return [PX + PR * x, sy, Math.min(1, q / .05) * Math.min(1, (SPAN - q) / .12), Math.sin(q)];
  }
  function sizeBg() {
    W = window.innerWidth; H = window.innerHeight;
    bg.width = W; bg.height = H;                        // 背景本就柔和，1x 分辨率足够
    mist.width = Math.ceil(W / 10); mist.height = Math.ceil(H / 10); mistAt = -1;
    limb = H * (document.body.classList.contains("lg-body") ? .79 : .84);
    PR = Math.max(W * 1.35, 1100); PX = W / 2; PY = limb + PR;
    paintPlanet();
    drawBg(8, 0);
  }
  function paintPlanet() {                              // 弧线和大气不动，画一次缓存
    sky = SKY[THEME.isLight() ? "light" : "dark"]; mistAt = -1;
    cities.forEach(paintCity);
    planet.width = W; planet.height = H;
    var g = planet.getContext("2d"), a = g.createRadialGradient(PX, PY, PR * .995, PX, PY, PR * 1.16);
    a.addColorStop(0, "rgba(" + sky.air + "," + sky.airA + ")"); a.addColorStop(.10, "rgba(" + sky.air + "," + sky.airA * .42 + ")");
    a.addColorStop(.38, "rgba(" + sky.air + "," + sky.airA * .12 + ")"); a.addColorStop(1, "rgba(" + sky.air + ",0)");
    g.fillStyle = a; g.beginPath(); g.rect(0, 0, W, H); g.moveTo(PX + PR, PY); g.arc(PX, PY, PR, 0, 6.2832, true); g.fill();
    var b = g.createRadialGradient(PX, PY, PR * .80, PX, PY, PR);
    b.addColorStop(1, "rgba(" + sky.land[0] + ")"); b.addColorStop(.86, "rgba(" + sky.land[1] + ")"); b.addColorStop(0, "rgba(" + sky.land[2] + ")");
    g.fillStyle = b; g.beginPath(); g.arc(PX, PY, PR, 0, 6.2832); g.fill();
    // 地平线亮边：中间最亮，向两侧隐去
    var e = g.createLinearGradient(0, 0, W, 0);
    e.addColorStop(0, "rgba(" + sky.rim + ",0)"); e.addColorStop(.5, "rgba(" + sky.rim + "," + sky.rimA + ")"); e.addColorStop(1, "rgba(" + sky.rim + ",0)");
    g.strokeStyle = e; g.shadowColor = "rgba(" + sky.air + ",1)"; g.shadowBlur = 18; g.lineWidth = 2;
    g.beginPath(); g.arc(PX, PY, PR, -Math.PI * .85, -Math.PI * .15); g.stroke();
    // 整体向左右压淡，让视线留在中间
    g.globalCompositeOperation = "destination-in"; g.shadowBlur = 0;
    var v = g.createLinearGradient(0, 0, W, 0);
    v.addColorStop(0, "rgba(0,0,0,.35)"); v.addColorStop(.5, "#000"); v.addColorStop(1, "rgba(0,0,0,.35)");
    g.fillStyle = v; g.fillRect(0, 0, W, H);
  }
  function paintCity(c) {                               // 一座城市 = 光晕 + 灯点，预先画成小图
    var r = PR * .032 * c.big, s = c.img = document.createElement("canvas"), k = c.tone ? sky.city : sky.city2;
    s.width = s.height = Math.ceil(r * 2); c.r = r;
    var g = s.getContext("2d"), a = g.createRadialGradient(r, r, 0, r, r, r);
    a.addColorStop(0, "rgba(" + k + ",.36)"); a.addColorStop(1, "rgba(" + k + ",0)");
    g.fillStyle = a; g.fillRect(0, 0, 2 * r, 2 * r);
    c.lamps.forEach(function (l) {
      g.fillStyle = "rgba(" + k + "," + l[3].toFixed(2) + ")";
      g.beginPath(); g.ellipse(r + l[0] * r, r + l[1] * r, l[2] * .55, l[2] * 1.1, 0, 0, 6.2832); g.fill();   // 画高一些，贴地压扁后仍是圆点
    });
  }
  function drawMist(t) {
    mistAt = t;
    var w = mist.width, h = mist.height;
    mx.clearRect(0, 0, w, h);
    sky.aurora.forEach(function (c, i) {
      var x = w * (.18 + i * .33 + .10 * Math.sin(t * .07 + i * 2)), y = h * (.16 + .12 * (i % 2) + .07 * Math.cos(t * .09 + i * 1.7)), r = w * (.36 + .05 * Math.sin(t * .11 + i));
      var g = mx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, "rgba(" + c[0] + "," + c[1] + ")"); g.addColorStop(.5, "rgba(" + c[0] + "," + c[1] * .35 + ")"); g.addColorStop(1, "rgba(" + c[0] + ",0)");
      mx.fillStyle = g; mx.fillRect(0, 0, w, h);
    });
  }
  function drawSky(t, dt) {
    // 星空：越近越大、越亮、漂得越快
    stars.forEach(function (s) {
      var x = ((s.x - t * (.0006 + .0022 * s.z)) % 1 + 1) % 1 * W, y = s.y * limb, r = .5 + 1.25 * s.z;
      bx.fillStyle = "rgba(" + sky.star + "," + ((.22 + .78 * s.z) * sky.starA * (.62 + .38 * Math.sin(t * (1 + s.z) + s.p)) * (1 - s.y * s.y * .7)).toFixed(3) + ")";
      bx.beginPath(); bx.arc(x, y, r, 0, 6.2832); bx.fill();
    });
    // 流星：隔几秒一颗，只在深色主题
    if (sky !== SKY.dark || !dt) return;
    if (!meteor && Math.random() < dt / 5) meteor = { x: rnd(.25, 1) * W, y: rnd(.02, .3) * H, k: 0 };
    if (!meteor) return;
    meteor.k += dt / 1.1;
    if (meteor.k >= 1) { meteor = null; return; }
    var hx = meteor.x - 420 * meteor.k, hy = meteor.y + 190 * meteor.k, m = bx.createLinearGradient(hx, hy, hx + 130, hy - 59);
    m.addColorStop(0, "rgba(255,255,255," + (.9 * Math.sin(meteor.k * Math.PI)).toFixed(2) + ")"); m.addColorStop(1, "rgba(140,200,255,0)");
    bx.strokeStyle = m; bx.lineWidth = 1.6; bx.beginPath(); bx.moveTo(hx, hy); bx.lineTo(hx + 130, hy - 59); bx.stroke();
  }
  function drawGround(t, dt) {
    cities.forEach(function (c) {
      var p = ground(c.x, c.a, t), h = c.r * Math.min(.55, .10 + p[3] * 1.05);
      if (p[1] > H + h || p[2] <= 0) return;
      bx.globalAlpha = p[2]; bx.drawImage(c.img, p[0] - c.r, p[1] - h, c.r * 2, h * 2);
    });
    bx.globalAlpha = 1;
    // 航线：始终保持几条，飞完换一对城市
    while (routes.length < 6) routes.push({ a: Math.floor(rnd(0, cities.length)), b: Math.floor(rnd(0, cities.length)), k: -Math.random(), d: rnd(3.2, 5) });
    routes = routes.filter(function (r) {
      r.k += dt / r.d;
      if (r.k >= 1.25 || r.a === r.b) return false;
      var A = ground(cities[r.a].x, cities[r.a].a, t), B = ground(cities[r.b].x, cities[r.b].a, t), vis = Math.min(A[2], B[2]);
      var span = Math.abs(A[0] - B[0]);
      if (A[1] > H + 60 || B[1] > H + 60 || span < W * .08 || span > W * .5 || vis < .15) return r.k < 0;   // 这对城市不合适：换下一对
      if (r.k < 0) return true;
      var mxp = (A[0] + B[0]) / 2, my = Math.min(A[1], B[1]) - span * .32, life = Math.min(1, r.k * 5, (1.25 - r.k) * 4) * vis;
      function at(q) { var u = 1 - q; return [u * u * A[0] + 2 * u * q * mxp + q * q * B[0], u * u * A[1] + 2 * u * q * my + q * q * B[1]]; }
      var end = Math.min(1, r.k);
      bx.strokeStyle = "rgba(" + sky.route + "," + (.30 * life).toFixed(2) + ")"; bx.lineWidth = 1;
      bx.beginPath(); for (var q = 0; q <= 24; q++) { var c = at(end * q / 24); if (q) bx.lineTo(c[0], c[1]); else bx.moveTo(c[0], c[1]); } bx.stroke();
      if (r.k < 1) for (var s = 0; s < 14; s++) {
        var z = end - s * .012; if (z < 0) break;
        var o = at(z); bx.fillStyle = s ? "rgba(" + sky.route + "," + (.8 * life * (1 - s / 14)).toFixed(2) + ")" : sky.head;
        bx.beginPath(); bx.arc(o[0], o[1], Math.max(.5, 2.1 - s * .11), 0, 6.2832); bx.fill();
      } else {                                          // 抵达：扩散环
        var u2 = (r.k - 1) / .25; bx.strokeStyle = "rgba(" + sky.route + "," + (.8 * (1 - u2) * vis).toFixed(2) + ")"; bx.lineWidth = 1.4;
        bx.beginPath(); bx.ellipse(B[0], B[1], 3 + 16 * u2, (3 + 16 * u2) * .42, 0, 0, 6.2832); bx.stroke();
      }
      return true;
    });
  }
  function drawBg(t, dt) {
    bx.globalCompositeOperation = "source-over";
    bx.clearRect(0, 0, W, H);
    if (mistAt < 0 || t - mistAt > .25) drawMist(t);     // 极光漂得很慢，每秒 4 次足够
    drawSky(t, dt);
    bx.globalCompositeOperation = sky.blend;
    drawGround(t, dt);
  }
  window.addEventListener("resize", sizeBg);
  window.addEventListener("themechange", function () { paintPlanet(); drawBg(performance.now() / 1000, 0); });
  sizeBg();
  if (REDUCED) return;

  // ---------------- 图表流光 ----------------
  var flows = [], PERIOD = 5200, SPARK_PERIOD = 4200;
  var io = new IntersectionObserver(function (es) {
    es.forEach(function (e) { flows.forEach(function (f) { if (f.cv === e.target) f.seen = e.isIntersecting; }); });
  });

  FX.flow = function (chart, opt) {
    opt = opt || {};
    var cv = document.createElement("canvas");
    cv.className = "fx-flow";
    chart.getDom().appendChild(cv);
    var f = { chart: chart, cv: cv, ctx: cv.getContext("2d"), small: !!opt.small, min: opt.min || 0, offset: opt.offset || 0,
              lines: [], born: 0, seen: true, dirty: true };
    chart.on("rendered", function () { f.dirty = true; });   // 重绘/缩放/图例显隐/高亮后重新取线
    io.observe(cv);
    flows.push(f);
  };

  // 假的绘图上下文：接住 ECharts 自己画曲线时的指令，摊平成点。这样光点和曲线严丝合缝
  function Recorder() { this.xs = []; this.ys = []; this.len = []; }
  Recorder.prototype.add = function (x, y, jump) {
    var n = this.xs.length, d = 0;
    if (n && !jump) d = Math.sqrt(Math.pow(x - this.xs[n - 1], 2) + Math.pow(y - this.ys[n - 1], 2));
    this.xs.push(x); this.ys.push(y); this.len.push(n ? this.len[n - 1] + d : 0);
  };
  Recorder.prototype.moveTo = function (x, y) { this.add(x, y, true); };
  Recorder.prototype.lineTo = function (x, y) { this.add(x, y); };
  Recorder.prototype.bezierCurveTo = function (a, b, c, d, x, y) {
    var n = this.xs.length - 1, x0 = this.xs[n], y0 = this.ys[n];
    var steps = Math.max(3, Math.min(24, Math.ceil(Math.abs(x - x0) / 7)));
    for (var i = 1; i <= steps; i++) {
      var t = i / steps, u = 1 - t, k0 = u * u * u, k1 = 3 * u * u * t, k2 = 3 * u * t * t, k3 = t * t * t;
      this.add(k0 * x0 + k1 * a + k2 * c + k3 * x, k0 * y0 + k1 * b + k2 * d + k3 * y);
    }
  };
  // 换透明度。悬停高亮时 ECharts 会把线色从 #rrggbb 改写成 rgba(...)，两种写法都要认
  function fade(color, a) {
    var h = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color);
    var rgb = h ? h.slice(1).map(function (x) { return parseInt(x, 16); }) : (color.match(/[\d.]+/g) || [0, 0, 0]).slice(0, 3);
    return "rgba(" + rgb.join(",") + "," + a + ")";
  }
  function pointAt(L, s) {
    var a = L.len, lo = 0, hi = a.length - 1;
    while (hi - lo > 1) { var m = (lo + hi) >> 1; if (a[m] <= s) lo = m; else hi = m; }
    var d = a[hi] - a[lo], k = d ? (s - a[lo]) / d : 0;
    return [L.xs[lo] + (L.xs[hi] - L.xs[lo]) * k, L.ys[lo] + (L.ys[hi] - L.ys[lo]) * k];
  }
  function trace(f) {
    f.dirty = false;
    var w = f.chart.getWidth(), h = f.chart.getHeight();
    if (f.w !== w || f.h !== h) {
      f.w = w; f.h = h; f.cv.width = w * DPR; f.cv.height = h * DPR;
      f.cv.style.width = w + "px"; f.cv.style.height = h + "px";
    }
    f.lines = [];
    f.chart.getZr().storage.getDisplayList().forEach(function (el) {
      if (el.type !== "ec-polyline") return;
      var r = new Recorder();
      el.buildPath(r, el.shape);
      if (!r.xs.length) return;
      r.color = el.style.stroke;
      r.alpha = el.style.opacity == null ? 1 : el.style.opacity;   // 高亮某条线时，其余线的光点跟着变淡
      if (r.alpha >= f.min) f.lines.push(r);          // 只给够醒目的线加光点
    });
  }
  function drawFlow(f, now) {
    if (f.dirty) trace(f);
    var g = f.ctx, n = f.lines.length;
    g.setTransform(DPR, 0, 0, DPR, 0, 0);
    g.clearRect(0, 0, f.w, f.h);
    if (!n) return;
    if (!f.born) f.born = now;
    var t = now - f.born - (f.small ? 900 : FX.DRAW_MS + FX.STEP_MS * Math.min(n - 1, 10));   // 等曲线画完再起跑
    if (t < 0) return;
    // 天数多、曲线曲折时路程变长，周期跟着拉长，光点不会上下乱窜
    var longest = Math.max.apply(null, f.lines.map(function (L) { return L.len[L.len.length - 1]; }));
    var period = (f.small ? SPARK_PERIOD : PERIOD) * Math.min(4, Math.max(1, longest / f.w / 1.4)), size = f.small ? .6 : 1;
    var lt = THEME.isLight();
    g.globalCompositeOperation = lt ? "source-over" : "lighter";
    g.lineCap = "butt";                                 // 圆头在叠加发光时会显成一粒粒珠子
    f.lines.forEach(function (L, i) {
      var total = L.len[L.len.length - 1], turn = t / period - i / n - f.offset;
      g.strokeStyle = g.fillStyle = L.color;
      // 末端数据点：实心点 + 两圈扩散环
      var ex = L.xs[L.xs.length - 1], ey = L.ys[L.ys.length - 1];
      for (var k = 0; k < 2; k++) {
        var u = (t / 2600 + i * .17 + k * .5) % 1;
        g.globalAlpha = L.alpha * (1 - u) * .55; g.lineWidth = 1.2;
        g.beginPath(); g.arc(ex, ey, (2 + 11 * u) * size, 0, 6.2832); g.stroke();
      }
      g.globalAlpha = L.alpha; g.beginPath(); g.arc(ex, ey, 2.6 * size, 0, 6.2832); g.fill();
      if (turn < 0 || total < 20) return;
      // 光点 + 渐隐拖尾
      var tail = Math.min(total * .3, 190), head = (turn % 1) * (total + tail), step = 7;
      var segs = Math.ceil(tail / step), prev = null;
      for (var s = 0; s <= segs; s++) {
        var at = head - tail + s * step;
        if (at < 0 || at > total) { prev = null; continue; }
        var p = pointAt(L, at), q = s / segs;
        if (prev && Math.abs(p[0] - prev[0]) + Math.abs(p[1] - prev[1]) < step * 2.5) {   // 跨过缺数断口不连线
          g.globalAlpha = L.alpha * q * q * .85; g.lineWidth = (1.5 + 3.5 * q) * size;
          g.beginPath(); g.moveTo(prev[0], prev[1]); g.lineTo(p[0], p[1]); g.stroke();
        }
        prev = p;
      }
      if (head <= total) {
        var c = pointAt(L, head), R = 13 * size, halo = g.createRadialGradient(c[0], c[1], 0, c[0], c[1], R);
        halo.addColorStop(0, "#fff");
        if (lt) { halo.addColorStop(.14, "#fff"); halo.addColorStop(.20, L.color); halo.addColorStop(.34, L.color); halo.addColorStop(.40, fade(L.color, .33)); halo.addColorStop(1, fade(L.color, 0)); }
        else { halo.addColorStop(.18, L.color); halo.addColorStop(1, "rgba(0,0,0,0)"); }
        g.globalAlpha = L.alpha * .9; g.fillStyle = halo;
        g.beginPath(); g.arc(c[0], c[1], R, 0, 6.2832); g.fill();
      }
    });
    g.globalAlpha = 1; g.globalCompositeOperation = "source-over";
  }

  var lastBg = 0;
  function loop(now) {
    if (now - lastBg > 40) { drawBg(now / 1000, Math.min((now - lastBg) / 1000, .1)); lastBg = now; }   // 背景动得慢，约 24fps 足够
    flows = flows.filter(function (f) {
      if (!f.chart.isDisposed()) return true;
      io.unobserve(f.cv); return false;
    });
    flows.forEach(function (f) { if (f.seen) drawFlow(f, now); });
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);

  // ---------------- 数字滚动 ----------------
  // 保留原有格式（空格千分位、小数位、单位），只滚动数值；结束时写回原文，不会有误差
  FX.countUp = function (el) {
    var full = el.textContent, m = full.match(/^([\d\s\u00a0\u202f]+)([.,]\d+)?(.*)$/);
    if (!m) return;
    var dp = m[2] ? m[2].length - 1 : 0, sep = m[2] ? m[2].charAt(0) : "";
    var target = parseFloat(m[1].replace(/\D/g, "") + (m[2] ? "." + m[2].slice(1) : ""));
    var gap = (m[1].match(/\d([\s\u00a0\u202f])\d/) || [])[1] || "", tail = (m[1].match(/[\s\u00a0\u202f]+$/) || [""])[0] + m[3];
    var t0 = 0;
    requestAnimationFrame(function tick(now) {
      if (!t0) t0 = now;
      var k = Math.min((now - t0) / 1000, 1);
      if (k >= 1 || !el.isConnected) { el.textContent = full; return; }
      var v = (target * (1 - Math.pow(1 - k, 4))).toFixed(dp).split(".");
      el.textContent = v[0].replace(/\B(?=(\d{3})+$)/g, gap) + (dp ? sep + v[1] : "") + tail;
      requestAnimationFrame(tick);
    });
  };
})();
