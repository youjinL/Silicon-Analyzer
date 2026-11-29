"use strict";
const el = id => document.getElementById(id);
const model = {runs:[], params:new Map(), groups:[], active:0, result:null, selected:new Set(),
  ready:false, version:0, timer:null, preview:null, peerParams:[], catalogEpoch:0,subset:null};
const palette = [
  "#1769aa","#d67600","#008566","#8b4db0","#c13957",
  "#008a9b","#796100","#514cb2","#a55324","#53872d",
  "#184166","#a82491","#756b4b","#4c866b","#8d3033",
  "#566f94","#a96c88","#543e32","#3b557c","#66518a"
];
const colors = {Fail:"#bf4a36",Pass:"#18847f",Unknown:"#97a8b2"};
const gradient = [[0,"#d0e9e6"],[.35,"#82c6c1"],[.65,"#418c9a"],[1,"#184c68"]];
const freq = {hz:1,khz:1e3,mhz:1e6,ghz:1e9};
const label = r => r.wafer + (r.postfix ? " / "+r.postfix : " / First run") + (r.version>1?" · v"+r.version:"");
const unitKey = u => u.toLowerCase();
const source = id => model.runs.find(r=>r.id===id);
const metric = g => model.params.get(g.run)?.find(p=>p.rownum===g.row);
const current = () => model.groups[model.active];
function metricChoices(){
  const g=current(),list=model.params.get(g.run);
  if(!g.rows)return list;
  const ids=new Set(g.rows);return list.filter(p=>ids.has(p.rownum));
}
const mapMember=g=>g.mapRow??(g.rows?.length>1?"merged":g.row);
function fillMapChoices(){
  const g=current(),sel=el("metric");
  populate(sel,metricChoices(),el("findMetric").value,mapMember(g));
  if(g.rows?.length>1){
    sel.add(new Option("Merge All Member Metrics","merged"),0);
    sel.value=mapMember(g);
  }
}
const groupName=(g,i)=>g.common.curve||String.fromCharCode(65+i);
const text = (id,s) => { el(id).textContent=s; };
function node(tag, content, cls) {
  const n=document.createElement(tag);
  if(content!==undefined) n.textContent=content;
  if(cls) n.className=cls;
  return n;
}
function option(sel,value,title){sel.add(new Option(title,value));}
function issue(msg){text("alert",msg);el("alert").hidden=!msg;}
function report(fn){return async (...args)=>{try{await fn(...args);}catch(e){issue(e.message);}};}
async function api(path, options={}) {
  const r=await fetch(path,options);
  if(!r.ok){const err=await r.json().catch(()=>({}));throw Error(err.error||"Request failed ("+r.status+")");}
  return r;
}
const post=(path,obj)=>api(path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(obj)});
async function parameters(run){
  if(!model.params.has(run)) model.params.set(run,await (await api("/api/parameters/"+run)).json());
  return model.params.get(run);
}
function drawTree(){
  const tree=el("tree");tree.replaceChildren();
  const q=el("findRun").value.trim().toLowerCase();
  const branches=new Map();
  for(const r of model.runs){
    if(r.version!==r.latest&&current()?.run!==r.id)continue;
    if(![r.project,r.test_type,r.wafer,r.lot,r.postfix].join(" ").toLowerCase().includes(q))continue;
    let branch=branches.get(r.project);
    if(!branch){
      branch=node("details");branch.open=true;branch.append(node("summary",r.project));tree.append(branch);
      branches.set(r.project,branch);
    }
    const key=JSON.stringify([r.project,r.test_type,r.lot]);
    let sub=branches.get(key);
    if(!sub){
      sub=node("div",undefined,"treebranch");sub.append(node("small",r.test_type+" / "+r.lot));
      branch.append(sub);branches.set(key,sub);
    }
    const b=node("button",label(r),"run"+(current()?.run===r.id?" active":""));
    b.onclick=report(()=>openRun(r.id));sub.append(b);
  }
  if(!tree.childElementCount)tree.append(node("small","No matching wafers"));
}
function group(run,p){
  return {run,row:p.rownum,unit:unitKey(p.unit)==="hz"?"MHz":p.unit,low:"",high:"",linked:false,matched:false};
}
async function openRun(id){
  const epoch=++model.catalogEpoch;
  const list=await parameters(id);
  if(epoch!==model.catalogEpoch)return;
  const p=list.find(v=>v.attrs.kind?.toLowerCase()==="measure")||list[0];
  if(!p)throw Error("This run has no metrics.");
  model.groups=[group(id,p)];model.active=0;model.selected.clear();model.subset=null;
  el("failOnly").checked=false;el("rerank").checked=false;el("findMetric").value="";
  controls();await refresh();
}
async function library(prefer){
  model.runs=await (await api("/api/catalog")).json();drawTree();
  if(model.runs.length)await openRun(prefer||model.runs.find(r=>r.latest===r.version).id);
  else{
    model.groups=[];model.result=null;model.selected.clear();model.subset=null;model.version++;
    for(const id of ["groupnav","groupRules","metric","unit","rows","mapNote","probNote","rowCount","pointCount","update"])el(id).replaceChildren();
    for(const id of ["map","prob"])if(el(id).data)Plotly.purge(el(id));
    for(const id of ["chooseMetrics","deleteWafer","addGroup","curves"])el(id).disabled=true;
    for(const id of ["pager","subset","resetSelection"])el(id).hidden=true;
    text("path","Data Catalog");text("source","Import a CSV or XLSX file to see wafers.");setReady(false);
  }
}
function populate(sel,list,q,selected){
  sel.replaceChildren();
  const term=q.trim().toLowerCase();
  let count=0;
  for(const p of list){
    if(term && ![p.name,...Object.values(p.attrs)].join(" ").toLowerCase().includes(term) && p.rownum!==selected)continue;
    if(count>=250&&p.rownum!==selected)continue;
    option(sel,p.rownum,p.name+"  ·  "+(p.unit||"No unit")+"  ["+p.rownum+"]");
    count++;
  }
  if(selected!==undefined)sel.value=selected;
  sel.title="Showing up to 250 matches. Filter by name or test condition to narrow the list.";
  return count;
}
function controls(){
  const g=current(),r=source(g.run),p=metric(g);
  for(const id of ["chooseMetrics","deleteWafer","addGroup","curves"])el(id).disabled=false;
  text("chooseMetrics","Select Metrics ("+model.groups.length+" / 20)");
  text("path",[r.project,r.test_type,r.lot,label(r)].join("   /   "));
  text("source",r.file+" · "+r.n.toLocaleString("en-US")+" metrics · "+r.dies+" PIDs");
  const nav=el("groupnav");nav.replaceChildren();
  model.groups.forEach((item,i)=>{
    const itemName=item.curve||metric(item).name;
    const sameName=model.groups.some((other,j)=>j!==i&&(other.curve||metric(other).name)===itemName);
    const name=sameName?itemName+" · "+label(source(item.run)):itemName;
    const chip=node("span",undefined,"analysis-chip"),b=node("button",name,i===model.active?"active":"");
    b.title=name;
    b.setAttribute("aria-pressed",String(i===model.active));
    b.onclick=report(async()=>{model.active=i;el("findMetric").value="";controls();if(model.ready)await render();});
    chip.append(b);
    if(model.groups.length>1){
      const close=node("button","×","remove-analysis");
      close.setAttribute("aria-label","Remove from analysis: "+name);
      close.title="Remove from analysis: "+name;
      close.onclick=report(async()=>{
        model.groups.splice(i,1);
        if(i<model.active)model.active--;
        else if(i===model.active)model.active=Math.min(i,model.groups.length-1);
        if(model.groups.length===1){current().linked=false;current().matched=false;}
        model.selected.clear();el("findMetric").value="";controls();await refresh();
      });
      chip.append(close);
    }
    nav.append(chip);
  });
  el("addGroup").disabled=model.groups.length>=20;
  text("metricLabel",g.rows?"Wafer Map Metric":"Current Metric");
  fillMapChoices();
  el("unit").replaceChildren();
  const units=freq[unitKey(p.unit)]?["Hz","kHz","MHz","GHz"]:[p.unit];
  for(const u of units)option(el("unit"),u,u||"No unit");
  el("unit").value=units.find(u=>unitKey(u)===unitKey(g.unit));
  el("low").value=g.low;el("high").value=g.high;
  el("syncLabel").hidden=model.groups.filter(v=>v.matched).length<2 || !g.matched;
  el("sync").checked=g.linked;
  drawTree();
}
function setReady(ready){
  model.ready=ready;el("download").disabled=!ready;el("saveView").disabled=!ready;
}
function settings(){return {groups:model.groups.map(g=>({...g})),rerank:el("rerank").checked,subset:model.subset};}
function queue(){
  model.version++;clearTimeout(model.timer);setReady(false);text("update","Updating…");
  model.timer=setTimeout(report(refresh),140);
}
async function refresh(){
  clearTimeout(model.timer);
  const version=++model.version;
  setReady(false);text("update","Updating…");
  try{
    const data=await (await post("/api/analyze",settings())).json();
    if(version!==model.version)return;
    model.result=data;
    const allowed=new Set(data.groups.flatMap(g=>g.points.map(p=>p.record_id)));
    model.selected=new Set([...model.selected].filter(id=>allowed.has(id)));
    await render();
    if(version===model.version){setReady(true);text("update","Up to date");issue("");}
  }catch(e){
    if(version!==model.version)return;
    text("update","Changes could not be applied");issue(e.message);
  }
}
function sameDimension(a,b){
  return unitKey(a)===unitKey(b)||Boolean(freq[unitKey(a)]&&freq[unitKey(b)]);
}
function convert(v,from,to){
  if(v===""||unitKey(from)===unitKey(to))return v;
  // Frequency prefixes differ by powers of ten. Shift the decimal exponent without rounding digits.
  const shift=Math.round(Math.log10(freq[unitKey(from)]/freq[unitKey(to)]));
  const parts=String(v).split(/e/i);
  return parts[0]+"e"+(Number(parts[1]||0)+shift);
}
function limits(){
  const g=current();if(!g)return;
  if(el("mapMode").value==="value")el("mapMode").value="status";
  for(const field of ["low","high"])g[field]=el(field).value.trim();
  if(g.linked)for(const other of model.groups.filter(v=>v!==g&&v.linked)){
    for(const field of ["low","high"])other[field]=convert(g[field],g.unit,other.unit);
  }
  queue();
}
function pretty(x){return x===null||x===undefined?"—":Number(x).toLocaleString("en-US",{maximumSignificantDigits:8});}
function selectedIds(ids,event){choosePoints(new Set(ids),event);}
function visibleRows(){
  if(!model.result)return [];
  return model.result.groups.flatMap((g,i)=>g.points.filter(p=>
    (!el("failOnly").checked||p.status==="Fail")&&(!model.selected.size||model.selected.has(p.record_id))
  ).map(p=>({g,i,p})));
}
function table(){
  const items=visibleRows(),body=el("rows");body.replaceChildren();
  const pages=Math.max(1,Math.ceil(items.length/150));
  model.tablePage=Math.min(Math.max(0,model.tablePage||0),pages-1);
  el("pager").hidden=pages===1;text("pageNumber",(model.tablePage+1)+" / "+pages);
  el("prevPage").disabled=model.tablePage===0;el("nextPage").disabled=model.tablePage===pages-1;
  for(const {g,i,p} of items.slice(model.tablePage*150,(model.tablePage+1)*150)){
    const tr=node("tr");tr.tabIndex=0;
    if(model.selected.has(p.record_id))tr.className="chosen";
    for(const [j,v] of [groupName(g,i),p.pid,p.die_x,p.die_y,pretty(p.value),g.common.unit,p.status,g.members[p.rownum].name,p.source_cell].entries()){
      const td=node("td",v??"—");if(j===6)td.className=p.status.toLowerCase();tr.append(td);
    }
    tr.onclick=e=>selectedIds([p.record_id],e);tr.onkeydown=e=>{if(e.key==="Enter")tr.click();};body.append(tr);
  }
  text("rowCount",items.length+" readings"+(model.selected.size?" · Selection active":""));
  el("resetSelection").hidden=!model.selected.size;
  el("subset").hidden=!model.selected.size&&!model.subset;
  text("subset",model.subset?"Return to Full Dataset":"Analyze Selection");
}
const config={displaylogo:false,responsive:true,doubleClick:false,showAxisRangeEntryBoxes:false,
  modeBarButtonsToRemove:["autoScale2d","lasso2d","toImage"]};
