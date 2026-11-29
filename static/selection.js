"use strict";
// Work in chart pixels so large selections do not create another Plotly trace or materialize Plotly event objects per point.
function tracePixels(div,trace){
  const layout=div._fullLayout;
  const x=layout?.["xaxis"+(trace.xaxis||"x").slice(1)],y=layout?.["yaxis"+(trace.yaxis||"y").slice(1)];
  if(!x||!y||trace.visible==="legendonly"||trace.visible===false)return null;
  return {x,y,left:x._offset,right:x._offset+x._length,top:y._offset,bottom:y._offset+y._length};
}
function paintSelection(div){
  let canvas=div.querySelector(".selection-paint");
  if(!canvas){canvas=node("canvas",undefined,"selection-paint");div.append(canvas);}
  const width=div.clientWidth,height=div.clientHeight;
  if(canvas.width!==width)canvas.width=width;
  if(canvas.height!==height)canvas.height=height;
  const ctx=canvas.getContext("2d");ctx.clearRect(0,0,width,height);
  if(!model.selected.size)return;
  ctx.strokeStyle="#ac6900";ctx.lineWidth=1.6;
  for(const t of div.data||[]){
    const a=tracePixels(div,t);if(!a)continue;
    const size=t.marker.size||6;
    ctx.save();ctx.beginPath();ctx.rect(a.left,a.top,a.right-a.left,a.bottom-a.top);ctx.clip();
    for(let i=0;i<t.x.length;i++){
      if(!t.customdata[i].ids.some(id=>model.selected.has(id)))continue;
      const x=a.left+a.x.d2p(t.x[i]),y=a.top+a.y.d2p(t.y[i]);
      if(div.id==="map")ctx.strokeRect(x-size/2,y-size/2,size,size);
      else{
        ctx.beginPath();ctx.arc(x,y,size/2+1.5,0,2*Math.PI);ctx.stroke();
      }
    }
    ctx.restore();
  }
}
function refreshSelection(){
  model.tablePage=0;table();for(const id of ["map","prob"])paintSelection(el(id));
}
function choosePoints(ids,event,box=false){
  const additive=event?.ctrlKey||event?.metaKey;
  const remove=!box&&ids.size>0&&Array.from(ids).every(id=>model.selected.has(id));
  if(!additive&&!remove)model.selected.clear();
  for(const id of ids){if(remove)model.selected.delete(id);else model.selected.add(id);}
  refreshSelection();
}
function enableSelection(div){
  paintSelection(div);
  if(div.dataset.selectBound)return;
  div.dataset.selectBound="1";
  let drag=null,rect=null;
  const local=e=>{const b=div.getBoundingClientRect();return {x:e.clientX-b.left,y:e.clientY-b.top};};
  function stop(){
    drag=null;if(rect){rect.remove();rect=null;}
  }
  div.addEventListener("pointerdown",e=>{
    if(!model.ready||e.button!==0||div._fullLayout?.dragmode!=="select"||!e.target.closest(".draglayer .nsewdrag"))return;
    e.preventDefault();e.stopImmediatePropagation();drag={...local(e),id:e.pointerId};
    div.setPointerCapture(e.pointerId);
  },true);
  div.addEventListener("pointermove",e=>{
    if(drag?.id!==e.pointerId)return;
    const p=local(e);
    if(!rect&&Math.hypot(p.x-drag.x,p.y-drag.y)<4)return;
    if(!rect){rect=node("div",undefined,"selection-box");div.append(rect);}
    Object.assign(rect.style,{left:Math.min(p.x,drag.x)+"px",top:Math.min(p.y,drag.y)+"px",
      width:Math.abs(p.x-drag.x)+"px",height:Math.abs(p.y-drag.y)+"px"});
  },true);
  div.addEventListener("pointerup",e=>{
    if(drag?.id!==e.pointerId)return;
    e.preventDefault();e.stopImmediatePropagation();
    const end=local(e),start=drag,box=Math.hypot(start.x-end.x,start.y-end.y)>=4;
    stop();const ids=new Set();let closest=null,best=Infinity;
    for(const t of div.data){
      const a=tracePixels(div,t);
      if(!a||start.x<a.left-1||start.x>a.right+1||start.y<a.top-1||start.y>a.bottom+1)continue;
      const x1=Math.max(a.left,Math.min(start.x,end.x)),x2=Math.min(a.right,Math.max(start.x,end.x));
      const y1=Math.max(a.top,Math.min(start.y,end.y)),y2=Math.min(a.bottom,Math.max(start.y,end.y));
      for(let i=0;i<t.x.length;i++){
        const x=a.left+a.x.d2p(t.x[i]),y=a.top+a.y.d2p(t.y[i]);
        if(box){if(x>=x1&&x<=x2&&y>=y1&&y<=y2)for(const id of t.customdata[i].ids)ids.add(id);}
        else if(x>=a.left&&x<=a.right&&y>=a.top&&y<=a.bottom){
          const distance=(x-end.x)**2+(y-end.y)**2;
          if(distance<best&&distance<=Math.max(7,(t.marker.size||6)/2)**2){best=distance;closest=t.customdata[i];}
        }
      }
    }
    if(closest)for(const id of closest.ids)ids.add(id);
    choosePoints(ids,e,box);
  },true);
  div.addEventListener("lostpointercapture",stop);
  div.addEventListener("pointercancel",stop);
}
