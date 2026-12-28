"""看板数据与指标计算：读 test_data.json，在内存里聚合。

金额、件数是可加量，先求和；比率一律用求和后的分量重算。
"""
import json
from collections import defaultdict
from datetime import date, timedelta
from pathlib import Path

import rules

SUM_FIELDS = [
    "gmv", "paid_gmv", "ordered_units", "cancelled_units", "cancelled_amount", "returned_units",
    "returned_amount", "total_views", "pdp_views", "hits_to_cart", "ad_views", "ad_clicks",
    "active_ad_spend", "cpc_auto_spend", "cpc_manual_spend", "cpo_spend", "cpo_all_spend",
    "total_ad_spend", "attributed_gmv",
]
MANUAL_STRATEGY = "平均每次点击费用"
CPO_STRATEGY = "按订单策略"
UNATTRIBUTED = "（未归因广告）"


def _div(a, b):
    return a / b if b else None


def _pct(x):
    return None if x is None else round(x * 100, 2)


def _r2(x):
    return None if x is None else round(x, 2)


def summarize(rows):
    """若干行 → 一行汇总（可加量求和 + 比率重算）。"""
    t = {f: sum(r[f] for r in rows) for f in SUM_FIELDS}
    ranks = [r["search_position"] for r in rows if r["search_position"]]
    bids = [r["manual_cpc_bid"] for r in rows if r["manual_cpc_bid"] is not None]
    t.update(
        search_position=min(ranks) if ranks else None,  # 多个 SKU 时取最好名次
        manual_cpc_bid=sum(bids) / len(bids) if bids else None,
        placement=rows[0]["placement"] if len(rows) == 1 else "",
        cancel_rate=_div(t["cancelled_units"], t["ordered_units"]),
        cancel_amount_share=_div(t["cancelled_amount"], t["gmv"]),
        return_rate=_div(t["returned_units"], t["ordered_units"]),
        return_amount_share=_div(t["returned_amount"], t["gmv"]),
        ad_spend_share=_div(t["total_ad_spend"], t["gmv"]),
        attributed_gmv_share=_div(t["attributed_gmv"], t["gmv"]),
        ad_roi=_div(t["attributed_gmv"], t["total_ad_spend"]),
        ad_acos=_div(t["total_ad_spend"], t["attributed_gmv"]),
        ad_ctr=_div(t["ad_clicks"], t["ad_views"]),
        avg_cpc=_div(t["total_ad_spend"], t["ad_clicks"]),
    )
    return t


