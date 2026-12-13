"use strict";

// The server supplies the same case-sensitive unit definitions used for classification.
const registry=JSON.parse(el("unitRegistry").textContent);
function unitKey(symbol){
  return Object.hasOwn(registry.aliases,symbol)?registry.aliases[symbol]:symbol;
}
function unitDef(symbol){
  const key=unitKey(symbol);
  return Object.hasOwn(registry.units,key)?registry.units[key]:null;
}
function sameDimension(a,b){
  return unitKey(a)===unitKey(b)||Boolean(unitDef(a)&&unitDef(a)[0]===unitDef(b)?.[0]);
}
function unitChoices(unit){
  return unitDef(unit)?Object.keys(registry.units).filter(u=>sameDimension(u,unit)):[unit];
}

// Unit compatibility permits a manual confirmation. It never grants one.
function comparisonPlan(base,a,p,baseType,peerType){
  const required=new Set(["kind","voltage","temperature"]);
  for(const type of [baseType,peerType]){
    if(type==="DFT DC Test"){required.add("pin");required.add("bias");}
    if(type==="DFT AC Test"){required.add("pattern");required.add("mode");}
    if(type==="DFT AC Test"||type==="DFT Chain Test")required.add("actual_speed");
  }
  const differences=[];
  const missing=v=>v==null||String(v).trim()==="";
  const check=(field,left,right)=>{
    if(missing(left)||missing(right)||left!==right)
      differences.push([field,missing(left)?"Unknown":left,missing(right)?"Unknown":right]);
  };
  const duplicate=a.duplicate||p.duplicate;
  const composite=base.customId||base.rows?.length>1||p.customId;
  if(duplicate||composite)
    differences.push(["Source rows",(base.rows||[a.rownum]).join(", "),(p.rows||[p.row]).join(", ")]);
  check("Test type",baseType,peerType);
  check("Definition",base.curve||a.name,p.name);
  const units=[a.unit,p.unit],unknown=[...new Set(units.filter(u=>!missing(u)&&!unitDef(u)))];
  let reason="";
  if(units.some(missing))reason="Missing unit";
  else if(unknown.length)reason=(unknown.length===1?"Unmapped unit":"Unmapped units")+" ("+unknown.join(", ")+")";
  else if(!sameDimension(...units))reason="Different units";
  if(reason)differences.push(["Unit",...units.map(u=>missing(u)?"Unknown":u)]);
  const keys=new Set([...required,...Object.keys(a.attrs),...Object.keys(p.attrs)]);
  if(!keys.has("design")&&!keys.has("cell"))check("Design / cell");
  for(const key of keys){
    if(["highl","lowl","_original_unit"].includes(key))continue;
    const label=key.replaceAll("_"," ").replace(/^./,c=>c.toUpperCase());
    check(label,a.attrs[key],p.attrs[key]);
  }
  const review=duplicate?"Duplicate name · Verify source rows":composite?"Verify all members":
    differences.some(([,left,right])=>left!==right)?"Different test conditions":"Missing test conditions";
  const status=reason?"ⓘ Separate panels · "+reason+(duplicate?" · Duplicate name":""):
    differences.length?"⚠ "+review:"✓ Compatible";
  return {status,canSync:!reason,differences,composite:!!composite};
}

