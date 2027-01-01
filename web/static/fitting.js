/* 3D 试衣间。衣橱内容来自 fitting/catalog.json，加新款只需改 gen_models.py 里的清单，不用改这里。
 *
 * 换装只有一个目标状态 want（槽位 → 款式）。每次点击改 want，然后 apply()：
 *   等所需模型全部加载完 → 确认期间没有更新的点击 → 从 worn 过渡到 want。
 * 所以连续点击只认最后一次，加载期间旧衣服一直穿着。
 *
 * 过渡是一道从脚到头的扫描线：线以下显示新搭配，线以上显示旧搭配。
 * 防穿模：每件衣服带一份"盖住了哪些身体顶点"的位图（cover），被外层盖住的皮肤和里层衣服不画。 */
import {
  AnimationMixer, BufferAttribute, CanvasTexture, CircleGeometry, Color, CustomBlending, CylinderGeometry, DirectionalLight, GLTFLoader, Group,
  HemisphereLight, Mesh, MeshBasicMaterial, MeshStandardMaterial, NeutralToneMapping, OneFactor, OrbitControls, PCFShadowMap, PerspectiveCamera, PMREMGenerator,
  RoomEnvironment, Scene, Skeleton, Timer, TorusGeometry, Vector3, WebGLRenderer, ZeroFactor,
} from "./vendor/three.min.js";

const BASE = "/static/fitting/";
const DEFAULT = { top: "tee", bottom: "jeans", shoes: "flats", hair: "hair_bob" };
const REQUIRED = new Set(["hair"]);          // 只能换、不能脱
const SWEEP_MS = 1100;
const VIEWS = { full: [.84, 5.9], upper: [1.46, 2.4], feet: [.16, 1.9] };     // [看向的高度, 距离]
const $ = (id) => document.getElementById(id);
const still = matchMedia("(prefers-reduced-motion: reduce)");

// ---------- 场景 ----------
const canvas = $("view");

/** 没有显卡时浏览器用 CPU 模拟 3D，抗锯齿、阴影、环境光会把帧率拖到十几帧，这时改用流畅画质。 */
function softwareRendered() {
  const gl = document.createElement("canvas").getContext("webgl2");
  const info = gl?.getExtension("WEBGL_debug_renderer_info");
  const name = gl && gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
  gl?.getExtension("WEBGL_lose_context")?.loseContext();
  return /swiftshader|llvmpipe|softpipe|basic render/i.test(name || "");
}
const lite = softwareRendered();
$("lite").hidden = !lite;
const renderer = new WebGLRenderer({ canvas, antialias: !lite, alpha: true });
renderer.toneMapping = NeutralToneMapping;    // 保持衣服本来的颜色
renderer.shadowMap.enabled = !lite;
renderer.shadowMap.type = PCFShadowMap;
const scene = new Scene();
if (!lite) scene.environment = new PMREMGenerator(renderer).fromScene(new RoomEnvironment(), .04).texture;
scene.environmentIntensity = .55;
const camera = new PerspectiveCamera(26, 1, .1, 30);
const controls = new OrbitControls(camera, canvas);
Object.assign(controls, { enableDamping: true, enablePan: false, minDistance: 1, maxDistance: 7, minPolarAngle: .6, maxPolarAngle: 1.62, autoRotateSpeed: 1.6 });

scene.add(new HemisphereLight(0xffffff, 0x8899bb, lite ? 2.4 : .45));
const key = new DirectionalLight(0xfff4e8, 1.9);
key.position.set(1.6, 3.2, 2.8);
key.target.position.set(0, .9, 0);
key.castShadow = true;
key.shadow.mapSize.set(2048, 2048);
Object.assign(key.shadow.camera, { left: -1.1, right: 1.1, top: 1.4, bottom: -1.3, near: .5, far: 8 });
key.shadow.normalBias = .012;
key.shadow.bias = -.0004;
key.shadow.radius = 4;
const rim = new DirectionalLight(0x8fc4ff, 1);
rim.position.set(-2.4, 2.4, -2.6);
scene.add(key, key.target, rim);

