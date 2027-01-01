"""生成换装页的模特和服装：web/static/fitting/*.glb + catalog.json。

素材来自 MakeHuman（人体网格、骨骼、服装、发型），全部是 CC0 授权，需自行下载到一个目录：

  <素材目录>/src/    github.com/makehumancommunity/makehuman 的 makehuman/data 下这些文件：
                     3dobjs/base.obj  rigs/default.mhskel  rigs/default_weights.mhw
  <素材目录>/t/      同一仓库 makehuman/data/targets/ 里 SHAPE 用到的 .target，保持子目录
  <素材目录>/x/<包名>/  files.makehumancommunity.org/asset_packs/ 下的 zip 解压：
                     makehuman_system_assets（目录名 system）、shirts01、pants01、dress01、shoes01、
                     skins01、hair01（都选 _cc0 版）

运行：uv run --no-project --with numpy,scipy,pillow,trimesh,embreex python gen_models.py <素材目录> [款式 id ...]
不写款式 id 时全部重新生成。

所有衣服都按同一个模特拟合，骨骼同名，所以前端只需按名字把衣服绑到模特骨骼上。
每件衣服另带两份防穿模数据：
  extras.cover  这件衣服盖住了哪些身体顶点（位图），前端据此隐藏下面的皮肤和里层衣服
  _BODYV        每个顶点最近的身体顶点编号，用来判断自己有没有被外层衣服盖住
"""
import base64
import hashlib
import io
import json
import re
import struct
import sys
from concurrent.futures import ProcessPoolExecutor
from functools import lru_cache
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
from scipy.spatial import cKDTree

OUT = Path(__file__).parent / "web" / "static" / "fitting"
N_BODY = 13380          # base.obj 里前 13380 个顶点是身体，后面是服装拟合用的辅助网格
# 体型和五官：键是 targets/ 下的文件名，* 表示左右两侧一起调；值是强度
SHAPE = {
    "macrodetails/caucasian-female-young": 0.5, "macrodetails/asian-female-young": 0.5,
    "macrodetails/height/female-young-averagemuscle-averageweight-maxheight": 0.22,
    "macrodetails/universal-female-young-averagemuscle-minweight": 0.45, "chin/chin-width-decr": 0.5, "chin/chin-triangle": 0.35,
    "chin/chin-jaw-drop-decr": 0.25, "chin/chin-bones-decr": 0.45, "head/head-scale-horiz-decr": 0.2,
    "eyes/*-eye-scale-incr": 0.55, "eyes/*-eye-height2-incr": 0.35, "eyes/*-eye-corner2-up": 0.1,
    "nose/nose-scale-horiz-decr": 0.45, "nose/nose-width2-decr": 0.4, "nose/nose-width3-decr": 0.35,
    "nose/nose-point-width-decr": 0.45, "nose/nose-hump-decr": 0.3, "nose/nose-point-up": 0.15, "nose/nose-scale-vert-decr": 0.2,
    "mouth/mouth-upperlip-volume-incr": 0.3, "mouth/mouth-lowerlip-volume-incr": 0.25, "mouth/mouth-angles-up": 0.3,
    "forehead/forehead-scale-vert-decr": 0.3, "measure/measure-shoulder-dist-decr": 0.35, "measure/measure-waist-circ-decr": 0.3,
    "measure/measure-upperarm-circ-decr": 0.35, "measure/measure-thigh-circ-decr": 0.25, "armslegs/upperlegs-height-incr": 0.35,
    "armslegs/lowerlegs-height-incr": 0.35, "neck/neck-scale-vert-incr": 0.3, "neck/neck-scale-horiz-decr": 0.35,
    "torso/torso-scale-horiz-decr": 0.15, "eyebrows/eyebrows-angle-up": 1.3, "eyebrows/eyebrows-trans-up": 0,
    "macrodetails/proportions/female-young-averagemuscle-averageweight-idealproportions": 0.4, "mouth/mouth-scale-horiz-incr": 0.2,
}
SKIN = "skins01/skins/onlytheghosts_young_eurasian_female"
BROWS, LASHES = "system/eyebrows/eyebrow010", "system/eyelashes/eyelashes02"

