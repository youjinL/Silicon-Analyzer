"use strict";
const builder={run:"",items:[],draft:[],picked:new Set(),editing:-1,limit:100};
let batchPreview=null,previewVersion=0;
function resultKind(item){
  return item.attrs.kind||item.name.match(/_(Measure|Simulation|Ratio)$/i)?.[1]||"";
}
function matchingItems(){
  const query=el("curveFilter").value,kind=el("curveKind").value;
  let pattern;
  try{pattern=new RegExp(query,"iu");}
  catch(e){text("filterNote","Invalid regular expression. "+e.message);el("pickMatch").disabled=true;return [];}
  const items=builder.items.filter(p=>(!kind||resultKind(p)===kind)&&
    metricMatches(p,pattern));
  text("filterNote",items.length+" matching metrics");el("pickMatch").disabled=!items.length;return items;
}
function drawMembers(){
  const list=el("curveMembers");list.replaceChildren();
  const items=matchingItems();
  for(const p of items.slice(0,builder.limit)){
    const line=node("label",undefined,"check"),check=node("input");check.type="checkbox";check.checked=builder.picked.has(p.rownum);
    check.onchange=()=>{if(check.checked)builder.picked.add(p.rownum);else builder.picked.delete(p.rownum);pickedCount();};
    line.append(check,document.createTextNode(p.name+"  ["+p.rownum+"]"));list.append(line);
  }
  if(items.length>builder.limit){
    const more=node("button","Show More ("+items.length+" total)");
    more.onclick=()=>{builder.limit+=100;drawMembers();};list.append(more);
  }
  pickedCount();
}

function resetBatchPreview(){
  previewVersion++;
  batchPreview=null;
  el("groupPreview").replaceChildren();
  for(const id of ["saveBatchGroups","addBatchGroups","plotPreview"])el(id).disabled=true;
  text("groupActionStatus","");
  text("groupPreviewStatus","");
}

function showBatchPreview(groups,items){
  const sourcesByRow=new Map(items.map(p=>[p.rownum,p.name])),used=new Set();
  const table=node("table"),head=table.createTHead().insertRow(),body=table.createTBody();
  head.append(node("th","Custom name"),node("th","Source metrics"));
  for(const group of groups){
    const row=body.insertRow();
    row.insertCell().textContent=group.curve;
    const sources=row.insertCell();
    for(const id of group.rows){
      sources.append(node("div",sourcesByRow.get(id)+" ["+id+"]"));
      used.add(id);
    }
  }
  el("groupPreview").replaceChildren(table);
  if(used.size<items.length){
    const omitted=node("details");
    omitted.append(node("summary",(items.length-used.size)+" source metrics outside the preview"));
    for(const item of items){
      if(!used.has(item.rownum))omitted.append(node("div",item.name+" ["+item.rownum+"]"));
    }
    el("groupPreview").append(omitted);
  }
  text("groupPreviewStatus",groups.length+" groups · "+used.size+" of "+items.length+" filtered source metrics"
    +(groups.length>20?" · Save to select up to 20 curves for plotting.":""));
  batchPreview=groups;
  el("saveBatchGroups").disabled=false;el("addBatchGroups").disabled=false;
  el("plotPreview").disabled=groups.length>20;
}

function updateGroupingForm(){
  resetBatchPreview();
  if(!el("batchCurves").open)return;
  el("generateGroups").disabled=!el("batchCurves").dataset.model||!el("groupRule").value.trim()||!matchingItems().length;
}

async function generateGroupPreview(){
  resetBatchPreview();
  const version=previewVersion,items=matchingItems();
  el("generateGroups").disabled=true;
  text("groupPreviewStatus","Generating preview for "+items.length+" source metrics…");
  try{
    const plan=await (await post("/api/custom-metrics/"+builder.run+"/propose",{
      rule:el("groupRule").value,rows:items.map(p=>p.rownum),unit:current().unit
    })).json();
    if(version!==previewVersion)return;
    if(plan.question)text("groupPreviewStatus",plan.question+" Update the rule and generate again.");
    else showBatchPreview(plan.groups,items);
  }catch(error){if(version===previewVersion)text("groupPreviewStatus",error.message);}
  finally{if(version===previewVersion)el("generateGroups").disabled=false;}
}

function sameMembers(first,second){
  const rows=new Set(first);
  return first.length===second.length&&second.every(row=>rows.has(row));
}

function addBatchGroups(){
  if(!batchPreview)return;
  const additions=[];
  for(const group of batchPreview){
    const existing=builder.draft.find(d=>d.curve===group.curve);
    if(!existing)additions.push({curve:group.curve,rows:group.rows,customId:group.customId});
    else if(!sameMembers(existing.rows,group.rows)){
      text("groupActionStatus","The draft already has a different curve named "+group.curve+". Edit the rule or remove that curve.");
      return;
    }
  }
  if(builder.draft.length+additions.length>20){
    text("groupActionStatus","The plot supports 20 curves. Remove draft curves, narrow the filter, or save the batch to Select Metrics.");
    return;
  }
  builder.draft.push(...additions);drawDraft();
  text("groupActionStatus",additions.length+" curves added. Choose Plot Curves to apply the draft.");
}