const floorMat = new MeshStandardMaterial({ roughness: .95 }), sideMat = new MeshStandardMaterial({ roughness: .6 });
const ringMat = new MeshBasicMaterial({ toneMapped: false });
const floor = new Mesh(new CircleGeometry(.72, 96).rotateX(-Math.PI / 2), floorMat);
floor.receiveShadow = true;
const side = new Mesh(new CylinderGeometry(.72, .76, .07, 96, 1, true).translate(0, -.035, 0), sideMat);
const ring = new Mesh(new TorusGeometry(.755, .005, 8, 128).rotateX(Math.PI / 2).translate(0, -.066, 0), ringMat);
scene.add(floor, side, ring);
if (lite) {                                   // 用一块柔和的暗斑代替实时阴影
  const c = Object.assign(document.createElement("canvas"), { width: 128, height: 128 }), g = c.getContext("2d");
  const r = g.createRadialGradient(64, 64, 4, 64, 64, 62);
  r.addColorStop(0, "rgba(0,8,30,.55)");
  r.addColorStop(1, "rgba(0,8,30,0)");
  g.fillStyle = r;
  g.fillRect(0, 0, 128, 128);
  const blob = new Mesh(new CircleGeometry(.34, 32).rotateX(-Math.PI / 2).translate(0, .002, .03),
    new MeshBasicMaterial({ map: new CanvasTexture(c), transparent: true, depthWrite: false }));
  scene.add(blob);
}

function paintTheme() {
  const light = window.THEME.isLight();
  floorMat.color.set(light ? "#e3edfa" : "#10203d");
  sideMat.color.set(light ? "#cddcf0" : "#0f1f3b");
  ringMat.color.set(light ? "#3b8cf0" : "#4fcaff");
}
window.addEventListener("themechange", paintTheme);
paintTheme();

// ---------- 材质：扫描线 + 隐藏被盖住的部分 ----------
const uCut = { value: 9 };                    // 扫描线高度；线以下是新搭配
const uGlow = { value: new Color("#59d0ff") };

/* aHide.x / .y：在旧 / 新搭配里，这个顶点是否被外层盖住。role：0 两套都有，1 正在穿上，-1 正在脱下 */
function patch(material, role) {
  material.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, { uCut, uGlow, uRole: role });
    s.vertexShader = s.vertexShader
      .replace("#include <common>", "#include <common>\nattribute vec2 aHide;\nvarying vec2 vHide;\nvarying float vWorldY;")
      .replace("#include <project_vertex>", "#include <project_vertex>\nvHide = aHide;\nvWorldY = (modelMatrix * vec4(transformed, 1.)).y;");
    s.fragmentShader = s.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform float uCut, uRole;\nuniform vec3 uGlow;\nvarying vec2 vHide;\nvarying float vWorldY;")
      .replace("#include <clipping_planes_fragment>", `#include <clipping_planes_fragment>
        bool isNew = vWorldY < uCut;
        if ((isNew ? vHide.y : vHide.x) > .999 || (uRole > .5 && !isNew) || (uRole < -.5 && isNew)) discard;`)
      .replace("#include <opaque_fragment>", `#include <opaque_fragment>
        if (uRole != 0.) gl_FragColor.rgb += uGlow * (1. - smoothstep(0., .035, abs(vWorldY - uCut))) * 1.6;`);
  };
}

// ---------- 加载 ----------
const loader = new GLTFLoader();
const maxAniso = lite ? 1 : renderer.capabilities.getMaxAnisotropy();
const model = new Group();
scene.add(model);
let catalog, items, bones, body, mixer, actions;
let bodyReady;                                // 模特就绪；衣服可以先下载，绑骨骼时再等它
const cache = new Map();                      // 款式 id → Promise<服装>

function prepare(mesh) {
  const role = { value: 0 }, m = mesh.material;
  mesh.frustumCulled = false;
  mesh.castShadow = mesh.receiveShadow = true;
  if (m.map) m.map.anisotropy = maxAniso;
  if (m.alphaTest > 0) {                      // 发丝边缘做抗锯齿；透明度只累加不覆盖，否则会透出网页背景变成白点
    Object.assign(m, { alphaToCoverage: true, blending: CustomBlending, blendSrc: OneFactor, blendDst: ZeroFactor,
      blendSrcAlpha: OneFactor, blendDstAlpha: OneFactor });
  }
  const n = mesh.geometry.attributes.position.count;
  const hide = new BufferAttribute(new Uint8Array(n * 2), 2, true);
  mesh.geometry.setAttribute("aHide", hide);
  patch(m, role);
  return { mesh, role, hide, bodyv: mesh.geometry.attributes._bodyv.array };
}
const skinned = (root) => { const out = []; root.traverse((o) => o.isSkinnedMesh && out.push(o)); return out; };