INK = [("黑", "#26282d"), ("白", "#f4f2ee"), ("雾蓝", "#7f9cc0"), ("酒红", "#8c2f3f"), ("橄榄", "#7c8259")]
PRINT = [("紫藤", "#a99ae0"), ("珊瑚", "#f08a78"), ("湖蓝", "#62b5d6"), ("米白", "#efe6d6")]
DENIM = [("牛仔蓝", "#6f93c4"), ("深靛", "#33466b"), ("水洗灰", "#a9b0ba"), ("黑", "#33353a")]
HAIR = [("深棕", "#6b4630"), ("黑", "#2b2624"), ("亚麻金", "#d8b27a"), ("酒红", "#8a3a34")]
# layer 越大越靠外；part 取套装里的一部分（按连通块区分）；gap 是衣服离皮肤的最小距离；longer 把下摆加长；长度单位都是米。
# skirt 表示两腿共用一片布，走路时不按左右腿撕开（tight 紧身、flare 宽摆）；closed 表示包住整只脚的鞋。
ITEMS = [
    dict(id="tee", name="基础 T 恤", slot="top", layer=1, longer=.15, src="shirts01/clothes/toigo_basic_tucked_t-shirt", colors=INK[1:] + INK[:1]),
    dict(id="sweater", name="罗纹毛衣", slot="top", layer=3, gap=.006, longer=.03, src="shirts01/clothes/toigo_fisherman_sweater",
         colors=[("燕麦", "#dccbb0"), ("砖红", "#b0483c"), ("藏青", "#38486b"), ("炭灰", "#4a4d53")]),
    dict(id="camisole", name="印花背心", slot="top", layer=3, longer=.08, src="shirts01/clothes/toigo_camisole_top", colors=PRINT[1:] + PRINT[:1]),
    dict(id="shirt", name="条纹衬衫", slot="top", layer=3, longer=.05, src="system/clothes/female_elegantsuit01", part="top",
         colors=[("藏青", "#6f86b8"), ("酒红", "#b3606e"), ("石墨", "#8d9097")]),
    dict(id="jeans", name="直筒牛仔裤", slot="bottom", layer=2, src="system/clothes/female_casualsuit01", part="bottom", colors=DENIM),
    dict(id="shorts", name="牛仔短裤", slot="bottom", layer=2, src="system/clothes/female_casualsuit02", part="bottom", colors=DENIM),
    dict(id="skirt", name="铅笔裙", slot="bottom", layer=2, skirt="tight", src="system/clothes/female_elegantsuit01", part="bottom", colors=INK),
    dict(id="trousers", name="羊毛长裤", slot="bottom", layer=2, src="pants01/clothes/toigo_wool_pants",
         colors=[("炭灰", "#4b4e55"), ("驼色", "#b8946a"), ("藏青", "#37445f"), ("米白", "#e7dfd0")]),
    dict(id="dress_floral", name="印花大摆裙", slot="dress", layer=2, skirt="flare", src="dress01/clothes/toigo_camisole_dress_with_full_skirt", colors=PRINT),
    dict(id="dress_halter", name="挂脖连衣裙", slot="dress", layer=2, skirt="flare", src="dress01/clothes/toigo_halter_dress_knee_length",
         colors=[("酒红", "#a23545"), ("墨绿", "#3f7561"), ("藏青", "#40558c")]),
    dict(id="dress_shift", name="直身连衣裙", slot="dress", layer=2, skirt="tight", src="dress01/clothes/toigo_shift_dress", colors=INK),
    dict(id="jacket", name="休闲夹克", slot="outer", layer=4, gap=.018, src="system/clothes/male_casualsuit05", part="jacket",
         colors=[("军绿", "#7c8567"), ("驼色", "#b99468"), ("黑", "#35373c"), ("牛仔蓝", "#6a83a8")]),
    dict(id="flats", name="芭蕾平底鞋", slot="shoes", layer=1, src="shoes01/clothes/toigo_ballet_flats",
         colors=[("黑", "#2b2c30"), ("裸粉", "#dba99a"), ("正红", "#b8313a"), ("米白", "#ece4d6")]),
    dict(id="boots", name="短靴", slot="shoes", layer=1, closed=True, src="shoes01/clothes/toigo_ankle_boots_female",
         colors=[("焦糖", "#9a6237"), ("黑", "#2b2c30"), ("米白", "#ece4d6")]),
    dict(id="loafers", name="乐福鞋", slot="shoes", layer=1, closed=True, src="system/clothes/shoes01", colors=[("原色", "#ffffff")], tint=False),
    dict(id="hair_bob", name="内扣波波头", slot="hair", layer=5, src="hair01/hair/toigo_curled_under_bob", colors=HAIR),
    dict(id="hair_bangs", name="齐刘海波波头", slot="hair", layer=5, src="hair01/hair/toigo_curled_under_bob_with_bangs", colors=HAIR[1:] + HAIR[:1]),
    dict(id="hair_long", name="长直发", slot="hair", layer=5, src="system/hair/long01", colors=HAIR),
    dict(id="hair_pony", name="马尾", slot="hair", layer=5, src="system/hair/ponytail01", colors=HAIR),
]
SLOTS = [("top", "上衣"), ("bottom", "下装"), ("dress", "连衣裙"), ("outer", "外套"), ("shoes", "鞋"), ("hair", "发型")]


# ---------- 读素材 ----------
def read_obj(path):
    v, vt, faces, groups, g = [], [], [], [], ""
    for line in open(path, errors="replace"):
        p = line.split()
        if not p:
            continue
        if p[0] == "v":
            v.append([float(x) for x in p[1:4]])
        elif p[0] == "vt":
            vt.append([float(x) for x in p[1:3]])
        elif p[0] == "g":
            g = p[1] if len(p) > 1 else ""
        elif p[0] == "f":
            c = [(int(a[0]) - 1, int(a[1]) - 1 if len(a) > 1 and a[1] else 0) for a in (x.split("/") for x in p[1:])]
            for i in range(1, len(c) - 1):       # 四边形拆三角形
                faces.append((c[0], c[i], c[i + 1]))
                groups.append(g)
    f = np.array(faces)
    return np.array(v), np.array(vt or [[0, 0]]), f[:, :, 0], f[:, :, 1], np.array(groups)


