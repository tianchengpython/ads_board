/* 广告数据看板前端：筛选、KPI、趋势图、明细下钻、预警。数据全部来自 /api/*。 */
(function () {
  "use strict";

  var C = {
    blue:"#3b7dff", blue2:"#9cc3ff", purple:"#8b5cf6", purple2:"#c9bcf7",
    green:"#12b76a", green2:"#6fd6a0", amber:"#f79009", red:"#f04438",
    axis:"#98a2b3", grid:"#eef0f4"
  };

  var SHOP_OPTS = [], SKU_OPTS = [];               // 下拉项（来自 /shops /skus）
  var ME = null;                                   // /api/me：账号 + 数据起止日期

  var STATE = { start:null, end:null, shop:"", sku:"" };   // shop=逗号分隔多店id("" 全部)
  var RULES = { rules:[], thresholds:{} };   // /alert-rules 单一真源：规则卡渲染 + 汇总母行就地判预警
  var S = null;                 // 当前区间数据
  var _charts = [];             // 全部 echarts 实例（含迷你线，用于统一 resize/dispose）
  var CH = {};                  // 主图实例：{ "ch-core":inst, ... }
  var activeKpi = null;         // 当前联动选中的卡片名

  // ---------- 工具 ----------
  function $(id){ return document.getElementById(id); }
  // 每块独立加载：给块加/去 is-loading，并渲染各自的骨架
  function blkLoad(id){ var e=$(id); if(e) e.classList.add("is-loading"); }
  function blkDone(id){ var e=$(id); if(e) e.classList.remove("is-loading"); }
  function skeletonKpis(){
    var w=$("kpis"); if(!w) return; w.innerHTML="";
    for(var i=0;i<6;i++){
      var el=document.createElement("div"); el.className="kpi skel";
      el.innerHTML='<div class="sk-line w40"></div><div class="sk-line tall w72"></div>'+
                   '<div class="sk-line w52"></div><div class="sk-spark"></div>';
      w.appendChild(el);
    }
  }
  function skeletonTable(){
    var b=$("detailBody"); if(!b) return; b.innerHTML="";
    for(var i=0;i<5;i++){
      var tr=document.createElement("tr"); tr.className="skel-row";
      var tds=""; for(var j=0;j<39;j++) tds+='<td><span class="sk-cell"></span></td>';
      tr.innerHTML=tds; b.appendChild(tr);
    }
  }
  // 金额展示小数位(默认2;改 0 可回退旧的取整显示)。只金额类走 fmtMoney/fmtRub;比率/占比/ROI/件数不受影响。
  var MONEY_DP = 2;
  var _moneyOpt = {minimumFractionDigits:MONEY_DP, maximumFractionDigits:MONEY_DP};
  var fmtMoney = function(n){ return (+n||0).toLocaleString("ru-RU",_moneyOpt)+" ₽"; };   // 卢布
  var fmtRub   = function(n){ return (+n||0).toLocaleString("en-US",_moneyOpt); };
  // GMV 专用:只 GMV 取整不留小数(2026-10-26 用户),其余金额仍按 MONEY_DP=2。带/不带 ₽ 两版。
  var _gmvOpt  = {minimumFractionDigits:0, maximumFractionDigits:0};
  var fmtGmvC  = function(n){ return (+n||0).toLocaleString("ru-RU",_gmvOpt)+" ₽"; };   // 卡片(带₽)
  var fmtGmv   = function(n){ return (+n||0).toLocaleString("en-US",_gmvOpt); };        // 图/表(不带₽)
  var pct      = function(n){ return (+n).toFixed(2)+"%"; };
  var avg      = function(a){ return a.reduce(function(x,y){return x+y;},0)/a.length; };
  function hexA(hex,a){
    var h=hex.replace("#","");
    return "rgba("+parseInt(h.substr(0,2),16)+","+parseInt(h.substr(2,2),16)+","+parseInt(h.substr(4,2),16)+","+a+")";
  }
  function pad(n){ return (n<10?"0":"")+n; }
  function fmtDate(d){ return d.getFullYear()+"-"+pad(d.getMonth()+1)+"-"+pad(d.getDate()); }
  function parseDay(s){ return new Date(s+"T00:00:00"); }
  function today0(){ return parseDay(ME.today); }        // 以服务端日期为准
  function firstDay(){ return parseDay(ME.firstDate); }  // 数据第一天
  function addDays(d,n){ var x=new Date(d); x.setDate(x.getDate()+n); return x; }

  // 预设区间：N=近N天（含今天）、today、yesterday、all=全部天数
  function setPreset(days){
    if(days==="yesterday"){ STATE.start=STATE.end=addDays(today0(),-1); return; }
    STATE.end=today0();
    if(days==="all"){ STATE.start=firstDay(); return; }
    STATE.start=addDays(STATE.end,-((days==="today"?1:+days)-1));
  }

  // ---------- 后端接入 ----------
  // 登录态在 HttpOnly Cookie 里，同源请求自动带上；401=登录失效→回登录页
  function api(path){
    return fetch(path,{headers:{"Accept":"application/json"}}).then(function(r){
      if(r.status===401){ location.href="/login"; throw new Error("登录已失效"); }
      if(!r.ok) throw new Error("HTTP "+r.status);
      return r.json();
    });
  }
  function rangeQuery(){
    var q="?from="+fmtDate(STATE.start)+"&to="+fmtDate(STATE.end);
    if(STATE.shop) q+="&shop="+encodeURIComponent(STATE.shop);
    if(STATE.sku)  q+="&sku="+encodeURIComponent(STATE.sku);
    return q;
  }
  function loadShops(){
    return api("/api/shops").then(function(d){
      SHOP_OPTS=d.shops.map(function(s){ return {label:s.shop_name, value:s.shop_id, type:s.shop_type}; });
    });
  }
  function loadRules(){ return api("/api/alert-rules").then(function(d){ RULES=d; }); }

  // ---------- 预警求值（与后端 rules.py 同口径；阈值/动作来自 /alert-rules） ----------
  function fmtUnit(unit,v){
    if(v==null) return "-";
    if(unit==="ratio") return (+(v*100).toFixed(2))+"%";
    if(unit==="num")   return (+(+v).toFixed(2));
    return String(v);
  }
  function gateOk(code,dec){
    var TH=RULES.thresholds||{};
    if(code==="has_ad_spend") return (dec.total_ad_spend||0)>0;
    if(code==="has_ad_views") return (dec.ad_views||0)>0;
    if(code==="roi_low")      return dec.ad_roi!=null && dec.ad_roi<TH.roi_low && (dec.total_ad_spend||0)>0;
    return true;
  }
  // 阈值型：对一个【小数口径】的指标对象 dec 逐字段判定，返回全部命中的预警
  function evalThresholdAlerts(dec){
    var out=[];
    (RULES.rules||[]).forEach(function(r){
      if(r.kind!=="threshold" || r.threshold==null) return;
      if(r.code==="avg_cpc_high" && !(r.threshold>0)) return;
      var v=dec[r.col]; if(v==null) return;
      if(r.gate && !gateOk(r.gate,dec)) return;
      var hit = r.op===">" ? (v>r.threshold) : (v<r.threshold);
      if(!hit) return;
      out.push({field:r.field,label:r.label,level:r.level,action:r.action,
        detail:r.field+" "+fmtUnit(r.unit,v)+"（阈值 "+r.thresholdText+"）"});
    });
    return out;
  }
  // 趋势型：对按【时间升序】的每日指标数组判定（连续下降/环比放大/排名连恶）
  function evalTrendAlerts(daysAsc){
    var out=[], TH=RULES.thresholds||{}, n=daysAsc.length;
    var td=Math.max(2,Math.round(TH.trend_days||3));
    function rule(code){ return (RULES.rules||[]).filter(function(r){return r.code===code;})[0]; }
    function push(code,det){ var r=rule(code); if(r) out.push({field:r.field,label:r.label,level:r.level,action:r.action,detail:det}); }
    // 连续 td 天下降/恶化（取末尾 td+1 个点严格单调）
    function strictDown(key){
      if(n<td+1) return false;
      for(var i=n-td;i<n;i++){ var a=daysAsc[i-1][key],b=daysAsc[i][key]; if(a==null||b==null||!(b<a)) return false; }
      return true;
    }
    function strictUp(key){
      if(n<td+1) return false;
      for(var i=n-td;i<n;i++){ var a=daysAsc[i-1][key],b=daysAsc[i][key]; if(a==null||b==null||!(b>a)) return false; }
      return true;
    }
    if(strictDown("orders")) push("orders_decline","订购件数连续 "+td+" 天下降");
    if(strictUp("rank"))     push("rank_worsen","搜索排名连续 "+td+" 天变差（数值变大）");
    // 环比：区间末值 vs 首值（>=2 天才判），GMV 明显下降 / 广告花费异常放大
    if(n>=2){
      var g0=daysAsc[0].gmv||0, g1=daysAsc[n-1].gmv||0;
      if(g0>0 && (g1-g0)/g0 < -(TH.gmv_drop||0.2)) push("gmv_drop","GMV 环比下降 "+(+((g1-g0)/g0*100).toFixed(1))+"%");
      var a0=daysAsc[0].adSpend||0, a1=daysAsc[n-1].adSpend||0;
      if(a0>0 && (a1-a0)/a0 > (TH.ad_spend_surge||0.5)) push("ad_spend_surge","广告花费环比放大 "+(+((a1-a0)/a0*100).toFixed(1))+"%");
    }
    return out;
  }
  // 把一行“百分数口径”的聚合指标 v 转成“小数口径” dec，供 evalThresholdAlerts 使用
  function toDecimal(v){
    function p(x){ return x==null?null:x/100; }
    return {
      cancel_rate:p(v.cancelRate), cancel_amount_share:p(v.cancelAmt),
      return_rate:p(v.returnRate), return_amount_share:p(v.returnAmt),
      ad_spend_share:p(v.adShare), attributed_gmv_share:p(v.adGmvShare),
      ad_roi:(v.roi==null?null:+v.roi), ad_ctr:p(v.adCtr),
      avg_cpc:(v.avgCpc==null?null:+v.avgCpc),
      total_ad_spend:(v.adSpend||0), ad_views:(v.adViews||0)
    };
  }
  // 店铺按履约类型分组（直邮/本土 优先，其余兜底）→ [{header, items:[{label,value,type}]}]
  function shopGroups(){
    var groups={}, order=[];
    SHOP_OPTS.forEach(function(o){ if(!groups[o.type]){ groups[o.type]=[]; } groups[o.type].push(o); });
    var out=[];
    ["直邮","本土"].forEach(function(g){ if(groups[g]&&groups[g].length){ out.push({header:g,items:groups[g]}); delete groups[g]; } });
    Object.keys(groups).forEach(function(g){ out.push({header:g||"其它",items:groups[g]}); });
    return out;
  }
  function rebuildSku(){
    var m=$("skuDD"); if(m) m.innerHTML='<button class="dd-btn loading"><span>加载中…</span></button>';
    return api("/api/skus?shop="+encodeURIComponent(STATE.shop))
      .then(function(d){
        SKU_OPTS=d.skus.map(function(s){ return {label:s.sku_id+" "+s.sku_title, value:s.sku_id}; });
        ddSku=makeDropdown("skuDD",[{label:"全部 SKU",value:""}].concat(SKU_OPTS),function(v){ STATE.sku=v; renderAll(); });
      });
  }

  // ---------- KPI ↔ 图表 联动映射 ----------
  var LINK = {
    "全店GMV":          {chart:"ch-core", series:"全店GMV（左轴）",          panel:"core-trend"},
    "全店广告费用占GMV": {chart:"ch-core", series:"全店广告费用占GMV（右轴）", panel:"core-trend"},
    "广告归因GMV占GMV":  {chart:"ch-ad",   series:"广告归因GMV占GMV（右轴）",  panel:"ad-trend"},
    "广告ROI":          {chart:"ch-ad",   series:"广告ROI（左轴）",          panel:"ad-trend"},
    "取消金额占比":     {chart:"ch-risk", series:"取消金额占比",     panel:"risk-trend"},
    "退货金额占比":     {chart:"ch-risk", series:"退货金额占比",     panel:"risk-trend"}
  };

  function kpiDefs(){
    var storeGmvTotal=S.storeGmv.reduce(function(a,b){return a+b;},0);
    var D=S.deltas||{};
    function dv(name){ return D[name]==null?null:D[name]; }   // 较上期变化；上期无数据为 null
    // 当前维度：选SKU→单品、选店→本店、都没选→全店。KPI 标题随维度变(name 保持不变供联动/较上期取值)。
    var scope = STATE.sku ? "单品" : (STATE.shop ? "本店" : "全店");
    // ★实付GMV(2026-12-17 用户):GMV 卡下方小字展示 Ozon soldRevenue(买家实付),只展示不参与任何计算。
    //   后端无该字段(示例数据/旧接口)→不显示;有字段但区间无数据→"-"。
    var paidSub = (S.paidGmvTotal===undefined) ? "" : ("实付GMV "+(S.paidGmvTotal==null?"-":fmtGmvC(S.paidGmvTotal)));
    return [
      {dot:C.blue,   name:"全店GMV",          title:scope+"GMV",          val:fmtGmvC(storeGmvTotal),  sub:paidSub, delta:dv("全店GMV"),          up:dv("全店GMV")>=0,          unit:"%",  series:S.storeGmv,   color:C.blue},
      {dot:"#5aa0ff",name:"全店广告费用占GMV", title:scope+"广告费用占GMV", val:pct(avg(S.storeAdShare)),delta:dv("全店广告费用占GMV"),up:dv("全店广告费用占GMV")>=0,unit:"pp", series:S.storeAdShare,color:"#5aa0ff"},
      {dot:C.purple, name:"广告归因GMV占GMV",  val:pct(avg(S.adGmvShare)),  delta:dv("广告归因GMV占GMV"), up:dv("广告归因GMV占GMV")>=0, unit:"pp", series:S.adGmvShare, color:C.purple},
      {dot:C.green,  name:"广告ROI",          val:avg(S.roi).toFixed(2),   delta:dv("广告ROI"),          up:dv("广告ROI")>=0,          unit:"",   series:S.roi,        color:C.green},
      {dot:C.amber,  name:"取消金额占比",      val:pct(S.cancelRateAgg!=null?S.cancelRateAgg:avg(S.cancelRate)),  delta:dv("取消金额占比"),      up:dv("取消金额占比")>=0,      unit:"pp", series:S.cancelRate, color:C.amber},
      {dot:C.red,    name:"退货金额占比",      val:pct(S.returnRateAgg!=null?S.returnRateAgg:avg(S.returnRate)),  delta:dv("退货金额占比"),      up:dv("退货金额占比")>=0,      unit:"pp", series:S.returnRate, color:C.red}
    ];
  }
  function sparkOption(data,color){
    return {grid:{left:0,right:0,top:4,bottom:2},
      xAxis:{type:"category",show:false,data:data.map(function(_,i){return i;})},
      yAxis:{type:"value",show:false,scale:true},tooltip:{show:false},
      series:[{type:"line",data:data,smooth:true,symbol:"none",lineStyle:{width:2,color:color},
        areaStyle:{color:new echarts.graphic.LinearGradient(0,0,0,1,[
          {offset:0,color:hexA(color,0.26)},{offset:1,color:hexA(color,0)}])}}]};
  }
  function renderKpis(){
    var wrap=$("kpis"); wrap.innerHTML="";
    var defs=kpiDefs();
    defs.forEach(function(k,idx){
      var delta=(k.delta==null) ? '<span class="kcmp">无上期数据</span>'
        : '<span class="kdelta '+(k.up?"up":"down")+'">'+(k.up?"▲":"▼")+' '+Math.abs(k.delta)+k.unit+'</span>';
      var el=document.createElement("div");
      el.className="kpi"; el.setAttribute("data-name",k.name);
      // 按各自主题色给卡片一层透明彩色背景(不是纯白;曲线/迷你线背景不动)
      el.style.background="linear-gradient(160deg,"+hexA(k.dot,0.20)+","+hexA(k.dot,0.055)+")";
      el.innerHTML=
        '<div class="pin">● 已联动</div>'+
        '<div class="khead"><span class="kdot" style="background:'+k.dot+'"></span>'+(k.title||k.name)+'</div>'+
        '<div class="kval">'+k.val+'</div>'+
        (k.sub?'<div class="ksub" title="买家实付金额，仅展示">'+k.sub+'</div>':'')+
        '<div class="kfoot"><span class="kcmp">较上期</span>'+delta+'</div>'+
        '<div class="spark" id="spark'+idx+'"></div>';
      el.addEventListener("click",function(){ selectKpi(k.name); });
      wrap.appendChild(el);
    });
    defs.forEach(function(k,idx){
      var c=echarts.init($("spark"+idx)); c.setOption(sparkOption(k.series,k.color)); _charts.push(c);
    });
  }

  // ---------- 卡片联动 ----------
  function clearKpi(){
    if(!activeKpi) return;
    var L=LINK[activeKpi], c=CH[L.chart];
    if(c) c.dispatchAction({type:"downplay"});
    var p=$(L.panel); if(p) p.classList.remove("focus");
    var card=document.querySelector('.kpi[data-name="'+cssEsc(activeKpi)+'"]');
    if(card) card.classList.remove("sel");
    activeKpi=null;
  }
  function selectKpi(name){
    if(activeKpi===name){ clearKpi(); return; }
    clearKpi();
    var L=LINK[name]; if(!L) return;
    activeKpi=name;
    var c=CH[L.chart];
    document.querySelector('.kpi[data-name="'+cssEsc(name)+'"]').classList.add("sel");
    var p=$(L.panel); p.classList.add("focus");
    if(c){ c.dispatchAction({type:"downplay"}); c.dispatchAction({type:"highlight",seriesName:L.series}); }
    p.scrollIntoView({behavior:"smooth",block:"center"});
  }
  function cssEsc(s){ return s.replace(/"/g,'\\"'); }

  // ---------- 图例 ----------
  function buildLegend(containerId,items,chart,onItemClick){
    var box=$(containerId); box.innerHTML="";
    items.forEach(function(it){
      var lg=document.createElement("span"); lg.className="lg";
      lg.innerHTML='<span class="lk'+(it.dash?" dash":"")+'" style="border-top-color:'+it.color+'"></span>'+it.name;
      lg.addEventListener("click",function(){
        if(onItemClick){ onItemClick(it,lg); return; }   // 自定义点击(如选中显示可复制SKU号)→不做默认显隐
        lg.classList.toggle("off");
        chart.dispatchAction({type:"legendToggleSelect",name:it.name});
      });
      box.appendChild(lg);
    });
  }

  // ---------- 图表通用（去掉轴名，避免与刻度文字重叠） ----------
  var baseGrid={left:52,right:52,top:22,bottom:30};
  function axisCommon(){
    return {axisLine:{lineStyle:{color:C.grid}},axisTick:{show:false},
      axisLabel:{color:C.axis,fontSize:11},splitLine:{lineStyle:{color:C.grid}}};
  }
  function catAxis(days){
    var n=days.length, step=n<=14?0:Math.ceil(n/8);
    // 单日：boundaryGap:false 会把点顶到左端；改 true 让点落在刻度中间,配合 markLine 横线更居中好看。
    return {type:"category",boundaryGap:(days&&days.length===1),data:days,
      axisLine:{lineStyle:{color:C.grid}},axisTick:{show:false},
      axisLabel:{color:C.axis,fontSize:11,interval:step,hideOverlap:true,margin:12}};
  }
  function tip(fmt){
    return {trigger:"axis",confine:true,appendToBody:false,   // confine：tooltip 关在图内，不escape到页面角落
      backgroundColor:"#fff",borderColor:"#eef0f4",borderWidth:1,padding:[10,12],
      textStyle:{color:"#101828",fontSize:12},
      extraCssText:"box-shadow:0 8px 24px rgba(16,24,40,.12);border-radius:10px;",
      axisPointer:{type:"line",lineStyle:{color:"#cdd6ea"}},formatter:fmt};
  }
  function dotRow(color,name,val){
    return '<div style="display:flex;align-items:center;gap:8px;margin-top:5px">'+
      '<span style="width:8px;height:8px;border-radius:50%;background:'+color+'"></span>'+
      '<span style="color:#475467;min-width:96px">'+name+'</span>'+
      '<b style="margin-left:auto">'+val+'</b></div>';
  }
  // ★核心图各店明细(2026-10-26 用户):当天各店 GMV + 广告占比,按区间GMV降序。无 perShop(示例数据/选了SKU)→空。
  function perShopRows(dayIdx){
    var ps=S.perShop; if(!ps||!ps.shops||!ps.shops.length) return "";
    var iso=(S.daysIso&&S.daysIso[dayIdx])||""; var day=(ps.byDate&&ps.byDate[iso])||{};
    var rows="";
    ps.shops.forEach(function(sh){
      var r=day[String(sh.shop_id)];
      if(!r||!(r.gmv>0)) return;   // 当天该店无GMV不列
      var ad=(r.adshare==null?"-":(+r.adshare).toFixed(1)+"%");
      rows+='<div style="display:flex;align-items:center;gap:8px;margin-top:3px;font-size:12px">'+
        '<span style="color:#98a2b3;min-width:104px;padding-left:16px">'+esc(sh.shop_name)+'</span>'+
        '<span style="margin-left:auto">'+fmtGmv(r.gmv)+'</span>'+
        '<span style="color:#9a6dd7;min-width:52px;text-align:right">广告 '+ad+'</span></div>';
    });
    if(!rows) return "";
    return '<div style="margin-top:6px;padding-top:5px;border-top:1px dashed #e6e9f0;color:#98a2b3;font-size:11px">各店明细（GMV降序）</div>'+rows;
  }
  function line(name,data,color,opt){
    opt=opt||{};
    // 【单日(只有1个数据点)也展示横线】：一个点画不出线且默认不显点→图是空的。选1天时,把该点值横向铺满整条
    //   x轴(每个x都取这个值)→画出一条水平横线,更直观;并强制显示symbol,单点也看得见。
    // 单日:只1个点,line画不出线且默认不显点→图空。此时【强制显点】+加一条【水平横线 markLine】(值=当日值),
    //   横线横跨整图,直观展示当天该指标的水平。x轴/tooltip/数据索引都不动(仍1个点,index0),不引入错位。
    var real=(data||[]).filter(function(v){return v!==null&&v!==undefined;});
    var single=(real.length===1);
    var s={name:name,type:"line",data:data,smooth:true,symbol:"circle",symbolSize:single?7:5,
      showSymbol:single?true:!!opt.symbol,connectNulls:!!opt.connectNulls,
      emphasis:{focus:"series"},blur:{lineStyle:{opacity:0.12}},
      lineStyle:{width:opt.dash?2:2.6,color:color,type:opt.dash?"dashed":"solid"},
      itemStyle:{color:color},yAxisIndex:opt.y||0};
    if(single){
      s.markLine={silent:true,symbol:"none",
        lineStyle:{color:color,width:2,type:opt.dash?"dashed":"solid",opacity:0.9},
        label:{show:false},
        data:[{yAxis:real[0]}]};   // 在当日值处画一条水平横线,横跨整图
    }
    return s;
  }
  var pctAxisR={type:"value",axisLabel:{color:C.axis,fontSize:11,formatter:"{value}%"},splitLine:{show:false},
    axisLine:{lineStyle:{color:C.grid}},axisTick:{show:false}};
  function mk(domId){ var c=echarts.init($(domId)); _charts.push(c); CH[domId]=c; return c; }

  function renderCore(){
    var c=mk("ch-core");
    // 2026-10-08 用户:核心图去掉 单品GMV(左)/单品GMV占全店(右)/单品广告占比(右) 三条,只留全店两条。
    // 全店参照线：优先用后端 ref*（始终店/全部层，下钻SKU也不塌成单品）；无则回退 store*（示例数据/旧接口）
    var refGmv=S.refGmv||S.storeGmv, refAdShare=S.refAdShare||S.storeAdShare;
    c.setOption({legend:{show:false},grid:baseGrid,xAxis:catAxis(S.days),
      tooltip:tip(function(p){ var i=p[0].dataIndex;
        return '<b>'+S.daysIso[i]+'</b>'+
          dotRow(C.blue,"全店GMV",fmtGmv(refGmv[i]))+
          // 实付GMV(只展示):随主维度(选SKU=单品);当天无数据→"-"
          (S.paidGmv?dotRow("#9db8e8",(STATE.sku?"单品":"")+"实付GMV",(S.paidGmv[i]==null?"-":fmtGmv(S.paidGmv[i]))):"")+
          dotRow(C.purple,"全店广告占比",pct(refAdShare[i]))+
          perShopRows(i); }),   // ★各店明细(2026-10-26):当天 总GMV下 各店 GMV(广告占比),按GMV降序
      yAxis:[
        Object.assign({},axisCommon(),{type:"value",scale:true,
          axisLabel:{color:C.axis,fontSize:11,formatter:function(v){return (v/1000)+"K";}}}),
        Object.assign({},pctAxisR,{scale:true})
      ],
      series:[
        line("全店GMV（左轴）",refGmv,C.blue),
        line("全店广告费用占GMV（右轴）",refAdShare,C.purple,{y:1,dash:true})
      ]});
    buildLegend("lg-core",[
      {name:"全店GMV（左轴）",color:C.blue},
      {name:"全店广告费用占GMV（右轴）",color:C.purple,dash:true}],c);
  }
  function renderRisk(){
    var c=mk("ch-risk");
    c.setOption({legend:{show:false},grid:baseGrid,xAxis:catAxis(S.days),
      tooltip:tip(function(p){ var i=p[0].dataIndex;
        return '<b>'+S.daysIso[i]+'</b>'+
          dotRow(C.amber,"取消金额占比",pct(S.cancelRate[i]))+
          dotRow(C.red,"退货金额占比",pct(S.returnRate[i])); }),
      yAxis:Object.assign({},axisCommon(),{type:"value",scale:true,min:0,
        axisLabel:{color:C.axis,fontSize:11,formatter:"{value}%"}}),
      series:[
        line("取消金额占比",S.cancelRate,C.amber),
        line("退货金额占比",S.returnRate,C.red)
      ]});
    buildLegend("lg-risk",[
      {name:"取消金额占比",color:C.amber},{name:"退货金额占比",color:C.red}],c);
  }
  function renderRank(){
    var c=mk("ch-rank");
    c.setOption({legend:{show:false},grid:baseGrid,xAxis:catAxis(S.days),
      tooltip:tip(function(p){ var i=p[0].dataIndex;
        return '<b>'+S.daysIso[i]+'</b>'+dotRow(C.blue,"搜索排名",(S.rank[i]==null?"-":"第 "+S.rank[i]+" 名")); }),
      yAxis:Object.assign({},axisCommon(),{type:"value",inverse:true,min:1,scale:true,
        axisLabel:{color:C.axis,fontSize:11}}),
      series:[line("搜索排名",S.rank,C.blue,{symbol:true,connectNulls:true})]});
    buildLegend("lg-rank",[{name:"搜索排名",color:C.blue}],c);
  }
  function renderAd(){
    var c=mk("ch-ad");
    c.setOption({legend:{show:false},grid:baseGrid,xAxis:catAxis(S.days),
      tooltip:tip(function(p){ var i=p[0].dataIndex;
        return '<b>'+S.daysIso[i]+'</b>'+
          dotRow(C.green,"广告ROI",S.roi[i])+
          dotRow(C.green2,"广告归因GMV占GMV",pct(S.adGmvShare[i])); }),
      yAxis:[
        Object.assign({},axisCommon(),{type:"value",min:0,scale:true,axisLabel:{color:C.axis,fontSize:11}}),
        Object.assign({},pctAxisR,{min:0,scale:true})
      ],
      series:[
        line("广告ROI（左轴）",S.roi,C.green),
        line("广告归因GMV占GMV（右轴）",S.adGmvShare,C.green2,{y:1,dash:true})
      ]});
    buildLegend("lg-ad",[
      {name:"广告ROI（左轴）",color:C.green},
      {name:"广告归因GMV占GMV（右轴）",color:C.green2,dash:true}],c);
  }

  // ---------- 明细表（三层树：店铺 → SKU → 每日；全店汇总单列） ----------
  function pctv(x){ return (x==null)?"-":((+x).toFixed(2)+"%"); }
  function dec2(x){ return (x==null)?"-":(+x).toFixed(2); }
  function intv(x){ return (x==null?0:Math.round(+x)).toLocaleString(); }
  var openTop={}, openSku={}, openAlert={};   // 展开状态：顶层/SKU/逐字段预警详情
  var ROWDATA=[];   // 每行完整数据(含所有隐藏字段)，"详情"按钮按索引取它弹窗展示
  var _ak=0;                                  // 预警行唯一 key 计数

  // 一组每日行聚合成区间值：可加量全部求和，比率/占比/ROI/ACOS/CTR 用分量重算（口径同后端），
  // 并就地判该母行的预警（阈值型 + 趋势型），供“异常判断/运营动作”列展示。
  function aggRows(days){
    var A={gmv:0,orders:0,cancelledUnits:0,cancelledAmount:0,returnedUnits:0,returnedAmount:0,
      totalViews:0,pdpViews:0,hitsToCart:0,cpcAuto:0,cpcManual:0,cpoSpend:0,cpoAllSpend:0,adSpend:0,activeAdSpend:0,adGmv:0,
      adViews:0,adClicks:0};
    var ranks=[], bids=[], place={};
    days.forEach(function(r){
      A.gmv+=(+r.gmv||0); A.orders+=(+r.orders||0);
      A.cancelledUnits+=(+r.cancelledUnits||0); A.cancelledAmount+=(+r.cancelledAmount||0);
      A.returnedUnits+=(+r.returnedUnits||0); A.returnedAmount+=(+r.returnedAmount||0);
      A.totalViews+=(+r.totalViews||0); A.pdpViews+=(+r.pdpViews||0); A.hitsToCart+=(+r.hitsToCart||0);
      A.cpcAuto+=(+r.cpcAuto||0); A.cpcManual+=(+r.cpcManual||0); A.cpoSpend+=(+r.cpoSpend||0);
      A.cpoAllSpend+=(+r.cpoAllSpend||0);
      A.adSpend+=(+r.adSpend||0); A.activeAdSpend+=(+r.activeAdSpend||0); A.adGmv+=(+r.adGmv||0);
      A.adViews+=(+r.adViews||0); A.adClicks+=(+r.adClicks||0);
      if(r.rank!=null) ranks.push(+r.rank);
      if(r.manualBid!=null) bids.push(+r.manualBid);
      if(r.placement) place[r.placement]=(place[r.placement]||0)+1;
    });
    function pf(a,b){ return b?a/b*100:null; }
    var v={ ndays:days.length,
      gmv:A.gmv, orders:A.orders,
      cancelledUnits:A.cancelledUnits, cancelledAmount:A.cancelledAmount,
      returnedUnits:A.returnedUnits, returnedAmount:A.returnedAmount,
      totalViews:A.totalViews, pdpViews:A.pdpViews, hitsToCart:A.hitsToCart,
      cpcAuto:A.cpcAuto, cpcManual:A.cpcManual, cpoSpend:A.cpoSpend, cpoAllSpend:A.cpoAllSpend,
      adSpend:A.adSpend, activeAdSpend:A.activeAdSpend, adGmv:A.adGmv,   // 合计用后端每行权威 total_ad_spend 之和(含adrev覆盖),不再从分列重算(否则丢adrev覆盖退回108589)
      adViews:A.adViews, adClicks:A.adClicks,
      cancelRate:pf(A.cancelledAmount,A.gmv), returnRate:pf(A.returnedAmount,A.gmv),   // 取消/退货率=销售额口径:金额/GMV(2026-10-09 用户)
      cancelAmt:pf(A.cancelledAmount,A.gmv), returnAmt:pf(A.returnedAmount,A.gmv),     // 保留给预警 cancel_amount_share 用(界面已不单列显示)
      convViews:pf(A.pdpViews,A.totalViews), convCart:pf(A.orders,A.hitsToCart),   // 展示→点击转化=商品卡片访问/总展示次数(2026-10-08 用户)
      adShare:pf(A.adSpend,A.gmv), adGmvShare:pf(A.adGmv,A.gmv),
      roi:(A.adSpend?A.adGmv/A.adSpend:null), acos:(A.adGmv?A.adSpend/A.adGmv*100:null),
      adCtr:pf(A.adClicks,A.adViews), avgCpc:(A.adClicks?A.adSpend/A.adClicks:null),   // 平均CPC=总广告花费(CPC+CPO)/点击(与后端同口径)
      manualBid:(bids.length?bids.reduce(function(x,y){return x+y;},0)/bids.length:null),
      placement:Object.keys(place).sort(function(a,b){return place[b]-place[a];})[0]||"",
      rank:(ranks.length?Math.min.apply(null,ranks):null) };   // 区间取最好名次
    var asc=days.slice().sort(function(a,b){ return String(a.date).localeCompare(String(b.date)); })
      .map(function(r){ return {orders:(+r.orders||0), rank:(r.rank==null?null:+r.rank),
        gmv:(+r.gmv||0), adSpend:(+r.adSpend||0)}; });
    v.alerts=evalThresholdAlerts(toDecimal(v)).concat(evalTrendAlerts(asc));
    return v;
  }

  // 指标字段注册表（key/中文名/格式类型）——全集，顺序即"详情弹窗"里字段顺序。
  // 主表只渲染 VISIBLE_KEYS 指定的列，其余列隐藏、进"详情"弹窗（2026-10-08 用户）。
  var FIELDS=[
    {k:"adCtr",label:"广告CTR",t:"pct"},
    {k:"avgCpc",label:"平均CPC (₽)",t:"dec"},
    {k:"adShare",label:"广告费用占GMV",t:"pct"},
    {k:"rank",label:"搜索/目录排名",t:"rank"},
    {k:"roi",label:"广告ROI",t:"roi"},
    {k:"gmv",label:"GMV (₽)",t:"money"},
    {k:"orders",label:"订购件数",t:"int"},
    {k:"cancelledUnits",label:"取消数量",t:"int"},
    {k:"cancelledAmount",label:"取消金额 (₽)",t:"money"},
    {k:"cancelRate",label:"取消金额占比",t:"pct"},
    {k:"returnedUnits",label:"退货数量",t:"int"},
    {k:"returnedAmount",label:"退货金额 (₽)",t:"money"},
    {k:"returnRate",label:"退货金额占比",t:"pct"},
    {k:"totalViews",label:"总展示次数",t:"int"},
    {k:"convViews",label:"展示→点击转化",t:"pct"},
    {k:"pdpViews",label:"商品卡片访问",t:"int"},
    {k:"hitsToCart",label:"加购数量",t:"int"},
    {k:"convCart",label:"购物车→订单转化",t:"pct"},
    {k:"cpcAuto",label:"CPC自动花费 (₽)",t:"money"},
    {k:"cpcManual",label:"CPC手动花费 (₽)",t:"money"},
    {k:"cpoSpend",label:"CPO所选商品 (₽)",t:"money"},
    {k:"cpoAllSpend",label:"CPO所有商品 (₽)",t:"money"},
    {k:"adSpend",label:"总广告花费 (₽)",t:"money"},
    {k:"activeAdSpend",label:"激活广告花费 (₽)",t:"money"},
    {k:"adGmv",label:"广告归因GMV (₽)",t:"money"},
    {k:"adGmvShare",label:"广告归因GMV占GMV",t:"pct"},
    {k:"acos",label:"广告ACOS",t:"pct"},
    {k:"adViews",label:"广告展示次数",t:"int"},
    {k:"adClicks",label:"广告点击次数",t:"int"},
    {k:"manualBid",label:"手动CPC出价 (₽)",t:"dec"},
    {k:"placement",label:"主要投放位置",t:"text"}
  ];
  // 主表可见指标列（2026-10-08 用户指定，顺序=展示顺序）；点击率=展示→点击转化(convViews)。
  var VISIBLE_KEYS=["rank","hitsToCart","adSpend","orders","gmv","adShare","returnRate",
                    "roi","cancelledAmount","cancelRate","convViews"];
  var _visSet={}; VISIBLE_KEYS.forEach(function(k){ _visSet[k]=1; });
  function _fieldByKey(k){ for(var i=0;i<FIELDS.length;i++){ if(FIELDS[i].k===k) return FIELDS[i]; } return null; }
  // 展示→点击转化 = 商品卡片访问 / 总展示次数（2026-10-08 用户）。就地从 pdpViews/totalViews 算，
  // 不依赖后端字段，保证前端立即算对（后端 convViews 另外同口径修）。
  function _convViews(v){ var tv=+v.totalViews||0; return tv ? (+v.pdpViews||0)/tv*100 : null; }
  function fmtVal(v,f){
    var x=(f.k==="convViews") ? _convViews(v) : v[f.k];
    switch(f.t){
      case "pct":   return pctv(x);
      case "dec":   return dec2(x);
      case "int":   return intv(x);
      case "money": return (f.k==="gmv") ? fmtGmv(x||0) : fmtRub(x||0);   // 2026-10-26:只GMV取整,其余金额留2位
      case "rank":  return (x==null?"-":x);
      case "roi":   return (x==null?"-":(+x).toFixed(2));
      default:      return (x==null||x==="")?"-":esc(x);
    }
  }
  // 主表指标单元格：只渲染 VISIBLE_KEYS（顺序与 index.html 表头一致）。其余字段进"详情"弹窗。
  function metricCells(v){
    var out="";
    VISIBLE_KEYS.forEach(function(k){
      var f=_fieldByKey(k); if(!f) return;
      if(f.t==="roi"){
        var roi=(v.roi==null)?"-":(+v.roi).toFixed(2);
        out+='<td class="'+((+v.roi>=4)?"pos":"neg")+'">'+roi+"</td>"; return;
      }
      out+="<td>"+fmtVal(v,f)+"</td>";
    });
    return out;
  }
  // "详情"列单元格：按钮带本行数据索引，点击弹窗展示所有隐藏字段。
  function detailCell(idx){
    return '<td class="c-detail"><button type="button" class="detail-btn" data-rowidx="'+idx+'">详情</button></td>';
  }

  // 异常判断/运营动作列：徽标(可点展开) + 逐字段全部命中预警
  function alertCell(akey, alerts){
    if(!alerts||!alerts.length) return '<td class="c-alert"><span class="abadge ok">正常</span></td>';
    var danger=alerts.filter(function(a){return a.level==="danger";}).length;
    return '<td class="c-alert"><span class="abadge '+(danger?"danger":"warn")+'" data-akey="'+esc(akey)+'">'+
      '<span class="car"></span>预警 <span class="cnt">'+alerts.length+'</span></span></td>';
  }
  function alertDetailRow(akey, alerts){
    var items=alerts.map(function(a){
      return '<div class="alert-item"><span class="lvl '+(a.level||"warn")+'">'+(a.level==="danger"?"严重":"提示")+'</span>'+
        '<span class="amsg">'+esc(a.detail||a.label||a.field||"")+'</span><span class="aarrow">→</span>'+
        '<span class="aact">'+esc(a.action||"")+'</span></div>';
    }).join("");
    var tr=document.createElement("tr"); tr.className="alert-detail"; tr.setAttribute("data-akey",akey);
    tr.innerHTML='<td colspan="18"><div class="alert-panel">'+items+'</div></td>';
    return tr;
  }
  // 建一行(主行 + 若有预警则紧跟一条隐藏的预警详情行)
  // 预警来源：母行=aggRows 已算好(阈值+趋势)；每日行优先用后端 alerts(alerts_json)，
  // 老数据尚无 alerts_json 时就用本行指标就地按同一套规则判(阈值型)，保证预警立即可见且口径一致。
  function pushRow(frag, cls, top, sku, treeHtml, v){
    var akey="ak"+(_ak++);
    var alerts=(v.alerts&&v.alerts.length)?v.alerts:evalThresholdAlerts(toDecimal(v));
    var idx=ROWDATA.length; ROWDATA.push(v);   // 存本行完整数据供"详情"弹窗(含母行/汇总行)
    frag.appendChild(mkTr(cls, top, sku, treeHtml+metricCells(v)+alertCell(akey,alerts)+detailCell(idx)));
    if(alerts.length) frag.appendChild(alertDetailRow(akey, alerts));
  }
  // 点"详情"→弹窗列出该行【所有隐藏字段】(主表未显示的)；母行/汇总行同样可点。
  function openDetail(idx){
    var v=ROWDATA[idx]; if(!v) return;
    var html="";
    FIELDS.forEach(function(f){
      if(_visSet[f.k]) return;   // 只列隐藏字段(主表已显示的不重复)
      html+='<div class="dm-row"><span class="dm-k">'+esc(f.label)+'</span>'+
            '<span class="dm-v">'+fmtVal(v,f)+'</span></div>';
    });
    var body=$("dmBody"); if(body) body.innerHTML=html||'<div class="dm-row">无其他字段</div>';
    var mask=$("detailModal"); if(mask) mask.style.display="";
  }
  function closeDetail(){ var m=$("detailModal"); if(m) m.style.display="none"; }
  function byDateDesc(a,b){ return String(b.date).localeCompare(String(a.date)); }
  function esc(s){ return String(s==null?"":s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;"); }
  function mkTr(cls, top, sku, html){
    var t=document.createElement("tr"); t.className=cls;
    if(top!=null) t.setAttribute("data-top",top);
    if(sku!=null) t.setAttribute("data-sku",sku);
    t.innerHTML=html; return t;
  }

  // 建树：全店汇总(summary) 独立成块；其余按 店铺(shopId) → SKU(sku_id) → 每日 归组
  function buildTree(rows){
    var sumDays=[], shops={}, shopOrder=[];
    rows.forEach(function(r){
      if(r.summary){ sumDays.push(r); return; }
      var sid=r.shopId||r.shop||"";
      if(!shops[sid]){ shops[sid]={shopId:sid, shopName:r.shop||sid||"未知店铺", skus:{}, skuOrder:[]}; shopOrder.push(sid); }
      var sh=shops[sid], skey=r.label||"";
      if(!sh.skus[skey]){ sh.skus[skey]={skuId:r.label||"", skuTitle:r.skuTitle||"", days:[]}; sh.skuOrder.push(skey); }
      sh.skus[skey].days.push(r);
    });
    sumDays.sort(byDateDesc);
    shopOrder.forEach(function(sid){
      var sh=shops[sid], all=[];
      sh.skuOrder.forEach(function(k){ var s=sh.skus[k]; s.days.sort(byDateDesc); s.agg=aggRows(s.days); all=all.concat(s.days); });
      sh.skuOrder.sort(function(a,b){ return (sh.skus[b].agg.gmv||0)-(sh.skus[a].agg.gmv||0); }); // 店内 SKU 按GMV降序
      sh.agg=aggRows(all);                                                                       // 店铺母行=该店各SKU之和
    });
    shopOrder.sort(function(a,b){ return (shops[b].agg.gmv||0)-(shops[a].agg.gmv||0); });         // 店铺按GMV降序
    return {sumDays:sumDays, sumAgg:sumDays.length?aggRows(sumDays):null,
            sumShop:sumDays.length?(sumDays[0].shop||""):"",
            sumShopId:sumDays.length?(sumDays[0].shopId||""):"", shops:shops, shopOrder:shopOrder};
  }

  function fillTable(){
    return api("/api/detail"+rangeQuery())
      .then(function(d){ renderTableRows(d.rows); })
      .catch(function(e){ $("detailBody").innerHTML='<tr><td colspan="18" class="empty-cell">明细加载失败：'+esc(e.message)+'</td></tr>'; });
  }
  function renderTableRows(rows){
    var body=$("detailBody"); body.innerHTML=""; openTop={}; openSku={}; openAlert={}; _ak=0; ROWDATA=[];
    var t=buildTree(rows);
    if(!t.sumAgg && !t.shopOrder.length){ body.innerHTML='<tr><td colspan="18" class="empty-cell">暂无数据</td></tr>'; return; }
    var frag=document.createDocumentFragment();

    // 5 个树列：日期 | 店铺名称 | 店铺ID | SKU/货号 | 商品名称
    function tcells(dateCell, shopName, shopId, skuCell, skuName){
      return dateCell+
        '<td class="c-shop">'+shopName+'</td>'+
        '<td class="c-shopid">'+(shopId?esc(shopId):'<span class="muted">—</span>')+'</td>'+
        '<td class="c-sku">'+skuCell+'</td>'+
        '<td class="c-skuname">'+(skuName?'<span title="'+esc(skuName)+'">'+esc(skuName)+'</span>':'<span class="muted">—</span>')+'</td>';
    }

    // ① 全店/所选店 汇总组（点击展开 → 每日汇总行）
    if(t.sumAgg){
      var sumLabel=t.sumShop?(esc(t.sumShop)+" · 汇总"):"全店汇总";
      pushRow(frag,"grp-row grp-top sum","__sum__",null,
        tcells('<td class="c-date lvl0"><span class="caret"></span>共 '+t.sumAgg.ndays+' 天</td>',
          (t.sumShop?esc(t.sumShop):"全部店铺"), t.sumShopId,
          '<span class="tag">'+sumLabel+'</span>', ""), t.sumAgg);
      t.sumDays.forEach(function(r){
        pushRow(frag,"day-row day-sum","__sum__",null,
          tcells('<td class="c-date lvl1">'+esc(r.date)+'</td>',
            (r.shop?esc(r.shop):"全部店铺"), r.shopId,
            '<span class="muted">全店汇总</span>', ""), r);
      });
    }

    // ② 各店铺 → SKU → 每日（每个 SKU/每日行都带所属店铺名+店铺ID+商品名称）
    t.shopOrder.forEach(function(sid){
      var sh=t.shops[sid], topKey="shop:"+sid;
      pushRow(frag,"grp-row grp-top",topKey,null,
        tcells('<td class="c-date lvl0"><span class="caret"></span>共 '+sh.skuOrder.length+' 个SKU</td>',
          '<b>'+esc(sh.shopName)+'</b>', sh.shopId,
          '<span class="muted">全部SKU</span>', ""), sh.agg);
      sh.skuOrder.forEach(function(k){
        var s=sh.skus[k], skuKey=topKey+"|sku:"+s.skuId;
        pushRow(frag,"grp-row grp-sku",topKey,skuKey,
          tcells('<td class="c-date lvl1"><span class="caret"></span>共 '+s.agg.ndays+' 天</td>',
            esc(sh.shopName), sh.shopId,
            '<span class="tag sku">'+esc(s.skuId)+'</span>', s.skuTitle), s.agg);
        s.days.forEach(function(r){
          pushRow(frag,"day-row day-sku",topKey,skuKey,
            tcells('<td class="c-date lvl2">'+esc(r.date)+'</td>',
              '<span class="muted">'+esc(sh.shopName)+'</span>', sh.shopId,
              '<span class="muted">'+esc(s.skuId)+'</span>', s.skuTitle), r);
        });
      });
    });

    body.appendChild(frag);
    refreshRows();
  }

  // 按展开状态刷新每行显隐 + 箭头方向
  function refreshRows(){
    var body=$("detailBody");
    body.querySelectorAll("tr").forEach(function(row){
      if(row.classList.contains("alert-detail")) return;    // 预警详情行走第二遍
      var top=row.getAttribute("data-top"), sku=row.getAttribute("data-sku");
      if(row.classList.contains("grp-top")){ row.classList.toggle("open",!!openTop[top]); row.style.display=""; return; }
      if(row.classList.contains("grp-sku")){ row.classList.toggle("open",!!openSku[sku]); row.style.display=openTop[top]?"":"none"; return; }
      if(row.classList.contains("day-sum")){ row.style.display=openTop[top]?"":"none"; return; }
      if(row.classList.contains("day-sku")){ row.style.display=(openTop[top]&&openSku[sku])?"":"none"; return; }
    });
    // 第二遍：预警详情行跟随其锚点行(上一行)的可见性 + 该徽标是否展开
    body.querySelectorAll("tr.alert-detail").forEach(function(row){
      var anchor=row.previousElementSibling, akey=row.getAttribute("data-akey");
      var badge=anchor&&anchor.querySelector(".abadge[data-akey]");
      if(badge) badge.classList.toggle("open",!!openAlert[akey]);
      row.style.display=(anchor && anchor.style.display!=="none" && openAlert[akey])?"":"none";
    });
  }
  function setAllGroups(open){
    var body=$("detailBody"); openTop={}; openSku={};
    if(open){
      body.querySelectorAll("tr.grp-top").forEach(function(r){ openTop[r.getAttribute("data-top")]=1; });
      body.querySelectorAll("tr.grp-sku").forEach(function(r){ openSku[r.getAttribute("data-sku")]=1; });
    }
    refreshRows();
  }

  // ---------- 预警规则说明卡（读 /alert-rules 单一真源） ----------
  function renderRules(){
    var b=$("ruleBody"); if(!b) return;
    var rules=RULES.rules||[];
    if(!rules.length){ b.innerHTML='<tr><td colspan="6" class="empty-cell">规则加载中…</td></tr>'; return; }
    b.innerHTML=rules.map(function(r){
      return '<tr>'+
        '<td><span class="rlv '+(r.level||"warn")+'"></span>'+esc(r.field)+'</td>'+
        '<td><span class="rk '+(r.kind||"threshold")+'">'+(r.kind==="trend"?"趋势":"阈值")+'</span></td>'+
        '<td>'+esc(r.rule)+'</td>'+
        '<td>'+esc(r.thresholdText||"-")+'</td>'+
        '<td>'+esc(r.why||"")+'</td>'+
        '<td>'+esc(r.action||"")+'</td></tr>';
    }).join("");
  }

  // ---------- 渲染全部 ----------
  function disposeCharts(){ _charts.forEach(function(c){ c.dispose(); }); _charts=[]; CH={}; }
  // ========= 广告SKU占比趋势（折线图）：默认广告花费前10 SKU 每日占比；可切花费/销售 =========
  var _adskuMetric="spend", _adskuSku="";
  var _ADSKU_PALETTE=["#6a5cff","#2f7cf6","#2bb673","#e8a33d","#e5534b","#13b5b1","#d6457e","#7a869a","#9b59f6","#3fae49"];
  // 复制文本到剪贴板(优先 navigator.clipboard,降级 execCommand)
  function _copyText(t){
    if(navigator.clipboard&&navigator.clipboard.writeText) return navigator.clipboard.writeText(String(t));
    return new Promise(function(res){ try{ var ta=document.createElement("textarea"); ta.value=String(t); ta.style.position="fixed"; ta.style.opacity="0"; document.body.appendChild(ta); ta.focus(); ta.select(); document.execCommand("copy"); document.body.removeChild(ta);}catch(e){} res(); });
  }
  // 广告SKU占比趋势：点图例某条SKU线→图下方信息条显示 SKU号+中文名+复制按钮
  function _adskuShowPick(sku,title){
    var el=$("adskuPick"); if(!el) return;
    el.style.display="";
    el.innerHTML='已选线：SKU <b>'+esc(String(sku))+'</b>'+(title?('　<span class="muted">'+esc(title)+'</span>'):'')+
      '　<button class="mini-btn" id="adskuCopyBtn">复制SKU号</button>　<span id="adskuCopyMsg" class="muted"></span>';
    var btn=$("adskuCopyBtn");
    if(btn) btn.addEventListener("click",function(){
      _copyText(sku).then(function(){ var m=$("adskuCopyMsg"); if(m){ m.textContent="已复制 "+sku; setTimeout(function(){ if(m) m.textContent=""; },2500); } });
    });
  }

  function renderAdSkuTrend(opt){
    if(opt && opt.metric) _adskuMetric=(opt.metric==="sales"?"sales":"spend");
    if(opt && opt.sku!=null) _adskuSku=String(opt.sku).trim();
    var info=$("adskuInfo"), el=$("ch-adsku"), totEl=$("adskuTotals"); if(!el) return;
    var seg=$("adskuMetric");
    if(seg) seg.querySelectorAll("button").forEach(function(b){ b.classList.toggle("on", b.getAttribute("data-m")===_adskuMetric); });
    if(info) info.textContent="加载中…";
    var pick=$("adskuPick"); if(pick){ pick.style.display="none"; pick.innerHTML=""; }   // 重渲清空"已选线"
    var label=_adskuMetric==="sales"?"销售占比":"花费占比";
    var base="&from="+fmtDate(STATE.start)+"&to="+fmtDate(STATE.end)+(STATE.shop?"&shop="+encodeURIComponent(STATE.shop):"");
    var isSku=!!_adskuSku;
    // 策略组名→简称(前10视图 tooltip 的紧凑策略串用)
    var SSHORT={"目标费用":"目标","登上顶端":"顶端","自动策略":"自动","平均每次点击费用":"点击","按订单策略":"订单","其它广告":"其它"};
    // 选店=展示该店【全部有广告的SKU】(limit 传大值)；不选店=广告花费前10
    var lim=STATE.shop?9999:10;
    var url=isSku ? ("/api/ad-strategy-trend?sku="+encodeURIComponent(_adskuSku)+"&metric="+_adskuMetric+base)
                  : ("/api/ad-sku-trend?metric="+_adskuMetric+"&limit="+lim+base);
    api(url).then(function(d){
      var old=echarts.getInstanceByDom(el); if(old) old.dispose();
      var c=echarts.init(el);
      var days=(d&&d.days)||[], raw=(d&&d.series)||[];
      var series=raw.map(function(s){ return {name:String(s.name||s.sku), title:s.title||"", values:s.values||[], amounts:s.amounts||[], strat:s.strat||[]}; });
      var spendDaily=(d&&d.spendDaily)||null;   // 每日总广告花费(₽,右轴线)，仅前10/选店视图返回
      if(totEl){   // 单品模式展示 总广告花费 + 该SKU总销售额(GMV)
        if(isSku){ totEl.style.display="";
          totEl.innerHTML='SKU <b>'+esc(_adskuSku)+'</b>　总广告花费 <b>'+fmtRub((d&&d.totalSpend)||0)+' ₽</b>　该SKU总销售额(GMV) <b>'+fmtGmv((d&&d.skuGmv)||0)+' ₽</b>';
        }else{ totEl.style.display="none"; totEl.innerHTML=""; }
      }
      if(info) info.textContent = series.length ?
        (isSku ? ("单品 "+_adskuSku+" · 5个广告策略"+label+" · "+(d.from||"")+" ~ "+(d.to||""))
               : ((STATE.shop?"本店全部":("广告"+label.slice(0,2)+"最高前"))+" "+series.length+" 个SKU · 点图例看SKU号可复制 · "+(d.from||"")+" ~ "+(d.to||"")))
        : (isSku ? ("SKU "+_adskuSku+" 该区间无广告数据") : "该区间无广告数据");
      if(!series.length){
        c.setOption({title:{text:"无广告数据",left:"center",top:"center",textStyle:{color:"#9aa4b2",fontSize:13}}});
        buildLegend("lg-adsku",[],c); return;
      }
      var ss=series.map(function(s,i){ return line(s.name, s.values, _ADSKU_PALETTE[i%_ADSKU_PALETTE.length], {connectNulls:true}); });
      // 前10/选店视图额外一条「总广告花费(₽)」线(右轴,深色)
      var hasSpendLine=(!isSku && spendDaily);
      if(hasSpendLine) ss.push(line("总广告花费(₽)", spendDaily, "#101828", {y:1,connectNulls:true}));
      var showStrat=(!isSku && series.length<=12);   // 策略分解仅SKU不多时展(选店全部太多不展)
      var TOPN=15;
      c.setOption({
        grid:baseGrid, xAxis:catAxis(days),
        yAxis:[
          Object.assign({},axisCommon(),{type:"value",scale:true,axisLabel:{color:C.axis,fontSize:11,formatter:"{value}%"}}),
          Object.assign({},axisCommon(),{type:"value",scale:true,position:"right",splitLine:{show:false},
            axisLabel:{color:C.axis,fontSize:11,formatter:function(v){return v>=1000?((v/1000)+"K"):v;}}})
        ],
        tooltip:tip(function(p){
          var i=p[0].dataIndex;
          var html='<b>'+(days[i]||"")+'</b> · '+label;
          if(spendDaily&&spendDaily[i]!=null) html+='　总广告花费 '+fmtRub(spendDaily[i])+'₽';
          var arr=p.filter(function(it){return it.value!=null && it.seriesName!=="总广告花费(₽)";})
                   .sort(function(a,b){return (b.value||0)-(a.value||0);});
          var shown=arr.slice(0,TOPN);
          shown.forEach(function(it){
            var s=series[it.seriesIndex];
            var tt=(s&&s.title)?('　'+s.title):'';
            var amtArr=s&&s.amounts, amt=(amtArr&&amtArr[i]!=null)?amtArr[i]:null;
            html+=dotRow(it.color,String(it.seriesName)+tt,it.value+"%"+(amt?("　"+fmtRub(amt)+"₽"):""));
            if(showStrat && s && s.strat && s.strat.length){
              var parts=[];
              s.strat.forEach(function(g){ var pv=g.pct&&g.pct[i]; if(pv!=null&&pv>0) parts.push((SSHORT[g.name]||g.name)+pv+"%"); });
              if(parts.length) html+='<div style="margin:-2px 0 5px 16px;color:#9aa4b2;font-size:11px;line-height:1.5;">'+parts.join("　")+'</div>';
            }
          });
          if(arr.length>TOPN) html+='<div style="margin-top:4px;color:#9aa4b2;font-size:11px;">…另 '+(arr.length-TOPN)+' 个SKU(占比更低)</div>';
          return html||('<b>'+(days[i]||"")+'</b> 无数据');
        }),
        legend:{show:false}, series:ss
      });
      // 图例：SKU 项带 sku/title；前10/选店视图点图例→高亮该线+下方可复制信息条；总花费线图例仅显隐。
      var legItems=series.map(function(s,i){ return {name:s.name, color:_ADSKU_PALETTE[i%_ADSKU_PALETTE.length], sku:s.name, title:s.title}; });
      if(hasSpendLine) legItems.push({name:"总广告花费(₽)", color:"#101828", dash:true});
      buildLegend("lg-adsku", legItems, c, isSku?null:function(it){
        if(it.sku){ c.dispatchAction({type:"downplay"}); c.dispatchAction({type:"highlight",seriesName:it.name}); _adskuShowPick(it.sku, it.title); }
        else { c.dispatchAction({type:"legendToggleSelect",name:it.name}); }   // 总花费线仍可显隐
      });
    }).catch(function(e){ if(info) info.textContent="查询失败："+e.message; });
  }

  function renderAll(){
    clearKpi();
    disposeCharts();
    // 立刻铺各块骨架（谁先回来谁先替换，不整体遮罩）
    skeletonKpis();
    ["ch-core","ch-risk","ch-rank","ch-ad"].forEach(blkLoad);
    skeletonTable();
    // 两条数据流并行：概览(KPI+4图) 与 明细表 各自渲染
    var pOverview=api("/api/overview"+rangeQuery()).then(function(data){
      S=data;
      $("dateLabel").textContent=S.startTxt+" ~ "+S.endTxt;
      var scopeTxt=STATE.sku?("单品 "+STATE.sku):(STATE.shop?"所选店铺":"全部店铺");
      $("rangeHint").textContent="（"+S.startTxt+" 至 "+S.endTxt+"，共 "+S.days.length+" 天 · "+scopeTxt+
        " · 总广告 "+fmtMoney(S.adTotal)+" · 激活广告 "+fmtMoney(S.activeAdTotal)+"）";
      renderKpis(); renderCore(); renderRisk(); renderRank(); renderAd();
    }).catch(function(e){
      $("kpis").innerHTML="";
      $("rangeHint").textContent="加载失败："+e.message;
    }).then(function(){ ["ch-core","ch-risk","ch-rank","ch-ad"].forEach(blkDone); });
    renderAdSkuTrend();
    var pTable=fillTable();
    return Promise.all([pOverview, pTable]);
  }

  // ---------- 自定义下拉（支持模糊搜索） ----------
  function makeDropdown(mountId, options, onChange){
    var mount=$(mountId); mount.innerHTML="";
    var cur=options[0];
    var btn=document.createElement("button"); btn.className="dd-btn";
    var lbl=document.createElement("span"); lbl.textContent=cur.label;
    lbl.style.cssText="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:150px";
    btn.appendChild(lbl);
    btn.insertAdjacentHTML("beforeend",
      '<svg class="chev" width="10" height="6" viewBox="0 0 10 6"><path d="M1 1l4 4 4-4" stroke="currentColor" stroke-width="1.5" fill="none" stroke-linecap="round"/></svg>');
    var panel=document.createElement("div"); panel.className="dd-panel";
    var search=document.createElement("input"); search.className="dd-search"; search.type="text";
    search.placeholder="输入关键词筛选…"; search.setAttribute("autocomplete","off");
    var list=document.createElement("div"); list.className="dd-list";
    var empty=document.createElement("div"); empty.className="dd-empty"; empty.textContent="无匹配项"; empty.style.display="none";
    options.forEach(function(o){
      if(o.header){   // 分组标题（不可点、不参与选中/搜索匹配）
        var h=document.createElement("div"); h.className="dd-group"; h.textContent=o.header;
        list.appendChild(h); return;
      }
      var it=document.createElement("div"); it.className="dd-opt"+(o.value===cur.value?" on":"");
      it.setAttribute("data-val",o.value); it.setAttribute("data-label",o.label);
      var t=document.createElement("span"); t.textContent=o.label;
      t.style.cssText="overflow:hidden;text-overflow:ellipsis;white-space:nowrap";
      it.appendChild(t);
      it.insertAdjacentHTML("beforeend",'<svg class="ck" width="13" height="13" viewBox="0 0 14 14"><path d="M2.5 7.5l3 3 6-7" stroke="currentColor" stroke-width="1.7" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>');
      it.addEventListener("click",function(){
        list.querySelectorAll(".dd-opt").forEach(function(x){x.classList.remove("on");});
        it.classList.add("on"); lbl.textContent=o.label; mount.classList.remove("open");
        onChange(o.value);
      });
      list.appendChild(it);
    });
    function filter(q){
      q=(q||"").trim().toLowerCase(); var any=false;
      list.querySelectorAll(".dd-opt").forEach(function(x){
        var show=!q || (x.getAttribute("data-label")||"").toLowerCase().indexOf(q)>=0;
        x.style.display=show?"":"none"; if(show) any=true;
      });
      list.querySelectorAll(".dd-group").forEach(function(g){ g.style.display=q?"none":""; });   // 搜索时隐藏分组标题(展示扁平结果)
      empty.style.display=any?"none":"block";
    }
    search.addEventListener("input",function(){ filter(search.value); });
    search.addEventListener("click",function(e){ e.stopPropagation(); });
    search.addEventListener("keydown",function(e){ e.stopPropagation(); });
    panel.appendChild(search); panel.appendChild(list); panel.appendChild(empty);
    mount.appendChild(btn); mount.appendChild(panel);
    btn.addEventListener("click",function(e){
      e.stopPropagation();
      document.querySelectorAll(".dd.open").forEach(function(x){ if(x!==mount) x.classList.remove("open"); });
      var opening=!mount.classList.contains("open");
      mount.classList.toggle("open");
      if(opening){ search.value=""; filter(""); setTimeout(function(){ search.focus(); },30); }
    });
    return {
      reset:function(){ lbl.textContent=options[0].label; filter("");
        list.querySelectorAll(".dd-opt").forEach(function(x,i){ x.classList.toggle("on",i===0); }); }
    };
  }

  // ---------- 多选店铺下拉：分组标题点击=整组选中/清除；单个可勾选；关闭即应用 ----------
  function makeShopDropdown(mountId, groups, onApply){
    var mount=$(mountId); mount.innerHTML="";
    var sel={}, openSnapshot="";
    function selValues(){ return Object.keys(sel); }
    function joined(){ return selValues().join(","); }
    function findOpt(v){ for(var i=0;i<groups.length;i++){ var f=groups[i].items.filter(function(o){return o.value===v;})[0]; if(f) return f; } return null; }
    function labelText(){
      var vals=selValues(); if(!vals.length) return "全部店铺";
      for(var gi=0;gi<groups.length;gi++){ var ids=groups[gi].items.map(function(o){return o.value;});
        if(ids.length&&vals.length===ids.length&&ids.every(function(v){return sel[v];})) return groups[gi].header+"("+ids.length+")"; }
      if(vals.length===1){ var one=findOpt(vals[0]); return one?one.label:vals[0]; }
      return vals.length+" 家店铺";
    }
    var btn=document.createElement("button"); btn.className="dd-btn";
    var lbl=document.createElement("span"); lbl.textContent="全部店铺";
    lbl.style.cssText="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:150px";
    btn.appendChild(lbl);
    btn.insertAdjacentHTML("beforeend",
      '<svg class="chev" width="10" height="6" viewBox="0 0 10 6"><path d="M1 1l4 4 4-4" stroke="currentColor" stroke-width="1.5" fill="none" stroke-linecap="round"/></svg>');
    var panel=document.createElement("div"); panel.className="dd-panel";
    var search=document.createElement("input"); search.className="dd-search"; search.type="text";
    search.placeholder="输入关键词筛选店铺…"; search.setAttribute("autocomplete","off");
    var list=document.createElement("div"); list.className="dd-list";
    var empty=document.createElement("div"); empty.className="dd-empty"; empty.textContent="无匹配项"; empty.style.display="none";

    var allRow=document.createElement("div"); allRow.className="dd-opt"; allRow.setAttribute("data-all","1");
    allRow.innerHTML='<span>全部店铺</span>';
    allRow.addEventListener("click",function(e){ e.stopPropagation(); sel={}; syncUI(); });
    list.appendChild(allRow);

    groups.forEach(function(g){
      var h=document.createElement("div"); h.className="dd-group sel-group";
      h.innerHTML='<span>'+esc(g.header)+'</span><span class="gtoggle">全选/清除</span>';
      h.addEventListener("click",function(e){ e.stopPropagation();
        var ids=g.items.map(function(o){return o.value;});
        var allOn=ids.every(function(v){return sel[v];});
        ids.forEach(function(v){ if(allOn) delete sel[v]; else sel[v]=true; });
        syncUI();
      });
      list.appendChild(h);
      g.items.forEach(function(o){
        var it=document.createElement("div"); it.className="dd-opt multi";
        it.setAttribute("data-val",o.value); it.setAttribute("data-label",o.label);
        it.innerHTML='<span class="box"><svg width="10" height="10" viewBox="0 0 14 14"><path d="M2.5 7.5l3 3 6-7" stroke="#fff" stroke-width="2.2" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg></span><span>'+esc(o.label)+'</span>';
        it.addEventListener("click",function(e){ e.stopPropagation();
          if(sel[o.value]) delete sel[o.value]; else sel[o.value]=true; syncUI(); });
        list.appendChild(it);
      });
    });

    function syncUI(){
      list.querySelectorAll(".dd-opt.multi").forEach(function(x){ x.classList.toggle("on",!!sel[x.getAttribute("data-val")]); });
      allRow.classList.toggle("on",selValues().length===0);
      lbl.textContent=labelText();
    }
    function filter(q){
      q=(q||"").trim().toLowerCase(); var any=false;
      list.querySelectorAll(".dd-opt.multi").forEach(function(x){
        var show=!q||(x.getAttribute("data-label")||"").toLowerCase().indexOf(q)>=0;
        x.style.display=show?"":"none"; if(show) any=true;
      });
      list.querySelectorAll(".dd-group").forEach(function(g){ g.style.display=q?"none":""; });
      allRow.style.display=q?"none":""; empty.style.display=any?"none":"block";
    }
    search.addEventListener("input",function(){ filter(search.value); });
    search.addEventListener("click",function(e){ e.stopPropagation(); });
    search.addEventListener("keydown",function(e){ e.stopPropagation(); });
    panel.appendChild(search); panel.appendChild(list); panel.appendChild(empty);
    mount.appendChild(btn); mount.appendChild(panel);
    mount.__onClose=function(){ if(joined()!==openSnapshot){ openSnapshot=joined(); onApply(joined()); } };
    btn.addEventListener("click",function(e){ e.stopPropagation();
      var opening=!mount.classList.contains("open");
      closeAllDropdowns(mount);
      if(opening){ openSnapshot=joined(); mount.classList.add("open"); search.value=""; filter(""); setTimeout(function(){ search.focus(); },30); }
      else { closeDropdown(mount); }
    });
    syncUI();
    return { getValue:joined, reset:function(){ sel={}; openSnapshot=""; syncUI(); } };
  }

  // ---------- 自定义时间(自绘「区间+快捷」日历,月份纯数字;见 daterange.js) ----------
  var _datePicker=null;
  function openDatePop(){ $("datePop").classList.add("open"); if(_datePicker) _datePicker.open(); }
  function closeDatePop(){ $("datePop").classList.remove("open"); if(_datePicker) _datePicker.close(); }
  // 点快捷(与 seg 预设按钮同义):高亮对应预设按钮、设区间、清自定义值、重渲染
  function pickPreset(value){
    var seg=$("rangeSeg");
    seg.querySelectorAll("button").forEach(function(x){ x.classList.remove("on"); });
    var b=seg.querySelector('button[data-days="'+value+'"]'); if(b) b.classList.add("on");
    setPreset(value); $("dFrom").value=""; $("dTo").value="";
    closeDatePop(); renderAll();
  }
  // 选完自定义区间(日历回调,两端已排序 YYYY-MM-DD)
  function applyCustom(from,to){
    var s=new Date(from+"T00:00:00"), e=new Date(to+"T00:00:00");
    if(s>e){ var t=s; s=e; e=t; }
    STATE.start=s; STATE.end=e;
    $("dFrom").value=fmtDate(s); $("dTo").value=fmtDate(e);
    document.querySelectorAll("#rangeSeg button").forEach(function(b){ b.classList.toggle("on",b.id==="btnCustom"); });
    closeDatePop(); renderAll();
  }
  function buildDatePicker(){
    if(!window.makeDateRangePicker || !$("dpMount")) return;
    _datePicker=window.makeDateRangePicker({
      mount:$("dpMount"),
      getRange:function(){ return {from:fmtDate(STATE.start), to:fmtDate(STATE.end)}; },
      getBounds:function(){ return {min:ME.firstDate, max:ME.today}; },   // 没数据的日期灰掉
      shortcuts:[
        {label:"今日",value:"today"},{label:"昨天",value:"yesterday"},
        {label:"近7天",value:"7"},{label:"近14天",value:"14"},
        {label:"近30天",value:"30"},{label:"近90天",value:"90"},
        {label:"全部",value:"all"}
      ],
      onShortcut:pickPreset,
      onRange:applyCustom
    });
  }

  // ---------- 交互装配 ----------
  var _rt, ddShop, ddSku;
  function resizeAll(){ _charts.forEach(function(c){ c.resize(); }); }
  function resizeSoon(){ clearTimeout(_rt); _rt=setTimeout(resizeAll,240); }
  window.addEventListener("resize",resizeAll);
  // 关闭下拉时触发其 __onClose（多选店铺据此“关闭即应用”，避免每次勾选都整页重渲染）
  function closeDropdown(m){ if(!m.classList.contains("open")) return; m.classList.remove("open"); if(typeof m.__onClose==="function") m.__onClose(); }
  function closeAllDropdowns(except){ document.querySelectorAll(".dd.open").forEach(function(x){ if(x!==except) closeDropdown(x); }); }
  document.addEventListener("click",function(){ closeAllDropdowns(); closeDatePop(); });

  function toggleSidebar(){
    if(window.innerWidth<=820){ document.body.classList.toggle("nav-open"); }
    else { document.body.classList.toggle("rail"); resizeSoon(); }
  }
  function initNav(){
    var links=document.querySelectorAll(".nav a, .nav .gh");
    links.forEach(function(a){
      a.addEventListener("click",function(e){
        var id=a.getAttribute("data-target"); var el=id&&$(id);
        if(el){ e.preventDefault(); el.scrollIntoView({behavior:"smooth",block:"start"}); }
        document.querySelectorAll(".nav a").forEach(function(x){x.classList.remove("active");});
        if(a.tagName==="A") a.classList.add("active");
        if(window.innerWidth<=820) document.body.classList.remove("nav-open");
      });
    });
  }
  function buildShopDD(){
    ddShop=makeShopDropdown("shopDD",shopGroups(),
      function(v){ STATE.shop=v; STATE.sku=""; rebuildSku().then(renderAll); });
  }
  function initFilters(){
    // 店铺下拉来自 /shops：多选，点“直邮/本土”组标题整组选中；关闭即应用→清SKU→重建SKU下拉→重渲染
    buildShopDD();
    // SKU 下拉初始空壳（boot 里 rebuildSku 会用真实项覆盖）
    ddSku=makeDropdown("skuDD",[{label:"全部 SKU",value:""}].concat(SKU_OPTS),
      function(v){ STATE.sku=v; renderAll(); });

    // 快捷时间段
    var seg=$("rangeSeg");
    seg.addEventListener("click",function(e){
      var b=e.target.closest("button[data-days]"); if(!b) return;
      if(b.id==="btnCustom"){ e.stopPropagation(); openDatePop(); return; }
      seg.querySelectorAll("button").forEach(function(x){x.classList.remove("on");});
      b.classList.add("on"); setPreset(b.getAttribute("data-days")); renderAll();
    });
    // 自定义时间(自绘日历:点日期框/「自定义」按钮弹出,左快捷列一键选,右双月日历选区间)
    buildDatePicker();
    $("dateBox").addEventListener("click",function(e){ e.stopPropagation();
      if($("datePop").classList.contains("open")) closeDatePop(); else openDatePop();
    });
    $("datePop").addEventListener("click",function(e){ e.stopPropagation(); });

    $("resetBtn").addEventListener("click",function(){
      STATE.shop=""; STATE.sku=""; if(ddShop) ddShop.reset(); if(ddSku) ddSku.reset();
      seg.querySelectorAll("button").forEach(function(x){x.classList.toggle("on",x.getAttribute("data-days")==="7");});
      setPreset(7); renderAll();
    });
    $("toggleBtn").addEventListener("click",toggleSidebar);
    $("backdrop").addEventListener("click",function(){ document.body.classList.remove("nav-open"); });

    // 明细表：点预警徽标展开逐字段预警；点店铺行展开其 SKU；点 SKU 行展开其每日
    $("detailBody").addEventListener("click",function(e){
      var dbtn=e.target.closest(".detail-btn[data-rowidx]");
      if(dbtn){ e.stopPropagation(); openDetail(+dbtn.getAttribute("data-rowidx")); return; }
      var badge=e.target.closest(".abadge[data-akey]");
      if(badge){ e.stopPropagation(); var ak=badge.getAttribute("data-akey");
        openAlert[ak]=!openAlert[ak]; refreshRows(); return; }
      var row=e.target.closest("tr.grp-row"); if(!row) return;
      if(row.classList.contains("grp-sku")){ var k=row.getAttribute("data-sku"); openSku[k]=!openSku[k]; }
      else { var t=row.getAttribute("data-top"); openTop[t]=!openTop[t]; }
      refreshRows();
    });
    var ea=$("expandAll"), ca=$("collapseAll");
    if(ea) ea.addEventListener("click",function(){ setAllGroups(true); });
    if(ca) ca.addEventListener("click",function(){ setAllGroups(false); });
    // "详情"弹窗关闭：× 按钮 / 点遮罩空白处 / Esc
    var dmClose=$("dmClose"); if(dmClose) dmClose.addEventListener("click",closeDetail);
    var dmMask=$("detailModal");
    if(dmMask) dmMask.addEventListener("click",function(e){ if(e.target===dmMask) closeDetail(); });
    document.addEventListener("keydown",function(e){ if(e.key==="Escape") closeDetail(); });
    // 广告SKU占比趋势：花费/销售 切换 + 单品SKU搜索 + 返回前10
    var adskuSeg=$("adskuMetric");
    if(adskuSeg) adskuSeg.addEventListener("click",function(e){ var b=e.target.closest("button[data-m]"); if(b) renderAdSkuTrend({metric:b.getAttribute("data-m")}); });
    var adskuGo=$("adskuGo"), adskuSkuIn=$("adskuSku"), adskuClear=$("adskuClear");
    if(adskuGo) adskuGo.addEventListener("click",function(){ renderAdSkuTrend({sku:adskuSkuIn?adskuSkuIn.value:""}); });
    if(adskuSkuIn) adskuSkuIn.addEventListener("keydown",function(e){ if(e.key==="Enter"){ e.preventDefault(); renderAdSkuTrend({sku:adskuSkuIn.value}); } });
    if(adskuClear) adskuClear.addEventListener("click",function(){ if(adskuSkuIn) adskuSkuIn.value=""; renderAdSkuTrend({sku:""}); });
  }

  function boot(){
    skeletonKpis(); skeletonTable();
    api("/api/me").then(function(me){
      ME=me;
      $("svName").textContent=me.name; $("svRole").textContent=me.username;
      $("svAva").textContent=me.username.charAt(0).toUpperCase();
      setPreset(7); initNav();   // 默认近7天
      $("logoutBtn").addEventListener("click",function(e){ e.preventDefault();
        fetch("/api/logout",{method:"POST"}).then(function(){ location.href="/login"; });
      });
      return Promise.all([loadShops(), loadRules()]);
    }).then(function(){
      renderRules(); initFilters();
      return rebuildSku();
    }).then(renderAll).catch(function(e){ $("rangeHint").textContent="加载失败："+e.message; });
  }
  if(document.readyState!=="loading") boot();
  else document.addEventListener("DOMContentLoaded",boot);
})();
