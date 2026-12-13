"use strict";
function setImportPreview(msg){text("previewInfo",msg);}
let fileIndex=0;
const presetTestTypes=Array.from(el("testTypes").options,option=>option.value);
const importTestType=()=>el("test").value.trim();
function batchInfo(){
  const files=el("upload").files;
  text("batchInfo",files.length?(fileIndex+1)+" / "+files.length+" "+files[fileIndex].name:"");
}
function lockImport(locked){
  for(const field of el("importForm").querySelectorAll("input,select,textarea,#preview,[data-close]"))field.disabled=locked;
}
function resetPreview(){model.preview=null;el("publish").disabled=true;setImportPreview("");}
function templateDefault(){
  const old=model.runs.findLast(r=>r.project===el("project").value.trim()&&r.test_type===importTestType());
  const defaults=old?.options;
  for(const [id,value] of [["template",defaults?.template||""],["unitMap",JSON.stringify(defaults?.unit_map||{})],["columns",JSON.stringify(defaults?.columns||{})]]){
    const field=el(id);
    if(defaults){
      field.value=value;
      field.dataset.importDefault=value;
    }else{
      if(field.value===field.dataset.importDefault)field.value="";
      delete field.dataset.importDefault;
    }
  }
  resetPreview();
}
const formOptions=()=>({sheet:el("sheet").value.trim(),header:el("headerRow").value,
  name_column:el("nameCol").value.trim(),template:el("template").value.trim(),encoding:el("encoding").value,
  delimiter:el("delimiter").value==="tab"?"\t":el("delimiter").value,
  unit_map:JSON.parse(el("unitMap").value||"{}"),columns:JSON.parse(el("columns").value||"{}"),overrides:JSON.parse(el("overrides").value||"{}")});