class Human:
    """调好体型的模特：单位米，脚底在 y=0，正面朝 +z。"""

    def __init__(self, src):
        v, self.vt, tri, self.tri_uv, groups = read_obj(src / "src" / "base.obj")
        for name, k in SHAPE.items():
            for side in "lr" if "*" in name else " ":
                for line in open(src / "t" / f"{name.replace('*', side)}.target"):
                    if line.strip() and line[0] != "#":
                        i, x, y, z = line.split()
                        v[int(i)] += k * np.array([float(x), float(y), float(z)])
        keep = groups == "body"
        self.tri, self.tri_uv = tri[keep], self.tri_uv[keep]
        skel = json.load(open(src / "src" / "default.mhskel"))
        raw = json.load(open(src / "src" / "default_weights.mhw"))["weights"]
        wanted = re.compile(r"^(root|spine|neck|head$|clavicle|shoulder|upperarm|lowerarm|wrist|finger|pelvis|upperleg|lowerleg|foot|breast)")
        parent = {b: d["parent"] for b, d in skel["bones"].items()}

        def up(b):                                # 表情、脚趾等骨骼并入最近的保留骨骼
            while not wanted.match(b):
                b = parent[b]
            return b

        depth = lambda b: 0 if parent[b] is None else 1 + depth(parent[b])
        self.bones = sorted((b for b in parent if wanted.match(b)), key=lambda b: (depth(b), b))
        self.index = {b: i for i, b in enumerate(self.bones)}
        self.parent = [-1 if parent[b] is None else self.index[up(parent[b])] for b in self.bones]
        self.smooth_bust(v, raw)
        self.scale_src = v.copy()                 # 分米，mhclo 的缩放参考用
        ground = v[:N_BODY, 1].min()
        self.v = (v - [0, ground, 0]) * .1
        joint = lambda b: self.v[skel["joints"][skel["bones"][b]["head"]]].mean(0)
        self.head = np.array([joint(b) for b in self.bones])
        self.head[0] = self.v[skel["joints"]["pelvis.L____head"]].mean(0)   # 根骨骼放在骨盆中心
        w = np.zeros((len(v), len(self.bones)))
        for b, pairs in raw.items():
            for i, x in pairs:
                w[i, self.index[up(b)]] += x
        empty = w.sum(1) == 0
        w[empty, 0] = 1
        self.w = w / w.sum(1, keepdims=True)
        self.n = normals(self.v[:N_BODY], self.tri)

    def smooth_bust(self, v, raw):
        """胸部抹平细节，呈现穿着打底背心的轮廓。"""
        k = np.zeros(len(v))
        for b in ("breast.L", "breast.R"):
            for i, x in raw[b]:
                k[i] = max(k[i], x)
        k = np.clip(k[:N_BODY] * 1.6, 0, 1)[:, None]
        e = np.concatenate([self.tri[:, [0, 1]], self.tri[:, [1, 2]], self.tri[:, [2, 0]]])
        a = coo_matrix((np.ones(len(e)), (e[:, 0], e[:, 1])), shape=(N_BODY,) * 2).tocsr()
        a = ((a + a.T) > 0).astype(float)
        deg = np.maximum(np.asarray(a.sum(1)), 1)
        for _ in range(14):
            v[:N_BODY] += k * .5 * (a @ v[:N_BODY] / deg - v[:N_BODY])


def normals(v, tri):
    n = np.zeros_like(v)
    fn = np.cross(v[tri[:, 1]] - v[tri[:, 0]], v[tri[:, 2]] - v[tri[:, 0]])
    for i in range(3):
        np.add.at(n, tri[:, i], fn)
    return n / np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-12)


def read_mhclo(path):
    """每个服装顶点由 3 个身体顶点加权，再加一个随体型缩放的偏移。"""
    head, refs, wts, offs, on = {}, [], [], [], False
    for line in open(path, errors="replace"):
        p = line.split()
        if not p or p[0].startswith("#"):
            continue
        if p[0] in ("verts", "delete_verts"):
            on = p[0] == "verts"
        elif on and re.match(r"^-?\d+$", p[0]):
            if len(p) >= 9:
                refs.append([int(x) for x in p[:3]])
                wts.append([float(x) for x in p[3:6]])
                offs.append([float(x) for x in p[6:9]])
            elif len(p) == 1:
                refs.append([int(p[0])] * 3)
                wts.append([1, 0, 0])
                offs.append([0, 0, 0])
        elif not re.match(r"^-?\d+$", p[0]):
            head.setdefault(p[0], p[1:])
    return head, np.array(refs), np.array(wts), np.array(offs)


def fit(human, folder):
    clo = next(folder.glob("*.mhclo"))
    text = clo.read_text(errors="replace")[:3000]
    if "AGPL" in text:
        raise SystemExit(f"{clo.name} 标注的是 AGPL，不使用")
    head, refs, wts, offs = read_mhclo(clo)
    scale = []
    for axis, key in enumerate(("x_scale", "y_scale", "z_scale")):
        a, b, ref = head[key]
        scale.append(abs(human.scale_src[int(a), axis] - human.scale_src[int(b), axis]) / float(ref))
    _, vt, tri, tri_uv, _ = read_obj(folder / head["obj_file"][0])
    v = (human.v[refs] * wts[:, :, None]).sum(1) + offs * scale * .1
    w = (human.w[refs] * np.clip(wts, 0, None)[:, :, None]).sum(1)
    return v, vt, tri, tri_uv, w / np.maximum(w.sum(1, keepdims=True), 1e-9), head


def pick(v, tri, tri_uv, w, part, waist):
    e = np.concatenate([tri[:, [0, 1]], tri[:, [1, 2]]])
    _, lab = connected_components(coo_matrix((np.ones(len(e)), (e[:, 0], e[:, 1])), shape=(len(v),) * 2), directed=False)
    good = np.zeros(len(v), bool)
    for i in np.unique(lab):
        m = lab == i
        up = v[m, 1].mean() > waist
        if part == "bottom":
            good |= m if not up else False
        elif part == "top":
            good |= m if up else False
        elif part == "jacket":                    # 只要夹克面和里衬，去掉里面那件衬衫的前襟
            good |= m if up and np.ptp(v[m, 0]) > .6 else False
    keep = good[tri[:, 0]]
    used = np.unique(tri[keep])
    remap = np.full(len(v), -1)
    remap[used] = np.arange(len(used))
    return v[used], remap[tri[keep]], tri_uv[keep], w[used]


# ---------- 防穿模 ----------
def covered(human, v, tri, reach=.045, margin=.02):
    """沿皮肤法线 reach 内被衣服挡住、且周围 margin 内也都被挡住的身体顶点。留出边缘，领口袖口才不会露空。"""
    import trimesh
    hit = trimesh.ray.ray_pyembree.RayMeshIntersector(trimesh.Trimesh(v, tri, process=False))
    p, n = human.v[:N_BODY], human.n
    loc, ray, _ = hit.intersects_location(p - n * .012, n, multiple_hits=False)
    d = np.full(N_BODY, 9.)
    d[ray] = np.linalg.norm(loc - p[ray], axis=1)
    ok = d < reach
    bad = cKDTree(p[~ok])
    return ok & (bad.query(p)[0] > margin)


