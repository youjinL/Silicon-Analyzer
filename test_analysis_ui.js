// Run from the project root with node --test test_analysis_ui.js. No browser dependencies.
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const {readFileSync} = require("node:fs");
const {execFileSync} = require("node:child_process");

function workspace() {
  const fields = new Map();
  function el(id) {
    if (!fields.has(id)) fields.set(id, {value:"", textContent:""});
    return fields.get(id);
  }
  el("unitRegistry").textContent = execFileSync("python", ["-B", "-c",
    "import json, engineering_units as u; print(json.dumps(dict(units=u.UNITS,aliases=u.ALIASES)))"
  ], {encoding:"utf8"});
  el("distribution").value="all";
  const model = {ready:true,groups:[{unit:"MHz",row:12,low:"520"}],active:0,selected:new Set()};
  const context = vm.createContext({
    el, model, probabilityView:{hidden:new Set()}, report:fn=>fn, matchMedia:()=>({matches:false}),
    document:{addEventListener(){},querySelectorAll:()=>[]},
    settings:()=>({groups:model.groups}),controls(){},resetComparison(){},text(){},refresh:async()=>{}
  });
  vm.runInContext(readFileSync("static/analysis-tools.js","utf8"),context);
  return context;
}

test("browser unit conversions preserve decimal limits and SI case",()=>{
  const {convert,sameDimension}=workspace();
  assert.equal(convert("530.00000000000000001","MHz","GHz"),"0.53000000000000000001");
  assert.equal(convert("5.3e8","hz","MHz"),"530");
  assert.equal(convert("1","mA","MA"),"0.000000001");
  assert.equal(convert("-40","°C","K"),"233.15");
  assert.equal(convert("273.15","K","°C"),"0");
  assert.equal(convert("1.2","uA","nA"),"1200");
  assert.equal(sameDimension("vol.","V"),false);
  assert.throws(()=>convert("10","s","V"));
});

const sample={rownum:12,name:"Fmax",unit:"MHz",
  attrs:{kind:"Measure",voltage:"0.8 V",temperature:0,design:"Chip A"}};

test("comparison reports only differences, missing requirements and ambiguous source rows",()=>{
  const {comparisonPlan}=workspace();
  const compare=(changes,type="DV")=>comparisonPlan({},sample,{...sample,row:15,...changes},type,type);
  const exact=compare({unit:"GHz",attrs:{...sample.attrs,_original_unit:"hz",highl:1}});
  assert.equal(exact.status,"✓ Compatible");
  assert.equal(exact.canSync,true);
  assert.equal(exact.differences.length,0);
  const changed=compare({attrs:{...sample.attrs,temperature:85}});
  assert.equal(changed.differences.length,1);
  assert.deepEqual([...changed.differences[0]],["Temperature",0,85]);
  assert.deepEqual(Array.from(compare({},"DFT AC Test").differences,d=>d[0]),["Pattern","Mode","Actual speed"]);
  assert.deepEqual(Array.from(compare({},"DFT DC Test").differences,d=>d[0]),["Pin","Bias"]);
  assert.deepEqual([...compare({duplicate:true}).differences[0]],["Source rows","12","15"]);
  const custom=compare({customId:"curve",rows:[15,16],attrs:{}});
  assert.equal(custom.composite,true);
  assert.match(custom.status,/Verify all members/);
});

test("missing, unmapped and incompatible units require separate panels",()=>{
  const {comparisonPlan}=workspace();
  for(const [left,right,reason] of [["MHz","V","Different units"],["","MHz","Missing unit"],
    ["vol.","vol.","Unmapped unit (vol.)"],["MHz","vol.","Unmapped unit (vol.)"]]){
    const plan=comparisonPlan({},{...sample,unit:left},{...sample,unit:right},"DV","DV");
    assert.equal(plan.canSync,false);
    assert.equal(plan.status,"ⓘ Separate panels · "+reason);
    assert.equal(plan.differences[0][0],"Unit");
  }
});

test("changing candidates clears confirmation and details, then explicit sync joins the existing group",async()=>{
  const ctx=workspace(),{el,model}=ctx;
  const noop=()=>{};
  Object.assign(ctx,{drawTree:noop,limits:noop,queue:noop,render:noop,setReady:noop,library:noop,
    metric:()=>sample,source:()=>({test_type:"DV"}),group:(run,p)=>({run,row:p.rownum,linked:false,matched:false}),
    node:()=>({append:noop})});
  el("testTypes").options=[];
  el("groupDialog").addEventListener=el("groupDialog").close=noop;
  el("groupForm").querySelector=()=>el("submit");
  el("differences").replaceChildren=el("differences").append=el("toggleDifferences").setAttribute=noop;
  vm.runInContext(readFileSync("static/actions.js","utf8"),ctx);
  ctx.candidates=[{...sample,unit:"V"},{...sample,attrs:{...sample.attrs,temperature:85}},{...sample}];
  vm.runInContext('peerRunId="peer";peerMatches=candidates;',ctx);
  const choose=index=>{el("peerMetric").selectedIndex=index;ctx.peerCheck();};
  choose(1);
  el("toggleDifferences").onclick();
  assert.equal(el("differences").hidden,false);
  el("equivalent").checked=true;
  choose(0);
  assert.equal(el("differences").hidden,true);
  assert.equal(el("equivalent").checked,false);
  assert.ok(el("peerSync").hidden&&el("equivalent").disabled);
  assert.equal(el("submit").disabled,false);
  choose(2);
  assert.equal(el("peerSync").hidden,false);
  assert.equal(el("toggleDifferences").hidden,true);
  assert.equal(el("equivalent").checked,false);
  model.groups.push({unit:"GHz",low:"0.53",high:"",linked:true,matched:true,verification:"Engineer verified"});
  el("equivalent").checked=true;
  await ctx.addPeer({preventDefault:noop});
  assert.equal(model.groups[2].linked,true);
  assert.equal(model.groups[2].low,"0.53");
  assert.equal(model.groups[2].unit,"GHz");
  assert.equal(model.groups[0].low,"520");
});

test("display filtering, failure ranking and hiding leave export scope explicit",()=>{
  const {el,included,model,probabilityView}=workspace();
  const p={status:"Pass",record_id:"1",rank:1};
  model.selected.add("1");
  probabilityView.hidden.add("1");
  assert.equal(included(p,"displayed"),false);
  assert.equal(included(p,"details"),true);
  el("distribution").value="rerank";
  assert.equal(included(p,"filtered"),false);
  assert.equal(included(p,"selected"),true);
  assert.equal(included(p,"hidden"),true);
  assert.equal(included(p,"all"),true);
  assert.equal(included({...p,status:"Fail"},"failed"),true);
  assert.equal(included({...p,status:"Fail",record_id:"2",rank:null},"displayed"),false);
});

test("analysis history restores limits, hidden IDs, selection and export scope",async()=>{
  const {model,el,probabilityView,recordState,travel}=workspace();
  el("distribution").value="all";
  el("exportScope").value="details";
  recordState();
  model.groups[0].low="530";
  probabilityView.hidden.add("2");
  model.selected.add("1");
  el("exportScope").value="selected";
  recordState();
  await travel(true);
  assert.equal(model.groups[0].low,"520");
  assert.equal(model.selected.size,0);
  assert.equal(probabilityView.hidden.size,0);
  await travel(false);
  assert.equal(model.groups[0].low,"530");
  assert.equal(el("exportScope").value,"selected");
  assert.ok(model.selected.has("1")&&probabilityView.hidden.has("2"));
});