async function loadBody() {
  const gltf = await loader.loadAsync(`${BASE}body.glb?v=${catalog.body}`);
  model.add(gltf.scene);
  bones = {};
  gltf.scene.traverse((o) => { if (o.isBone) bones[o.name] = o; });
  const parts = skinned(gltf.scene).map(prepare);
  body = parts.find((p) => p.mesh.name === "body");
  for (const p of parts) if (p !== body) p.mesh.castShadow = false;
  mixer = new AnimationMixer(gltf.scene);
  actions = Object.fromEntries(gltf.animations.map((a) => [a.name, mixer.clipAction(a)]));
  actions.idle.play();
}

function loadItem(id) {
  if (!cache.has(id)) {
    const job = loader.loadAsync(`${BASE}${id}.glb?v=${items[id].rev}`).then(async (gltf) => {
      await bodyReady;
      const mesh = skinned(gltf.scene)[0];
      // 换成模特身上的同名骨骼，衣服就会跟着动作走
      const own = mesh.skeleton.bones.map((b) => bones[b.name]);
      const miss = mesh.skeleton.bones.filter((b) => !bones[b.name]).map((b) => b.name);
      if (miss.length) throw new Error(`${id} 有模特没有的骨骼：${miss.join("、")}`);
      mesh.bind(new Skeleton(own, mesh.skeleton.boneInverses), mesh.bindMatrix);
      const g = prepare(mesh);
      g.cover = Uint8Array.from(atob(mesh.userData.cover), (c) => c.charCodeAt(0));
      g.layer = items[id].layer;
      g.lift = mesh.userData.lift || 0;
      mesh.material.color.set(colorOf(id).hex);
      return g;
    });
    job.catch(() => cache.delete(id));        // 失败后再点可以重试
    cache.set(id, job);
  }
  return cache.get(id);
}

// ---------- 换装 ----------
let want = {}, worn = {};                     // 槽位 → 款式 id
let seq = 0, sweep = null, lift = 0;           // lift：鞋底厚度，模特要垫高这么多
const ready = new Map();                      // 款式 id → 已加载的服装
const lastSeparates = { top: DEFAULT.top, bottom: DEFAULT.bottom };

/** 算出在某套搭配里，一个网格的哪些顶点被更外层盖住，写进 aHide 的第 k 个分量。 */
function markHidden(part, layer, outfit, k) {
  const over = Object.values(outfit).map((id) => ready.get(id)).filter((g) => g !== part && g.layer > layer);
  const a = part.hide.array, v = part.bodyv;
  for (let i = 0; i < v.length; i++) {
    const b = v[i];
    a[i * 2 + k] = over.some((g) => g.cover[b >> 3] >> (b & 7) & 1) ? 255 : 0;
  }
  part.hide.needsUpdate = true;
}

function finishSweep() {
  if (!sweep) return;
  sweep = null;
  model.position.y = lift;
  uCut.value = 9;
  const on = new Set(Object.values(worn));
  for (const [id, g] of ready) { g.role.value = 0; if (!on.has(id)) model.remove(g.mesh); }
}

async function apply() {
  const mine = ++seq, goal = { ...want };
  drawWardrobe();
  const loaded = await Promise.allSettled(Object.values(goal).map(async (id) => ready.set(id, await loadItem(id))));
  if (mine !== seq) return;                   // 期间又点了别的，以最后一次为准
  const failed = loaded.find((r) => r.status === "rejected");
  if (failed) {
    console.error(failed.reason);
    want = { ...worn };
    drawWardrobe();
    toast("这件衣服没有加载成功，请再点一次");
    return;
  }
  finishSweep();
  const before = new Set(Object.values(worn)), after = new Set(Object.values(goal));
  const old = worn;
  worn = goal;
  for (const id of new Set([...before, ...after])) {
    const g = ready.get(id);
    g.role.value = before.has(id) && after.has(id) ? 0 : after.has(id) ? 1 : -1;
    markHidden(g, g.layer, old, 0);
    markHidden(g, g.layer, goal, 1);
    model.add(g.mesh);
  }
  markHidden(body, -1, old, 0);
  markHidden(body, -1, goal, 1);
  sweep = { t: 0, from: lift };
  lift = ready.get(goal.shoes)?.lift || 0;
  if (still.matches || before.size === 0) finishSweep();
  drawWardrobe();
}

/** 在 outfit 上穿一件：同槽位替换，冲突槽位脱下；脱下连衣裙时补回之前的上衣和下装。 */
function putOn(outfit, id) {
  const it = items[id], next = { ...outfit, [it.slot]: id };
  for (const s of it.conflicts) delete next[s];
  if (it.slot in lastSeparates) {
    lastSeparates[it.slot] = id;
    for (const s in lastSeparates) next[s] ||= outfit.dress ? lastSeparates[s] : next[s];
  }
  return tidy(next);
}
function takeOff(outfit, slot) {
  const next = { ...outfit };
  delete next[slot];
  if (slot === "dress") Object.assign(next, lastSeparates);
  return tidy(next);
}
const tidy = (o) => Object.fromEntries(Object.entries(o).filter(([, id]) => id));