def inside_skirt(human, v, tri, margin):
    """裙子里的腿：水平 8 个方向至少 6 个被裙片围住，且高出裙边 margin。两腿内侧互相对着，不能只看法线方向。"""
    import trimesh
    hit = trimesh.ray.ray_pyembree.RayMeshIntersector(trimesh.Trimesh(v, tri, process=False))
    hip = human.head[human.index["upperleg01.L"], 1]
    leg = np.where(human.v[:N_BODY, 1] < hip)[0]
    p = human.v[leg] - [0, margin, 0]
    n = sum(hit.intersects_any(p, np.tile([np.cos(a), 0, np.sin(a)], (len(p), 1))).astype(int) for a in np.arange(8) * np.pi / 4)
    out = np.zeros(N_BODY, bool)
    out[leg[n >= 6]] = True
    return out


def lengthen(human, v, w, extra):
    """从胸下开始把衣身往下拉长，袖子不动；拉长后的部分改用附近身体的骨骼权重。"""
    top = human.head[human.index["spine02"], 1]
    sleeve = sum(w[:, i] for b, i in human.index.items() if re.match("upperarm|lowerarm|wrist|finger", b))
    t = np.clip((top - v[:, 1]) / (top - v[sleeve < .1, 1].min()), 0, 1) * np.clip(1 - sleeve * 3, 0, 1)
    v = v - np.outer(t * extra, [0, 1, 0])
    near = human.w[cKDTree(human.v[:N_BODY]).query(v)[1]]
    return v, w * (1 - t[:, None]) + near * t[:, None]


def one_piece(human, v, w, hold):
    """裙摆：左右腿的权重按横向位置平滑过渡，并留一部分跟着骨盆，走路时不会从中间撕开。"""
    legs = {k: [i for b, i in human.index.items() if re.match("(upperleg|lowerleg|foot)", b) and b.endswith(k)] for k in "LR"}
    total = w[:, legs["L"]].sum(1) + w[:, legs["R"]].sum(1)
    t = np.clip(v[:, 0] / .30 + .5, 0, 1)
    t = t * t * (3 - 2 * t)
    w = w.copy()
    w[:, legs["L"] + legs["R"]] = 0
    w[:, human.index["upperleg01.L"]] = total * (1 - hold) * t
    w[:, human.index["upperleg01.R"]] = total * (1 - hold) * (1 - t)
    w[:, 0] += total * hold
    return w


def push_out(human, v, gap, reach=.05):
    """把陷进身体的服装顶点推到皮肤外。"""
    tree = cKDTree(human.v[:N_BODY])
    for _ in range(3):
        d, i = tree.query(v)
        depth = ((v - human.v[i]) * human.n[i]).sum(1)
        move = np.where((depth < gap) & (d < reach), gap - depth, 0)
        v = v + human.n[i] * move[:, None]
    return v, tree.query(v)[1]


# ---------- 贴图 ----------
def uv_mask(vt, tri_uv, size, grow=9):
    im = Image.new("L", (size, size))
    dr = ImageDraw.Draw(im)
    for t in vt[tri_uv]:
        dr.polygon([(x * size, (1 - y) * size) for x, y in t], fill=255)
    return np.asarray(im.filter(ImageFilter.MaxFilter(grow))) > 0


def webp(arr_or_im, quality=86):
    im = arr_or_im if isinstance(arr_or_im, Image.Image) else Image.fromarray(arr_or_im)
    b = io.BytesIO()
    im.save(b, "WEBP", quality=quality, method=5)
    return b.getvalue()


def material(folder):
    d = {}
    for line in open(next(folder.glob("*.mhmat")), errors="replace"):
        p = line.split(None, 1)
        if len(p) == 2:
            d.setdefault(p[0], p[1].strip())
    return d


def find(folder, name):
    p = folder / Path(name or "-").name
    return p if p.is_file() else None


def cloth_textures(folder, vt, tri_uv, tint, hair):
    size = 1024
    m = material(folder)
    im = Image.open(find(folder, m.get("diffuseTexture"))).convert("RGBA").resize((size, size), Image.LANCZOS)
    a = np.asarray(im).astype(float)
    used = uv_mask(vt, tri_uv, size)
    solid = used & (a[..., 3] > 128)
    alpha = a[..., 3]
    if tint:                                      # 转成浅灰底，颜色在前端相乘，一张贴图就能换多种颜色
        g = a[..., :3] @ [.30, .59, .11]
        if hair:                                  # 去掉发根到发尾的大面积明暗，只留发丝
            soft = lambda x: np.asarray(Image.fromarray(x.astype("f4")).resize((32, 32), Image.BOX).resize((size, size), Image.BICUBIC))
            g = g * (55 / np.maximum(soft(g * alpha / 255) / np.maximum(soft(alpha / 255), .05), 8)) ** .75
        mid, top = np.percentile(g[solid], [50, 96])
        k = min(205 / max(mid, 1), 300 / max(top, 1)) if not hair else 190 / max(np.percentile(g[solid], 80), 1)
        g = np.clip(g * k, 0, 255)
        g[~solid] = np.median(g[solid])
        a[..., :3] = g[..., None]
    else:
        a[..., :3][~solid] = np.median(a[..., :3][solid], axis=0)
    out = {"color": webp(np.dstack([a[..., :3], alpha if hair else np.full_like(alpha, 255)]).astype("uint8") if hair
                         else a[..., :3].astype("uint8"))}
    nm = find(folder, m.get("normalmapTexture"))
    bump = find(folder, m.get("bumpTexture"))
    if nm and not hair:
        out["normal"] = webp(Image.open(nm).convert("RGB").resize((size, size), Image.LANCZOS), 88)
    elif bump and not hair:
        h = np.asarray(Image.open(bump).convert("L").resize((size, size), Image.LANCZOS)).astype(float) / 255
        gx, gy = np.roll(h, 1, 1) - np.roll(h, -1, 1), np.roll(h, -1, 0) - np.roll(h, 1, 0)
        n = np.dstack([gx * 2, gy * 2, np.ones_like(h)])
        n /= np.linalg.norm(n, axis=2, keepdims=True)
        out["normal"] = webp(((n * .5 + .5) * 255).astype("uint8"), 88)
    return out


