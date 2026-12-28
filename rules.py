"""预警规则：阈值 + 每个字段的口径与运营动作。

前端「预警规则」表、区间汇总行和后端每日行都读这一份。
"""

# 比率类为小数（0.15 = 15%）；avg_cpc_high 为 0 表示不启用
THRESHOLDS = {
    "gmv_drop": 0.20,
    "cancel_high": 0.10,
    "cancel_amt_high": 0.10,
    "return_high": 0.10,
    "return_amt_high": 0.10,
    "ad_share_high": 0.15,
    "attr_share_high": 0.80,
    "roi_low": 8.0,
    "ctr_low": 0.025,
    "avg_cpc_high": 0.0,
    "ad_spend_surge": 0.50,
    "trend_days": 3,
}

# kind=threshold：逐行按阈值判定；kind=trend：需要时序，由前端对区间汇总行判定
ALERT_RULES = [
    {"code": "gmv_drop", "field": "GMV", "label": "GMV下降", "kind": "trend", "level": "danger",
     "th_key": "gmv_drop", "unit": "pct",
     "rule": "环比明显下降（较上期 < -{th}）",
     "why": "最核心经营结果；全店看盘子、SKU 看贡献",
     "action": "结合广告占比、排名、取消/退货定位原因，必要时调价/加投/查库存"},
    {"code": "orders_decline", "field": "订购件数", "label": "件数连降", "kind": "trend", "level": "warn",
     "th_key": "trend_days", "unit": "days",
     "rule": "连续 {th} 天下降",
     "why": "辅助判断 GMV 变化是价格还是销量导致",
     "action": "件数掉查流量/转化；GMV不变但件数降查客单"},
    {"code": "cancel_rate_high", "field": "取消率", "label": "取消率偏高", "kind": "threshold", "level": "danger",
     "col": "cancel_rate", "op": ">", "th_key": "cancel_high", "unit": "ratio",
     "rule": "取消率 > {th}",
     "why": "取消会虚高订购GMV，直接影响回款与库存判断",
     "action": "查缺货、配送时效、价格异常、用户主动取消原因"},
    {"code": "cancel_amt_high", "field": "取消金额占GMV", "label": "取消金额占比偏高", "kind": "threshold", "level": "warn",
     "col": "cancel_amount_share", "op": ">", "th_key": "cancel_amt_high", "unit": "ratio",
     "rule": "取消金额占GMV > {th}",
     "why": "金额口径衡量取消对实际回款的侵蚀",
     "action": "同取消率：查缺货/配送时效/价格异常"},
    {"code": "return_rate_high", "field": "退货率", "label": "退货率偏高", "kind": "threshold", "level": "danger",
     "col": "return_rate", "op": ">", "th_key": "return_high", "unit": "ratio",
     "rule": "退货率 > {th}",
     "why": "俄罗斯电商尤其鞋服会显著吞利润，必须和GMV一起看",
     "action": "查质量、尺码/参数、详情预期、包装、差评"},
    {"code": "return_amt_high", "field": "退货金额占GMV", "label": "退货金额占比偏高", "kind": "threshold", "level": "warn",
     "col": "return_amount_share", "op": ">", "th_key": "return_amt_high", "unit": "ratio",
     "rule": "退货金额占GMV > {th}",
     "why": "金额口径衡量退货对利润的侵蚀",
     "action": "同退货率：查质量/尺码/详情/包装"},
    {"code": "rank_worsen", "field": "搜索/目录排名", "label": "排名恶化", "kind": "trend", "level": "warn",
     "th_key": "trend_days", "unit": "days",
     "rule": "连续 {th} 天名次变差（数值变大）",
     "why": "判断链接自然权重/搜索可见度是否变化",
     "action": "看销量、广告、价格、库存和卡片质量"},
    {"code": "ad_spend_surge", "field": "总广告花费", "label": "广告花费放大", "kind": "trend", "level": "warn",
     "th_key": "ad_spend_surge", "unit": "pct",
     "rule": "较上期异常放大（> +{th}）",
     "why": "付费流为主，必须知道每天花了多少",
     "action": "按广告模式拆分，停无转化/低ROI计划"},
    {"code": "ad_share_high", "field": "广告费用占GMV", "label": "广告占比偏高", "kind": "threshold", "level": "danger",
     "col": "ad_spend_share", "op": ">", "th_key": "ad_share_high", "unit": "ratio",
     "rule": "广告费用占GMV > {th}",
     "why": "直接反映销售对广告成本的承受度",
     "action": "占比升但GMV没同步涨：降价/降CPC/关低效计划"},
    {"code": "attr_share_high", "field": "广告归因GMV占GMV", "label": "付费依赖过重", "kind": "threshold", "level": "warn",
     "col": "attributed_gmv_share", "op": ">", "th_key": "attr_share_high", "unit": "ratio",
     "rule": "广告归因GMV占GMV > {th}",
     "why": "看销售有多依赖付费广告",
     "action": "依赖过重且ROI低要降依赖；占比高且ROI好可继续放量"},
    {"code": "roi_low", "field": "广告ROI", "label": "广告ROI偏低", "kind": "threshold", "level": "danger",
     "col": "ad_roi", "op": "<", "th_key": "roi_low", "unit": "num", "gate": "has_ad_spend",
     "rule": "广告ROI < {th}",
     "why": "判断广告是否值得继续花钱",
     "action": "检查CPC、投放位置、主图、价格、转化；ROI高再加预算"},
    {"code": "ctr_low", "field": "广告CTR", "label": "广告CTR偏低", "kind": "threshold", "level": "warn",
     "col": "ad_ctr", "op": "<", "th_key": "ctr_low", "unit": "ratio", "gate": "has_ad_views",
     "rule": "广告CTR < {th}",
     "why": "CTR是广告入口效率的第一层",
     "action": "优先改主图、标题、关键词/投放位置，而不是先加预算"},
    {"code": "avg_cpc_high", "field": "平均CPC", "label": "平均CPC偏高", "kind": "threshold", "level": "warn",
     "col": "avg_cpc", "op": ">", "th_key": "avg_cpc_high", "unit": "num", "gate": "roi_low",
     "rule": "平均CPC > {th} 且 ROI 偏低",
     "why": "手动广告要盯真实成交点击成本是否失控",
     "action": "CPC高且ROI低：降低出价；CPC低但没量：适当加价"},
]