const axis={gridcolor:"#e0e9ec",zeroline:false,automargin:true,fixedrange:false,tickfont:{size:10}};
const probabilityFrame={showline:true,mirror:true,linecolor:"#8aa0ad",linewidth:1};
function baseLayout(){
  return {height:310,margin:{l:42,r:18,t:12,b:42},font:{family:"Segoe UI, Microsoft YaHei UI, sans-serif",size:11,color:"#476574"},
    paper_bgcolor:"#ffffff",plot_bgcolor:"#ffffff",dragmode:"select",hovermode:"closest",
    showlegend:false,selectdirection:"any",
    uirevision:JSON.stringify(model.groups.map(g=>[g.run,g.rows||[g.row],g.unit]))};
}
function events(div){
  enableSelection(div);
  div.removeAllListeners("plotly_click");
  div.on("plotly_click",e=>{
    if(div._fullLayout.dragmode==="select")return;
    const ids=new Set();
    for(const p of e.points||[])for(const id of p.customdata?.ids||[])ids.add(id);
    choosePoints(ids,e.event);
  });
  div.removeAllListeners("plotly_relayout");
  div.on("plotly_relayout",changes=>{
    requestAnimationFrame(()=>paintSelection(div));
    syncXAxisTicks(div,changes).catch(error=>issue(error.message));
  });
}
function idsFor(p){return {ids:[p.record_id]};}
function range(values,padding=.06){
  if(!values.length)return [0,1];
  let lo=Infinity,hi=-Infinity;
  for(const v of values){lo=Math.min(lo,v);hi=Math.max(hi,v);}
  const d=hi-lo||Math.abs(lo)*.01||1;
  return [lo-d*padding,hi+d*padding];
}
function plotAxis(layout,i,n){
  const suffix=i?String(i+1):"", x="x"+suffix,y="y"+suffix;
  layout["xaxis"+suffix]={...axis,domain:[i/n+.035/n,(i+1)/n-.035/n],anchor:y};
  layout["yaxis"+suffix]={...axis,anchor:x};
  return {x,y,xaxis:layout["xaxis"+suffix],yaxis:layout["yaxis"+suffix]};
}
function pointTrace(points, x,y, axisRef, marker,hover){
  return {type:"scatter",mode:"markers",x,y,xaxis:axisRef.x,yaxis:axisRef.y,
    marker,customdata:points.map(p=>p.ids?{ids:p.ids}:idsFor(p)),text:hover,
    hovertemplate:"%{text}<extra></extra>",showlegend:false};
}
function escaped(v){return String(v??"").replace(/[&<>]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;"}[c]));}
function mergedDiePoints(group){
  const dies=new Map();
  const memberCount=Object.keys(group.members).length;
  for(const p of group.points){
    if(p.die_x===null||p.die_y===null)continue;
    const key=p.die_x+","+p.die_y;
    if(!dies.has(key))dies.set(key,{die_x:p.die_x,die_y:p.die_y,ids:[],rows:new Set(),fail:0,unknown:0});
    const d=dies.get(key);
    d.ids.push(p.record_id);d.rows.add(p.rownum);
    if(p.status==="Fail")d.fail++;
    if(p.status==="Unknown")d.unknown++;
  }
  return Array.from(dies.values(),d=>{
    let status="Pass";
    if(d.fail)status="Fail";
    else if(d.unknown||d.rows.size<memberCount)status="Unknown";
    return {die_x:d.die_x,die_y:d.die_y,ids:d.ids,status,
      detail:"Merged "+d.rows.size+" / "+memberCount+" member metrics, "+d.fail+" failed readings"};
  });
}
async function render(){
  if(!model.result)return;
  const {groups,dies}=model.result;const mode=el("mapMode").value;
  const maps=[],prob=[],ml=baseLayout(),pl=baseLayout();
  const allPoints=groups.flatMap(g=>g.points);
  const positioned=allPoints.filter(p=>p.die_x!==null&&p.die_y!==null);
  const xr=range(positioned.map(p=>p.die_x),.1),yr=range(positioned.map(p=>p.die_y),.1);
  const pooled=groups.every(g=>g.common.curve)&&!model.groups.some(g=>g.comparison);
  const panels=mode==="summary"?groups.filter((g,i)=>groups.findIndex(h=>h.common.revision_id===g.common.revision_id)===i):pooled?[groups[model.active]]:groups;
  const actualUnits=groups.map(g=>g.common.unit);
  const joined=(pooled||groups.every((_,i)=>model.groups[i]?.matched))&&actualUnits.every(u=>sameDimension(u,actualUnits[0]));
  const canonical=(v,i)=>Number(convert(v,actualUnits[i],actualUnits[0]));
  const allVals=joined?groups.flatMap((g,i)=>g.points.filter(p=>p.value!==null).map(p=>canonical(p.value,i))):[];
  const shared=range(allVals,0);
  if(shared[0]===shared[1])shared[1]+=1;
  ml.annotations=[];pl.annotations=[];
  const mergeNotes=[];
  function title(layout,a,str){layout.annotations.push({x:.5,y:1.08,xref:a.x+" domain",yref:"paper",text:str,showarrow:false});}
  panels.forEach((g,i)=>{
    const a=plotAxis(ml,i,panels.length);
    Object.assign(a.xaxis,{range:xr,title:{text:"Die X"},dtick:1,constrain:"domain"});
    Object.assign(a.yaxis,{range:yr,title:{text:i?"":"Die Y"},dtick:1,scaleanchor:a.x,scaleratio:1,constrain:"domain"});
    let pts=mode==="summary"?dies.filter(d=>d.run===g.common.revision_id).map(d=>({...d,die_x:d.x,die_y:d.y})):g.points;
    const config=model.groups[g.group];
    const merged=mode!=="summary"&&config.rows&&mapMember(config)==="merged";
    if(config.rows&&mode!=="summary"){
      if(merged){
        pts=mergedDiePoints(g);
        const count=status=>pts.filter(p=>p.status===status).length;
        mergeNotes.push(groupName(g,g.group)+" · Merged die status: Fail "+count("Fail")+" / Pass "+count("Pass")+" / Unknown "+count("Unknown"));
      }else pts=pts.filter(p=>p.rownum===mapMember(config));
    }
    pts=pts.filter(p=>p.die_x!==null&&p.die_y!==null&&(!el("failOnly").checked||p.status==="Fail"));
    const vals=g.points.filter(p=>p.value!==null).map(p=>Number(p.value));
    const bounds=joined?shared:range(vals,0);
    const size=Math.max(4,Math.min(24,(el("map").clientWidth/panels.length-48)/Math.max(1,xr[1]-xr[0]),245/Math.max(1,yr[1]-yr[0]))*.89);
    const color=pts.map(p=>{
      if(merged||mode!=="value")return colors[p.status];
      if(p.value===null)return "#aab4b9";
      const v=joined?canonical(p.value,g.group):Number(p.value);
      return plotColor((v-bounds[0])/(bounds[1]-bounds[0]||1));
    });
    const tr=pointTrace(pts,pts.map(p=>p.die_x),pts.map(p=>p.die_y),a,
      {symbol:"square",size,color,line:{width:.4,color:"#568494"}},
      pts.map(p=>escaped(p.pid||"Die")+" ("+p.die_x+", "+p.die_y+")<br>"+(p.value!=null?pretty(p.value)+" "+escaped(g.common.unit)+" · ":"")+p.status+(p.detail?"<br>"+p.detail:"")));
    maps.push(tr);
    if(panels.length>1)title(ml,a,String.fromCharCode(65+g.group)+" · "+escaped(g.common.wafer_id));
  });
  const panelUnits=[];
  const probPanels=actualUnits.map(u=>{
    const existing=(pooled||joined)?panelUnits.findIndex(base=>sameDimension(u,base)):-1;
    if(existing>=0)return existing;
    panelUnits.push(u);return panelUnits.length-1;
  });
  const panelCount=panelUnits.length;
  pl.uirevision+=JSON.stringify(probPanels);
  if(pooled||(joined&&groups.length>1)){
    pl.showlegend=true;pl.legend={orientation:"h",y:-.23};pl.height=370;pl.margin.b=78;
  }
  const axes=[],zExtent=panelUnits.map(()=>3.3);
  groups.forEach((g,i)=>{
    const panel=probPanels[i],unit=panelUnits[panel];
    const a=axes[panel]??(axes[panel]=plotAxis(pl,panel,panelCount));
    const pts=g.points.filter(p=>p.z!==undefined);
    if(g.common.curve)pts.sort((a,b)=>a.rank-b.rank);
    const xs=pts.map(p=>Number(convert(p.value,g.common.unit,unit)));
    Object.assign(a.xaxis,probabilityFrame,{title:{text:escaped(unit)}});
    Object.assign(a.yaxis,probabilityFrame,{range:[-3.3,3.3],tickvals:[-3.09,-2.326,-1.282,0,1.282,2.326,3.09],
      ticktext:["0.1%","1%","10%","50%","90%","99%","99.9%"],title:{text:i&&!joined?"":"Cumulative Probability"}});
    if(!pooled&&!joined&&groups.length>1)title(pl,a,String.fromCharCode(65+i));
    const lineColor=palette[i%palette.length];
    const tr=pointTrace(pts,xs,pts.map(p=>p.z),a,{
      size:el("pointSize").valueAsNumber,color:lineColor,symbol:"circle",
      line:{color:pts.map(p=>p.status==="Fail"?colors.Fail:"rgba(0,0,0,0)"),width:1}},
      pts.map(p=>escaped(g.members[p.rownum].name)+"<br>"+escaped(p.pid)+" · "+pretty(p.value)+" "+escaped(g.common.unit)+"<br>Rank "+p.rank+" · "+p.status));
    tr.name=escaped(groupName(g,i))+" ("+pts.length+")";tr.showlegend=pl.showlegend;
    if(g.common.curve){
      tr.mode="lines+markers";tr.line={color:lineColor,width:1.4,dash:["solid","dash","dot"][Math.floor(i/7)]};
      if(pts.length>3000)tr.type="scattergl";
      zExtent[panel]=Math.max(zExtent[panel],Math.abs(pts[0]?.z||0)+.1);
      a.yaxis.range=[-zExtent[panel],zExtent[panel]];
    }
    prob.push(tr);
  });
  if(panels.length>1)ml.margin.t=32;
  if(panelCount>1)pl.margin.t=32;
  table();
  const f=allPoints.filter(p=>p.status==="Fail").length,d=dies.filter(p=>p.status==="Fail").length;
  const count=s=>allPoints.filter(p=>p.status===s).length;
  const extent=pooled?"Current curve · "+model.groups[model.active].curve:groups.map((g,i)=>String.fromCharCode(65+i)+" "+pretty(g.stats.min)+" – "+pretty(g.stats.max)+" "+g.common.unit).join(" / ");
  el("mapMode").options[0].textContent=mergeNotes.length?"Value / Merged Status":"Measured Value";
  text("mapNote",mergeNotes.length?mergeNotes.join(" / "):(mode==="value"?"Light → Dark "+extent+" | ":"")+"Fail "+f+" readings / "+d+" dies  Pass "+count("Pass")+"  Unknown "+count("Unknown"));
  text("probNote",groups.map((g,i)=>groupName(g,i)+" median "+pretty(g.stats.median)+" "+g.common.unit).join("  /  "));
  const legend=el("groupRules");legend.replaceChildren();legend.hidden=groups.length<2;
  if(groups.length>1)groups.forEach((g,i)=>{
    const c=g.common,low=c.low_limit||"−∞",high=c.high_limit||"+∞";
    const mode=model.groups[i]?.linked?"Synced":"Independent";
    legend.append(node("p",groupName(g,i)+" "+c.wafer_id+" / "+(c.run_postfix||"First run")+" "+(c.curve?Object.keys(g.members).length+" metrics":c.raw_parameter)+" ["+
      low+", "+high+"] "+c.unit+" · "+mode+" · Fail "+(g.counts.Fail||0)+" / "+g.points.length));
  });
  text("pointCount",allPoints.filter(p=>p.rank!==undefined).length+" points");
  prepareXAxes(el("map"),ml);
  prepareXAxes(el("prob"),pl);
  await Promise.all([Plotly.react(el("map"),maps,ml,config),Plotly.react(el("prob"),prob,pl,config)]);
  events(el("map"));events(el("prob"));
}
function plotColor(ratio){
  const t=Math.max(0,Math.min(1,ratio));
  const j=gradient.findIndex(v=>v[0]>=t);
  if(j<=0)return gradient[0][1];
  const [a,lo]=gradient[j-1],[b,hi]=gradient[j],f=(t-a)/(b-a);
  const rgb=[1,3,5].map(i=>Math.round(parseInt(lo.slice(i,i+2),16)*(1-f)+parseInt(hi.slice(i,i+2),16)*f));
  return "rgb("+rgb.join(",")+")";
}