def makeup(a, size):
    """淡妆：唇色加深一点，两颊一点腮红。位置是贴图坐标，MakeHuman 的皮肤贴图布局都一样（脸横着放）。"""
    u, v = np.meshgrid((np.arange(size) + .5) / size, (np.arange(size) + .5) / size)
    red = a[..., 0] - a[..., 1]
    near = np.exp(-(((u - .898) / .022) ** 4 + ((v - .516) / .030) ** 4))
    base = np.median(red[near > .9])
    lips = near * np.clip((red - base + 4) / 14, 0, 1)
    a += lips[..., None] * .62 * (a * [.90, .58, .60] - a)
    for cy in (.462, .568):
        k = .30 * np.exp(-(((u - .880) / .020) ** 2 + ((v - cy) / .020) ** 2))
        a += k[..., None] * (a * [1, .76, .78] - a)


def skin_texture(human, src, size=2048):
    """在皮肤贴图上画打底背心和短裤，按三维高度划界，边缘平整。模特任何时候都不会裸露。"""
    a = np.asarray(Image.open(find(src / "x" / SKIN, material(src / "x" / SKIN)["diffuseTexture"])).convert("RGB").resize((size, size), Image.LANCZOS)).astype(float)
    head = dict(zip(human.bones, human.head))
    arm = sum(human.w[:N_BODY, i] for b, i in human.index.items() if re.match("upperarm|lowerarm|wrist|finger|shoulder", b))
    hip, bust = head["upperleg01.L"][1], human.v[8451][1]
    lum = a @ [.30, .59, .11]                     # 身体的红斑减淡，脸保持原样
    tone = a - lum[..., None]
    face = uv_mask(human.vt, human.tri_uv[human.v[human.tri][:, :, 1].min(1) > head["neck02"][1]], size)
    even = np.median(tone[~face], axis=0)
    a = np.where(face[..., None], a, lum[..., None] + even + (tone - even) * .45)
    makeup(a, size)
    px = (human.vt * [1, -1] + [0, 1]) * size
    # 三款发型都盖住的头皮涂成发根色，发缝里就不会露出白线
    scalp = np.ones(N_BODY, bool)
    for it in ITEMS:
        if it["slot"] == "hair":
            hv, _, htri, *_ = fit(human, src / "x" / it["src"])
            scalp &= covered(human, hv, htri, .05, .006)
    scalp = scalp & (human.v[:N_BODY, 1] > head["head"][1])
    for t, tu in zip(human.tri, human.tri_uv):
        p = human.v[t]
        top = scalp[t].any()
        if not top and (p[:, 1].max() < hip - .16 or p[:, 1].min() > bust + .14 or arm[t].min() > .75):
            continue
        q = px[tu]
        x0, y0 = np.floor(q.min(0)).astype(int) - 2
        x1, y1 = np.ceil(q.max(0)).astype(int) + 3
        gx, gy = np.meshgrid(np.arange(x0, x1) + .5, np.arange(y0, y1) + .5)
        d = (q[1, 1] - q[2, 1]) * (q[0, 0] - q[2, 0]) + (q[2, 0] - q[1, 0]) * (q[0, 1] - q[2, 1])
        if abs(d) < 1e-9:
            continue
        b0 = ((q[1, 1] - q[2, 1]) * (gx - q[2, 0]) + (q[2, 0] - q[1, 0]) * (gy - q[2, 1])) / d
        b1 = ((q[2, 1] - q[0, 1]) * (gx - q[2, 0]) + (q[0, 0] - q[2, 0]) * (gy - q[2, 1])) / d
        b2 = 1 - b0 - b1
        grow = 1.5 / np.sqrt(abs(d))              # 多涂一圈像素，避免接缝漏色
        inside = np.minimum(np.minimum(b0, b1), b2) > -grow
        y = b0 * p[0, 1] + b1 * p[1, 1] + b2 * p[2, 1]
        ar = b0 * arm[t[0]] + b1 * arm[t[1]] + b2 * arm[t[2]]
        k = np.maximum(np.minimum(y - (bust - .095), (bust + .058) - y), np.minimum(y - (hip - .085), (hip + .115) - y))
        k = np.clip(k / .0015 + .5, 0, 1) * np.clip((.55 - ar) / .04, 0, 1) * inside
        ink = [58, 60, 67.]
        if top:
            ink = [62, 44, 34.]
            k = np.clip(b0 * scalp[t[0]] + b1 * scalp[t[1]] + b2 * scalp[t[2]], 0, 1) * inside
        yy, xx = np.clip(np.arange(y0, y1), 0, size - 1), np.clip(np.arange(x0, x1), 0, size - 1)
        reg = a[np.ix_(yy, xx)]
        a[np.ix_(yy, xx)] = reg * (1 - k[..., None]) + np.array(ink) * k[..., None]
    return webp(a.astype("uint8"), 88)


# ---------- 动画 ----------
def quat(axis, deg):
    a = np.radians(deg) / 2
    return np.array([*(np.array(axis, float) * np.sin(a)), np.cos(a)])


def qmul(a, b):
    ax, ay, az, aw = a
    bx, by, bz, bw = b
    return np.array([aw * bx + ax * bw + ay * bz - az * by, aw * by - ax * bz + ay * bw + az * bx,
                     aw * bz + ax * by - ay * bx + az * bw, aw * bw - ax * bx - ay * by - az * bz])


