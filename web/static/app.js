/* 广告数据看板前端：筛选、KPI、趋势图、明细下钻、预警。数据全部来自 /api/*。 */
(function () {
  "use strict";

  // 两套图表配色。同一指标在 KPI 卡和趋势图里同色；同图各线都按各自底色做过色弱可分辨校验
  var PALETTE = {
    dark: { blue:"#1f9bf5", adShare:"#e05fc8", adGmv:"#a07cf5", green:"#0fb67c", amber:"#d68a0b", red:"#f0506a",
      axis:"#7f9bc4", grid:"rgba(96,150,230,.14)", ink:"#e8f2ff", sub:"#a9bfe0",
      tipBg:"rgba(8,20,42,.96)", tipLine:"rgba(60,150,255,.5)", tipShadow:"0 0 24px rgba(31,155,245,.28)", pointer:"rgba(90,190,255,.7)",
      glow:.75, glowBlur:10, glowY:0, ramp:["#34e0ff","#2590ff","#8a6cff"], dotEdge:"#eaf6ff" },
    light: { blue:"#1677e6", adShare:"#d13fb4", adGmv:"#7c4fe0", green:"#0a9464", amber:"#cf7f00", red:"#d42a4a",
      axis:"#5f7aa3", grid:"rgba(50,110,200,.16)", ink:"#0f2a52", sub:"#43608c",
      tipBg:"rgba(255,255,255,.98)", tipLine:"rgba(50,120,220,.35)", tipShadow:"0 12px 32px rgba(30,80,160,.20)", pointer:"rgba(22,119,230,.6)",
      glow:.30, glowBlur:7, glowY:5, ramp:["#0aa5dc","#1b68e6","#7a48dd"], dotEdge:"#ffffff" }
  };
  var C = PALETTE[THEME.isLight()?"light":"dark"];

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
    ["dtShops","dtBar","dtFoot"].forEach(function(id){ $(id).style.display="none"; });
    $("dtScroll").style.minHeight=""; $("detailHead").innerHTML="";
    var row='<tr class="skel-row">'; for(var j=0;j<10;j++) row+='<td><span class="sk-cell"></span></td>';
    $("detailBody").innerHTML=new Array(9).join(row+"</tr>");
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
      {dot:C.adShare,name:"全店广告费用占GMV", title:scope+"广告费用占GMV", val:pct(avg(S.storeAdShare)),delta:dv("全店广告费用占GMV"),up:dv("全店广告费用占GMV")>=0,unit:"pp", series:S.storeAdShare,color:C.adShare},
      {dot:C.adGmv, name:"广告归因GMV占GMV",  val:pct(avg(S.adGmvShare)),  delta:dv("广告归因GMV占GMV"), up:dv("广告归因GMV占GMV")>=0, unit:"pp", series:S.adGmvShare, color:C.adGmv},
      {dot:C.green,  name:"广告ROI",          val:avg(S.roi).toFixed(2),   delta:dv("广告ROI"),          up:dv("广告ROI")>=0,          unit:"",   series:S.roi,        color:C.green},
      {dot:C.amber,  name:"取消金额占比",      val:pct(S.cancelRateAgg!=null?S.cancelRateAgg:avg(S.cancelRate)),  delta:dv("取消金额占比"),      up:dv("取消金额占比")>=0,      unit:"pp", series:S.cancelRate, color:C.amber},
      {dot:C.red,    name:"退货金额占比",      val:pct(S.returnRateAgg!=null?S.returnRateAgg:avg(S.returnRate)),  delta:dv("退货金额占比"),      up:dv("退货金额占比")>=0,      unit:"pp", series:S.returnRate, color:C.red}
    ];
  }
  function sparkOption(data,color){
    return {grid:{left:2,right:8,top:6,bottom:4},
      xAxis:{type:"category",show:false,data:data.map(function(_,i){return i;})},
      yAxis:{type:"value",show:false,scale:true},tooltip:{show:false},
      series:[{type:"line",data:data,smooth:true,symbol:"none",lineStyle:{width:2,color:color,shadowColor:hexA(color,C.glow),shadowBlur:C.glowBlur*.8,shadowOffsetY:C.glowY*.6},
        areaStyle:{color:new echarts.graphic.LinearGradient(0,0,0,1,[
          {offset:0,color:hexA(color,0.26)},{offset:1,color:hexA(color,0)}])}}]};
  }
  function renderKpis(still){   // still=true：只换颜色，数字不重新滚动
    var wrap=$("kpis"); wrap.innerHTML="";
    var defs=kpiDefs();
    defs.forEach(function(k,idx){
      var delta=(k.delta==null) ? '<span class="kcmp">无上期数据</span>'
        : '<span class="kdelta '+(k.up?"up":"down")+'">'+(k.up?"▲":"▼")+' '+Math.abs(k.delta)+k.unit+'</span>';
      var el=document.createElement("div");
      el.className="kpi"; el.setAttribute("data-name",k.name);
      el.style.setProperty("--kc",k.dot);   // 卡片底色、描边流光都取这个主题色
      el.innerHTML=
        '<div class="pin">● 已联动</div>'+
        '<div class="khead"><span class="kdot" style="background:'+k.dot+'"></span>'+(k.title||k.name)+'</div>'+
        '<div class="kval">'+k.val+'</div>'+
        (k.sub?'<div class="ksub" title="买家实付金额，仅展示">'+k.sub+'</div>':'')+
        '<div class="kfoot"><span class="kcmp">较上期</span>'+delta+'</div>'+
        '<div class="spark" id="spark'+idx+'"></div>';
      el.addEventListener("click",function(){ selectKpi(k.name); });
      wrap.appendChild(el);
      if(!still) FX.countUp(el.querySelector(".kval"));
    });
    defs.forEach(function(k,idx){
      var c=echarts.init($("spark"+idx)); c.setOption(sparkOption(k.series,k.color)); _charts.push(c);
      FX.flow(c,{small:true,offset:idx/defs.length});   // 六张卡依次流过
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
  function selectKpi(name,still){
    if(activeKpi===name){ clearKpi(); return; }
    clearKpi();
    var L=LINK[name]; if(!L) return;
    activeKpi=name;
    var c=CH[L.chart];
    document.querySelector('.kpi[data-name="'+cssEsc(name)+'"]').classList.add("sel");
    var p=$(L.panel); p.classList.add("focus");
    if(c){ c.dispatchAction({type:"downplay"}); c.dispatchAction({type:"highlight",seriesName:L.series}); }
    if(!still) p.scrollIntoView({behavior:"smooth",block:"center"});
  }
  function cssEsc(s){ return s.replace(/"/g,'\\"'); }

  // ---------- 图例 ----------
  function buildLegend(containerId,items,chart){
    var box=$(containerId); box.innerHTML="";
    items.forEach(function(it){
      var lg=document.createElement("span"); lg.className="lg";
      lg.innerHTML='<span class="lk'+(it.dash?" dash":"")+'" style="border-top-color:'+it.color+'"></span>'+it.name;
      lg.addEventListener("click",function(){
        lg.classList.toggle("off");
        chart.dispatchAction({type:"legendToggleSelect",name:it.name});
      });
      box.appendChild(lg);
    });
  }

  // ---------- 图表通用（去掉轴名，避免与刻度文字重叠） ----------
  var baseGrid={left:46,right:44,top:14,bottom:26};
  function axisCommon(){
    return {axisLine:{lineStyle:{color:C.grid}},axisTick:{show:false},
      axisLabel:{color:C.axis,fontSize:11},splitLine:{lineStyle:{color:C.grid,type:[3,5]}}};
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
      backgroundColor:C.tipBg,borderColor:C.tipLine,borderWidth:1,padding:[10,12],
      textStyle:{color:C.ink,fontSize:12},
      extraCssText:"box-shadow:"+C.tipShadow+";border-radius:14px;",
      axisPointer:{type:"line",lineStyle:{color:C.pointer,type:"solid"}},formatter:fmt};
  }
  function dotRow(color,name,val){
    return '<div style="display:flex;align-items:center;gap:8px;margin-top:5px">'+
      '<span style="width:8px;height:8px;border-radius:50%;background:'+color+'"></span>'+
      '<span style="color:'+C.sub+';min-width:96px">'+name+'</span>'+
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
        '<span style="color:'+C.axis+';min-width:104px;padding-left:16px">'+esc(sh.shop_name)+'</span>'+
        '<span style="margin-left:auto">'+fmtGmv(r.gmv)+'</span>'+
        '<span style="color:'+C.sub+';min-width:52px;text-align:right">广告 '+ad+'</span></div>';
    });
    if(!rows) return "";
    return '<div style="margin-top:6px;padding-top:5px;border-top:1px dashed rgba(96,150,230,.35);color:'+C.axis+';font-size:11px">各店明细（GMV降序）</div>'+rows;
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
      lineStyle:{width:opt.dash?2:2.4,color:color,type:opt.dash?"dashed":"solid",shadowColor:hexA(color,C.glow),shadowBlur:opt.dash?4:C.glowBlur,shadowOffsetY:C.glowY},
      itemStyle:{color:color},yAxisIndex:opt.y||0,
      animationDuration:FX.DRAW_MS,animationDelay:(opt.i||0)*FX.STEP_MS};   // 一条接一条画出来
    if(opt.area) s.areaStyle={origin:opt.area,color:new echarts.graphic.LinearGradient(0,0,0,1,[
      {offset:0,color:hexA(color,.26)},{offset:1,color:hexA(color,0)}])};
    if(single){
      s.markLine={silent:true,symbol:"none",
        lineStyle:{color:color,width:2,type:opt.dash?"dashed":"solid",opacity:0.9},
        label:{show:false},
        data:[{yAxis:real[0]}]};   // 在当日值处画一条水平横线,横跨整图
    }
    return s;
  }
  function pctAxisR(){ return {type:"value",axisLabel:{color:C.axis,fontSize:11,formatter:"{value}%"},splitLine:{show:false},
    axisLine:{lineStyle:{color:C.grid}},axisTick:{show:false}}; }
  function mk(domId){ var c=echarts.init($(domId)); _charts.push(c); CH[domId]=c; FX.flow(c); return c; }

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
          (S.paidGmv?dotRow(C.axis,(STATE.sku?"单品":"")+"实付GMV",(S.paidGmv[i]==null?"-":fmtGmv(S.paidGmv[i]))):"")+
          dotRow(C.adShare,"全店广告占比",pct(refAdShare[i]))+
          perShopRows(i); }),   // ★各店明细(2026-10-26):当天 总GMV下 各店 GMV(广告占比),按GMV降序
      yAxis:[
        Object.assign({},axisCommon(),{type:"value",scale:true,
          axisLabel:{color:C.axis,fontSize:11,formatter:function(v){return (v/1000)+"K";}}}),
        Object.assign(pctAxisR(),{scale:true})
      ],
      series:[
        line("全店GMV（左轴）",refGmv,C.blue,{area:"start"}),
        line("全店广告费用占GMV（右轴）",refAdShare,C.adShare,{y:1,dash:true,i:1})
      ]});
    buildLegend("lg-core",[
      {name:"全店GMV（左轴）",color:C.blue},
      {name:"全店广告费用占GMV（右轴）",color:C.adShare,dash:true}],c);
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
        line("取消金额占比",S.cancelRate,C.amber,{area:"start"}),
        line("退货金额占比",S.returnRate,C.red,{area:"start",i:1})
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
      series:[line("搜索排名",S.rank,C.blue,{symbol:true,connectNulls:true,area:"end"})]});
    buildLegend("lg-rank",[{name:"搜索排名",color:C.blue}],c);
  }
  function renderAd(){
    var c=mk("ch-ad");
    c.setOption({legend:{show:false},grid:baseGrid,xAxis:catAxis(S.days),
      tooltip:tip(function(p){ var i=p[0].dataIndex;
        return '<b>'+S.daysIso[i]+'</b>'+
          dotRow(C.green,"广告ROI",S.roi[i])+
          dotRow(C.adGmv,"广告归因GMV占GMV",pct(S.adGmvShare[i])); }),
      yAxis:[
        Object.assign({},axisCommon(),{type:"value",min:0,scale:true,axisLabel:{color:C.axis,fontSize:11}}),
        Object.assign(pctAxisR(),{min:0,scale:true})
      ],
      series:[
        line("广告ROI（左轴）",S.roi,C.green,{area:"start"}),
        line("广告归因GMV占GMV（右轴）",S.adGmvShare,C.adGmv,{y:1,dash:true,i:1})
      ]});
    buildLegend("lg-ad",[
      {name:"广告ROI（左轴）",color:C.green},
      {name:"广告归因GMV占GMV（右轴）",color:C.adGmv,dash:true}],c);
  }

  // ---------- 明细表（三层树：店铺 → SKU → 每日；全店汇总单列） ----------
  function pctv(x){ return (x==null)?"-":((+x).toFixed(2)+"%"); }
  function dec2(x){ return (x==null)?"-":(+x).toFixed(2); }
  function intv(x){ return (x==null?0:Math.round(+x)).toLocaleString(); }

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
    // 趋势预警先按天合计：店铺母行每天有多个 SKU，直接拿首尾两行比较会比到不同 SKU 上
    var byDay={};
    days.forEach(function(r){
      var d=byDay[r.date]||(byDay[r.date]={orders:0,rank:null,gmv:0,adSpend:0});
      d.orders+=(+r.orders||0); d.gmv+=(+r.gmv||0); d.adSpend+=(+r.adSpend||0);
      if(r.rank!=null) d.rank=(d.rank==null?+r.rank:Math.min(d.rank,+r.rank));
    });
    var asc=Object.keys(byDay).sort().map(function(k){ return byDay[k]; });
    v.alerts=evalThresholdAlerts(toDecimal(v)).concat(evalTrendAlerts(asc));
    return v;
  }

  // 指标字段注册表（key/中文名/格式类型）——全集，表格列见 VISIBLE_KEYS，抽屉分组见 GROUPS。
  // 主表只渲染 VISIBLE_KEYS 指定的列，其余在右侧抽屉里看（2026-10-08 用户）。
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
  function byDateDesc(a,b){ return String(b.date).localeCompare(String(a.date)); }
  function esc(s){ return String(s==null?"":s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;"); }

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
      .catch(function(e){ TREE=null; renderRules(); $("detailBody").innerHTML='<tr><td colspan="10" class="empty-cell">明细加载失败：'+esc(e.message)+'</td></tr>'; });
  }
  // ---------- 中央核心：广告花费构成 → GMV → 各店（与明细表同一份汇总，口径一致） ----------
  function stageNode(name,val,share){
    return '<div class="nd" data-share="'+share.toFixed(4)+'"><span class="nn" title="'+esc(name)+'">'+esc(name)+'</span>'+
      '<b>'+fmtGmvC(val)+'</b><span class="nb"><i style="width:'+(share*100).toFixed(1)+'%"></i></span><em>'+(share*100).toFixed(1)+'%</em></div>';
  }
  function stageSide(id,items){
    var sum=items.reduce(function(x,it){ return x+it[1]; },0);
    $(id).innerHTML=items.map(function(it){ return stageNode(it[0],it[1],sum?it[1]/sum:0); }).join("");
  }
  function renderStage(t){
    var shops=t.shopOrder.map(function(id){ return t.shops[id]; }), days=[];
    shops.forEach(function(sh){ sh.skuOrder.forEach(function(k){ days=days.concat(sh.skus[k].days); }); });
    var sum=t.sumAgg||aggRows(days);
    stageSide("stageIn",[["CPC 自动",sum.cpcAuto],["CPC 手动",sum.cpcManual],["CPO 所选商品",sum.cpoSpend],["CPO 所有商品",sum.cpoAllSpend]]);
    var out=shops.map(function(sh){ return [sh.shopName,sh.agg.gmv]; }), MAX=5;   // 已按 GMV 降序
    if(out.length>MAX){ var rest=out.splice(MAX-1); out.push(["其余 "+rest.length+" 店",rest.reduce(function(x,r){ return x+r[1]; },0)]); }
    stageSide("stageOut",out);
    $("coreName").textContent=(STATE.sku?"单品":(STATE.shop?"所选店铺":"全店"))+"GMV";
    $("coreVal").textContent=fmtGmvC(sum.gmv); FX.countUp($("coreVal"));
    $("coreSub").textContent="广告花费 "+fmtGmvC(sum.adSpend);
    var al=[];
    shops.forEach(function(sh){ (sh.agg.alerts||[]).forEach(function(x){ al.push({sid:sh.shopId,shop:sh.shopName,a:x}); }); });
    al.sort(function(x,y){ return (y.a.level==="danger")-(x.a.level==="danger"); });   // 严重在前
    $("alertCnt").textContent=al.length+" 条";
    $("alertList").innerHTML=al.length?al.map(function(x){
      return '<button type="button" class="al" data-sid="'+esc(x.sid)+'" title="建议：'+esc(x.a.action||"")+'">'+
        '<span class="lvl '+(x.a.level||"warn")+'">'+(x.a.level==="danger"?"严重":"提示")+'</span>'+
        '<b>'+esc(x.shop)+'</b><span class="ad">'+esc(x.a.detail||x.a.label||"")+'</span></button>';
    }).join(""):'<div class="al-none">当前区间没有店铺级预警</div>';
    STAGE.refresh();
  }
  // ---------- 指标明细：原地下钻（店铺 → SKU → 每日）。表格每次只显示一层，不往下插行 ----------
  var PAGE=10;
  var TREE=null;      // 当前区间的明细树
  var DT={shop:"",sku:"",view:"shop",sort:"",dir:-1,page:1,find:"",warn:false,back:null,auto:false};
  var DROWS=[], DTOTAL=null, dmAt=0, dmFrom=null;   // 当前筛选排序后的全部行、合计行；抽屉正在看第几行（-1=合计）、从哪个按钮打开

  function alertsOf(v){ return (v.alerts&&v.alerts.length)?v.alerts:evalThresholdAlerts(toDecimal(v)); }   // 每日行用后端判好的，汇总行用 aggRows 判好的
  function shopDays(sh){ return sh.skuOrder.reduce(function(a,k){ return a.concat(sh.skus[k].days); },[]); }
  function byDay(days){       // 多个 SKU 的每日行 → 每天一行
    var m={}; days.forEach(function(r){ (m[r.date]=m[r.date]||[]).push(r); });
    return Object.keys(m).sort().reverse().map(function(d){ var v=aggRows(m[d]); v.date=d; return v; });
  }
  function dayRows(days){
    return days.map(function(v){ return {name:v.date, sub:"周"+"日一二三四五六".charAt(parseDay(v.date).getDay()), v:v}; });
  }
  // 当前这一层：合计行 + 各行。row={name,sub,v,days,shop,sku}，有 shop 的行可以继续点进去
  function dtLevel(){
    var sh=TREE.shops[DT.shop], s=sh&&sh.skus[DT.sku];
    if(s) return {total:{name:/^（/.test(s.skuId)?s.skuId:s.skuTitle||s.skuId,sub:/^（/.test(s.skuId)?"合计":s.skuId+" · 合计",v:s.agg}, rows:dayRows(s.days)};
    var total=sh?{name:sh.shopName,sub:"全店合计",v:sh.agg}:{name:TREE.sumShop||"全部店铺",sub:"合计",v:TREE.sumAgg};
    if(DT.view==="day") return {total:total, rows:dayRows(sh?byDay(shopDays(sh)):TREE.sumDays)};
    if(DT.view==="shop") return {total:total, rows:TREE.shopOrder.map(function(id){ var x=TREE.shops[id];
      return {name:x.shopName,sub:"ID "+id+" · "+x.skuOrder.length+" 个 SKU",v:x.agg,days:shopDays(x),shop:id}; })};
    var rows=[];
    (sh?[DT.shop]:TREE.shopOrder).forEach(function(id){ var x=TREE.shops[id];
      x.skuOrder.forEach(function(k){ var u=x.skus[k];
        var un=/^（/.test(k);      // 「（未归因广告）」不是真 SKU：名称用它本身，说明放副标题
        rows.push({name:un?k:u.skuTitle||k,sub:(un?u.skuTitle:k)+(sh?"":" · "+x.shopName),v:u.agg,days:u.days,shop:id,sku:k}); }); });
    return {total:total, rows:rows};
  }
  function dtGo(patch){       // 换层或换视图：回到第一页，清掉只属于上一层的排序和搜索
    DT.sort=""; DT.dir=-1; DT.page=1; DT.find=""; DT.back=null;
    Object.keys(patch).forEach(function(k){ DT[k]=patch[k]; });
    if(DT.shop && DT.view==="shop") DT.view="sku";
    renderDetail();
  }
  function dtOpen(r){
    var back={}; ["shop","sku","view","sort","dir","page","find"].forEach(function(k){ back[k]=DT[k]; });
    dtGo(r.sku!=null?{shop:r.shop,sku:r.sku,back:back}:{shop:r.shop,sku:"",view:"sku"});
  }
  function sortVal(r,k){ return k==="name"?(r.v.date||r.name):k==="alerts"?alertsOf(r.v).length:k==="convViews"?_convViews(r.v):r.v[k]; }
  function sortRows(rows){
    var k=DT.sort||(rows[0]&&rows[0].v.date?"name":"gmv");
    return rows.slice().sort(function(a,b){
      var x=sortVal(a,k), y=sortVal(b,k);
      if(x==null||y==null) return (x==null)-(y==null);      // 没有数值的始终排最后
      return (typeof x==="string"?x.localeCompare(y,"zh"):x-y)*DT.dir;
    });
  }
  // 每日 GMV 迷你走势
  function spark(days){
    var m={}; days.forEach(function(r){ m[r.date]=(m[r.date]||0)+(+r.gmv||0); });
    return sparkSvg(Object.keys(m).sort().map(function(d){ return m[d]; }));
  }
  function sparkSvg(a){
    var hi=Math.max.apply(null,a), lo=Math.min.apply(null,a);
    if(a.length<2||!hi) return '<span class="muted">—</span>';
    var p=a.map(function(y,i){ return (2+i*76/(a.length-1)).toFixed(1)+","+(hi===lo?12:21-(y-lo)/(hi-lo)*18).toFixed(1); });
    return '<svg class="dt-spark" viewBox="0 0 80 24" aria-hidden="true"><path class="a" d="M2,24L'+p.join("L")+'L78,24Z"/><path class="l" d="M'+p.join("L")+'"/>'+
      '<circle cx="78" cy="'+p[p.length-1].split(",")[1]+'" r="2"/></svg>';
  }
  // 预警字段 → 表格列，用来把超标的那一格标出来
  var ALERT_KEY={"GMV":"gmv","订购件数":"orders","取消率":"cancelRate","取消金额占GMV":"cancelRate","退货率":"returnRate","退货金额占GMV":"returnRate",
    "搜索/目录排名":"rank","总广告花费":"adSpend","广告费用占GMV":"adShare","广告归因GMV占GMV":"adGmvShare","广告ROI":"roi","广告CTR":"adCtr","平均CPC":"avgCpc"};
  function hitKeys(al){
    var m={}; al.forEach(function(a){ var k=ALERT_KEY[a.field]; if(k && m[k]!=="danger") m[k]=a.level||"warn"; }); return m;
  }
  function dtRow(r,i,o){
    var al=alertsOf(r.v), hit=hitKeys(al), danger=al.some(function(a){ return a.level==="danger"; });
    var name='<b title="'+esc(r.name)+'">'+esc(r.name)+'</b><small title="'+esc(r.sub)+'">'+esc(r.sub)+'</small>';
    var h='<td class="dt-name">'+(r.shop?'<button type="button" class="dt-link">'+name+'</button>':name)+'</td>';
    if(o.trend) h+='<td class="dt-trend">'+(r.days?spark(r.days):"")+'</td>';
    VISIBLE_KEYS.forEach(function(k){
      h+='<td'+(hit[k]?' class="hit '+hit[k]+'"':"")+'>'+fmtVal(r.v,_fieldByKey(k))+
        (k==="gmv"&&i>=0?'<i class="dt-bar-in" style="width:'+(o.max?Math.max(0,r.v.gmv)/o.max*100:0).toFixed(1)+'%"></i>':"")+'</td>';
    });
    return '<tr data-i="'+i+'"'+(i<0?' class="dt-total"':"")+'>'+h+'<td class="dt-act"><button type="button" class="abadge '+(al.length?(danger?"danger":"warn"):"ok")+'" title="看全部指标和预警建议">'+
      (al.length?'预警 <span class="cnt">'+al.length+'</span>':"正常")+'<svg viewBox="0 0 8 8" aria-hidden="true"><path d="M2.5 1 5.5 4 2.5 7"/></svg></button></td></tr>';
  }
  function dtHead(trend){
    function th(k,label,cls){
      var on=DT.sort===k;
      return '<th'+(cls?' class="'+cls+'"':"")+(on?' aria-sort="'+(DT.dir<0?"descending":"ascending")+'"':"")+'><button type="button" data-sort="'+k+'">'+label+'</button></th>';
    }
    return "<tr>"+th("name",DT.sku||DT.view==="day"?"日期":DT.view==="sku"?"商品 / SKU":"店铺","dt-name")+(trend?'<th class="dt-trend">GMV 走势</th>':"")+
      VISIBLE_KEYS.map(function(k){ return th(k,_fieldByKey(k).label); }).join("")+th("alerts","预警 / 详情","dt-act")+"</tr>";
  }
  function renderDetail(){
    var has=TREE&&TREE.shopOrder.length;
    ["dtShops","dtBar","dtFoot"].forEach(function(id){ $(id).style.display=has?"":"none"; });
    if(!has){ $("detailHead").innerHTML=""; $("detailBody").innerHTML='<tr><td class="empty-cell">暂无数据</td></tr>'; return; }
    // 店铺标签
    var tabs=[["",TREE.sumShop||"全部店铺",TREE.sumAgg]].concat(TREE.shopOrder.map(function(id){ var x=TREE.shops[id]; return [id,x.shopName,x.agg]; }));
    $("dtShops").style.display=tabs.length>2?"":"none";      // 只有一家店时不需要切换
    $("dtShops").innerHTML=tabs.map(function(t){
      var al=alertsOf(t[2]), lv=al.some(function(a){ return a.level==="danger"; })?"danger":"warn";
      return '<button type="button" data-shop="'+esc(t[0])+'" aria-pressed="'+(t[0]===DT.shop)+'"><span>'+esc(t[1])+
        (al.length?'<i class="'+lv+'" title="'+al.length+' 条预警"></i>':"")+'</span><b>'+fmtGmvC(t[2].gmv)+'</b></button>';
    }).join("");
    // 视图切换；看单个 SKU 时换成返回按钮
    var sh=TREE.shops[DT.shop], s=sh&&sh.skus[DT.sku];
    $("dtView").style.display=s?"none":"";
    $("dtView").querySelectorAll("button").forEach(function(b){
      var v=b.getAttribute("data-v"); b.style.display=(v==="shop"&&DT.shop)?"none":""; b.classList.toggle("on",v===DT.view); b.setAttribute("aria-pressed",v===DT.view);
    });
    var canBack=s&&!(DT.auto&&!DT.back);
    $("dtCrumb").innerHTML=s?(canBack?'<button type="button" class="mini-btn" id="dtBack">‹ 返回</button>':"")+'<span>'+esc(sh.shopName)+' › <b>'+esc(s.skuId)+'</b> '+esc(s.skuTitle)+'，每日数据</span>':"";
    // 过滤 → 排序 → 分页
    var lv=dtLevel(), isDay=!!s||DT.view==="day", q=DT.find.trim().toLowerCase();
    $("dtFind").style.display=isDay?"none":""; $("dtFind").placeholder=DT.view==="shop"?"搜店铺名 / ID":"搜 SKU / 商品名";
    if($("dtFind").value!==DT.find) $("dtFind").value=DT.find;
    $("dtWarn").checked=DT.warn;
    DTOTAL=lv.total;
    DROWS=sortRows(lv.rows.filter(function(r){
      return (isDay||!q||(r.name+" "+r.sub).toLowerCase().indexOf(q)>=0) && (!DT.warn||alertsOf(r.v).length);
    }));
    var pages=Math.max(1,Math.ceil(DROWS.length/PAGE)); DT.page=Math.min(Math.max(1,DT.page),pages);
    var from=(DT.page-1)*PAGE, trend=!isDay&&TREE.sumDays.length>1;
    var o={trend:trend, max:DROWS.reduce(function(m,r){ return Math.max(m,r.v.gmv||0); },0)};
    $("detailHead").innerHTML=dtHead(trend);
    $("detailBody").innerHTML=dtRow(DTOTAL,-1,o)+(DROWS.length?DROWS.slice(from,from+PAGE).map(function(r,i){ return dtRow(r,from+i,o); }).join("")
      :'<tr><td class="empty-cell" colspan="'+(VISIBLE_KEYS.length+2+(trend?1:0))+'">没有符合条件的行</td></tr>');
    // 分页：多页时锁住高度，翻到行数少的最后一页也不跳动
    var box=$("dtScroll"), unit=isDay?"天":DT.view==="sku"?"个 SKU":"家店铺";
    if(pages===1||DT.page===1) box.style.minHeight="";
    if(pages>1&&DT.page===1) box.style.minHeight=box.offsetHeight+"px";
    $("dtCount").textContent="共 "+DROWS.length+" "+unit+(pages>1?"，第 "+(from+1)+"–"+Math.min(from+PAGE,DROWS.length)+" "+(isDay?"天":DT.view==="sku"?"个":"家"):"");
    var nums=[]; for(var n=1;n<=pages;n++) if(n===1||n===pages||Math.abs(n-DT.page)<=1) nums.push(n);
    $("dtPager").innerHTML=pages<2?"":'<button type="button" data-p="'+(DT.page-1)+'" aria-label="上一页"'+(DT.page===1?" disabled":"")+'>‹</button>'+
      nums.map(function(n,i){ return (i&&n-nums[i-1]>1?"<span>…</span>":"")+'<button type="button" data-p="'+n+'"'+(n===DT.page?' class="on" aria-current="page"':"")+'>'+n+'</button>'; }).join("")+
      '<button type="button" data-p="'+(DT.page+1)+'" aria-label="下一页"'+(DT.page===pages?" disabled":"")+'>›</button>';
  }
  function renderTableRows(rows){
    closeDetail(); TREE=buildTree(rows); renderStage(TREE); renderRules();
    // 重新取数后尽量留在原来看的店铺和 SKU；上方筛选只剩一家店 / 一个 SKU 时直接进到那一层
    if(DT.auto){ DT.shop=DT.sku=""; DT.auto=false; if(!STATE.shop) DT.view="shop"; }
    if(DT.shop&&!TREE.shops[DT.shop]){ DT.shop=DT.sku=""; }
    if(DT.sku&&!TREE.shops[DT.shop].skus[DT.sku]) DT.sku="";
    var patch={};
    if(TREE.shopOrder.length===1){
      var only=TREE.shops[TREE.shopOrder[0]]; DT.auto=true; patch.shop=only.shopId;
      if(only.skuOrder.length===1) patch.sku=only.skuOrder[0];
    }
    dtGo(patch);
  }
  // ---------- 右侧抽屉：一行的预警建议 + 全部指标 ----------
  var GROUPS=[
    ["成交",["gmv","orders","hitsToCart","convCart"]],
    ["广告效果",["adSpend","activeAdSpend","adShare","roi","acos","adGmv","adGmvShare"]],
    ["广告花费构成",["cpcAuto","cpcManual","cpoSpend","cpoAllSpend"]],
    ["流量与点击",["rank","totalViews","pdpViews","convViews","adViews","adClicks","adCtr","avgCpc","manualBid","placement"]],
    ["取消与退货",["cancelledUnits","cancelledAmount","cancelRate","returnedUnits","returnedAmount","returnRate"]]
  ];
  function openDetail(i){
    var r=i<0?DTOTAL:DROWS[i]; if(!r) return; dmAt=i;
    var al=alertsOf(r.v), hit=hitKeys(al), sh=TREE.shops[r.shop||DT.shop], s=sh&&sh.skus[DT.sku];
    $("dmTitle").textContent=r.name;
    $("dmSub").textContent=r.v.date?(s?(s.skuTitle||"")+" "+s.skuId:sh?sh.shopName:(TREE.sumShop||"全部店铺"))+" · "+r.sub
      :r.sub+" · "+fmtDate(STATE.start)+" ~ "+fmtDate(STATE.end);
    $("dmBody").innerHTML=(al.length?'<h4>预警与建议<em>'+al.length+' 条</em></h4>'+al.map(function(a){
        return '<div class="dm-al '+(a.level||"warn")+'"><b>'+(a.level==="danger"?"严重":"提示")+'</b><span>'+esc(a.detail||a.label||a.field||"")+'</span><p>'+esc(a.action||"")+'</p></div>';
      }).join(""):'<div class="dm-ok">当前没有预警</div>')+
      GROUPS.map(function(g){ return '<h4>'+g[0]+'</h4><div class="dm-grid">'+g[1].map(function(k){ var f=_fieldByKey(k);
        return '<div class="dm-row"><span class="dm-k">'+esc(f.label)+'</span><span class="dm-v'+(hit[k]?" "+hit[k]:"")+'">'+fmtVal(r.v,f)+'</span></div>'; }).join("")+'</div>'; }).join("");
    $("dmBody").scrollTop=0;
    $("dmPos").textContent=i<0?"合计":(i+1)+" / "+DROWS.length;
    $("dmPrev").disabled=i<0; $("dmNext").disabled=i>=DROWS.length-1;
    if($("detailModal").style.display==="none"){ dmFrom=document.activeElement; $("detailModal").style.display=""; $("dmClose").focus(); }
  }
  function closeDetail(){
    if($("detailModal").style.display==="none") return;
    $("detailModal").style.display="none"; if(dmFrom&&dmFrom.isConnected) dmFrom.focus({preventScroll:true}); dmFrom=null;
  }
  function openShop(sid,sku){     // 从预警跳到该店或该 SKU 的明细
    dtGo({shop:sid,sku:sku||"",view:"sku"});
    $("detail").scrollIntoView({behavior:"smooth",block:"start"});
  }
  function initDetail(){
    $("dtShops").addEventListener("click",function(e){ var b=e.target.closest("button[data-shop]"); if(!b) return;
      var id=b.getAttribute("data-shop"); dtGo({shop:id,sku:"",view:DT.view==="day"&&!DT.sku?"day":id?"sku":"shop"}); });
    $("dtView").addEventListener("click",function(e){ var b=e.target.closest("button[data-v]"); if(b) dtGo({view:b.getAttribute("data-v")}); });
    $("dtCrumb").addEventListener("click",function(e){ if(e.target.closest("#dtBack")) dtGo(DT.back||{sku:"",view:"sku"}); });
    $("dtFind").addEventListener("input",function(){ DT.find=this.value; DT.page=1; renderDetail(); });
    $("dtWarn").addEventListener("change",function(){ DT.warn=this.checked; DT.page=1; renderDetail(); });
    $("dtPager").addEventListener("click",function(e){ var b=e.target.closest("button[data-p]"); if(b&&!b.disabled){ DT.page=+b.getAttribute("data-p"); renderDetail(); } });
    $("detailHead").addEventListener("click",function(e){ var b=e.target.closest("button[data-sort]"); if(!b) return;
      var k=b.getAttribute("data-sort"); if(DT.sort===k) DT.dir=-DT.dir; else { DT.sort=k; DT.dir=-1; }
      DT.page=1; renderDetail(); $("detailHead").querySelector('[data-sort="'+k+'"]').focus({preventScroll:true}); });
    // 点行：店铺 / SKU 进入下一层，合计和每日行打开抽屉；点最右侧徽标始终打开抽屉
    $("detailBody").addEventListener("click",function(e){
      var tr=e.target.closest("tr[data-i]"); if(!tr) return;
      var i=+tr.getAttribute("data-i"), r=DROWS[i];
      if(e.target.closest(".abadge")||!r||!r.shop) openDetail(i); else dtOpen(r);
    });
    $("dmClose").addEventListener("click",closeDetail);
    $("dmPrev").addEventListener("click",function(){ openDetail(dmAt-1); });
    $("dmNext").addEventListener("click",function(){ openDetail(dmAt+1); });
    $("detailModal").addEventListener("click",function(e){ if(e.target===this) closeDetail(); });
    document.addEventListener("keydown",function(e){ if(e.key==="Escape") closeDetail(); });
  }

  // ---------- 预警规则：左侧环形雷达，右侧大图自动逐条轮播；都接当前筛选区间的真实数据 ----------
  var RULE_GROUPS=[["成交走势",["gmv_drop","orders_decline","rank_worsen","ad_spend_surge"]],
    ["取消退货",["cancel_rate_high","cancel_amt_high","return_rate_high","return_amt_high"]],
    ["广告投放",["ad_share_high","attr_share_high","roi_low","ctr_low","avg_cpc_high"]]];
  // 趋势规则：看哪个字段、往哪边算变差、是比首尾还是数连续天数
  var TREND={ gmv_drop:{k:"gmv",bad:-1,cmp:true,line:"降超"}, ad_spend_surge:{k:"adSpend",bad:1,cmp:true,line:"涨超"},
    orders_decline:{k:"orders",bad:-1,none:"没有连降",run:"连降",line:"连降"}, rank_worsen:{k:"rank",bad:1,none:"没有连续变差",run:"连续变差",line:"连续变差"} };
  var ruleAt="";
  function ruleBy(code){ return (RULES.rules||[]).filter(function(r){ return r.code===code; })[0]; }
  function ruleOff(r){ return !TREND[r.code] && !(r.threshold>0); }
  function ruleLine(r){ var t=TREND[r.code]; return ruleOff(r)?"未启用":t?t.line+" "+r.thresholdText+(t.cmp?"":" 天"):r.op+" "+r.thresholdText; }
  function trendDays(){ return Math.max(2,Math.round((RULES.thresholds||{}).trend_days||3)); }
  function hitBy(r,v){ return alertsOf(v).some(function(a){ return a.label===r.label; }); }
  // 一条规则此刻的情况：now=当前值，near=离预警线多近（1=到线），hit=整体是否触发，shops/skus=触发的店和 SKU
  function ruleLive(r){
    var o={now:"-",near:0,hit:false,shops:[],skus:[]}, t=TREND[r.code];
    if(!TREE||!TREE.sumAgg||ruleOff(r)) return o;
    o.hit=hitBy(r,TREE.sumAgg);
    TREE.shopOrder.forEach(function(id){ var sh=TREE.shops[id];
      if(hitBy(r,sh.agg)) o.shops.push({shop:id,name:sh.shopName});
      sh.skuOrder.forEach(function(k){ if(hitBy(r,sh.skus[k].agg)) o.skus.push({shop:id,sku:k,name:k+" "+(/^（/.test(k)?sh.shopName:sh.skus[k].skuTitle)}); });
    });
    if(!t){
      var v=toDecimal(TREE.sumAgg)[r.col]; if(v==null) return o;
      o.now=fmtUnit(r.unit,v); o.near=r.op===">"?v/r.threshold:(v>0?r.threshold/v:2); return o;
    }
    var a=trendSeries(t.k), n=a.length;
    if(n<2){ o.now="需多天数据"; return o; }
    if(t.cmp){
      var c=a[0].v?(a[n-1].v-a[0].v)/a[0].v:0;
      o.now=(c>0?"+":"")+(c*100).toFixed(1)+"%"; o.near=Math.max(0,c*t.bad)/r.threshold; return o;
    }
    var run=0; while(run<n-1&&(a[n-1-run].v-a[n-2-run].v)*t.bad>0) run++;
    o.now=run?t.run+" "+run+" 天":t.none; o.near=run/trendDays(); return o;
  }
  function trendSeries(k){ return TREE.sumDays.slice().reverse().filter(function(d){ return d[k]!=null; }).map(function(d){ return {d:d.date,v:+d[k]}; }); }

  // 环形雷达：每条规则一个扇形，越长越接近预警线；虚线圈就是预警线，伸出圈外即触发
  var R0=50, RT=126, RM=160;     // 扇形起点、预警线、最远处半径
  function pt(rad,deg){ var q=deg*Math.PI/180; return (rad*Math.cos(q)).toFixed(1)+","+(rad*Math.sin(q)).toFixed(1); }
  function wedge(a,b,r0,r1){ var big=b-a>180?1:0; return "M"+pt(r0,a)+"L"+pt(r1,a)+"A"+r1+","+r1+" 0 "+big+" 1 "+pt(r1,b)+"L"+pt(r0,b)+"A"+r0+","+r0+" 0 "+big+" 0 "+pt(r0,a)+"Z"; }
  function radar(groups){
    var total=groups.reduce(function(n,g){ return n+g[1].length; },0), GAP=9, step=(360-GAP*groups.length)/total, deg=-90-step/2, svg="", labels="", hit=0, i=0;
    groups.forEach(function(g){
      var from=deg;
      g[1].forEach(function(r){
        var L=ruleLive(r), off=ruleOff(r), any=L.hit||L.shops.length||L.skus.length, a=deg+1.5, b=deg+step-1.5, mid=(deg+step/2)*Math.PI/180;
        var cls=(off?"off":any?"any "+r.level:"")+(L.hit?" hit":""), len=off?0:Math.min(RM-R0,Math.max(4,L.near*(RT-R0)));
        if(any) hit++;
        svg+='<g class="rl-w '+cls+'" data-code="'+esc(r.code)+'"><path class="bg" d="'+wedge(a,b,R0,RM)+'"/><path class="lead" d="M'+pt(RM+3,mid*180/Math.PI)+"L"+pt(RM+17,mid*180/Math.PI)+'"/>'+
          (len?'<path class="v" style="--i:'+i+'" d="'+wedge(a,b,R0,R0+len)+'"/>':"")+'</g>';
        var hits=[L.shops.length?L.shops.length+" 店":"",L.skus.length?L.skus.length+" SKU":""].filter(Boolean).join(" · ");
        labels+='<button type="button" class="rl-tile '+cls+'" style="left:'+(50+Math.cos(mid)*38.3).toFixed(1)+'%;top:'+(50+Math.sin(mid)*43).toFixed(1)+'%" data-code="'+esc(r.code)+'" aria-pressed="false">'+
          '<span><i></i>'+esc(r.field)+'</span><b'+(off||!/\d/.test(L.now)?' class="txt"':"")+'>'+(off?"未启用":esc(L.now))+'</b>'+(hits?'<em>'+hits+'</em>':"")+'</button>';
        deg+=step; i++;
      });
      svg+='<path class="grp" d="M'+pt(RM+3,from+1.5)+"A"+(RM+3)+","+(RM+3)+" 0 "+(deg-from>180?1:0)+" 1 "+pt(RM+3,deg-1.5)+'"/>';
      deg+=GAP;
    });
    return '<div class="rl-disc"><span class="rl-sweep"></span><svg viewBox="-182 -182 364 364" aria-hidden="true"><circle class="ring" r="'+((R0+RT)/2)+'"/>'+svg+
      '<circle class="line" r="'+RT+'"/><circle class="tick" r="177"/><circle class="hub" r="42"/><g id="rlTimer"></g></svg><div class="rl-core"><b>'+hit+'</b><small>条有触发</small></div></div>'+
      '<div class="rl-labels">'+labels+'</div>';
  }
  function renderRules(){
    var b=$("rlBoard"), rules=RULES.rules||[];
    if(!rules.length){ b.innerHTML='<div class="empty-cell">规则加载中…</div>'; $("rlSpot").innerHTML=""; return; }
    var used={}, groups=RULE_GROUPS.map(function(g){ return [g[0],g[1].map(ruleBy).filter(Boolean)]; });
    groups.forEach(function(g){ g[1].forEach(function(r){ used[r.code]=1; }); });
    var rest=rules.filter(function(r){ return !used[r.code]; }); if(rest.length) groups.push(["其他",rest]);   // 后端新增的规则也不会漏
    b.innerHTML=radar(groups.filter(function(g){ return g[1].length; }));
    if(TREE&&TREE.sumAgg){
      $("rlHint").textContent="扇形越长越接近预警线，伸出虚线圈即触发；数值是"+(STATE.sku?"SKU "+STATE.sku:TREE.sumShop||"全部店铺")+"在所选日期内的情况";
      if(!ruleAt||!ruleBy(ruleAt)) ruleAt=rules.map(function(r){ var L=ruleLive(r); return {c:r.code,s:(L.hit?1000:0)+L.shops.length*50+L.skus.length}; })
        .sort(function(x,y){ return y.s-x.s; })[0].c;    // 先看最严重的
    }
    selectRule(ruleAt||rules[0].code);
  }
  function selectRule(code){
    var r=ruleBy(code); if(!r) return;
    if(TREE) ruleAt=code;
    $("rlBoard").querySelectorAll("[data-code]").forEach(function(t){ var on=t.getAttribute("data-code")===code; t.classList.toggle("on",on); if(t.tagName==="BUTTON") t.setAttribute("aria-pressed",on); });
    $("rlTimer").innerHTML='<circle class="rl-timer" r="42" pathLength="100" transform="rotate(-90)"/>';      // 换新元素，倒计时从头走
    var L=ruleLive(r), off=ruleOff(r), st=off?["off","未启用"]:L.now==="-"||L.now==="需多天数据"?["off","暂无数据"]:L.hit?[r.level,"已触发"]:L.near>=.9?["warn","接近预警线"]:["ok","正常"];
    var who=L.shops.concat(L.skus), MAX=4, box=$("rlSpot"), grp=RULE_GROUPS.filter(function(g){ return g[1].indexOf(code)>=0; })[0];
    FW=Math.max(300,Math.round(box.clientWidth-parseFloat(getComputedStyle(box).paddingLeft)*2));     // 按实际宽度画，字号不会被拉伸
    box.innerHTML='<div class="rl-hd"><b>'+esc(r.field)+'</b><span class="rk '+(r.kind||"threshold")+'">'+(grp?grp[0]+" · ":"")+(r.kind==="trend"?"趋势":"阈值")+'</span>'+
        '<span class="rl-lv '+r.level+'">'+(r.level==="danger"?"严重":"提示")+'级</span></div>'+
      '<div class="rl-now"><b'+(/\d/.test(L.now)?"":' class="txt"')+'>'+(off?"—":esc(L.now))+'</b><span class="rl-st '+st[0]+'">'+st[1]+'</span><small>'+(TREND[r.code]&&TREND[r.code].cmp?"末日比首日，":"")+'预警线 <b>'+esc(ruleLine(r))+'</b></small></div>'+
      '<div class="rl-fig">'+(off?'<p>阈值为 0，这条规则当前不参与判断</p>':TREND[r.code]?trendFig(r,L):stripFig(r))+'</div>'+
      '<dl><div><dt>口径</dt><dd>'+esc(r.rule)+'</dd></div><div><dt>为什么看</dt><dd>'+esc(r.why||"")+'</dd></div><div class="do"><dt>怎么处理</dt><dd>'+esc(r.action||"")+'</dd></div></dl>'+
      '<div class="rl-who">'+(who.length?'<span>谁触发了</span>'+who.slice(0,MAX).map(function(w){
          return '<button type="button" data-shop="'+esc(w.shop)+'"'+(w.sku!=null?' data-sku="'+esc(w.sku)+'"':"")+' title="看它的明细">'+esc(w.name)+'</button>'; }).join("")+(who.length>MAX?'<span>等 '+who.length+' 个</span>':"")
        :'<span>'+(off?"":"当前没有店铺或 SKU 触发")+'</span>')+'</div>';
  }
  // 阈值规则：每家店、每个 SKU 一个点，落在预警线哪一侧一眼可见
  var FW=760, FH=186, FL=46, FR=10;
  function stripFig(r){
    if(!TREE||!TREE.sumAgg) return "";
    var shops=[], skus=[];
    TREE.shopOrder.forEach(function(id){ var sh=TREE.shops[id]; shops.push([sh.shopName,toDecimal(sh.agg)[r.col],hitBy(r,sh.agg)]);
      sh.skuOrder.forEach(function(k){ skus.push([k+" "+sh.skus[k].skuTitle,toDecimal(sh.skus[k].agg)[r.col],hitBy(r,sh.skus[k].agg)]); }); });
    var th=r.threshold, hi=Math.min(th*4,Math.max.apply(null,shops.concat(skus).map(function(p){ return p[1]||0; }).concat(th*1.35))*1.04);
    function X(v){ return FL+Math.min(1,v/hi)*(FW-FL-FR); }
    function dots(a,y,rad){
      return a.filter(function(p){ return p[1]!=null; }).map(function(p,i){
        return '<circle class="'+(p[2]?"bad":"")+'" style="--i:'+i+'" cx="'+X(p[1]).toFixed(1)+'" cy="'+(y+(rad<6?(i%3-1)*13:0))+'" r="'+rad+'"><title>'+esc(p[0])+"："+fmtUnit(r.unit,p[1])+'</title></circle>'; }).join("");
    }
    // 店名：从左到右放，挨得太近或图太窄时不写（悬停仍可看）
    var last=-1e9, names=FW<520?"":shops.filter(function(p){ return p[1]!=null; }).sort(function(x,y){ return x[1]-y[1]; }).map(function(p){
      var x=Math.min(FW-FR-38,Math.max(FL+38,X(p[1]))); if(x-last<84) return ""; last=x;
      return '<text class="nm'+(p[2]?" bad":"")+'" x="'+x.toFixed(1)+'" y="42" text-anchor="middle">'+esc(p[0].length>7?p[0].slice(0,6)+"…":p[0])+'</text>'; }).join("");
    var tx=X(th), up=r.op===">", zx=up?tx:FL, zw=up?FW-FR-tx:tx-FL;
    return '<svg viewBox="0 0 '+FW+' '+FH+'" class="'+r.level+'" role="img" aria-label="各店铺和 SKU 的'+esc(r.field)+'分布">'+
      '<rect class="field" x="'+FL+'" y="20" width="'+(FW-FL-FR)+'" height="142" rx="10"/><rect class="zone" x="'+zx.toFixed(1)+'" y="20" width="'+zw.toFixed(1)+'" height="142" rx="10"/>'+
      '<path class="lane" d="M'+FL+',61H'+(FW-FR)+'M'+FL+',122H'+(FW-FR)+'"/><text x="0" y="65">店铺</text><text x="0" y="126">SKU</text>'+
      '<path class="th" d="M'+tx.toFixed(1)+',16V166"/><text class="tl" x="'+tx.toFixed(1)+'" y="11" text-anchor="middle">预警线 '+esc(r.thresholdText)+'</text>'+
      '<g class="scan" style="--w:'+(FW-FL-FR-70)+'px"><rect x="'+FL+'" y="20" width="70" height="142"/></g>'+dots(shops,61,8)+names+dots(skus,122,5.5)+
      '<text x="'+FL+'" y="181">0</text><text x="'+(FW-FR)+'" y="181" text-anchor="end">'+fmtUnit(r.unit,hi)+'</text></svg>';
  }
  // 趋势规则：整体每日走势；比首尾的画出预警线，数连续天数的标出最后几天
  function trendFig(r,L){
    var t=TREND[r.code], a=TREE?trendSeries(t.k):[], n=a.length; if(n<2) return "<p>趋势规则要多天才能判断，请选更长的日期</p>";
    var vals=a.map(function(p){ return p.v; }), lim=t.cmp?a[0].v*(1+t.bad*r.threshold):null, all=lim==null?vals:vals.concat(lim);
    var lo=Math.min.apply(null,all), hi=Math.max.apply(null,all), span=hi-lo||1, inv=t.k==="rank";    // 排名越小越好，画在上面
    function Y(v){ var q=(v-lo)/span; return 142-(inv?1-q:q)*116; }
    function X(i){ return 10+i*(FW-20)/(n-1); }
    var pts=a.map(function(p,i){ return X(i).toFixed(1)+","+Y(p.v).toFixed(1); }), d="M"+pts.join("L"), tail=t.cmp?0:Math.min(n,trendDays()+1);
    function num(v){ return t.k==="rank"||t.k==="orders"?intv(v):fmtGmv(v); }
    var marks=a.map(function(p,i){ return (t.cmp?(i===0||i===n-1):i>=n-tail)?'<circle class="'+(L.hit?"bad":"")+'" style="--i:'+(i-(n-tail))+'" cx="'+X(i).toFixed(1)+'" cy="'+Y(p.v).toFixed(1)+'" r="6"><title>'+p.d+"："+num(p.v)+'</title></circle>':""; }).join("");
    return '<svg viewBox="0 0 '+FW+' '+FH+'" class="'+r.level+'" role="img" aria-label="'+esc(r.field)+'每日走势">'+
      '<path class="lane" d="M10,26H'+(FW-10)+'M10,65H'+(FW-10)+'M10,104H'+(FW-10)+'M10,162H'+(FW-10)+'"/>'+
      (lim!=null?'<path class="th" d="M10,'+Y(lim).toFixed(1)+'H'+(FW-10)+'"/><text class="tl" x="'+(FW/2)+'" y="'+(Y(lim)+(t.bad<0?15:-6)).toFixed(1)+'" text-anchor="middle">预警线 '+num(lim)+'</text>':"")+
      '<path class="area" d="'+d+'V162H10Z"/><path class="ln" pathLength="100" d="'+d+'"/><path class="run" pathLength="100" d="'+d+'"/>'+marks+
      '<text x="10" y="181">'+a[0].d.slice(5)+"　"+num(a[0].v)+'</text><text x="'+(FW-10)+'" y="181" text-anchor="end">'+a[n-1].d.slice(5)+"　"+num(a[n-1].v)+'</text></svg>';
  }
  function initRules(){
    var box=$("rl"), play=$("rlPlay");
    $("rlBoard").addEventListener("click",function(e){ var t=e.target.closest("[data-code]"); if(t) selectRule(t.getAttribute("data-code")); });
    // 中心倒计时圈走完就换下一条；悬停、键盘操作、滚出屏幕时由 CSS 暂停
    $("rlBoard").addEventListener("animationend",function(e){
      if(e.animationName!=="rlTimer") return;
      var ts=[].slice.call(this.querySelectorAll(".rl-tile")), i=ts.indexOf(this.querySelector(".rl-tile.on")), k;
      for(k=1;k<=ts.length;k++) if(!ts[(i+k)%ts.length].classList.contains("off")) break;     // 跳过未启用的
      selectRule(ts[(i+k)%ts.length].getAttribute("data-code"));
    });
    $("rlSpot").addEventListener("click",function(e){ var b=e.target.closest("button[data-shop]"); if(!b) return;
      openShop(b.getAttribute("data-shop"),b.getAttribute("data-sku")); });
    play.addEventListener("click",function(){ var p=box.classList.toggle("paused"); play.textContent=p?"▶ 继续轮播":"❚❚ 暂停轮播"; });
    new IntersectionObserver(function(es){ box.classList.toggle("seen",es[es.length-1].isIntersecting); },{threshold:.15}).observe(box);
  }

  // ---------- 渲染全部 ----------
  function disposeCharts(){ _charts.forEach(function(c){ c.dispose(); }); _charts=[]; CH={}; }
  // ========= 广告SKU占比：占比环 + 排行 + 单品大折线，自动逐个轮播；点某个 SKU 锁定 =========
  // 查单品时同一套布局换成「该 SKU 的各广告策略」
  var _adskuMetric="spend", _adskuSku="", _adskuPick="", _adskuReq=0, ASK=null;    // ASK：当前画着的数据
  // 复制文本到剪贴板(优先 navigator.clipboard,降级 execCommand)
  function _copyText(t){
    if(navigator.clipboard&&navigator.clipboard.writeText) return navigator.clipboard.writeText(String(t));
    return new Promise(function(res){ try{ var ta=document.createElement("textarea"); ta.value=String(t); ta.style.position="fixed"; ta.style.opacity="0"; document.body.appendChild(ta); ta.focus(); ta.select(); document.execCommand("copy"); document.body.removeChild(ta);}catch(e){} res(); });
  }
  function total(a){ return a.reduce(function(x,y){ return x+(+y||0); },0); }

  function renderAdSkuTrend(opt){
    if(opt && opt.metric) _adskuMetric=(opt.metric==="sales"?"sales":"spend");
    if(opt && opt.sku!=null){ _adskuSku=String(opt.sku).trim(); $("adskuSku").value=_adskuSku; }
    var isSku=!!_adskuSku, req=++_adskuReq, info=$("adskuInfo");
    $("adskuMetric").querySelectorAll("button").forEach(function(b){ b.classList.toggle("on", b.getAttribute("data-m")===_adskuMetric); });
    $("adskuClear").style.display=isSku?"":"none";
    info.textContent="加载中…";
    var base="&from="+fmtDate(STATE.start)+"&to="+fmtDate(STATE.end)+(STATE.shop?"&shop="+encodeURIComponent(STATE.shop):"");
    // 选店=该店全部有广告的 SKU；不选店=前 10
    api(isSku ? "/api/ad-strategy-trend?sku="+encodeURIComponent(_adskuSku)+"&metric="+_adskuMetric+base
              : "/api/ad-sku-trend?metric="+_adskuMetric+"&limit="+(STATE.shop?9999:10)+base).then(function(d){
      if(req!==_adskuReq) return;                       // 连续切换时只认最后一次
      var word=_adskuMetric==="sales"?"归因销售":"花费", items=(d.series||[]).map(function(s,i){
        var v=s.values||[], ok=v.filter(function(x){ return x!=null; });
        return {key:String(s.sku||s.name), name:s.title||s.name||s.sku, sub:s.sku||"", v:v, amt:s.amounts||[], strat:s.strat||[],
          avg:ok.length?total(v)/ok.length:0, diff:ok.length>1?ok[ok.length-1]-ok[0]:null};
      });
      if(isSku) items.sort(function(a,b){ return b.avg-a.avg; });
      ASK={isSku:isSku, days:d.days||[], items:items, word:word,
        bars:isSku?(d.days||[]).map(function(_,i){ return total(items.map(function(s){ return s.amt[i]; })); }):d.spendDaily||[],
        barName:isSku?"每日"+word:"每日总广告花费", sumName:isSku?word+"合计":"总广告花费"};
      if(!items.some(function(s){ return s.key===_adskuPick; })) _adskuPick="";
      info.textContent=!items.length?(isSku?"SKU "+_adskuSku+" 在所选日期内没有广告数据":"所选日期内没有广告数据")
        :isSku?"SKU "+_adskuSku+" 的各广告策略"+(_adskuMetric==="sales"?"归因销售占它 GMV 的比例":"花费占它广告花费的比例")+"；广告花费 "+fmtRub(d.totalSpend||0)+" ₽，GMV "+fmtGmv(d.skuGmv||0)+" ₽"
        :(STATE.shop?"所选店铺全部 "+items.length+" 个有广告的 SKU":word+"最高的 "+items.length+" 个 SKU")+"，每天占全部 SKU 广告"+word+"的比例";
      $("ask").classList.toggle("none",!items.length); $("ask").classList.toggle("lock",!!_adskuPick);
      var old=echarts.getInstanceByDom($("ch-adsku")); if(old) old.dispose();
      if(!items.length) return;
      drawRing(); drawRank(); drawAskChart(); focusAsk(_adskuPick||items[0].key);
    }).catch(function(e){ if(req===_adskuReq) info.textContent="查询失败："+e.message; });
  }
  var ASK_TOP=10;       // 环和背景线最多画 10 个，其余并成「其余」
  // 按名次从青到蓝到紫取色；第 11 名起用中性色
  function askColor(i){
    if(i>=ASK_TOP) return C.axis;
    var st=C.ramp, q=i/Math.max(1,Math.min(ASK_TOP,ASK.items.length)-1)*(st.length-1), a=Math.min(st.length-2,Math.floor(q)), k=q-a;
    return "#"+[1,3,5].map(function(p){ var x=parseInt(st[a].substr(p,2),16), y=parseInt(st[a+1].substr(p,2),16); return ("0"+Math.round(x+(y-x)*k).toString(16)).slice(-2); }).join("");
  }
  function askAt(key){ for(var i=0;i<ASK.items.length;i++) if(ASK.items[i].key===key) return i; return 0; }

  // 占比环：一段一个 SKU，当前这段加粗发光，中心显示它的占比
  function drawRing(){
    var top=ASK.items.slice(0,ASK_TOP), sum=total(top.map(function(s){ return s.avg; })), rest=Math.max(0,100-sum), all=Math.max(100,sum), R=112, deg=-90, svg="", hit="";
    function arc(key,share,color,i){
      var w=share/all*360, gap=Math.min(1.1,w*.2), a=deg+gap, b=deg+w-gap; deg+=w;
      if(w<.4) return;
      if(b-a>359) b=a+359;
      var path=' d="M'+pt(R,a)+"A"+R+","+R+" 0 "+(b-a>180?1:0)+" 1 "+pt(R,b)+'"/>';
      svg+='<path class="'+(key?"":"rest")+'" data-key="'+esc(key)+'" style="--c:'+color+';--i:'+i+'" pathLength="100"'+path;
      if(key) hit+='<path class="hit" data-key="'+esc(key)+'"'+path;      // 点击层固定不动：可见的弧变粗途中会点不中
    }
    top.forEach(function(s,i){ arc(s.key,s.avg,askColor(i),i); }); if(rest>=.1) arc("",rest,C.axis,top.length);
    $("askRing").innerHTML='<svg viewBox="-150 -150 300 300" aria-hidden="true"><circle class="t1" r="140"/><circle class="t2" r="88"/>'+svg+hit+'</svg><div class="ask-mid"><b id="askMidV"></b><span id="askMidN"></span></div>';
    var bars=ASK.bars;
    $("askSum").innerHTML='<span><small>'+ASK.sumName+'</small><b>'+fmtGmv(total(bars))+' ₽</b></span>'+(bars.length>1?sparkSvg(bars):"");
  }
  function drawRank(){
    var max=ASK.items.reduce(function(m,s){ return Math.max(m,s.avg); },0);
    $("adskuList").innerHTML=ASK.items.map(function(s,i){
      return '<button type="button" class="ask-row" data-key="'+esc(s.key)+'" aria-pressed="false" style="--c:'+askColor(i)+';--i:'+Math.min(i,12)+'">'+
        '<span class="ask-no">'+(i+1)+'</span><span class="ask-nm"><b title="'+esc(s.name)+'">'+esc(s.name)+'</b>'+(s.sub?'<small>'+esc(s.sub)+'</small>':"")+'</span>'+
        '<span class="ask-tr"><i style="width:'+(max?s.avg/max*100:0).toFixed(1)+'%"></i></span><b class="ask-pc">'+s.avg.toFixed(1)+'%</b><span class="ask-tm"></span></button>';
    }).join("");
  }
  // 大折线：其余 SKU 是淡背景线，当前 SKU 是一条发光的主线（换 SKU 时主线平滑变形）；只有一天时改成各 SKU 金额柱图
  function drawAskChart(){
    var c=ASK.chart=echarts.init($("ch-adsku")), days=ASK.days, one=days.length===1, top=ASK.items.slice(0,ASK_TOP);
    if(one){
      c.setOption({grid:{left:52,right:12,top:26,bottom:28},
        xAxis:Object.assign(catAxis(top.map(function(s){ return s.sub||s.name; })),{boundaryGap:true}),
        yAxis:Object.assign({},axisCommon(),{type:"value",axisLabel:{color:C.axis,fontSize:11,formatter:function(v){ return v>=1000?v/1000+"K":v; }}}),
        series:[{id:"one",type:"bar",barMaxWidth:34,data:[],label:{show:true,position:"top",color:C.sub,fontSize:11,formatter:function(p){ return fmtGmv(p.value); }}}]});
      return;
    }
    FX.flow(c,{min:.5});      // 只有主线带光点
    var x=catAxis(days); x.axisLabel.formatter=function(d){ return d.slice(5); };
    c.setOption({grid:{left:44,right:62,top:30,bottom:26}, xAxis:x,
      yAxis:Object.assign({},axisCommon(),{type:"value",min:0,axisLabel:{color:C.axis,fontSize:11,formatter:"{value}%"}}),
      tooltip:tip(function(p){
        var i=p[0].dataIndex, at=ASK.at;
        return '<b>'+days[i]+'</b>　'+ASK.barName+" "+fmtRub(ASK.bars[i]||0)+" ₽"+ASK.items.map(function(s,k){ return [s,k]; })
          .filter(function(x){ return x[0].v[i]!=null&&(x[1]<ASK_TOP||x[0].key===at); }).sort(function(a,b){ return b[0].v[i]-a[0].v[i]; }).map(function(x){ var s=x[0], on=s.key===at;
            return '<div style="opacity:'+(on?1:.72)+(on?";margin:3px -6px 0;padding:1px 6px 5px;border-radius:7px;background:"+hexA(askColor(x[1]),.2):"")+'">'+dotRow(askColor(x[1]),esc(s.name)+(s.sub?" "+esc(s.sub):""),s.v[i]+"%"+(s.amt[i]?"　"+fmtRub(s.amt[i])+" ₽":""))+"</div>"; }).join("");
      }),
      series:top.map(function(s,i){ return {id:"b"+i,name:s.key,type:"line",data:s.v,smooth:.35,smoothMonotone:"x",showSymbol:false,connectNulls:true,silent:true,z:1,
          lineStyle:{width:1.2,color:C.axis,opacity:.24},itemStyle:{color:C.axis,opacity:0},emphasis:{disabled:true},animationDuration:900}; })
        .concat({id:"main",name:"_main",type:"line",data:[],smooth:.35,smoothMonotone:"x",connectNulls:true,z:5,emphasis:{disabled:true},symbol:"circle",showSymbol:days.length<=31,symbolSize:7,
          animationDuration:FX.DRAW_MS,animationDurationUpdate:700,animationEasingUpdate:"cubicInOut"})});
  }
  function focusAsk(key){
    if(!ASK||!ASK.items.length) return;
    var i=askAt(key), s=ASK.items[i], color=askColor(i), hot=i<ASK_TOP?color:C.blue, many=ASK.days.length>1, box=$("ask");
    ASK.at=s.key; box.style.setProperty("--c",hot);
    box.querySelectorAll("[data-key]").forEach(function(e){ var on=e.getAttribute("data-key")===s.key||(i>=ASK_TOP&&e.classList.contains("rest")); e.classList.toggle("on",on); if(e.tagName==="BUTTON") e.setAttribute("aria-pressed",e.getAttribute("data-key")===_adskuPick); });
    $("askMidV").textContent=s.avg.toFixed(1)+"%"; $("askMidN").textContent=many?"日均占比":"当天占比";
    // 标题和关键数字
    var amt=total(s.amt), hi=Math.max.apply(null,s.v.map(function(x){ return x||0; })), d=s.diff;
    $("askHead").innerHTML='<div class="ask-id"><b>'+esc(s.name)+'</b>'+(s.sub?'<span>'+esc(s.sub)+' <button type="button" class="ask-copy" data-copy="'+esc(s.sub)+'">复制</button></span>':'<span>广告策略</span>')+'</div>'+
      '<div class="ask-kv"><small>区间'+ASK.word+'</small><b>'+fmtGmv(amt)+' ₽</b></div>'+
      (many?'<div class="ask-kv"><small>最高一天 '+(ASK.days[s.v.indexOf(hi)]||"").slice(5)+'</small><b>'+hi.toFixed(1)+'%</b></div>'+
        '<div class="ask-kv"><small title="最后一天比第一天，单位：百分点">末日比首日</small><b>'+(d==null||Math.abs(d)<.05?"持平":(d>0?"▲ ":"▼ ")+Math.abs(d).toFixed(1))+'</b></div>':"");
    var mix=s.strat.map(function(g){ return [g.name,amt?total(g.pct.map(function(p,k){ return (p||0)/100*(s.amt[k]||0); }))/amt*100:0]; })
      .filter(function(g){ return g[1]>0; }).sort(function(a,b){ return b[1]-a[1]; }), OP=[100,70,46,28,16,10];
    $("askMix").innerHTML=mix.length?'<div class="ask-seg">'+mix.map(function(g,k){ return '<i style="flex-grow:'+g[1].toFixed(2)+';--o:'+OP[Math.min(k,5)]+'%"></i>'; }).join("")+'</div>'+
      '<p><small>'+ASK.word+'来自</small>'+mix.map(function(g,k){ return '<span style="--o:'+OP[Math.min(k,5)]+'%">'+esc(g[0])+' <b>'+g[1].toFixed(0)+'%</b></span>'; }).join("")+
      '<button type="button" class="mini-btn" data-sku="'+esc(s.sub)+'">看每日策略 ›</button></p>':"";
    if(ASK.chart.getHeight()!==$("ch-adsku").clientHeight) ASK.chart.resize();   // 下方策略条有无、换行会改变图的高度
    if(!many){
      ASK.chart.setOption({series:[{id:"one",data:ASK.items.slice(0,ASK_TOP).map(function(x,k){ return {value:x.amt[0]||0,itemStyle:{borderRadius:[7,7,0,0],opacity:k===i?1:.42,
        color:new echarts.graphic.LinearGradient(0,0,0,1,[{offset:0,color:askColor(k)},{offset:1,color:hexA(askColor(k),.25)}])}}; })}]});
      return;
    }
    // 纵轴跟着当前 SKU 缩放，占比小的也能看清起伏
    var top=[2,4,5,8,10,15,20,25,30,40,50,60,80,100].filter(function(x){ return x>=hi*1.18; })[0]||Math.ceil(hi*1.1);
    ASK.chart.setOption({yAxis:{max:top},series:[{id:"main",data:s.v,lineStyle:{width:ASK.days.length>31?2.2:3.4,color:hot,shadowColor:hexA(hot,C.glow),shadowBlur:C.glowBlur+6,shadowOffsetY:C.glowY},
      itemStyle:{color:hot,borderColor:C.dotEdge,borderWidth:1.5},areaStyle:{color:new echarts.graphic.LinearGradient(0,0,0,1,[{offset:0,color:hexA(hot,.38)},{offset:1,color:hexA(hot,0)}])},
      markLine:{silent:true,symbol:"none",animation:false,lineStyle:{color:hot,type:[4,5],width:1.2,opacity:.65},label:{position:"end",distance:16,color:C.sub,fontSize:11,lineHeight:15,formatter:"日均\n"+s.avg.toFixed(1)+"%"},data:[{yAxis:+s.avg.toFixed(2)}]},
      markPoint:{silent:true,animation:false,symbol:"circle",symbolSize:1,itemStyle:{color:hot},label:{show:true,position:"top",distance:9,color:C.ink,fontSize:13,fontWeight:"bold",formatter:hi.toFixed(1)+"%"},data:[{coord:[s.v.indexOf(hi),hi]}]}}]});
  }
  function initAdSku(){
    var input=$("adskuSku"), list=$("adskuList"), box=$("ask");
    function pick(key){ _adskuPick=_adskuPick===key?"":key; box.classList.toggle("lock",!!_adskuPick); focusAsk(key); }
    $("adskuMetric").addEventListener("click",function(e){ var b=e.target.closest("button[data-m]"); if(b) renderAdSkuTrend({metric:b.getAttribute("data-m")}); });
    $("adskuGo").addEventListener("click",function(){ renderAdSkuTrend({sku:input.value}); });
    input.addEventListener("keydown",function(e){ if(e.key==="Enter"){ e.preventDefault(); renderAdSkuTrend({sku:input.value}); } });
    $("adskuClear").addEventListener("click",function(){ renderAdSkuTrend({sku:""}); });
    // 悬停预览；点击锁定（停止轮播），再点一次恢复轮播
    box.addEventListener("click",function(e){
      var k=e.target.closest("[data-key]"), b=e.target.closest("button");
      if(k){ if(k.getAttribute("data-key")) pick(k.getAttribute("data-key")); return; }
      if(!b) return;
      if(b.hasAttribute("data-sku")) renderAdSkuTrend({sku:b.getAttribute("data-sku")});
      else if(b.hasAttribute("data-copy")) _copyText(b.getAttribute("data-copy")).then(function(){ b.textContent="已复制"; setTimeout(function(){ b.textContent="复制"; },2000); });
    });
    box.addEventListener("mouseover",function(e){ var k=e.target.closest("[data-key]"); if(k&&!k.contains(e.relatedTarget)&&k.getAttribute("data-key")&&k.getAttribute("data-key")!==ASK.at) focusAsk(k.getAttribute("data-key")); });
    box.addEventListener("mouseleave",function(){ if(_adskuPick&&ASK&&ASK.at!==_adskuPick) focusAsk(_adskuPick); });
    list.addEventListener("animationend",function(e){ if(e.animationName==="askTimer") focusAsk(ASK.items[(askAt(ASK.at)+1)%Math.min(ASK_TOP,ASK.items.length)].key); });
    new IntersectionObserver(function(es){ box.classList.toggle("seen",es[es.length-1].isIntersecting); },{threshold:.2}).observe(box);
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
  function resizeAll(){ _charts.forEach(function(c){ c.resize(); }); var k=echarts.getInstanceByDom($("ch-adsku")); if(k) k.resize(); }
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

    initDetail();
    $("alertList").addEventListener("click",function(e){ var b=e.target.closest(".al[data-sid]"); if(b) openShop(b.getAttribute("data-sid")); });
  }

  // 切换主题：用已有数据换色重画，保留卡片联动状态
  window.addEventListener("themechange",function(){
    C=PALETTE[THEME.isLight()?"light":"dark"];
    if(!S) return;
    var keep=activeKpi; clearKpi(); disposeCharts();
    renderKpis(true); renderCore(); renderRisk(); renderRank(); renderAd(); renderAdSkuTrend();
    if(keep) selectKpi(keep,true);
  });

  function boot(){
    skeletonKpis(); skeletonTable();
    api("/api/me").then(function(me){
      ME=me;
      $("svName").textContent=me.name; $("svRole").textContent=me.username;
      $("svAva").textContent=me.username.charAt(0).toUpperCase();
      $("hudDate").textContent=me.today;
      (function clock(){ $("hudClock").textContent=new Date().toLocaleTimeString("zh-CN",{hour12:false}); setTimeout(clock,1000); })();
      setPreset(7); initNav();   // 默认近7天
      $("logoutBtn").addEventListener("click",function(e){ e.preventDefault();
        fetch("/api/logout",{method:"POST"}).then(function(){ location.href="/login"; });
      });
      return Promise.all([loadShops(), loadRules()]);
    }).then(function(){
      renderRules(); initRules(); initAdSku(); initFilters();
      return rebuildSku();
    }).then(renderAll).catch(function(e){ $("rangeHint").textContent="加载失败："+e.message; });
  }
  if(document.readyState!=="loading") boot();
  else document.addEventListener("DOMContentLoaded",boot);
})();