function previousRuns(){
  return model.runs.filter(r=>r.project===el("project").value.trim()&&r.test_type===importTestType()&&
     r.lot===el("lot").value.trim()&&r.wafer===el("wafer").value.trim());
}
async function preview(){
  const f=el("upload").files[fileIndex];if(!f){setImportPreview("Choose a file first.");return;}
  resetPreview();const data=new FormData();
  try{data.append("file",f);data.append("options",JSON.stringify(formOptions()));}
  catch{setImportPreview("Enter valid JSON for attribute mapping and overrides, or leave those fields blank.");return;}
  lockImport(true);setImportPreview("Checking fields and readings…");
  try{
    const v=await (await api("/api/preview",{method:"POST",body:data})).json();
    model.preview=v;el("lot").value=v.lot;el("wafer").value=v.wafer;
    const existing=previousRuns().map(r=>r.postfix||"First run").join(", ");
    const textRows=[v.n+" metrics, "+v.dies+" PIDs. Valid: "+v.quality.valid+", missing: "+v.quality.missing+", invalid: "+v.quality.invalid+".",
      "Template matches: "+v.matched+". Conflicts resolved by explicit columns: "+v.conflicts+".",...v.samples.slice(0,2).map(p=>p.name+" "+p.unit+" "+JSON.stringify(p.attrs))];
    if(v.duplicate_names)textRows.push(v.duplicate_names+" duplicate metric names. Check source rows before comparing.");
    textRows.push("Source units: "+Object.keys(v.units).map(u=>u||"(missing)").join(", "));
    if(existing)textRows.push("Existing runs: "+existing+". Enter a unique suffix to add a run.");
    if(v.sheets)textRows.push("Worksheets: "+v.sheets.join(", ")+". Selected: "+v.sheet);
    textRows.push(...v.issues);setImportPreview(textRows.join("\n"));el("publish").disabled=false;
  }catch(e){setImportPreview(e.message);}finally{lockImport(false);}
}
async function publish(e){
  e.preventDefault();if(!model.preview)return;
  const testType=importTestType();
  if(!testType){setImportPreview("Enter a test type.");el("test").focus();return;}
  const token=model.preview.token;
  el("publish").disabled=true;
  const args={token};for(const k of ["lot","wafer","project","postfix"])args[k]=el(k).value.trim();
  args.test_type=testType;args.revise=el("importMode").value==="revise";
  lockImport(true);
  try{
    let state=await (await post("/api/submit",args)).json();
    el("cancelJob").hidden=false;
    el("cancelJob").onclick=report(()=>post("/api/jobs/"+token+"/cancel",{}));
    while(["queued","processing"].includes(state.state)){
      setImportPreview("Import status: "+(state.state==="queued"?"Queued":"Processing"));
      await new Promise(r=>setTimeout(r,450));
      state=await (await api("/api/jobs/"+token)).json();
    }
    if(state.state!=="completed")throw Error(state.error||state.state);
    await library(token);
    if(fileIndex+1<el("upload").files.length){
      fileIndex++;batchInfo();resetPreview();
      for(const k of ["postfix","lot","wafer","overrides"])el(k).value="";
      el("importMode").value="new";await preview();
    }else{
      el("importDialog").close();el("importForm").reset();fileIndex=0;batchInfo();resetPreview();
    }
  }catch(err){setImportPreview(err.message);el("publish").disabled=false;}
  finally{el("cancelJob").hidden=true;lockImport(false);}
}
let peerRequest=0,peerRunId=null,peerCatalog=[];
const peerPageSize=100;
let peerMatches=[],peerOffset=0;
function selectedPeer(){
  const index=el("peerMetric").selectedIndex;
  return index<0?null:peerMatches[peerOffset+index];
}
function setPeerDetails(plan){
  const panel=el("differences"),toggle=el("toggleDifferences");
  panel.hidden=!plan;
  toggle.setAttribute("aria-expanded",String(!!plan));
  toggle.textContent=plan?"Hide details":"View details";
  panel.replaceChildren();
  if(!plan)return;
  panel.append(node("strong","Baseline A → Candidate"));
  if(plan.composite)panel.append(node("p","Check all members. Baseline conditions refer to the first member."));
  const list=node("dl");
  for(const [field,left,right] of plan.differences){
    list.append(node("dt",field),node("dd",left+" → "+right));
  }
  panel.append(list);
}
function peerCheck(){
  const p=selectedPeer(),base=model.groups[0];
  const plan=p&&comparisonPlan(base,metric(base),p,source(base.run).test_type,source(peerRunId).test_type);
  setPeerDetails(null);
  text("matchStatus",plan?.status||"");
  el("matchStatus").className=!plan?.canSync?"":plan.differences.length?"review":"compatible";
  const toggle=el("toggleDifferences");
  toggle.hidden=!plan?.differences.length;
  toggle.onclick=()=>setPeerDetails(el("differences").hidden?plan:null);
  el("equivalent").checked=false;
  el("peerSync").hidden=el("equivalent").disabled=!plan?.canSync;
  el("groupForm").querySelector("button.solid").disabled=!p;
}
function showPeerPage(preferred){
  const sel=el("peerMetric"),page=peerMatches.slice(peerOffset,peerOffset+peerPageSize);
  sel.replaceChildren(...page.map(p=>new Option((p.customId?"Custom · ":"")+p.name+" · "+(p.unit||"No unit")+
    (p.customId?" ("+p.rows.length+" metrics)":" ["+p.row+"]"),p.key)));
  if(preferred)sel.value=preferred;
  sel.disabled=!page.length;
  text("peerStatus",page.length?(peerOffset+1)+"–"+(peerOffset+page.length)+" of "+peerMatches.length:"No matching metrics");
  el("peerPrev").hidden=el("peerNext").hidden=peerMatches.length<=peerPageSize;
  el("peerPrev").disabled=peerOffset===0;
  el("peerNext").disabled=peerOffset+page.length>=peerMatches.length;
  peerCheck();
}
function peerOptions(preferred){
  const query=el("peerSearch").value.trim().toLowerCase();
  peerMatches=query?model.peerParams.filter(p=>[p.name,...Object.values(p.attrs)].some(v=>String(v).toLowerCase().includes(query))):model.peerParams;
  const index=preferred?peerMatches.findIndex(p=>p.key===preferred):-1;
  peerOffset=index<0?0:Math.floor(index/peerPageSize)*peerPageSize;
  showPeerPage(index<0?null:preferred);
}
async function loadPeer(run){
  peerRunId=run;
  const serial=++peerRequest;
  model.peerParams=[];peerOptions();
  el("peerSearch").disabled=true;
  if(!run){text("peerStatus","Select a run to view its metrics.");return;}
  text("peerStatus","Loading metrics…");
  let list;
  try{list=await catalogMetrics(run);}
  catch(error){
    if(serial===peerRequest)text("peerStatus",error.message);
    return;
  }
  if(serial!==peerRequest)return;
  el("peerSearch").disabled=false;
  model.peerParams=list;
  const base=model.groups[0],match=list.find(p=>p.name===(base.curve||metric(base).name));
  peerOptions(match?.key);
}

