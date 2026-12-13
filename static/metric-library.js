"use strict";
const picker={run:null,items:[],selected:new Map(),other:[],limit:100};
function metricCount(matches){
  const n=picker.selected.size+picker.other.length;
  text("metricCount",n+" / 20 selected"+(picker.other.length?" (including "+picker.other.length+" from other runs)":""));
  el("useMetrics").disabled=n===0||n>20;
  const available=matches.filter(item=>!picker.selected.has(item.key));
  const room=20-n;
  text("pickMetrics",available.length>room&&room>0?"Select First "+room+" Matches":"Select All Matches");
  el("pickMetrics").disabled=!available.length||room<=0;
  el("pickMetrics").onclick=()=>{
    for(const item of available.slice(0,room))picker.selected.set(item.key,item);
    drawMetricList();
  };
}
function drawMetricList(){
  const list=el("metricCatalog");
  list.replaceChildren();
  let pattern;
  try{pattern=new RegExp(el("metricQuery").value,"iu");}
  catch(error){
    text("metricMatchCount","Invalid regular expression. "+error.message);
    metricCount([]);
    return;
  }
  const matches=picker.items.filter(item=>metricMatches(item,pattern));
  const count=matches.length;
  text("metricMatchCount",count+" matches");
  for(const item of matches.slice(0,picker.limit)){
    const line=node("div",undefined,"catalog-line"),labelNode=node("label",undefined,"check"),check=node("input");
    check.type="checkbox";check.checked=picker.selected.has(item.key);
    check.onchange=()=>{
      if(check.checked){
        if(picker.selected.size+picker.other.length>=20){check.checked=false;text("metricCount","You can select up to 20 metrics. Clear a selection first.");return;}
        picker.selected.set(item.key,item);
      }else picker.selected.delete(item.key);
      metricCount(matches);
    };
    labelNode.append(check,document.createTextNode((item.customId?"Custom · ":"")+item.name+" "+item.unit+(item.customId?"":" ["+item.row+"]"+(item.duplicate?" · duplicate name":""))));
    line.append(labelNode);
    if(item.customId){
      const del=node("button","Delete");
      del.onclick=async()=>{
        if(!confirm("Delete the custom metric \""+item.name+"\"? Source metrics and saved views will remain available."))return;
        try{
          await post("/api/custom-metrics/"+picker.run+"/"+item.customId+"/delete",{});
          picker.items=picker.items.filter(p=>p.key!==item.key);picker.selected.delete(item.key);
          if(model.groups.some(g=>g.customId===item.customId)){
            model.groups=model.groups.filter(g=>g.customId!==item.customId);
            resetComparison();model.active=0;model.subset=null;model.selected.clear();
            if(model.groups.length){controls();await refresh();}else await openRun(picker.run);
          }
          drawMetricList();
        }catch(e){text("metricCount",e.message);}
      };line.append(del);
    }
    list.append(line);
  }
  if(count>picker.limit){const more=node("button","Show More ("+count+" total)");more.onclick=()=>{picker.limit+=100;drawMetricList();};list.append(more);}
  metricCount(matches);
}
async function catalogMetrics(run){
  const [raw,customs]=await Promise.all([parameters(run),api("/api/custom-metrics/"+run).then(r=>r.json())]);
  return customs.map(c=>({...c,key:c.id,customId:c.id,attrs:{}})).concat(
    raw.map(p=>({...p,key:String(p.rownum),row:p.rownum})));
}
async function chooseMetrics(){
  if(!current())return;
  const run=current().run;
  picker.items=await catalogMetrics(run);
  picker.run=run;picker.limit=100;picker.selected.clear();picker.other=model.groups.filter(g=>g.run!==run);
  const index=new Map(picker.items.map(p=>[p.key,p]));
  for(const [i,g] of model.groups.entries()){
    if(g.run!==run)continue;
    const key=g.customId||(!g.rows||g.rows.length===1&&g.curve===metric(g).name?String(g.row):"draft-"+i);
    let item=index.get(key);
    if(!item){
      item={key:"draft-"+i,name:g.curve||metric(g).name,rows:g.rows||[g.row],unit:g.unit};
      picker.items.unshift(item);
    }
    item.previous=g;picker.selected.set(item.key,item);
  }
  el("metricQuery").value="";drawMetricList();el("metricsDialog").showModal();
}
async function applyMetrics(){
  const groups=Array.from(picker.selected.values(),m=>{
    const rows=m.rows||[m.row],prev=m.previous;
    return {...(prev||{low:"",high:"",linked:false,matched:false}),run:picker.run,row:rows[0],rows,
      curve:m.name,customId:m.customId||null,unit:prev?.unit||m.unit};
  }).concat(picker.other);
  if(!groups.length||groups.length>20)return;
  model.groups=groups;resetComparison();model.active=0;model.tablePage=0;model.selected.clear();model.subset=null;
  el("findMetric").value="";el("metricsDialog").close();controls();await refresh();
}
el("chooseMetrics").onclick=report(chooseMetrics);
el("metricQuery").oninput=()=>{picker.limit=100;drawMetricList();};
el("unpickMetrics").onclick=()=>{picker.selected.clear();drawMetricList();};
el("useMetrics").onclick=report(applyMetrics);

let deletion=null,deletionRequest=0;
async function previewDeletion(){
  const serial=++deletionRequest,revision=current().run,mode=el("deleteScope").value;
  deletion=null;el("confirmWaferDelete").disabled=true;
  text("waferDeleteScope","");
  try{
    const scope=await(await api("/api/wafer/"+revision+"/deletion?scope="+mode)).json();
    if(serial!==deletionRequest)return;
    deletion={revision,scope};
    const target=[scope.project,scope.test_type,scope.lot,scope.wafer];
    if(mode==="run")target.push(scope.postfix||"First run");
    text("waferDeleteTarget",target.join(" / "));
    text("waferDeleteScope",scope.runs.length+" run(s) · "+scope.revisions.length+" revision(s)");
    text("confirmWaferDelete",mode==="run"?"Delete Run":"Delete Test Type");
    el("confirmWaferDelete").disabled=false;
  }catch(error){if(serial===deletionRequest)text("waferDeleteScope",error.message);}
}
el("deleteWafer").onclick=()=>{
  el("deleteScope").value="run";text("waferDeleteTarget","");
  el("waferDeleteDialog").showModal();previewDeletion();
};
el("deleteScope").onchange=previewDeletion;
el("confirmWaferDelete").onclick=report(async()=>{
  if(!deletion)return;
  const {revision,scope}=deletion;el("confirmWaferDelete").disabled=true;el("deleteScope").disabled=true;
  try{
    await post("/api/wafer/"+revision+"/delete",{confirmation:scope.confirmation});
    for(const rev of scope.revisions)model.params.delete(rev);
    issue("");el("waferDeleteDialog").close();await library();
  }catch(e){el("waferDeleteDialog").close();throw e;}
  finally{el("deleteScope").disabled=false;deletion=null;}
});