function click(id) {
  const slot = items[id].slot;
  if (want[slot] !== id) want = putOn(want, id);
  else if (!REQUIRED.has(slot)) want = takeOff(want, slot);
  else return;
  apply();
}

// ---------- 衣橱界面 ----------
let tab = "top";
const chosen = {};                            // 款式 id → 颜色下标
const colorOf = (id) => items[id].colors[chosen[id] || 0];

function el(tag, props = {}, ...kids) {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids);
  return n;
}

function drawWardrobe() {
  $("tabs").querySelectorAll("button").forEach((b) => b.setAttribute("aria-selected", b.dataset.slot === tab));
  $("list").querySelectorAll(".ft-card").forEach((c) => {
    const id = c.dataset.id, on = want[items[id].slot] === id;
    c.hidden = false;
    c.style.display = items[id].slot === tab ? "" : "none";
    c.classList.toggle("on", on);
    c.classList.toggle("busy", on && !ready.has(id));
    c.setAttribute("aria-pressed", on);
  });
  const id = want[tab], box = $("colors");
  if (!id) box.replaceChildren(catalog.slots.find((s) => s.id === tab).name + "未穿，点一件试试");
  else {
    box.replaceChildren("颜色", ...items[id].colors.map((c, i) => {
      const b = el("button", { type: "button", className: "ft-sw", title: c.name, onclick: () => setColor(id, i) });
      b.style.background = c.hex;
      b.setAttribute("aria-label", c.name);
      b.setAttribute("aria-pressed", i === (chosen[id] || 0));
      return b;
    }), el("i", { textContent: colorOf(id).name }));
  }
  $("worn").replaceChildren(...catalog.slots.filter((s) => want[s.id]).map((s) => {
    const it = items[want[s.id]];
    if (REQUIRED.has(s.id)) return el("span", { textContent: it.name });
    const b = el("button", { type: "button", textContent: it.name, title: `脱下${it.name}`, onclick: () => { want = takeOff(want, s.id); apply(); } });
    b.setAttribute("aria-label", `脱下${it.name}`);
    return b;
  }));
}

function setColor(id, i) {
  chosen[id] = i;
  ready.get(id)?.mesh.material.color.set(colorOf(id).hex);
  drawWardrobe();
}

function buildWardrobe() {
  $("tabs").append(...catalog.slots.map((s) => {
    const b = el("button", { type: "button", textContent: s.name, onclick: () => { tab = s.id; $("list").scrollTop = 0; drawWardrobe(); } });
    b.dataset.slot = s.id;
    b.setAttribute("role", "tab");
    return b;
  }));
  $("list").append(...catalog.items.map((it) => {
    const c = el("button", { type: "button", className: "ft-card", onclick: () => click(it.id) },
      el("img", { src: `${BASE}thumb/${it.id}.webp?v=${it.rev}`, alt: "", loading: "lazy" }), el("span", { textContent: it.name }));
    c.dataset.id = it.id;
    return c;
  }));
}

let toastTimer;
function toast(text) {
  const t = $("toast");
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 4000);
}

const anyOf = (a) => a[Math.floor(Math.random() * a.length)];
$("random").onclick = () => {
  const of = (slot) => catalog.items.filter((i) => i.slot === slot);
  const slots = Math.random() < .35 ? ["dress"] : ["top", "bottom"];
  if (Math.random() < .4) slots.push("outer");
  slots.push("shoes", "hair");
  want = {};
  for (const s of slots) {
    const it = anyOf(of(s));
    want[s] = it.id;
    if (s in lastSeparates) lastSeparates[s] = it.id;
    setColorQuiet(it.id, Math.floor(Math.random() * it.colors.length));
  }
  apply();
};
/** 已经穿着的立即变色；没穿的等穿上时就是新颜色。 */
function setColorQuiet(id, i) {
  chosen[id] = i;
  ready.get(id)?.mesh.material.color.set(colorOf(id).hex);
}
$("reset").onclick = () => {
  for (const id in items) setColorQuiet(id, 0);
  Object.assign(lastSeparates, { top: DEFAULT.top, bottom: DEFAULT.bottom });
  want = { ...DEFAULT };
  apply();
};