class Board:
    def __init__(self, raw):
        self.days = raw["days"]
        self.strategies = raw["strategies"]
        self.shops = {s["shop_id"]: s for s in raw["shops"]}
        self.skus = {s["sku_id"]: s for s in raw["skus"]}
        self.by_day = [[] for _ in range(self.days)]
        zeros = [0] * len(self.strategies)
        # 某 SKU 某天没有记录时，趋势图按 0 处理
        self.no_row = dict.fromkeys(SUM_FIELDS, 0) | {"strategy_spend": zeros, "strategy_sales": zeros}

        for values in raw["rows"]:
            r = dict(zip(raw["row_fields"], values, strict=True))
            r["shop_id"] = self.skus[r["sku_id"]]["shop_id"]
            spend = dict(zip(self.strategies, r["strategy_spend"], strict=True))
            r["cpo_spend"] = spend[CPO_STRATEGY]
            r["cpc_manual_spend"] = spend[MANUAL_STRATEGY]
            r["cpc_auto_spend"] = sum(spend.values()) - r["cpo_spend"] - r["cpc_manual_spend"]
            r["cpo_all_spend"] = 0
            r["total_ad_spend"] = sum(spend.values())
            r["attributed_gmv"] = sum(r["strategy_sales"])
            self.by_day[r["day"]].append(r)

        # 账户级 CPO 没有 SKU 维度，单列一行，保证「店铺 = 各行之和」
        for values in raw["shop_rows"]:
            s = dict(zip(raw["shop_row_fields"], values, strict=True))
            r = dict.fromkeys(SUM_FIELDS, 0)
            r.update(day=s["day"], shop_id=s["shop_id"], sku_id="", search_position=None,
                     manual_cpc_bid=None, placement="", strategy_spend=[], strategy_sales=[],
                     cpo_all_spend=s["cpo_all_spend"], active_ad_spend=s["cpo_all_spend"],
                     total_ad_spend=s["cpo_all_spend"], attributed_gmv=s["cpo_all_sales"])
            self.by_day[s["day"]].append(r)

    @classmethod
    def load(cls, path: Path):
        return cls(json.loads(path.read_text(encoding="utf-8")))

    # ---------- 日期与筛选 ----------
    def bounds(self):
        """测试数据的最后一天始终是今天。"""
        today = date.today()
        return today - timedelta(days=self.days - 1), today

    def date_range(self, start: date | None, end: date | None):
        """缺省近 7 天；超出数据范围的部分夹回边界。"""
        lo, hi = self.bounds()
        end = min(max(end or hi, lo), hi)
        start = min(max(start or end - timedelta(days=6), lo), hi)
        return (start, end) if start <= end else (end, start)

    def _select(self, start, end, shops, sku=""):
        """[(日期, 当天符合筛选的行)]，区间内每天都有一项。"""
        lo, hi = self.bounds()
        out = []
        for i in range((end - start).days + 1):
            d = start + timedelta(days=i)
            rows = self.by_day[(d - lo).days] if lo <= d <= hi else []
            out.append((d, [r for r in rows if (not shops or r["shop_id"] in shops)
                            and (not sku or r["sku_id"] == sku)]))
        return out

    def _title(self, sku):
        return self.skus[sku]["title"] if sku in self.skus else ""

    # ---------- 下拉 ----------
    def shop_list(self):
        return {"shops": [{**s, "has_data": True} for s in self.shops.values()]}

    def sku_list(self, shops):
        return {"skus": [{"sku_id": s["sku_id"], "sku_title": s["title"]} for s in self.skus.values()
                         if not shops or s["shop_id"] in shops]}

    # ---------- 概览 ----------
    def overview(self, start, end, shops, sku):
        daily = [(d, summarize(rows)) for d, rows in self._select(start, end, shops, sku)]
        store = [t for _, t in daily]
        if sku:  # 核心图的全店参照线不随单品筛选变化
            store = [summarize(rows) for _, rows in self._select(start, end, shops)]
        total = summarize([t for _, t in daily])

        def arr(key, fn):
            return [fn(t[key]) or 0 for _, t in daily]

        return {
            "days": [d.strftime("%m-%d") for d, _ in daily],
            "daysIso": [d.isoformat() for d, _ in daily],
            "startTxt": start.isoformat(), "endTxt": end.isoformat(),
            "storeGmv": arr("gmv", _r2),
            "paidGmv": arr("paid_gmv", _r2),
            "paidGmvTotal": _r2(total["paid_gmv"]),
            "storeAdShare": arr("ad_spend_share", _pct),
            "refGmv": [_r2(t["gmv"]) for t in store],
            "refAdShare": [_pct(t["ad_spend_share"]) or 0 for t in store],
            "cancelRate": arr("cancel_amount_share", _pct),
            "returnRate": arr("return_amount_share", _pct),
            "cancelRateAgg": _pct(total["cancel_amount_share"]) or 0,
            "returnRateAgg": _pct(total["return_amount_share"]) or 0,
            "roi": arr("ad_roi", _r2),
            "adGmvShare": arr("attributed_gmv_share", _pct),
            "rank": [t["search_position"] for _, t in daily],
            "adTotal": _r2(total["total_ad_spend"]),
            "activeAdTotal": _r2(total["active_ad_spend"]),
            "deltas": self._deltas(total, start, end, shops, sku),
            "perShop": {"shops": [], "byDate": {}} if sku else self._per_shop(start, end, shops),
        }

    def _deltas(self, cur, start, end, shops, sku):
        """与紧邻的等长上一周期对比；上一周期超出数据范围则为 None。"""
        prev_end = start - timedelta(days=1)
        prev_start = prev_end - (end - start)
        if prev_start < self.bounds()[0]:
            prev = summarize([])
        else:
            prev = summarize([r for _, rows in self._select(prev_start, prev_end, shops, sku) for r in rows])

        def diff(key, scale=1):
            a, b = cur[key], prev[key]
            return None if a is None or b is None else round((a - b) * scale, 2)

        return {
            "全店GMV": _pct(_div(cur["gmv"] - prev["gmv"], prev["gmv"])),
            "全店广告费用占GMV": diff("ad_spend_share", 100),
            "广告归因GMV占GMV": diff("attributed_gmv_share", 100),
            "广告ROI": diff("ad_roi"),
            "取消金额占比": diff("cancel_amount_share", 100),
            "退货金额占比": diff("return_amount_share", 100),
        }

    def _per_shop(self, start, end, shops):
        by_date, totals = {}, defaultdict(float)
        for d, rows in self._select(start, end, shops):
            day = by_date[d.isoformat()] = {}
            for shop_id in self.shops:
                mine = [r for r in rows if r["shop_id"] == shop_id]
                if mine:
                    t = summarize(mine)
                    day[shop_id] = {"gmv": _r2(t["gmv"]), "adshare": _pct(t["ad_spend_share"])}
                    totals[shop_id] += t["gmv"]
        order = sorted(totals, key=totals.get, reverse=True)
        return {"shops": [{"shop_id": s, "shop_name": self.shops[s]["shop_name"]} for s in order],
                "byDate": by_date}

    # ---------- 明细 ----------
    def detail(self, start, end, shops, sku):
        """每天一行汇总，后面跟当天各 SKU（按 GMV 降序）；日期倒序。"""
        if len(shops) == 1:
            shop_id = next(iter(shops))
            shop_name = self.shops.get(shop_id, {}).get("shop_name", shop_id)
        else:
            shop_id, shop_name = ",".join(sorted(shops)), "多店合计" if shops else "全部店铺"

        out = []
        for d, rows in reversed(self._select(start, end, shops, sku)):
            if not rows:
                continue
            out.append(self._detail_row(d, summarize(rows), shop_id, shop_name, "全店汇总", "", True))
            for r in sorted(rows, key=lambda r: r["gmv"], reverse=True):
                title = self._title(r["sku_id"]) or "账户级 CPO（所有商品），无法归到单品"
                out.append(self._detail_row(d, summarize([r]), r["shop_id"],
                                            self.shops[r["shop_id"]]["shop_name"],
                                            r["sku_id"] or UNATTRIBUTED, title, False))
        return {"from": start.isoformat(), "to": end.isoformat(), "rows": out}

    @staticmethod
    def _detail_row(d, t, shop_id, shop_name, label, title, summary):
        return {
            "date": d.isoformat(), "shopId": shop_id, "shop": shop_name,
            "label": label, "skuTitle": title, "summary": summary,
            "gmv": _r2(t["gmv"]), "orders": t["ordered_units"],
            "cancelledUnits": t["cancelled_units"], "cancelledAmount": _r2(t["cancelled_amount"]),
            "cancelRate": _pct(t["cancel_amount_share"]),
            "returnedUnits": t["returned_units"], "returnedAmount": _r2(t["returned_amount"]),
            "returnRate": _pct(t["return_amount_share"]),
            "totalViews": t["total_views"], "pdpViews": t["pdp_views"], "hitsToCart": t["hits_to_cart"],
            "convCart": _pct(_div(t["ordered_units"], t["hits_to_cart"])),
            "rank": t["search_position"],
            "cpcAuto": _r2(t["cpc_auto_spend"]), "cpcManual": _r2(t["cpc_manual_spend"]),
            "cpoSpend": _r2(t["cpo_spend"]), "cpoAllSpend": _r2(t["cpo_all_spend"]),
            "adSpend": _r2(t["total_ad_spend"]), "activeAdSpend": _r2(t["active_ad_spend"]),
            "adGmv": _r2(t["attributed_gmv"]), "adGmvShare": _pct(t["attributed_gmv_share"]),
            "adShare": _pct(t["ad_spend_share"]), "roi": _r2(t["ad_roi"]), "acos": _pct(t["ad_acos"]),
            "adViews": t["ad_views"], "adClicks": t["ad_clicks"], "adCtr": _pct(t["ad_ctr"]),
            "avgCpc": _r2(t["avg_cpc"]), "manualBid": _r2(t["manual_cpc_bid"]),
            "placement": t["placement"], "alerts": rules.evaluate(t),
        }

    # ---------- 广告趋势 ----------
    def ad_sku_trend(self, start, end, shops, metric, limit):
        """花费（或归因销售）最高的前 limit 个 SKU，每天占全部 SKU 广告总额的比例。"""
        field = "attributed_gmv" if metric == "sales" else "total_ad_spend"
        parts = "strategy_sales" if metric == "sales" else "strategy_spend"
        days, by_sku, totals = [], [], defaultdict(float)
        for d, rows in self._select(start, end, shops):
            days.append(d.isoformat())
            by_sku.append({r["sku_id"]: r for r in rows if r["sku_id"]})
            for sku_id, r in by_sku[-1].items():
                totals[sku_id] += r[field]
        day_total = [sum(r[field] for r in day.values()) for day in by_sku]
        top = sorted((s for s in totals if totals[s] > 0), key=totals.get, reverse=True)[:limit]

        series = []
        for sku_id in top:
            mine = [day.get(sku_id, self.no_row) for day in by_sku]
            series.append({
                "sku": sku_id, "title": self._title(sku_id),
                "values": [_pct(_div(r[field], t)) for r, t in zip(mine, day_total)],
                "amounts": [_r2(r[field]) for r in mine],
                "strat": [{"name": name, "pct": [_pct(_div(r[parts][i], r[field])) for r in mine]}
                          for i, name in enumerate(self.strategies) if any(r[parts][i] for r in mine)],
            })
        spend_daily = [_r2(sum(r["total_ad_spend"] for r in day.values())) for day in by_sku]
        return {"from": start.isoformat(), "to": end.isoformat(), "days": days,
                "spendDaily": spend_daily, "series": series}

    def ad_strategy_trend(self, start, end, shops, sku, metric):
        """单个 SKU 各广告策略每天的占比：花费÷该 SKU 广告花费，或归因销售÷该 SKU 的 GMV。"""
        parts = "strategy_sales" if metric == "sales" else "strategy_spend"
        base = "gmv" if metric == "sales" else "total_ad_spend"
        picked = self._select(start, end, shops, sku) if sku else []
        rows = [day[0] if day else self.no_row for _, day in picked]
        series = [{"name": name,
                   "values": [_pct(_div(r[parts][i], r[base])) for r in rows],
                   "amounts": [r[parts][i] for r in rows]}
                  for i, name in enumerate(self.strategies) if any(r[parts][i] for r in rows)]
        return {"from": start.isoformat(), "to": end.isoformat(),
                "days": [d.isoformat() for d, _ in picked],
                "totalSpend": _r2(sum(r["total_ad_spend"] for r in rows)),
                "skuGmv": _r2(sum(r["gmv"] for r in rows)), "series": series}