function showPeerRuns(preferred=peerRunId){
  const project=el("peerProject").value;
  const terms=el("peerRunSearch").value.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const matches=peerCatalog.filter(r=>{
    if(r.project!==project)return false;
    const path=[...catalogPath(r),runName(r)].join(" ").toLowerCase();
    return terms.every(term=>path.includes(term));
  });
  const selected=matches.some(r=>r.id===preferred)?preferred:(matches.length===1?matches[0].id:null);
  const rows=document.createDocumentFragment();
  for(const r of matches){
    const row=node("tr"),lot=node("label"),radio=node("input");
    radio.type="radio";radio.name="comparisonRun";radio.value=r.id;radio.checked=r.id===selected;
    radio.setAttribute("aria-label",[...catalogPath(r),runName(r)].join(", "));
    radio.onchange=()=>loadPeer(r.id);
    lot.append(radio,document.createTextNode(r.lot));row.insertCell().append(lot);
    for(const value of [r.wafer,r.test_type,runName(r)])row.insertCell().textContent=value;
    row.onclick=e=>{if(!e.target.closest("label,input")){radio.focus();radio.click();}};
    rows.append(row);
  }
  el("peerRuns").replaceChildren(rows);
  el("peerRuns").querySelector(":checked")?.closest("tr").scrollIntoView({block:"nearest"});
  text("peerRunCount",matches.length?matches.length+(matches.length===1?" run":" runs"):"No matching runs. Try another project or search term.");
  if(selected!==peerRunId)return loadPeer(selected);
}

