"""生成合成测试数据 data/test_data.json（固定随机种子，重复运行结果一致）。

    python gen_test_data.py

全部是虚构的店铺、SKU 和数字，不含任何真实业务数据。只存每天的可加原始量，
比率由后端现算。JSON 里存的是第几天（0 起），后端把最后一天对齐到今天。
"""
import json
import math
import random
from pathlib import Path

DAYS = 180
OUT = Path(__file__).resolve().parent / "data" / "test_data.json"

STRATEGIES = ["目标费用", "登上顶端", "自动策略", "平均每次点击费用", "按订单策略"]
PLACEMENTS = ["搜索与类目", "顶部推广"]

SHOPS = [  # id, 店名, 类型, 规模系数
    ("900001", "测试直邮一店", "直邮", 1.0),
    ("900002", "测试直邮二店", "直邮", 0.6),
    ("900003", "测试本土一店", "本土", 1.5),
    ("900004", "测试本土二店", "本土", 0.8),
]
PRODUCTS = [  # 商品名, 均价(₽), 基准日销
    ("无线蓝牙耳机", 1890, 16), ("便携榨汁杯", 1290, 13), ("加绒保暖手套", 590, 21),
    ("车载手机支架", 450, 24), ("硅胶厨具套装", 1650, 9), ("LED 化妆镜", 980, 11),
]

ROW_FIELDS = [
    "day", "sku_id", "gmv", "paid_gmv", "ordered_units", "cancelled_units", "cancelled_amount",
    "returned_units", "returned_amount", "total_views", "pdp_views", "hits_to_cart",
    "search_position", "ad_views", "ad_clicks", "active_ad_spend", "manual_cpc_bid", "placement",
    "strategy_spend", "strategy_sales",
]
SHOP_ROW_FIELDS = ["day", "shop_id", "cpo_all_spend", "cpo_all_sales"]


def sku_day(rng, day, sku_id, price, base, phase, ad_level, weights, risk):
    season = 1 + 0.18 * math.sin(2 * math.pi * (day + phase) / 7) + 0.15 * math.sin(day / 23 + phase)
    trend = 0.75 + 0.5 * day / DAYS
    units = max(0, round(base * season * trend * rng.uniform(0.65, 1.35)))
    gmv = round(units * price * rng.uniform(0.94, 1.06), 2)
    avg = gmv / units if units else 0

    cancelled = sum(rng.random() < risk for _ in range(units))
    returned = sum(rng.random() < risk * 0.8 for _ in range(units))
    views = round(base * trend * season * rng.uniform(380, 620))
    pdp = round(views * rng.uniform(0.045, 0.085))
    cart = max(units, round(pdp * rng.uniform(0.12, 0.24)))
    rank = max(1, round(45 - 22 * trend * season + phase + rng.uniform(-5, 5)))

    # 广告按预算投放：当天没出单也照样花钱
    spend = base * trend * price * ad_level * rng.uniform(0.7, 1.35)
    sales = min(spend * rng.uniform(5.5, 13), gmv * 0.95)
    parts = [w * rng.uniform(0.7, 1.3) for w in weights]
    sale_parts = [p * rng.uniform(0.7, 1.4) for p in parts]
    s_spend = [round(spend * p / (sum(parts) or 1), 2) for p in parts]
    s_sales = [round(sales * p / (sum(sale_parts) or 1), 2) for p in sale_parts]
    clicks = round(spend / rng.uniform(6, 14))
    ad_views = round(clicks / rng.uniform(0.02, 0.055))
    bid = round(rng.uniform(7, 15), 2) if weights[3] else None

    return [
        day, sku_id, gmv, round(gmv * rng.uniform(0.86, 0.94), 2), units,
        cancelled, round(cancelled * avg, 2), returned, round(returned * avg, 2),
        views, pdp, cart, rank, ad_views, clicks,
        round(sum(s_spend) * rng.uniform(0.85, 1), 2), bid,
        rng.choices(PLACEMENTS, [3, 1])[0] if spend else "", s_spend, s_sales,
    ]


def build():
    rng = random.Random(20261228)
    shops, skus, specs = [], [], []
    for si, (shop_id, name, kind, scale) in enumerate(SHOPS):
        shops.append({"shop_id": shop_id, "shop_name": name, "shop_type": kind})
        for pi, (title, price, base) in enumerate(PRODUCTS):
            sku_id = f"8800{si + 1}{pi + 1:03d}"
            skus.append({"sku_id": sku_id, "shop_id": shop_id, "title": title})
            ad_level = 0 if pi == 5 else rng.uniform(0.03, 0.11)  # 每店留一个不投广告的 SKU
            weights = [rng.uniform(0.5, 3) if rng.random() < 0.75 else 0 for _ in STRATEGIES]
            weights[0] = weights[0] or 1
            specs.append((sku_id, price, base * scale, rng.uniform(0, 7), ad_level, weights,
                          rng.uniform(0.015, 0.075)))

    rows, shop_rows = [], []
    for day in range(DAYS):
        rows += [sku_day(rng, day, *spec) for spec in specs]
        for shop_id, _, kind, scale in SHOPS:
            if kind == "本土":  # 账户级 CPO（所有商品）没有 SKU 维度
                spend = round(1800 * scale * rng.uniform(0.6, 1.4), 2)
                shop_rows.append([day, shop_id, spend, round(spend * rng.uniform(6, 11), 2)])

    return {"days": DAYS, "strategies": STRATEGIES, "shops": shops, "skus": skus,
            "row_fields": ROW_FIELDS, "rows": rows,
            "shop_row_fields": SHOP_ROW_FIELDS, "shop_rows": shop_rows}


def dump(data):
    """一行一条记录，便于查看和手工改。"""
    parts = []
    for key, val in data.items():
        if key in ("shops", "skus", "rows", "shop_rows"):
            body = ",\n".join(json.dumps(x, ensure_ascii=False, separators=(",", ":")) for x in val)
            parts.append(f'"{key}": [\n{body}\n]')
        else:
            parts.append(f'"{key}": {json.dumps(val, ensure_ascii=False)}')
    return "{\n" + ",\n".join(parts) + "\n}\n"


if __name__ == "__main__":
    data = build()
    OUT.write_text(dump(data), encoding="utf-8")
    print(f"已生成 {OUT}：{data['days']} 天 / {len(data['shops'])} 店 / {len(data['skus'])} SKU / {len(data['rows'])} 行")
