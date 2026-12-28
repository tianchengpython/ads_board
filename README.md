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
| `web/` | 前端页面 |