def qmat(q):
    x, y, z, w = q
    return np.array([[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
                     [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
                     [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]])


X, Y, Z = (1, 0, 0), (0, 1, 0), (0, 0, 1)


def euler(x=0, y=0, z=0):
    return qmul(quat(Z, z), qmul(quat(Y, y), quat(X, x)))


REST = {}                                          # 静止姿势下的上臂、前臂方向，bake 时填


def arc(a, b):
    """把方向 a 转到方向 b 的最短旋转。"""
    a, b = np.array(a, float) / np.linalg.norm(a), np.array(b, float) / np.linalg.norm(b)
    q = np.array([*np.cross(a, b), 1 + a @ b])
    return q / np.linalg.norm(q)


def inv(q):
    return q * [-1, -1, -1, 1]


def arms(pose, side, upper, fore):
    """upper、fore：上臂和前臂指向（x 为离开身体，y 向上，z 向前）。"""
    s = 1 if side == "L" else -1
    flip = np.array([s, 1, 1])
    clav = euler(z=-s * 4)
    up = arc(REST["upper"] * flip, upper * flip)
    lo = qmul(arc(qmat(up) @ (REST["fore"] * flip), fore * flip), up)
    half = quat(*((lambda v, c: (v / max(np.linalg.norm(v), 1e-9), np.degrees(2 * np.arccos(np.clip(c, -1, 1))) * .2))(up[:3], up[3])))
    pose[f"clavicle.{side}"] = clav
    pose[f"shoulder01.{side}"] = half
    pose[f"upperarm01.{side}"] = qmul(inv(qmul(clav, half)), up)
    pose[f"lowerarm01.{side}"] = qmul(inv(up), lo)
    for f in range(2, 6):
        for j in (1, 2, 3):
            pose[f"finger{f}-{j}.{side}"] = euler(z=-s * (5 + 2 * f))


def idle(t):
    s, c = np.sin(2 * np.pi * t), np.cos(2 * np.pi * t)
    br = np.sin(4 * np.pi * t)
    p = {"root": euler(y=2 * s, z=1.6 * s), "spine04": euler(z=-1.5 * s), "spine02": euler(x=-1 - .7 * br, z=-.8 * s, y=-1.5 * s),
         "neck02": euler(y=3 * c, z=.6 * s), "head": euler(x=2 + 1.0 * br, y=5 * c, z=-1 * s)}
    for side, k in (("L", 1), ("R", -1)):
        arms(p, side, np.array([.19, -1, -.04 + .02 * s * k]), np.array([.10, -1, .20 + .02 * br]))
        p[f"upperleg01.{side}"] = euler(z=-k * 6.5 - 1.6 * s, x=-1 - 1.5 * s * k, y=k * 3)
        p[f"lowerleg01.{side}"] = euler(x=2 + 3 * max(0, s * k))
        p[f"foot.{side}"] = euler(z=k * 5, x=-1)
    return p


def walk(t):
    a = 2 * np.pi * t
    p = {"root": euler(y=7 * np.sin(a), z=2.5 * np.sin(a + .5)), "spine04": euler(y=-5 * np.sin(a), z=-2 * np.sin(a + .5)),
         "spine02": euler(x=-1, y=-6 * np.sin(a)), "neck02": euler(y=2 * np.sin(a)), "head": euler(x=1, y=2 * np.sin(a))}
    for side, k, ph in (("L", 1, 0), ("R", -1, np.pi)):
        th = a + ph
        w = -np.sin(th)                            # 与同侧腿反向摆
        arms(p, side, np.array([.18, -1, .30 * w - .02]), np.array([.08, -1, .42 * w + .22]))
        p[f"upperleg01.{side}"] = euler(x=-3 - 16 * np.sin(th), z=-k * 9)
        p[f"lowerleg01.{side}"] = euler(x=4 + 36 * max(0, np.cos(th + .15)) ** 2 + 4 * (1 + np.sin(th)))
        p[f"foot.{side}"] = euler(x=-3 - 8 * np.sin(th + .6) + 12 * max(0, -np.sin(th - .5)), z=k * 7)
    return p


def bake(human, fn, seconds, steps):
    """逐帧求四元数；同时算脚底高度，让支撑脚始终踩在地面。"""
    times = np.linspace(0, seconds, steps + 1)
    at = lambda b: human.head[human.index[b]]
    REST.update(upper=at("lowerarm01.L") - at("upperarm01.L"), fore=at("wrist.L") - at("lowerarm01.L"))
    tracks = {b: [] for b in fn(0)}
    root = []
    feet = np.where((human.v[:N_BODY, 1] < .05))[0]
    offset = np.array([h - (human.head[p] if p >= 0 else 0) for h, p in zip(human.head, human.parent)])
    for i in range(steps + 1):
        pose = fn((i % steps) / steps)
        rot, pos = [None] * len(human.bones), np.zeros_like(human.head)
        for j, b in enumerate(human.bones):
            local = qmat(pose[b]) if b in pose else np.eye(3)
            pa = human.parent[j]
            rot[j] = local if pa < 0 else rot[pa] @ local
            pos[j] = human.head[j] if pa < 0 else pos[pa] + rot[pa] @ offset[j]
        r = np.array(rot)
        q = human.v[feet]
        y = sum(human.w[feet, j] * (pos[j] + (q - human.head[j]) @ r[j].T)[:, 1] for j in range(len(rot)) if human.w[feet, j].any())
        root.append(human.head[0] - [0, y.min(), 0])
        for b in tracks:
            tracks[b].append(pose[b])
    return times, tracks, np.array(root)


# ---------- 写 GLB ----------
class Glb:
    def __init__(self, human):
        self.bin, self.views, self.acc = bytearray(), [], []
        self.h = human
        self.nodes = [{"name": b.replace(".", "_"), "translation": [float(x) for x in
                       (human.head[i] - (human.head[human.parent[i]] if human.parent[i] >= 0 else 0))]} for i, b in enumerate(human.bones)]
        for i, p in enumerate(human.parent):
            if p >= 0:
                self.nodes[p].setdefault("children", []).append(i)
        ibm = np.tile(np.eye(4, dtype="f4"), (len(human.bones), 1, 1))
        ibm[:, 3, :3] = -human.head                # glTF 按列存储
        self.doc = {"asset": {"version": "2.0", "generator": "gen_models.py", "copyright": "CC0, based on MakeHuman assets"},
                    "scene": 0, "scenes": [{"nodes": [0]}], "nodes": self.nodes, "meshes": [], "materials": [], "textures": [], "images": [],
                    "samplers": [{"magFilter": 9729, "minFilter": 9987, "wrapS": 10497, "wrapT": 10497}],
                    "extensionsUsed": ["EXT_texture_webp"], "extensionsRequired": ["EXT_texture_webp"],
                    "skins": [{"joints": list(range(len(human.bones))), "skeleton": 0, "inverseBindMatrices": self.add(ibm, "MAT4")}]}

    def view(self, raw, **kw):
        while len(self.bin) % 4:
            self.bin.append(0)
        self.views.append({"buffer": 0, "byteOffset": len(self.bin), "byteLength": len(raw), **kw})
        self.bin += raw
        return len(self.views) - 1

    def add(self, a, kind, target=None, **kw):
        ct = {"f4": 5126, "u1": 5121, "u2": 5123, "u4": 5125}[a.dtype.str[1:]]
        d = {"bufferView": self.view(a.tobytes(), **({"target": target} if target else {})), "componentType": ct, "count": len(a), "type": kind, **kw}
        if kind in ("VEC3", "SCALAR") and ct == 5126:
            f = a.reshape(len(a), -1)
            d["min"], d["max"] = [float(x) for x in f.min(0)], [float(x) for x in f.max(0)]
        self.acc.append(d)
        return len(self.acc) - 1

    def texture(self, data):
        self.doc["images"].append({"bufferView": self.view(data), "mimeType": "image/webp"})
        self.doc["textures"].append({"sampler": 0, "extensions": {"EXT_texture_webp": {"source": len(self.doc["images"]) - 1}}})
        return {"index": len(self.doc["textures"]) - 1}

    def mesh(self, name, v, vt, tri, tri_uv, w, tex, rough=.85, alpha=None, bodyv=None, extras=None, double=True):
        n = normals(v, tri)
        pair, inv = np.unique(np.stack([tri.ravel(), tri_uv.ravel()], 1), axis=0, return_inverse=True)
        inv = inv.ravel()
        vi, ti = pair[:, 0], pair[:, 1]
        top = np.argsort(-w[vi], axis=1)[:, :4]
        ww = np.take_along_axis(w[vi], top, 1)
        ww = ww / ww.sum(1, keepdims=True)
        q = np.round(ww * 255).astype(int)
        q[:, 0] += 255 - q.sum(1)
        top[q == 0] = 0
        uv = vt[ti] * [1, -1] + [0, 1]
        at = {"POSITION": self.add(v[vi].astype("<f4"), "VEC3", 34962), "NORMAL": self.add(n[vi].astype("<f4"), "VEC3", 34962),
              "TEXCOORD_0": self.add(uv.astype("<f4"), "VEC2", 34962), "JOINTS_0": self.add(top.astype("u1"), "VEC4", 34962),
              "WEIGHTS_0": self.add(q.astype("u1"), "VEC4", 34962, normalized=True),
              "_BODYV": self.add((vi if bodyv is None else bodyv[vi]).astype("<f4"), "SCALAR", 34962)}
        mat = {"name": name, "doubleSided": double, "pbrMetallicRoughness": {"baseColorTexture": self.texture(tex["color"]),
                                                                             "metallicFactor": 0, "roughnessFactor": rough}}
        if "normal" in tex:
            mat["normalTexture"] = self.texture(tex["normal"])
        if alpha:
            mat["alphaMode"] = alpha
            if alpha == "MASK":
                mat["alphaCutoff"] = .4
        self.doc["materials"].append(mat)
        idx = inv.astype("<u4" if len(pair) > 65535 else "<u2")
        self.doc["meshes"].append({"name": name, "primitives": [{"attributes": at, "indices": self.add(idx, "SCALAR", 34963),
                                                                 "material": len(self.doc["materials"]) - 1}]})
        self.nodes.append({"name": name, "mesh": len(self.doc["meshes"]) - 1, "skin": 0, **({"extras": extras} if extras else {})})
        self.doc["scenes"][0]["nodes"].append(len(self.nodes) - 1)
        return len(pair)

    def animation(self, name, times, tracks, root):
        t = self.add(times.astype("<f4"), "SCALAR")
        ch, sm = [], []
        for b, qs in tracks.items():
            sm.append({"input": t, "output": self.add(np.array(qs, "<f4"), "VEC4")})
            ch.append({"sampler": len(sm) - 1, "target": {"node": self.h.index[b], "path": "rotation"}})
        sm.append({"input": t, "output": self.add(root.astype("<f4"), "VEC3")})
        ch.append({"sampler": len(sm) - 1, "target": {"node": 0, "path": "translation"}})
        self.doc.setdefault("animations", []).append({"name": name, "channels": ch, "samplers": sm})

    def save(self, path):
        while len(self.bin) % 4:
            self.bin.append(0)
        self.doc.update(bufferViews=self.views, accessors=self.acc, buffers=[{"byteLength": len(self.bin)}])
        js = json.dumps(self.doc, ensure_ascii=False, separators=(",", ":")).encode()
        js += b" " * (-len(js) % 4)
        path.write_bytes(struct.pack("<4sII", b"glTF", 2, 20 + len(js) + 8 + len(self.bin)) + struct.pack("<I4s", len(js), b"JSON") + js
                         + struct.pack("<I4s", len(self.bin), b"BIN\0") + self.bin)
        return path.stat().st_size


# ---------- 产出 ----------
@lru_cache(1)
def get_human(src):
    return Human(Path(src))


def make_body(src):
    h = get_human(src)
    g = Glb(h)
    g.mesh("body", h.v[:N_BODY], h.vt, h.tri, h.tri_uv, h.w[:N_BODY], {"color": skin_texture(h, Path(src))}, rough=.55, double=False)
    x = Path(src) / "x"
    for name, folder, alpha in (("eyes", "system/eyes/high-poly", "MASK"), ("brows", BROWS, "BLEND"), ("lashes", LASHES, "BLEND")):
        v, vt, tri, tri_uv, w, _ = fit(h, x / folder)
        tex = x / "system/eyes/materials/brownlight_eye.png" if name == "eyes" else find(x / folder, material(x / folder)["diffuseTexture"])
        im = Image.open(tex).convert("RGBA")
        im.thumbnail((512, 512))
        if name == "eyes":                        # 虹膜压深一些，远看才有神
            e = np.asarray(im).astype(float)
            iris = np.clip((e[..., 0] - e[..., 2] - 12) / 30, 0, 1)[..., None]
            e[..., :3] *= 1 - .5 * iris
            im = Image.fromarray(e.astype("uint8"))
        g.mesh(name, v, vt, tri, tri_uv, w, {"color": webp(im)}, rough=.15 if name == "eyes" else .9, alpha=alpha)
    g.animation("idle", *bake(h, idle, 7, 42))
    g.animation("walk", *bake(h, walk, 1.15, 30))
    return f"body {g.save(OUT / 'body.glb') // 1024} KB，{len(h.bones)} 根骨骼，身高 {h.v[:N_BODY, 1].max():.2f} 米"


def make_item(src, it):
    h = get_human(src)
    folder = Path(src) / "x" / it["src"]
    v, vt, tri, tri_uv, w, _ = fit(h, folder)
    if it.get("part"):
        v, tri, tri_uv, w = pick(v, tri, tri_uv, w, it["part"], h.head[h.index["spine04"], 1])
    hair = it["slot"] == "hair"
    tree = cKDTree(h.v[:N_BODY])
    extras = {}
    if hair:
        body_v, cover = tree.query(v)[1], np.zeros(N_BODY, bool)
        low = v[:, 1] < h.head[h.index["neck02"], 1]          # 披下来的头发离身体远一点，给外套留位置
        ramp = np.clip((h.head[h.index["neck02"], 1] - v[low][:, 1]) / .14, 0, 1)
        v[low] = push_out(h, v[low], .065 * ramp, .10)[0]
    elif it["slot"] == "shoes":
        body_v, cover = tree.query(v)[1], covered(h, v, tri)
        y = h.v[:N_BODY, 1]
        cover |= y < (v[:, 1].max() - .012 if it.get("closed") else .016)
        extras["lift"] = round(float(max(0, -v[:, 1].min())), 4)            # 鞋底厚度，穿上后把模特垫高
    else:
        if it.get("longer"):
            v, w = lengthen(h, v, w, it["longer"])
        waist = np.clip((h.head[h.index["spine04"], 1] + .04 - v[:, 1]) / .05, 0, 1)      # 1 = 裤腰及以下
        gap = it.get("gap", .003)
        if it["slot"] == "top" and it["layer"] > 2:
            gap = gap + .012 * waist                          # 下摆罩在裤腰外
        elif it["slot"] == "bottom":
            gap = .007 + .006 * waist + .016 * np.clip((.17 - v[:, 1]) / .06, 0, 1)      # 裤脚罩在鞋面外
        if it.get("skirt"):                                   # 裙摆不贴腿，推它反而会从中间推开
            gap = gap * np.clip((v[:, 1] - h.head[h.index["upperleg01.L"], 1]) / .05, 0, 1)
            gap = np.where(gap > 0, gap, -1)
        v, body_v = push_out(h, v, gap)
        if it["slot"] == "top" and it["layer"] == 1:          # 扎进裤腰的部分贴住身体
            n = h.n[body_v]
            out = ((v - h.v[body_v]) * n).sum(1)
            v = v - n * (np.maximum(out - .003, 0) * waist)[:, None]
        tight = it.get("skirt") == "tight"
        cover = covered(h, v, tri, *((.09, .010) if it["slot"] == "outer" else ()))      # 外套宽松，离身体更远
        if it.get("skirt"):
            tight = it["skirt"] == "tight"
            cover |= inside_skirt(h, v, tri, .008 if tight else .05)
            w = one_piece(h, v, w, .08 if tight else .2)
    extras["cover"] = base64.b64encode(np.packbits(cover, bitorder="little").tobytes()).decode()
    g = Glb(h)
    n = g.mesh(it["id"], v, vt, tri, tri_uv, w, cloth_textures(folder, vt, tri_uv, it.get("tint", True), hair),
               rough=.75 if hair else .6 if it["slot"] == "shoes" else .9, alpha="MASK" if hair else None, bodyv=body_v,
               extras=extras)
    size = g.save(OUT / f"{it['id']}.glb")
    return f"{it['id']:13s} {size // 1024:5d} KB  {n:6d} 顶点  盖住身体 {cover.sum():5d} 点"


def main():
    src, only = sys.argv[1], set(sys.argv[2:])
    OUT.mkdir(parents=True, exist_ok=True)
    with ProcessPoolExecutor(4) as ex:
        jobs = [ex.submit(make_body, src)] if not only or "body" in only else []
        jobs += [ex.submit(make_item, src, it) for it in ITEMS if not only or it["id"] in only]
        for j in jobs:
            print(j.result())
    rev = lambda name: hashlib.md5((OUT / f"{name}.glb").read_bytes()).hexdigest()[:8]     # 文件变了地址就变，浏览器不会用旧缓存
    catalog = {"body": rev("body"), "slots": [{"id": a, "name": b} for a, b in SLOTS],
               "items": [{"id": i["id"], "name": i["name"], "slot": i["slot"], "rev": rev(i["id"]), "layer": i["layer"],
                          "conflicts": {"dress": ["top", "bottom"], "top": ["dress"], "bottom": ["dress"]}.get(i["slot"], []),
                          "colors": [{"name": n, "hex": c} for n, c in i["colors"]]} for i in ITEMS]}
    (OUT / "catalog.json").write_text(json.dumps(catalog, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
