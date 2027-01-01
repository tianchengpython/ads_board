"""给换装页的每件衣服拍缩略图：web/static/fitting/thumb/<id>.webp。重新生成模型后运行。

先启动看板服务，再运行：
  uv run --no-project --with playwright python gen_thumbs.py [服务地址] [Chrome 路径]
"""
import base64
import json
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

OUT = Path(__file__).parent / "web" / "static" / "fitting"
BASE = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8020"
CHROME = sys.argv[2] if len(sys.argv) > 2 else "/usr/bin/google-chrome"

SHOOT = """async (items) => {
  const T = await import('/static/vendor/three.min.js');
  const r = new T.WebGLRenderer({ antialias: true, alpha: true });
  r.setSize(320, 320); r.toneMapping = T.NeutralToneMapping;
  const env = new T.PMREMGenerator(r).fromScene(new T.RoomEnvironment(), .04).texture, out = {};
  for (const it of items) {
    const g = await new T.GLTFLoader().loadAsync(`/static/fitting/${it.id}.glb?v=${it.rev}`);
    const s = new T.Scene(); s.environment = env; s.environmentIntensity = .8;
    let m; g.scene.traverse(o => { if (o.isSkinnedMesh) m = o; });
    m.material.color.set(it.colors[0].hex); m.frustumCulled = false;
    const l = new T.DirectionalLight(0xffffff, 1.8); l.position.set(1, 2, 2.5);
    s.add(g.scene, l);
    const b = new T.Box3().setFromBufferAttribute(m.geometry.attributes.position);
    const c = b.getCenter(new T.Vector3()), d = b.getSize(new T.Vector3());
    const cam = new T.PerspectiveCamera(20, 1, .01, 20), shoes = it.slot === 'shoes';
    const k = Math.max(d.x, d.y, shoes ? d.z : 0) / 2 / Math.tan(Math.PI / 18) * 1.08 + d.z / 2;
    cam.position.copy(c).add(new T.Vector3(shoes ? .75 : .22, shoes ? .6 : .1, 1).setLength(k)); cam.lookAt(c);
    r.render(s, cam);
    out[it.id] = r.domElement.toDataURL('image/webp', .88);
  }
  return out;
}"""

items = json.loads((OUT / "catalog.json").read_text(encoding="utf-8"))["items"]
(OUT / "thumb").mkdir(exist_ok=True)
with sync_playwright() as p:
    br = p.chromium.launch(executable_path=CHROME, args=["--no-sandbox", "--enable-unsafe-swiftshader"])
    page = br.new_page()
    page.goto(BASE + "/login")
    for name, url in page.evaluate(SHOOT, items).items():
        (OUT / "thumb" / f"{name}.webp").write_bytes(base64.b64decode(url.split(",")[1]))
    br.close()
print(f"{len(items)} 张缩略图")