def _fmt_threshold(unit, th):
    if unit in ("ratio", "pct"):
        return f"{round(th * 100, 2):g}%"
    return f"{th:g}"


def _fmt_value(unit, v):
    return f"{round(v * 100, 2):g}%" if unit == "ratio" else f"{round(v, 2):g}"


def _gate_ok(gate, row):
    """附加门槛：避免没花钱 / 没展示时误报 ROI、CTR。"""
    if gate == "has_ad_spend":
        return row["total_ad_spend"] > 0
    if gate == "has_ad_views":
        return row["ad_views"] > 0
    if gate == "roi_low":
        return (row["total_ad_spend"] > 0 and row["ad_roi"] is not None
                and row["ad_roi"] < THRESHOLDS["roi_low"])
    return True


def evaluate(row):
    """返回该行命中的全部阈值型预警。"""
    out = []
    for r in ALERT_RULES:
        th = THRESHOLDS[r["th_key"]]
        if r["kind"] != "threshold" or (r["th_key"] == "avg_cpc_high" and th <= 0):
            continue
        val = row[r["col"]]
        if val is None or not _gate_ok(r.get("gate"), row):
            continue
        if (val > th) if r["op"] == ">" else (val < th):
            out.append({
                "field": r["field"], "label": r["label"], "level": r["level"], "action": r["action"],
                "detail": f"{r['field']} {_fmt_value(r['unit'], val)}（阈值 {_fmt_threshold(r['unit'], th)}）",
            })
    return out


def public():
    """/api/alert-rules 的返回体。"""
    rules = []
    for r in ALERT_RULES:
        th = THRESHOLDS[r["th_key"]]
        text = _fmt_threshold(r["unit"], th)
        rules.append({
            "code": r["code"], "field": r["field"], "label": r["label"], "level": r["level"],
            "kind": r["kind"], "col": r.get("col"), "op": r.get("op"), "gate": r.get("gate"),
            "unit": r["unit"], "threshold": th, "thresholdText": text,
            "rule": r["rule"].format(th=text), "why": r["why"], "action": r["action"],
        })
    return {"rules": rules, "thresholds": THRESHOLDS}
