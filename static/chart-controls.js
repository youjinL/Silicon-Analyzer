"use strict";

const xAxisViews=new WeakMap();
let editingXAxis=null;

function prepareXAxes(plot,layout){
  const existing=xAxisViews.get(plot);
  const edits=existing?.revision===layout.uirevision?existing.edits:new Map();
  const defaults=new Map();
  for(const name of Object.keys(layout).filter(name=>/^xaxis\d*$/.test(name))){
    defaults.set(name,{range:layout[name].range,dtick:layout[name].dtick});
    Object.assign(layout[name],edits.get(name)?.ticks);
  }
  xAxisViews.set(plot,{revision:layout.uirevision,defaults,edits});
}

function editXAxis(event,plot){
  if(!model.ready||event.button!==0||el("axisDialog").open)return;
  const state=xAxisViews.get(plot);
  if(!state)return;
  const bounds=plot.getBoundingClientRect();
  const x=event.clientX-bounds.left,y=event.clientY-bounds.top;
  for(const name of state.defaults.keys()){
    const axis=plot._fullLayout?.[name];
    if(!axis||x<axis._offset||x>axis._offset+axis._length)continue;
    const line=axis._mainLinePosition;
    if(y<line||y>line+32)continue;
    event.preventDefault();event.stopImmediatePropagation();
    editingXAxis={plot,name,revision:state.revision};
    el("axisMin").value=axis.range[0];
    el("axisMax").value=axis.range[1];
    el("axisTicks").value=state.edits.get(name)?.count??"";
    const chart=plot.id==="prob"?"P-chart":"Wafer Map";
    const panel=state.defaults.size>1?" · Panel "+(Number(name.slice(5))||1):"";
    const label=axis.title?.text;
    text("axisContext",chart+panel+(label?" · "+label:""));
    text("axisMessage","");
    el("axisDialog").showModal();
    return;
  }
}

async function updateXAxis(settings){
  const {plot,name,revision}=editingXAxis;
  const state=xAxisViews.get(plot);
  if(state?.revision!==revision||!plot._fullLayout?.[name]){
    el("axisDialog").close();
    return;
  }
  const defaults=state.defaults.get(name);
  const range=settings?.range??defaults.range;
  const ticks=settings?.ticks??{
    tickmode:defaults.dtick===undefined?"auto":"linear",tick0:null,dtick:defaults.dtick??null
  };
  const changes={
    [name+".autorange"]:!range,
    [name+".range"]:range??null,
    [name+".tickmode"]:ticks.tickmode,
    [name+".dtick"]:ticks.dtick,
    [name+".tick0"]:ticks.tick0
  };
  await Plotly.relayout(plot,changes);
  if(settings)state.edits.set(name,settings);
  else state.edits.delete(name);
  el("axisDialog").close();
}

async function syncXAxisTicks(plot,changes){
  if(!Object.keys(changes).some(key=>/^xaxis\d*\.(range|autorange)/.test(key)))return;
  const updates={};
  for(const [name,edit] of xAxisViews.get(plot).edits){
    const axis=plot._fullLayout[name];
    if(!axis||!edit.count||name+".tick0" in changes)continue;
    const [min,max]=axis.range;
    const step=(max-min)/(edit.count-1);
    if(!Number.isFinite(step)||step<=0||(edit.ticks.tick0===min&&edit.ticks.dtick===step))continue;
    Object.assign(edit.ticks,{tick0:min,dtick:step});
    updates[name+".tick0"]=min;
    updates[name+".dtick"]=step;
  }
  if(Object.keys(updates).length)await Plotly.relayout(plot,updates);
}

for(const id of ["map","prob"]){
  const plot=el(id);
  // Intercept the second press before Plotly can reset the axis on mouseup.
  plot.addEventListener("mousedown",event=>{if(event.detail===2)editXAxis(event,plot);},true);
  plot.addEventListener("dblclick",event=>editXAxis(event,plot),true);
}

el("axisForm").onsubmit=async event=>{
  event.preventDefault();
  const low=el("axisMin").valueAsNumber,high=el("axisMax").valueAsNumber;
  if(!Number.isFinite(high-low)||low>=high){
    text("axisMessage","Enter a minimum smaller than the maximum.");
    return;
  }
  const count=el("axisTicks").valueAsNumber||null;
  const ticks=count?{tickmode:"linear",tick0:low,dtick:(high-low)/(count-1)}:
    {tickmode:"auto",tick0:null,dtick:null};
  if(ticks.dtick===0){
    text("axisMessage","Increase the range or use fewer ticks.");
    return;
  }
  try{await updateXAxis({range:[low,high],count,ticks});}
  catch(error){text("axisMessage",error.message);}
};
el("axisReset").onclick=async()=>{
  try{await updateXAxis(null);}
  catch(error){text("axisMessage",error.message);}
};

let pointSizeFrame=0;
el("pointSize").oninput=()=>{
  const size=el("pointSize").valueAsNumber,plot=el("prob");
  text("pointSizeValue",size+" px");
  cancelAnimationFrame(pointSizeFrame);
  pointSizeFrame=requestAnimationFrame(report(async()=>{
    if(!plot.data?.length)return;
    await Plotly.restyle(plot,{"marker.size":size});
    paintSelection(plot);
  }));
};