// ---------- 动作、视角、截图 ----------
function segment(id, fn) {
  $(id).addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    $(id).querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b));
    fn(b.dataset.v);
  });
}
segment("motion", (v) => {
  const to = actions?.[v], from = actions?.[v === "walk" ? "idle" : "walk"];
  if (!to || (to.isRunning() && to.getEffectiveWeight() === 1)) return;
  to.reset().play();
  from.crossFadeTo(to, .45, false);
});

let fly = null;
segment("focus", (v) => {
  const [y, d] = VIEWS[v], dir = camera.position.clone().sub(controls.target).setY(0).normalize();
  fly = { t: 0, p0: camera.position.clone(), q0: controls.target.clone(), q1: new Vector3(0, y, 0),
    p1: new Vector3(0, y + d * .05, 0).addScaledVector(dir, d * fitScale()) };
});
canvas.addEventListener("pointerdown", () => { fly = null; });
canvas.addEventListener("wheel", () => { fly = null; }, { passive: true });

$("spin").onclick = (e) => {
  controls.autoRotate = !controls.autoRotate;
  e.currentTarget.setAttribute("aria-pressed", controls.autoRotate);
};

$("shot").onclick = () => {
  const c = el("canvas", { width: canvas.width, height: canvas.height }), g = c.getContext("2d");
  g.fillStyle = getComputedStyle(document.documentElement).getPropertyValue("--bg");
  g.fillRect(0, 0, c.width, c.height);
  renderer.render(scene, camera);             // 与取图同一帧，画布内容还在
  g.drawImage(canvas, 0, 0);
  c.toBlob((blob) => {
    const url = URL.createObjectURL(blob);
    el("a", { href: url, download: "搭配.png" }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
};

// ---------- 循环 ----------
/** 窄屏时把相机拉远，保证模特完整可见。 */
const liteScale = [1.1, .9, .7];              // 流畅画质的清晰度，带不动就逐级下调
let slow = 0;
function keepSmooth(ms) {                     // 连续约 40 帧都慢于每秒 28 帧才降，偶尔卡一下不算
  slow = ms > 36 ? slow + 1 : Math.max(0, slow - 2);
  if (slow > 40 && liteScale.length > 1) { liteScale.shift(); slow = 0; resize(); }
}
const fitScale = () => Math.max(1, .62 / camera.aspect);
function resize() {
  const { clientWidth: w, clientHeight: h } = canvas;
  if (!w || !h) return;
  renderer.setPixelRatio(lite ? liteScale[0] : Math.min(devicePixelRatio, 2));
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
new ResizeObserver(resize).observe($("stage"));
resize();
controls.target.set(0, VIEWS.full[0], 0);
camera.position.set(.9, 1.15, 5).sub(controls.target).setLength(VIEWS.full[1] * fitScale()).add(controls.target);

const timer = new Timer();
renderer.setAnimationLoop(() => {             // 标签页隐藏时浏览器会自动停掉
  timer.update();
  const dt = Math.min(timer.getDelta(), .1);
  if (lite) keepSmooth(dt * 1000);
  if (!still.matches) mixer?.update(dt);
  if (sweep) {
    sweep.t += dt * 1000 / SWEEP_MS;
    const e = sweep.t * sweep.t * (3 - 2 * sweep.t);
    uCut.value = -.05 + e * 2.15;
    model.position.y = sweep.from + (lift - sweep.from) * Math.min(1, e * 8);
    if (sweep.t >= 1) finishSweep();
  }
  if (fly) {
    fly.t = still.matches ? 1 : Math.min(1, fly.t + dt / .6);
    const e = 1 - (1 - fly.t) ** 3;
    camera.position.lerpVectors(fly.p0, fly.p1, e);
    controls.target.lerpVectors(fly.q0, fly.q1, e);
    if (fly.t === 1) fly = null;
  }
  controls.update(dt);
  renderer.render(scene, camera);
});

// ---------- 启动 ----------
try {
  const res = await fetch(BASE + "catalog.json", { cache: "no-cache" });
  if (!res.ok) throw new Error(`catalog.json ${res.status}`);
  catalog = await res.json();
  items = Object.fromEntries(catalog.items.map((i) => [i.id, i]));
  buildWardrobe();
  bodyReady = loadBody();
  Object.values(DEFAULT).forEach(loadItem);   // 默认搭配与模特同时下载
  await bodyReady;
  if (still.matches) mixer.update(0);
  want = { ...DEFAULT };
  await apply();
  $("load").classList.add("off");
} catch (err) {
  console.error(err);
  $("load").textContent = "模特没有加载成功，请刷新页面重试";
}