async function openPeer(){
  if(!current())return;
  if(model.groups.length>=20)throw Error("This view supports up to 20 groups.");
  const active=source(current().run);
  peerCatalog=model.runs.filter(r=>r.latest===r.version||model.groups.some(g=>g.run===r.id));
  const projects=[...new Set(peerCatalog.map(r=>r.project))];
  el("peerProject").replaceChildren(...projects.map(p=>new Option(p,p)));
  el("peerProject").value=active.project;
  el("peerRunSearch").value="";el("peerSearch").value="";
  const sibling=peerCatalog.find(r=>r.id!==active.id&&r.project===active.project&&r.lot===active.lot&&
    r.wafer===active.wafer&&r.test_type===active.test_type);
  await loadPeer(null);
  el("groupDialog").showModal();await showPeerRuns(sibling?.id);
}
async function addPeer(e){
  e.preventDefault();
  const run=peerRunId,p=selectedPeer();
  if(!p)return;
  if(model.groups.some(g=>g.run===run&&(p.customId?g.customId===p.customId:
    !g.customId&&(g.rows?.length||1)===1&&g.row===p.row))){
    issue("This metric from the selected run is already in the analysis.");el("groupDialog").close();return;
  }
  const g=p.customId?{run,row:p.rows[0],rows:p.rows,curve:p.name,customId:p.customId,unit:p.unit,
    low:"",high:"",matched:false,linked:false}:group(run,p);
  g.comparison=true;
  const base=model.groups[0];
  g.verification="Independent";
  if(el("equivalent").checked&&!el("equivalent").disabled){
    base.verification=g.verification="Engineer verified";
    base.matched=g.matched=true;
    // Join the existing sync group without overwriting independently edited limits.
    const reference=model.groups.find(other=>other.linked)||base;
    reference.linked=g.linked=true;
    g.unit=reference.unit;g.low=reference.low;g.high=reference.high;
  }
  model.groups.push(g);model.active=model.groups.length-1;model.subset=null;
  el("groupDialog").close();el("findMetric").value="";controls();await refresh();
}
async function download(){
  if(!model.ready)return;
  const scope=el("exportScope").value;
  const rows=visibleRows(scope);
  if(!rows.length)return;
  const fmt=el("format").value.toLowerCase();
  const group_ids={};
  for(const {i,p} of rows)(group_ids[i]??=[]).push(p.record_id);
  const resp=await post("/api/export",{snapshot:model.result.snapshot,group_ids,scope,format:fmt});
  const url=URL.createObjectURL(await resp.blob()),a=node("a");a.href=url;a.download="silicon-measurements."+fmt;
  document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),5000);
}
async function restore(view){
  for(const g of view.groups){
    if(!source(g.run))throw Error("A run referenced by this view is no longer in the catalog.");
    await parameters(g.run);
  }
  applyView(view);el("savedDialog").close();await refresh();
}
async function showSaved(){
  const entries=await (await api("/api/views?entries=1")).json();
  const dialog=el("savedDialog"),list=el("savedList");
  list.replaceChildren();text("savedMessage","");
  for(const {id,created,settings:view} of entries){
    const row=node("div",undefined,"saved-row"),open=node("button",view.name,"saved");
    const savedAt=new Date(created*1000).toLocaleString("en-US",{hour12:false});
    open.append(node("small",savedAt));
    open.onclick=report(()=>restore(view));
    const remove=node("button","Delete");
    remove.setAttribute("aria-label","Delete view \""+view.name+"\" "+savedAt);
    remove.onclick=async()=>{
      if(!confirm("Delete saved view \""+view.name+"\" ("+savedAt+")?"))return;
      remove.disabled=true;text("savedMessage","");
      try{
        await api("/api/views/"+encodeURIComponent(id),{method:"DELETE"});
        const next=row.nextElementSibling||row.previousElementSibling;
        row.remove();
        (next?.querySelector("button")||dialog.querySelector("[data-close]")).focus();
      }catch(e){
        text("savedMessage","Could not delete this view. "+e.message);remove.disabled=false;
      }
    };
    row.append(open,remove);list.append(row);
  }
  dialog.showModal();
}
el("import").onclick=()=>{
  const types=new Set([...presetTestTypes,...model.runs.map(run=>run.test_type)]);
  el("testTypes").replaceChildren(...Array.from(types,type=>new Option(type,type)));
  el("importDialog").showModal();
};
el("preview").onclick=preview;el("importForm").onsubmit=publish;
for(const id of ["upload","headerRow","nameCol","template","sheet","encoding","delimiter","columns","overrides","unitMap"])el(id).oninput=resetPreview;
el("upload").onchange=()=>{fileIndex=0;batchInfo();resetPreview();};
el("project").onchange=templateDefault;el("test").onchange=templateDefault;
el("test").oninput=resetPreview;
document.querySelectorAll("[data-close]").forEach(b=>b.onclick=()=>b.closest("dialog").close());
el("findRun").oninput=drawTree;el("findMetric").oninput=()=>{if(current())fillMapChoices();};
el("metric").onchange=report(async()=>{
  const g=current(),value=el("metric").value;
  if(g.rows){g.mapRow=value==="merged"?value:Number(value);if(model.ready)await render();return;}
  const p=model.params.get(g.run).find(v=>v.rownum===Number(value));
  model.groups[model.active]={...group(g.run,p),comparison:g.comparison};
  if(model.active===0||model.groups.filter(v=>v.matched).length<2)resetComparison();
  model.selected.clear();model.subset=null;controls();await refresh();
});
el("unit").onchange=report(()=>{
  const g=current(),unit=el("unit").value;
  try{
    const low=convert(g.low,g.unit,unit),high=convert(g.high,g.unit,unit);
    Object.assign(g,{low,high});
  }catch(e){el("unit").value=unitKey(g.unit);throw e;}
  g.unit=unit;controls();queue();
});
el("sync").onchange=()=>{
  const g=current();g.linked=el("sync").checked;
  if(g.linked){
    const first=model.groups.find(v=>v!==g&&v.linked);
    if(first){g.low=convert(first.low,first.unit,g.unit);g.high=convert(first.high,first.unit,g.unit);}
    controls();
  }
  queue();
};
el("low").oninput=limits;el("high").oninput=limits;
el("distribution").onchange=queue;el("mapMode").onchange=report(render);
el("resetSelection").onclick=()=>{model.selected.clear();refreshSelection();};
el("prevPage").onclick=()=>{model.tablePage--;table();};el("nextPage").onclick=()=>{model.tablePage++;table();};
el("subset").onclick=report(async()=>{
  model.subset=model.subset?null:[...model.selected];model.selected.clear();await refresh();
});
el("addGroup").onclick=report(openPeer);
el("peerProject").onchange=el("peerRunSearch").oninput=report(()=>showPeerRuns());
el("peerRunSearch").onkeydown=e=>{
  if(e.key!=="Enter"||e.isComposing)return;
  e.preventDefault();
  (el("peerRuns").querySelector(":checked")||el("peerRuns").querySelector("input"))?.focus();
};
el("peerSearch").oninput=()=>peerOptions();
el("peerPrev").onclick=()=>{peerOffset-=peerPageSize;showPeerPage();};
el("peerNext").onclick=()=>{peerOffset+=peerPageSize;showPeerPage();};
el("groupDialog").addEventListener("close",()=>{peerRequest++;});
el("peerMetric").onchange=peerCheck;el("groupForm").onsubmit=report(addPeer);
el("download").onclick=report(download);el("openSaved").onclick=report(showSaved);
el("saveView").onclick=()=>{el("viewName").value=label(source(current().run));el("saveDialog").showModal();};
el("saveForm").onsubmit=report(async e=>{
  e.preventDefault();
  await post("/api/views",{...viewState(),name:el("viewName").value});
  el("saveDialog").close();
});
setReady(false);
report(library)();
