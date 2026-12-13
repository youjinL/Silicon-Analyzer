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
const probabilityView={hidden:new Set(),scope:null,reset:0};
const gradient = [[0,"#d0e9e6"],[.35,"#82c6c1"],[.65,"#418c9a"],[1,"#184c68"]];

const catalogPath = r => [r.project,r.lot,r.wafer,r.test_type];
const runName = r => (r.postfix||"First run")+(r.version>1?" · v"+r.version:"");
const label = r => r.wafer+" / "+runName(r);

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
  if(!model.params.has(run)){
    const list=await (await api("/api/parameters/"+run)).json(),counts=new Map();
    for(const p of list)counts.set(p.name,(counts.get(p.name)||0)+1);
    for(const p of list)p.duplicate=counts.get(p.name)>1;
    model.params.set(run,list);
  }
  return model.params.get(run);
}
const collapsedBranches=new Set();
function drawTree(){
  const tree=el("tree");tree.replaceChildren();
  const q=el("findRun").value.trim().toLowerCase();
  const branches=new Map();
  for(const r of model.runs){
    if(r.version!==r.latest&&current()?.run!==r.id)continue;
    const path=catalogPath(r),run=runName(r);
    if(![...path,run].join(" ").toLowerCase().includes(q))continue;
    let parent=tree;
    for(const [i,name] of path.entries()){
      const key=JSON.stringify(path.slice(0,i+1));
      let branch=branches.get(key);
      if(!branch){
        branch=node("details");branch.open=Boolean(q)||!collapsedBranches.has(key);
        branch.append(node("summary",name));
        branch.ontoggle=()=>{
          if(q||!branch.isConnected)return;
          if(branch.open)collapsedBranches.delete(key);else collapsedBranches.add(key);
        };
        parent.append(branch);branches.set(key,branch);
      }
      parent=branch;
    }
    const active=current()?.run===r.id,b=node("button",run,"run"+(active?" active":""));
    b.setAttribute("aria-label",[...path,run].join(" / "));
    if(active)b.setAttribute("aria-current","true");
    b.onclick=report(()=>openRun(r.id));
    const row=node("div",undefined,"run-row"),rename=node("button","✎","rename-run");
    rename.title="Rename "+run;
    rename.setAttribute("aria-label",rename.title);
    rename.onclick=report(async()=>{
      const name=prompt("Rename run",r.postfix||"First run")?.trim();
      if(!name||name===(r.postfix||"First run"))return;
      const result=await (await post("/api/runs/"+r.run+"/rename",{name})).json();
      for(const revision of model.runs)if(revision.run===r.run)revision.postfix=result.postfix;
      if(current()){
        controls();
        if(model.groups.some(g=>source(g.run)?.run===r.run))await refresh();
      }else drawTree();
    });
    row.append(b,rename);parent.append(row);
  }
  if(!tree.childElementCount)tree.append(node("small","No matching wafers"));
}
function resetComparison(){
  for(const g of model.groups){g.matched=false;g.linked=false;delete g.verification;}
}
function group(run,p){
  return {run,row:p.rownum,unit:unitKey(p.unit)==="Hz"?"MHz":p.unit,low:"",high:"",linked:false,matched:false};
}
async function openRun(id){
  const epoch=++model.catalogEpoch;
  const list=await parameters(id);
  if(epoch!==model.catalogEpoch)return;
  const p=list.find(v=>v.attrs.kind?.toLowerCase()==="measure")||list[0];
  if(!p)throw Error("This run has no metrics.");
  probabilityView.hidden.clear();el("exportScope").value="details";
  model.groups=[group(id,p)];model.active=0;model.selected.clear();model.subset=null;
  el("distribution").value="all";el("mapMode").value="value";el("findMetric").value="";
  controls();await refresh();
}
async function library(prefer){
  model.runs=await (await api("/api/catalog")).json();drawTree();
  clearHistory();
  if(model.runs.length)await openRun(prefer||model.runs.find(r=>r.latest===r.version).id);
  else{
    model.groups=[];model.result=null;el("groupnav").hidden=true;model.selected.clear();model.subset=null;model.version++;
    for(const id of ["groupnav","groupRules","metric","unit","rows","probNote","rowCount","pointCount","update"])el(id).replaceChildren();
    for(const id of ["map","prob","boxPlot"])if(el(id).data)Plotly.purge(el(id));
    markHoveredReading(null);
    for(const id of ["chooseMetrics","deleteWafer","addGroup","curves"])el(id).disabled=true;
    for(const id of ["pager","subset","resetSelection","observation","rulesPanel"])el(id).hidden=true;
    el("mapHover").hidden=true;text("mapHover","");
    text("probHover","");text("boxHover","");probabilityView.hidden.clear();
    document.querySelector(".overview").hidden=true;
    text("colorKey","");el("empty").hidden=false;text("empty","Import a CSV or XLSX file to start an analysis.");
    text("path","Data Catalog");text("source","Import a CSV or XLSX file to see wafers.");setReady(false);
  }
}
function populate(sel,list,q,selected){
  sel.replaceChildren();
  const term=q.trim().toLowerCase();
  const options=document.createDocumentFragment();
  for(const p of list){
    if(term && ![p.name,...Object.values(p.attrs)].join(" ").toLowerCase().includes(term) && p.rownum!==selected)continue;
    options.append(new Option(p.name+"  ·  "+(p.unit||"No unit")+"  ["+p.rownum+"]",p.rownum));
  }
  sel.append(options);
  if(selected!==undefined)sel.value=selected;
}
function metricMatches(item,pattern){
  return pattern.test(item.name)||Object.entries(item.attrs||{}).some(([k,v])=>pattern.test(v)||pattern.test(k+"="+v));
}
function controls(){
  const g=current(),r=source(g.run),p=metric(g);
  for(const id of ["chooseMetrics","deleteWafer","addGroup","curves"])el(id).disabled=false;
  text("chooseMetrics","Select Metrics ("+model.groups.length+" / 20)");
  text("path",[...catalogPath(r),runName(r)].join("   /   "));
  text("source",r.file+" · "+r.n.toLocaleString("en-US")+" metrics · "+r.dies+" PIDs");
  const nav=el("groupnav");nav.replaceChildren();
  model.groups.forEach((item,i)=>{
    const itemName=item.curve||metric(item).name;
    const sameName=model.groups.some((other,j)=>j!==i&&(other.curve||metric(other).name)===itemName);
    const name=String.fromCharCode(65+i)+(sameName?" ["+item.row+"] ":"  ")+itemName+(sameName?" · "+label(source(item.run)):"");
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
        if(!i||model.groups.filter(v=>v.matched).length<2)resetComparison();
        model.selected.clear();el("findMetric").value="";controls();await refresh();
      });
      chip.append(close);
    }
    nav.append(chip);
  });
  nav.hidden=model.groups.length<2;
  el("addGroup").disabled=model.groups.length>=20;
  text("metricLabel",g.rows?"Wafer Map Metric":"Current Metric");
  fillMapChoices();
  el("unit").replaceChildren();
  const units=unitChoices(p.unit);
  for(const u of units)option(el("unit"),u,u||"No unit");
  el("unit").value=units.find(u=>unitKey(u)===unitKey(g.unit));
  el("low").value=g.low;el("high").value=g.high;
  el("syncLabel").hidden=model.groups.filter(v=>v.matched).length<2 || !g.matched;
  el("sync").checked=g.linked;
  drawTree();
}
function setReady(ready){
  model.ready=ready;el("download").disabled=!ready;el("saveView").disabled=!ready;
  updateHideButton();
  for(const id of ["undo","redo","subset","restoreHidden","distribution","mapMode","legendPosition","exportScope"])
    el(id).disabled=!ready;
  if(ready){model.editError=false;updateCounts();recordState();syncHistory();}
}
function settings(){return {groups:model.groups.map(g=>({...g})),rerank:reranking(),subset:model.subset};}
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
    probabilityView.hidden=new Set([...probabilityView.hidden].filter(id=>allowed.has(id)));
    await render();
    if(version===model.version){setReady(true);text("update","Up to date");issue("");}
  }catch(e){
    if(version!==model.version)return;
    model.editError=!!journal.current;syncHistory();text("update","Not applied · previous result");issue(e.message);
  }
}
function limits(){
  const g=current();if(!g)return;
  if(el("mapMode").value==="value")el("mapMode").value="status";
  for(const field of ["low","high"])g[field]=el(field).value.trim();
  queue();
  if(g.linked)for(const other of model.groups.filter(v=>v!==g&&v.linked)){
    for(const field of ["low","high"]){
      try{other[field]=convert(g[field],g.unit,other.unit);}
      catch{return;} // The queued request validates incomplete edits and blocks export.
    }
  }
}
function pretty(x){return x===null||x===undefined?"—":Number(x).toLocaleString("en-US",{maximumSignificantDigits:8});}
function selectedIds(ids,event){choosePoints(new Set(ids),event);}
function visibleRows(scope="details"){
  if(!model.result)return [];
  return model.result.groups.flatMap((g,i)=>g.points.filter(p=>
    included(p,scope)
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
    for(const [j,v] of [groupName(g,i),p.pid,p.die_x,p.die_y,pretty(p.value),g.common.unit,p.status,p.quality,p.reason||"—",g.members[p.rownum].name,p.source_cell].entries()){
      const td=node("td",v??"—");if(j===6)td.className=p.status.toLowerCase();tr.append(td);
    }
    tr.onclick=e=>selectedIds([p.record_id],e);tr.onkeydown=e=>{if(e.key==="Enter")tr.click();};body.append(tr);
  }
  text("rowCount",items.length+(items.length===1?" reading":" readings")+(model.selected.size?" · Selection active":""));
  el("resetSelection").hidden=!model.selected.size;
  el("subset").hidden=!model.selected.size&&!model.subset;
  if(model.ready)updateCounts();
  text("subset",model.subset?"Return to Full Dataset":"Analyze Selection");
}
const config={displaylogo:false,responsive:true,doubleClick:false,showAxisRangeEntryBoxes:false};
let mapReset=0;
const mapConfig={...config,responsive:false,modeBarButtons:[["select2d",{
  name:"Reset axes",icon:Plotly.Icons.home,click:report(async()=>{if(model.ready){mapReset++;await render();}})
}]]};
const probabilityConfig={...config,responsive:false,displayModeBar:true,modeBarButtons:[["zoom2d","pan2d","select2d",{
  name:"Reset axes",icon:Plotly.Icons.home,click:()=>report(resetProbability)()
}]]};
const axis={gridcolor:"#e0e9ec",zeroline:false,automargin:true,fixedrange:false,tickfont:{size:10}};
const probabilityFrame={showline:true,mirror:true,linecolor:"#8aa0ad",linewidth:1};
function baseLayout(){
  return {autosize:true,margin:{l:36,r:8,t:8,b:32},font:{family:"Segoe UI, Microsoft YaHei UI, sans-serif",size:11,color:"#476574"},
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
    if(div.id==="map")fitDieMarkers(div).catch(error=>issue(error.message));
    else markHoveredReading(null);
    requestAnimationFrame(()=>paintSelection(div));
    if(div.id!=="boxPlot")syncXAxisTicks(div,changes).catch(error=>issue(error.message));
  });
  if(div.id==="prob"||div.id==="boxPlot"){
    const isProb=div.id==="prob",readout=isProb?"probHover":"boxHover";
    div.removeAllListeners("plotly_hover");div.removeAllListeners("plotly_unhover");
    div.on("plotly_hover",e=>{
      const p=e.points?.[0];
      text(readout,p?.data.text?.[p.pointNumber]||"");
      markHoveredReading(p);
    });
    div.on("plotly_unhover",()=>{text(readout,"");markHoveredReading(null);});
    div.removeAllListeners("plotly_restyle");
    div.on("plotly_restyle",()=>{markHoveredReading(null);paintSelection(div);updateHideButton();});
  }
  if(div.id==="map"){
    div.removeAllListeners("plotly_hover");div.removeAllListeners("plotly_unhover");
    div.on("plotly_hover",e=>{
      const point=e.points?.[0];
      text("mapHover",point?.data.hoverinfo==="none"?point.data.text[point.pointNumber]:"");
    });
    div.on("plotly_unhover",()=>text("mapHover",""));
  }
}
function idsFor(p){return {ids:[p.record_id]};}
function range(values,margin=0){
  if(!values.length)return [0,1];
  let lo=Infinity,hi=-Infinity;
  for(const v of values){lo=Math.min(lo,v);hi=Math.max(hi,v);}
  return [lo-margin,hi+margin];
}
async function fitDieMarkers(plot){
  // Read the resolved square-grid pitch after Plotly applies its axis constraints.
  const indices=[],sizes=[];
  for(const [i,trace] of plot.data.entries()){
    const axes=tracePixels(plot,trace);
    if(!axes)continue;
    const pitch=axis=>axis._length/Math.abs(axis.range[1]-axis.range[0]);
    const size=Math.max(1,Math.floor(.90*Math.min(pitch(axes.x),pitch(axes.y))));
    if(Number.isFinite(size)&&size!==trace.marker.size){indices.push(i);sizes.push(size);}
  }
  if(indices.length){
    await Plotly.restyle(plot,{"marker.size":sizes},indices);
    paintSelection(plot);
  }
}
function plotAxis(layout,i,n){
  const suffix=i?String(i+1):"", x="x"+suffix,y="y"+suffix;
  layout["xaxis"+suffix]={...axis,domain:[i/n+.035/n,(i+1)/n-.035/n],anchor:y};
  layout["yaxis"+suffix]={...axis,anchor:x};
  return {x,y,xaxis:layout["xaxis"+suffix],yaxis:layout["yaxis"+suffix]};
}
// Choose the grid that gives the limiting wafer dimension the most pixels.
function waferDomains(count,width,height,layout){
  const w=Math.max(1,width-layout.margin.l-layout.margin.r);
  const h=Math.max(1,height-layout.margin.t-layout.margin.b);
  let best=-1,grid;
  for(let cols=1;cols<=count;cols++){
    const rows=Math.ceil(count/cols);
    const gapX=Math.min(32,w/cols*.3),gapY=Math.min(54,h/rows*.4);
    const tileW=(w-(cols-1)*gapX)/cols,tileH=(h-(rows-1)*gapY)/rows;
    const size=Math.min(tileW/layout.meta.waferAspect,tileH);
    if(size>best){best=size;grid={cols,gapX,gapY,tileW,tileH};}
  }
  const {cols,gapX,gapY,tileW,tileH}=grid;
  return Array.from({length:count},(_,i)=>{
    const left=(i%cols)*(tileW+gapX),top=Math.floor(i/cols)*(tileH+gapY);
    return {x:[left/w,Math.min(1,(left+tileW)/w)],y:[Math.max(0,1-(top+tileH)/h),1-top/h]};
  });
}
function pointTrace(points, x,y, axisRef, marker,hover){
  return {type:"scatter",mode:"markers",x,y,xaxis:axisRef.x,yaxis:axisRef.y,
    marker,customdata:points.map(p=>p.ids?{ids:p.ids}:idsFor(p)),text:hover,
    hovertemplate:"%{text}<extra></extra>",showlegend:false};
}
function escaped(v){return String(v??"").replace(/[&<>]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;"}[c]));}
function mergedDiePoints(group){
  return group.dies.map(d=>({...d,die_x:d.x,die_y:d.y,
    detail:d.present+" / "+d.expected+" members · "+d.failed+" failed readings "+d.reason}));
}
// A map cell is a physical die. Keep each PID's source IDs for drill-down.
function observationCells(points,groupDies){
  const decisions=new Map(groupDies.map(d=>[d.x+","+d.y,d]));
  const positions=new Map();
  for(const point of points){
    const key=point.die_x+","+point.die_y;
    if(!positions.has(key))positions.set(key,[]);
    positions.get(key).push(point);
  }
  return Array.from(positions.values(),items=>{
    if(items.length===1)return items[0];
    const values=items.filter(p=>p.value!==null);
    const value=values.length?values.reduce((mean,p)=>mean+Number(p.value)/values.length,0):null;
    const die=decisions.get(items[0].die_x+","+items[0].die_y);
    const status=die?.status??(items.some(p=>p.status==="Fail")?"Fail":items.every(p=>p.status==="Pass")?"Pass":"Unknown");
    return {die_x:items[0].die_x,die_y:items[0].die_y,ids:items.map(p=>p.record_id),status,value,reason:die?.reason,
      detail:items.length+" PIDs · mean of "+values.length+" valid readings"};
  });
}
async function render(){
  if(!model.result)return;
  const {groups,dies}=model.result;const mode=el("mapMode").value;
  const maps=[],prob=[],ml=baseLayout(),pl=baseLayout(),scales=[];
  pl.shapes=[];
  ml.uirevision+=":"+mapReset;
  const allPoints=groups.flatMap(g=>g.points);
  const positioned=allPoints.filter(p=>p.die_x!==null&&p.die_y!==null);
  const xr=range(positioned.map(p=>p.die_x),.55),yr=range(positioned.map(p=>p.die_y),.55);
  const pooled=groups.every(g=>g.common.curve)&&!model.groups.some(g=>g.comparison);
  const panels=mode==="summary"?groups.filter((g,i)=>groups.findIndex(h=>h.common.revision_id===g.common.revision_id)===i):pooled?[groups[model.active]]:groups;
  ml.meta={waferAspect:(xr[1]-xr[0])/(yr[1]-yr[0])};
  if(panels.length>1)ml.margin.t=26;
  figures.style.setProperty("--map-aspect",String(panels.length*ml.meta.waferAspect));
  const domains=waferDomains(panels.length,el("map").clientWidth,el("map").clientHeight,ml);
  const actualUnits=groups.map(g=>g.common.unit);
  const joined=(pooled||groups.every((_,i)=>model.groups[i]?.matched))&&actualUnits.every(u=>sameDimension(u,actualUnits[0]));
  const canonical=(v,i)=>Number(convert(v,actualUnits[i],actualUnits[0]));
  const allVals=joined?groups.flatMap((g,i)=>g.points.filter(p=>p.value!==null).map(p=>canonical(p.value,i))):[];
  const shared=range(allVals);

  ml.annotations=[];pl.annotations=[];
  let hasMergedMap=false;
  let hasRetests=false;
  function title(layout,a,str){layout.annotations.push({x:.5,y:1.08,xref:a.x+" domain",yref:"paper",text:str,showarrow:false});}
  panels.forEach((g,i)=>{
    const a=plotAxis(ml,i,panels.length);
    a.xaxis.domain=domains[i].x;a.yaxis.domain=domains[i].y;
    Object.assign(a.xaxis,{range:xr,title:{text:"Die X",standoff:2},dtick:1,constrain:"domain",fixedrange:true});
    Object.assign(a.yaxis,{range:yr,title:{text:i?"":"Die Y",standoff:2},dtick:1,scaleanchor:a.x,scaleratio:1,constrain:"domain",fixedrange:true});
    let pts=mode==="summary"?mergedDiePoints({dies:dies.filter(d=>d.run===g.common.revision_id)}):g.points;
    const config=model.groups[g.group];
    const merged=mode!=="summary"&&config.rows&&mapMember(config)==="merged";
    if(config.rows&&mode!=="summary"){
      if(merged){
        pts=mergedDiePoints(g);
        hasMergedMap=true;
      }else pts=pts.filter(p=>p.rownum===mapMember(config));
    }
    pts=pts.filter(p=>p.die_x!==null&&p.die_y!==null&&(!failsOnly()||p.status==="Fail"));
    if(!merged&&mode!=="summary"){
      pts=observationCells(pts,config.rows?.length>1?[]:g.dies);
      if(pts.some(p=>p.ids))hasRetests=true;
    }
    const vals=g.points.filter(p=>p.value!==null).map(p=>Number(p.value));
    const bounds=joined?shared:range(vals);
    if(!merged&&mode==="value"&&vals.length&&(!joined||!scales.length)){
      scales.push({bounds,unit:joined?actualUnits[0]:g.common.unit,group:joined?"":String.fromCharCode(65+g.group)});
    }
    const color=pts.map(p=>{
      if(merged||mode!=="value")return colors[p.status];
      if(p.value===null)return "#aab4b9";
      const v=joined?canonical(p.value,g.group):Number(p.value);
      return plotColor((v-bounds[0])/(bounds[1]-bounds[0]||1));
    });
    const tr=pointTrace(pts,pts.map(p=>p.die_x),pts.map(p=>p.die_y),a,
      {symbol:"square",color,line:{width:.4,color:"#568494"}},
      pts.map(p=>escaped(p.pid||"Die")+" ("+p.die_x+", "+p.die_y+")<br>"+(p.value!=null?pretty(p.value)+" "+escaped(g.common.unit)+" · ":"")+p.status+(p.reason?" · "+escaped(p.reason):"")+(p.detail?"<br>"+p.detail:"")));
    if(merged){
      delete tr.hovertemplate;
      tr.hoverinfo="none";
      tr.text=pts.map(p=>`Die (${p.die_x}, ${p.die_y}) · ${p.status} · ${p.detail}`);
    }
    if(pooled&&groups.length>1&&mode!=="summary"){
      // One map represents several curves. Link their readings by observation within this revision.
      const cellsByPid=new Map();
      const pointsById=new Map(g.points.map(p=>[p.record_id,p]));
      const cellIds=tr.customdata.map(cell=>new Set(cell.ids));
      tr.customdata.forEach((cell,index)=>{
        for(const id of cell.ids)cellsByPid.set(pointsById.get(id).pid,index);
      });
      for(const peer of groups){
        if(peer===g||peer.common.revision_id!==g.common.revision_id)continue;
        for(const p of peer.points){
          const index=cellsByPid.get(p.pid);
          if(index!==undefined&&(!failsOnly()||p.status==="Fail"))cellIds[index].add(p.record_id);
        }
      }
      tr.customdata=cellIds.map(ids=>({ids:[...ids]}));
    }
    maps.push(tr);
    if(panels.length>1)ml.annotations.push({x:.5,y:1,xref:a.x+" domain",yref:a.y+" domain",yanchor:"bottom",
      text:String.fromCharCode(65+g.group)+" · "+escaped(g.common.wafer_id),showarrow:false});
  });
  drawColorKey(scales,hasMergedMap);
  const panelUnits=[];
  const probPanels=actualUnits.map(u=>{
    const existing=(pooled||joined)?panelUnits.findIndex(base=>sameDimension(u,base)):-1;
    if(existing>=0)return existing;
    panelUnits.push(u);return panelUnits.length-1;
  });
  const panelCount=panelUnits.length;
  const scope=plotScope();
  document.querySelector(".plot-frame").style.minWidth=panelCount>1?(panelCount*243+36)+"px":"0";
  el("map").style.minHeight=panels.length>2?(Math.ceil(panels.length/2)*220)+"px":"240px";
  if(scope!==probabilityView.scope){
    probabilityView.hidden.clear();probabilityView.scope=scope;
  }
  pl.uirevision+=JSON.stringify([probPanels,probabilityView.reset]);
  pl.margin={l:52,r:10,t:12,b:28};
  pl.showlegend=true;
  const bottom=el("legendPosition").value==="bottom";
  pl.legend=bottom?{orientation:"h",x:0,y:-.14,yanchor:"top",maxheight:.22}:{x:1.02,y:1,xanchor:"left"};
  const boxCounts=panelUnits.map((_,panel)=>probPanels.filter(i=>i===panel).length);
  const boxLayout=baseLayout();
  boxLayout.uirevision+=JSON.stringify(probPanels);
  boxLayout.hoverdistance=10;
  boxLayout.margin={l:60,r:18,t:12,b:36};
  const rowHeight=Math.max(46,96/groups.length),axisGap=48;
  const boxArea=rowHeight*groups.length+axisGap*(panelCount-1);
  el("boxPlot").style.setProperty("--box-height",(boxArea+boxLayout.margin.t+boxLayout.margin.b)+"px");
  let panelTop=boxArea;
  const boxAxes=panelUnits.map((unit,panel)=>{
    const a=plotAxis(boxLayout,panel,panelCount);
    const panelBottom=Math.max(0,panelTop-rowHeight*boxCounts[panel]);
    Object.assign(a.xaxis,{domain:[0,1],title:{text:escaped(unit),standoff:2}});
    Object.assign(a.yaxis,{domain:[panelBottom/boxArea,panelTop/boxArea],type:"linear",range:[boxCounts[panel]-.5,-.5],fixedrange:true,
      tickmode:"array",tickvals:[],ticktext:[],showgrid:false});
    panelTop=panelBottom-axisGap;
    return a;
  });
  const boxes=[],boxPoints=[];
  const limitLines=new Set();boxLayout.shapes=[];
  const axes=[],zExtent=panelUnits.map(()=>3.3);
  groups.forEach((g,i)=>{
    const panel=probPanels[i],unit=panelUnits[panel];
    const a=axes[panel]??(axes[panel]=plotAxis(pl,panel,panelCount));
    if(panelCount>1)a.xaxis.domain=[(panel+.09)/panelCount,(panel+.94)/panelCount];
    const pts=g.points.filter(p=>p.z!==undefined&&!probabilityView.hidden.has(p.record_id)&&
      (!failsOnly()||p.status==="Fail"));
    if(g.common.curve)pts.sort((a,b)=>a.rank-b.rank);
    const xs=pts.map(p=>Number(convert(p.value,g.common.unit,unit)));
    Object.assign(a.xaxis,probabilityFrame,{title:{text:escaped(unit),standoff:2}});
    Object.assign(a.yaxis,probabilityFrame,{range:[-3.3,3.3],tickvals:[-3.09,-2.326,-1.282,0,1.282,2.326,3.09],
      ticktext:["0.1%","1%","10%","50%","90%","99%","99.9%"],title:{text:i&&!joined?"":"Cumulative Probability"}});
    if(!pooled&&!joined&&groups.length>1)title(pl,a,String.fromCharCode(65+i));
    const lineColor=palette[i%palette.length];
    const tr=pointTrace(pts,xs,pts.map(p=>p.z),a,{
      size:el("pointSize").valueAsNumber,color:lineColor,symbol:"circle",
      line:{color:pts.map(p=>p.status==="Fail"?colors.Fail:"rgba(0,0,0,0)"),width:1}},
      pts.map((p,j)=>["Die X "+(p.die_x??"—"),"Die Y "+(p.die_y??"—"),
        (pretty(xs[j])+" "+unit).trim(),g.members[p.rownum].name].join(" · ")));
    delete tr.hovertemplate;tr.hoverinfo="none";
    const name=g.common.curve||g.common.raw_parameter;
    const legendLimit=bottom?46:Math.max(12,Math.floor(el("prob").clientWidth*.30/6));
    tr.name=(groups.length>1?String.fromCharCode(65+i)+" · ":"")+escaped(name.length>legendLimit?name.slice(0,legendLimit-1)+"…":name)+" ("+pts.length+")";
    tr.showlegend=true;pl.legend.itemclick=false;pl.legend.itemdoubleclick=false;tr.legendgroup="group"+i;
    const box=boxAxes[panel],row=box.yaxis.tickvals.length;
    for(const [key,caption] of [["low_limit","LSL"],["high_limit","USL"]]){
      const raw=g.common[key];
      if(raw==null||raw==="")continue;
      const x=Number(convert(raw,g.common.unit,unit)),id=[panel,key,x].join("/");
      const line={type:"line",xref:a.x,yref:a.y+" domain",x0:x,x1:x,y0:0,y1:1,
        line:{color:colors.Fail,width:1.4,dash:"dash"}};
      if(!limitLines.has(id)){
        limitLines.add(id);
        pl.shapes.push(line);
        pl.annotations.push({text:caption+" "+pretty(x),showarrow:false,x,xref:a.x,y:.97,yref:a.y+" domain",
          xanchor:key==="low_limit"?"right":"left",yanchor:"top",bgcolor:"rgba(255,255,255,.92)",
          font:{size:10,color:colors.Fail}});
      }
      boxLayout.shapes.push({...line,xref:box.x,yref:box.y,y0:row-.45,y1:row+.45});
    }
    box.yaxis.tickvals.push(row);
    box.yaxis.ticktext.push(escaped(name.length>24?name.slice(0,23)+"…":name));
    boxes.push({type:"box",orientation:"h",x:xs,y0:row+.14,xaxis:box.x,yaxis:box.y,
      name:escaped(name),showlegend:false,width:.40,boxpoints:false,hoverinfo:"skip",
      line:{color:lineColor,width:1.4},marker:{color:lineColor}});
    // The strip uses the P-chart's exact x values and record order. Offset only the
    // categorical coordinate so tied measurements can be picked separately.
    boxPoints.push({type:pts.length>3000?"scattergl":"scatter",mode:"markers",x:xs,
      y:pts.map(p=>row-.29+((p.rank*.61803398875)%1)*.19),xaxis:box.x,yaxis:box.y,
      customdata:tr.customdata,text:tr.text,hoverinfo:"none",showlegend:false,
      marker:{size:4,color:lineColor,opacity:.8}});
    if(g.common.curve){
      tr.mode="lines+markers";tr.line={color:lineColor,width:1.4,dash:["solid","dash","dot"][Math.floor(i/7)]};
      if(pts.length>3000)tr.type="scattergl";
      zExtent[panel]=Math.max(zExtent[panel],Math.abs(pts[0]?.z||0)+.1);
      a.yaxis.range=[-zExtent[panel],zExtent[panel]];
    }
    prob.push(tr);
  });
  if(panelCount>1)pl.margin.t=32;
  table();
  el("mapMode").options[0].textContent=hasMergedMap?"Value / Merged Status":hasRetests?"Measured Value (retest mean)":"Measured Value";
  text("probNote",probabilityView.hidden.size?probabilityView.hidden.size+" hidden in distributions only · Original ranks retained":"");
  const legend=el("groupRules");legend.replaceChildren();el("rulesPanel").hidden=groups.length<2;
  if(groups.length>1)groups.forEach((g,i)=>{
    const c=g.common,low=c.low_limit||"−∞",high=c.high_limit||"+∞";
    const mode=model.groups[i]?.linked?"Synced":"Independent";
    legend.append(node("p",groupName(g,i)+" "+c.wafer_id+" / "+(c.run_postfix||"First run")+" "+(c.curve?Object.keys(g.members).length+" metrics":c.raw_parameter)+" ["+
      low+", "+high+"] "+c.unit+" · "+mode+" · "+(model.groups[i].verification||"Independent")+" · Fail "+(g.counts.Fail||0)+" / "+g.points.length));
  });

  el("mapHover").hidden=!hasMergedMap;text("mapHover","");
  text("probHover","");text("boxHover","");
  prepareXAxes(el("map"),ml);
  prepareXAxes(el("prob"),pl);
  await Promise.all([
    Plotly.react(el("map"),maps,ml,mapConfig),
    Plotly.react(el("prob"),prob,pl,probabilityConfig),
    Plotly.react(el("boxPlot"),boxPoints.concat(boxes),boxLayout,{...config,modeBarButtons:[["zoom2d","pan2d","select2d","resetScale2d"]]})
  ]);
  await fitDieMarkers(el("map"));
  events(el("map"));events(el("prob"));events(el("boxPlot"));
  markHoveredReading(null);
  updateObservationPicker();updateHideButton();recordState();
}
function plotColor(ratio){
  const t=Math.max(0,Math.min(1,ratio));
  const j=gradient.findIndex(v=>v[0]>=t);
  if(j<=0)return gradient[0][1];
  const [a,lo]=gradient[j-1],[b,hi]=gradient[j],f=(t-a)/(b-a);
  const rgb=[1,3,5].map(i=>Math.round(parseInt(lo.slice(i,i+2),16)*(1-f)+parseInt(hi.slice(i,i+2),16)*f));
  return "rgb("+rgb.join(",")+")";
}