async function saveBatchGroups(){
  const groups=batchPreview;
  if(!groups)return;
  el("saveBatchGroups").disabled=true;
  const specs=groups.map(g=>({name:g.curve,rows:g.rows,unit:current().unit}));
  try{
    const {ids}=await (await post("/api/custom-metrics/"+builder.run+"/batch",specs)).json();
    if(batchPreview!==groups)return;
    groups.forEach((g,i)=>{
      g.customId=ids[i];
      const draft=builder.draft.find(d=>d.curve===g.curve&&sameMembers(d.rows,g.rows));
      if(draft)draft.customId=ids[i];
    });
    drawDraft();text("groupActionStatus",groups.length+" custom metrics available under Select Metrics.");
  }catch(error){
    if(batchPreview===groups){text("groupActionStatus",error.message);el("saveBatchGroups").disabled=false;}
  }
}
function pickedCount(){text("addCurve",(builder.editing<0?"Add Curve":"Update Curve")+" ("+builder.picked.size+" metrics)");}
function drawDraft(){
  const list=el("curveDraft");list.replaceChildren();el("applyCurves").disabled=!builder.draft.length;
  if(!builder.draft.length)list.append(node("p","Select metrics and enter a name to add a curve."));
  for(const [i,d] of builder.draft.entries()){
    const line=node("div",undefined,"curve-line");
    const title=node("span",d.curve+" · "+d.rows.length+" metrics");title.style.borderColor=palette[i%palette.length];
    const edit=node("button","Edit");edit.onclick=()=>{
      builder.editing=i;builder.picked=new Set(d.rows);el("curveName").value=d.curve;
      el("manualCurves").open=true;drawMembers();
    };
    const remove=node("button","Remove");remove.onclick=()=>{
      builder.draft.splice(i,1);builder.editing=-1;builder.picked.clear();drawMembers();drawDraft();
    };
    const save=node("button",d.customId?"Saved":"Save as Custom Metric");
    save.disabled=Boolean(d.customId);
    save.onclick=async()=>{
      save.disabled=true;
      try{
        const result=await (await post("/api/custom-metrics/"+builder.run,{
          name:d.curve,rows:d.rows,unit:d.unit||current().unit
        })).json();
        d.customId=result.id;save.textContent="Saved";
        text("curveMsg","Custom metric saved. Find it under Select Metrics.");
      }catch(e){text("curveMsg",e.message);save.disabled=false;}
    };
    line.append(title,edit,remove,save);list.append(line);
  }
}
function resetPicks(){
  builder.picked.clear();builder.editing=-1;el("curveName").value="";drawMembers();drawDraft();
}
async function openCurves(){
  const g=current();if(!g)return;
  builder.run=g.run;
  builder.items=model.params.get(g.run).filter(p=>sameDimension(p.unit,g.unit));
  builder.draft=model.groups.filter(v=>v.rows&&v.run===g.run).map(v=>({...v,rows:[...v.rows]}));
  builder.limit=100;
  const kind=el("curveKind");kind.replaceChildren();option(kind,"","All Result Types");
  for(const k of new Set(builder.items.map(p=>resultKind(p)).filter(Boolean)))option(kind,k,k);
  kind.value=resultKind(metric(g));el("curveFilter").value="";
  text("curveScope",label(source(g.run))+" · "+(g.unit||"No unit"));
  text("curveMsg","");
  el("batchCurves").open=true;el("manualCurves").open=!el("batchCurves").dataset.model;
  resetPicks();updateGroupingForm();el("curveDialog").showModal();
}
function addManual(){
  const curve=el("curveName").value.trim(),rows=[...builder.picked].sort((a,b)=>a-b);
  if(!rows.length||!curve){text("curveMsg","Select at least one metric and enter a curve name.");return;}
  if(builder.draft.some((d,i)=>i!==builder.editing&&d.curve===curve)){text("curveMsg","This curve name is already in use. Choose another name.");return;}
  const d={curve,rows};
  if(builder.editing<0&&builder.draft.length>=20){text("curveMsg","You can plot up to 20 curves.");return;}
  if(builder.editing<0)builder.draft.push(d);else builder.draft[builder.editing]=d;
  text("curveMsg","");resetPicks();
}
async function applyCurves(curves=builder.draft){
  if(!curves?.length||curves.length>20)return;
  const unit=current().unit,byRow=new Map(builder.items.map(p=>[p.rownum,p]));
  model.groups=curves.map(d=>({...group(builder.run,byRow.get(d.rows[0])),...d,
    row:d.rows[0],mapRow:d.rows.includes(d.mapRow)?d.mapRow:undefined,run:builder.run,unit,
    low:convert(d.low||"",d.unit||unit,unit),high:convert(d.high||"",d.unit||unit,unit),linked:false,matched:false}));
  model.active=0;model.subset=null;model.selected.clear();model.tablePage=0;
  el("failOnly").checked=false;el("rerank").checked=false;el("findMetric").value="";
  el("curveDialog").close();controls();await refresh();
}
el("curves").onclick=report(openCurves);
el("curveFilter").oninput=el("curveKind").onchange=()=>{builder.limit=100;drawMembers();updateGroupingForm();};
el("batchCurves").ontoggle=el("groupRule").oninput=updateGroupingForm;
el("curveDialog").addEventListener("close",resetBatchPreview);
el("generateGroups").onclick=generateGroupPreview;
el("plotPreview").onclick=report(()=>applyCurves(batchPreview));
el("addBatchGroups").onclick=addBatchGroups;
el("saveBatchGroups").onclick=saveBatchGroups;
el("pickMatch").onclick=()=>{for(const p of matchingItems())builder.picked.add(p.rownum);drawMembers();};
el("clearPick").onclick=()=>{builder.picked.clear();drawMembers();};
el("addCurve").onclick=addManual;el("clearCurves").onclick=()=>{builder.draft=[];resetPicks();};
el("applyCurves").onclick=report(()=>applyCurves());
