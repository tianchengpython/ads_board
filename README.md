# 广告数据看板

FastAPI 异步框架，带登录。数据和账号都存 JSON，不连数据库。当前展示的全部是虚构的测试数据。

## 启动

```bash
uv run main.py
```

没有 uv 时（Python 3.11+）：

```bash
pip install -r requirements.txt
python main.py
```

打开 http://127.0.0.1:8020 ，测试账号 `admin / admin123`。

默认只允许本机访问。用环境变量 `ADS_BOARD_HOST`、`ADS_BOARD_PORT` 改监听地址和端口。

## 文件

| 路径 | 内容 |
|---|---|
| `data/users.json` | 登录账号，密码是明文，只放测试账号；改完立即生效 |
| `data/test_data.json` | 180 天 × 4 店 × 24 SKU 的测试数据，最后一天自动对齐到今天 |
| `gen_test_data.py` | 重新生成测试数据 |
| `main.py` | 登录、接口、页面 |
| `board.py` | 指标计算 |
| `rules.py` | 预警规则和阈值 |
| `web/index.html`、`web/login.html` | 看板页、登录页 |
| `web/static/` | `app.js` 取数和图表，`stage.js` 中央核心，`fx.js` 动效，`theme.js` 深色/白色主题切换；`dashboard.css` 布局，`tech.css` 外观（两套主题色表在文件开头），`login.css` 登录页；`logo.svg` 系统图标（侧栏、登录页、浏览器标签页共用） |

## 3D 试衣间

打开 http://127.0.0.1:8020/fitting ，不需要登录。点衣服穿上，再点一次脱下；拖动旋转，滚轮缩放。

| 路径 | 内容 |
|---|---|
| `web/fitting.html`、`web/static/fitting.js`、`fitting.css` | 页面、换装逻辑、布局 |
| `web/static/fitting/` | 模特 `body.glb`、每件衣服一个 `.glb`、缩略图、衣橱清单 `catalog.json`，都由脚本生成，不要手改 |
| `web/static/vendor/three.min.js` | Three.js 0.188.0（MIT），连同 OrbitControls、GLTFLoader、RoomEnvironment 打成一个文件 |
| `gen_models.py` | 生成模特、衣服、动作和清单。加新款：在 `ITEMS` 里加一行再运行，素材下载位置见文件开头 |
| `gen_thumbs.py` | 生成缩略图，重新生成模型后运行 |

想调模特的长相或身材，改 `gen_models.py` 里的 `SHAPE`，再重新生成全部衣服（衣服会自动贴合新身材）。

模特和衣服来自 MakeHuman 及其社区素材，均为 CC0 授权，可商用、无需署名。素材包里有个别款式的文件头写着 AGPL3，脚本会拒绝使用。