// Shift the decimal point without a binary float round trip. Temperatures also need an offset.
function convert(value,from,to){
  if(value===""||unitKey(from)===unitKey(to))return value;
  if(!sameDimension(from,to))throw Error("Incompatible units.");
  const [,power,origin]=unitDef(from),[,other,target]=unitDef(to);
  const match=String(value).match(/^([+-]?)(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/i);
  if(!match||(!match[2]&&!match[3]))throw Error("Enter a finite limit before switching units.");
  const [,sign,whole,frac="",exp="0"]=match;
  let shift=Number(exp)+power-other-frac.length;
  if(Math.abs(shift)>10000)throw Error("Limit exponent is out of range.");
  let digits=BigInt(sign+whole+frac);
  if(origin!==target){
    const scale=Math.min(shift,-2);
    digits=digits*10n**BigInt(shift-scale)+(origin==="0"?-27315n:27315n)*10n**BigInt(-2-scale);
    shift=scale;
  }
  const raw=String(digits<0n?-digits:digits).padStart(1-shift,"0");
  const out=shift<0?(raw.slice(0,shift)+"."+raw.slice(shift)).replace(/\.?0+$/,""):raw+"0".repeat(shift);
  return digits===0n?"0":(digits<0n?"-":"")+out;
}

if(matchMedia("(max-width:850px)").matches){
  document.querySelector(".layout").classList.add("collapsed");
  el("toggleCatalog").setAttribute("aria-expanded","false");
}
const failsOnly=()=>el("distribution").value!=="all";
const reranking=()=>el("distribution").value==="rerank";
const plotScope=()=>JSON.stringify(model.groups.map(g=>[g.run,g.rows||g.row]));
function included(p,scope){
  const selected=model.selected.has(p.record_id),filtered=!failsOnly()||p.status==="Fail";
  switch(scope){
    case "details":return filtered&&(!model.selected.size||selected);
    case "selected":return selected;
    case "filtered":return filtered;
    case "displayed":return filtered&&p.rank!=null&&!probabilityView.hidden.has(p.record_id);
    case "hidden":return probabilityView.hidden.has(p.record_id);
    case "failed":return p.status==="Fail";
    case "all":return true;
    default:return false;
  }
}
const scopes={details:"Details",selected:"Selected",displayed:"Plotted",filtered:"Filtered",failed:"Failed",hidden:"Hidden",all:"Analysis dataset"};
function updateCounts(){
  const {groups,dies}=model.result;
  const totals=Object.fromEntries(Object.keys(scopes).map(key=>[key,0]));
  let unmapped=0,ranks=0,valid=0;
  for(const g of groups)for(const p of g.points){
    for(const key of Object.keys(scopes))if(included(p,key))totals[key]++;
    if(p.die_x==null||p.die_y==null)unmapped++;
    if(p.rank!=null)ranks++;
    if(p.value!=null)valid++;
  }
  const selector=el("exportScope"),last=selector.value||"details";
  selector.replaceChildren();
  for(const [key,label] of Object.entries(scopes))option(selector,key,label+" ("+totals[key]+")");
  selector.value=last;
  text("download","Export "+totals[last]);
  el("download").disabled=!model.ready||!totals[last];
  el("restoreHidden").hidden=!totals.hidden;
  text("restoreHidden","Show hidden ("+totals.hidden+")");
  text("scopeInfo",(model.subset?"Subset · ":"")+totals.all+" readings · "+totals.displayed+" plotted · "+
    totals.selected+" selected · "+totals.hidden+" hidden"+(unmapped?" · "+unmapped+" unmapped":""));
  const active=groups[model.active],combined=el("mapMode").value==="summary";
  const records=combined?dies.filter(d=>d.run===active.common.revision_id):active.dies;
  const stats=el("stats");
  stats.replaceChildren(node("strong",combined?"Run summary":groups.length>1?"Group "+String.fromCharCode(65+model.active):"Active metric"));
  stats.append(node("span",records.length+" dies"));
  const counts={Pass:0,Fail:0,Unknown:0};
  for(const d of records)counts[d.status]++;
  for(const status of Object.keys(counts)){
    const b=node("button",status+" "+counts[status],status.toLowerCase());
    b.disabled=!counts[status]||!model.ready;
    b.title="Select all readings from "+status+" dies";
    b.onclick=()=>{
      if(!model.ready)return;
      model.selected=new Set(records.filter(d=>d.status===status).flatMap(d=>d.ids));
      if(status!=="Fail"&&failsOnly()){
        el("distribution").value="all";report(refresh)();
      }else refreshSelection();
    };
    stats.append(b);
  }
  const evaluated=counts.Pass+counts.Fail;
  const yieldLabel=node("strong","Yield "+(evaluated?(100*counts.Pass/evaluated).toFixed(2)+"%":"—"));
  yieldLabel.title="Pass / (Pass + Fail) for mapped dies, before display filters";
  stats.append(yieldLabel);
  if(!combined)stats.append(node("span","Median "+pretty(active.stats.median)+" "+active.common.unit));
  stats.append(node("span",totals.failed+" failed readings · all groups"));
  document.querySelector(".overview").hidden=false;
  const msg=!totals.all?"No readings in this subset. Return to the full dataset.":
    !valid?"No valid values. Check the quality and reason columns.":
    ((!ranks&&reranking())||!totals.filtered)?"No failed readings. Check the limits or show all readings.":
    !totals.displayed?"No points to plot. Restore hidden readings or change the filter.":
    !totals.details?"Selection outside filter. Clear selection to see matching rows.":"";
  text("empty",msg);el("empty").hidden=!msg;
  text("pointCount",totals.displayed+" plotted · "+ranks+" ranked"+(groups.length>1?" across groups":""));
  el("subset").disabled=!model.ready||(!model.subset&&!totals.selected);
}
el("exportScope").onchange=()=>{updateCounts();recordState();};

// Save only settings and source IDs. Never copy Plotly objects or measurements into history.
const journal={back:[],forward:[],current:null};
function viewState(){
  return {...settings(),active:model.active,ids:[...model.selected],hidden:[...probabilityView.hidden],
    failOnly:failsOnly(),mapMode:el("mapMode").value,distribution:el("distribution").value,
    exportScope:el("exportScope").value,pointSize:el("pointSize").value,legend:el("legendPosition").value,version:2};
}
function syncHistory(){
  el("undo").disabled=!journal.back.length&&!model.editError;
  el("redo").disabled=!journal.forward.length||!!model.editError;
}
function clearHistory(){
  journal.back=[];journal.forward=[];journal.current=null;model.editError=false;syncHistory();
}
function recordState(){
  if(!model.ready||!model.groups.length)return;
  const value=JSON.stringify(viewState());
  if(value!==journal.current){
    if(journal.current)journal.back.push(journal.current);
    if(journal.back.length>40)journal.back.shift();
    journal.forward=[];journal.current=value;
  }
  syncHistory();
}
function applyView(view){
  model.groups=view.groups;model.active=Math.min(view.active||0,model.groups.length-1);
  if(view.version!==2||!model.groups[0].matched||model.groups.filter(g=>g.matched).length<2)resetComparison();
  model.selected=new Set(view.ids||[]);model.subset=view.subset??null;
  probabilityView.scope=plotScope();probabilityView.hidden=new Set(view.hidden||[]);
  el("exportScope").value=view.exportScope||"details";
  el("distribution").value=view.distribution||(view.rerank?"rerank":view.failOnly?"fails":"all");
  el("mapMode").value=view.mapMode||"value";
  el("pointSize").value=view.pointSize||"6";text("pointSizeValue",el("pointSize").value+" px");
  el("legendPosition").value=view.legend||"bottom";
  el("findMetric").value="";model.tablePage=0;controls();
}
async function travel(back){
  if(!journal.current||(!model.ready&&!model.editError))return;
  if(!model.editError){
    const from=back?journal.back:journal.forward,to=back?journal.forward:journal.back;
    if(!from.length)return;
    to.push(journal.current);journal.current=from.pop();
  }
  applyView(JSON.parse(journal.current));await refresh();
}
el("undo").onclick=report(()=>travel(true));el("redo").onclick=report(()=>travel(false));
document.addEventListener("keydown",event=>{
  if(event.key==="Escape"&&!document.querySelector("dialog[open]")){
    document.querySelector(".expanded [data-max]")?.click();
  }
  if(!(event.ctrlKey||event.metaKey)||event.target.closest("input,select,textarea,[contenteditable]")||document.querySelector("dialog[open]"))return;
  const key=event.key.toLowerCase();
  if(key==="y"||key==="z"){event.preventDefault();report(travel)(key==="z"&&!event.shiftKey);}
});
el("toggleCatalog").onclick=()=>{
  const closed=document.querySelector(".layout").classList.toggle("collapsed");
  el("toggleCatalog").setAttribute("aria-expanded",String(!closed));
};
for(const button of document.querySelectorAll("[data-max]")){
  const label=button.getAttribute("aria-label");
  button.onclick=()=>{
    const expanded=button.closest(".figure").classList.toggle("expanded");
    button.textContent=expanded?"⤡ Restore":"⤢";
    button.setAttribute("aria-label",expanded?"Restore layout":label);
    document.body.classList.toggle("focused",expanded);
  };
}


function drawColorKey(scales,merged){
  const key=el("colorKey");key.replaceChildren();
  if(merged||!scales.length){
    for(const [name,color] of Object.entries(colors)){
      const tag=node("span",name);tag.style.setProperty("--swatch",color);key.append(tag);
    }
  }
  for(const {bounds:[lo,hi],unit,group} of scales){
    const scale=node("div"),bar=node("i");
    bar.style.background=lo===hi?gradient[0][1]:"linear-gradient(to right,"+gradient.map(([x,c])=>c+" "+(x*100)+"%").join(",")+")";
    scale.append(node("b",group),pretty(lo),bar,pretty(hi)+" "+unit);
    key.append(scale);
  }
}
