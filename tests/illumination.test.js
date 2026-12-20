import test from 'node:test';
import assert from 'node:assert/strict';
import { illuminationRequest,illuminationResult,matchesIllumination,torch,unmeasured } from '../src/contracts/illumination.js';
import { surveyIllumination } from '../src/perception/illuminationSurvey.js';
import { buildKey } from '../src/contracts/build.js';
import { madeTorches,torchRecipe } from '../src/bootstrap/torchSupply.js';

/** @typedef {import('../src/contracts/build.js').Point} Point */
/** @typedef {import('../src/perception/illuminationSurvey.js').Cell} Cell */
/** @typedef {import('../src/contracts/illumination.js').IlluminationData} Data */
const center={x:0,y:17,z:0},base={intent:'illuminate',...center,radius:3,verticalRadius:0};

/** @param {object} [extra] */
function request(extra={}){
  const value=illuminationRequest({...base,...extra});assert.ok(value);return value;
}

function surface(){
  /** @type {Map<string,Cell|null>} */const cells=new Map();
  const solid=Object.freeze({stateId:1,name:'minecraft:stone',kind:/** @type {const} */('solid'),blockLight:0});
  const air=Object.freeze({stateId:0,name:'minecraft:air',kind:/** @type {const} */('air'),blockLight:0});
  /** @type {import('../src/perception/illuminationSurvey.js').SurveyPorts} */
  const ports={now:()=>0,current:()=>true,occupied:()=>false,permitted:()=>true,read:p=>{
    const id=buildKey(p);
    return cells.has(id)?cells.get(id)??null:p.y<17?solid:air;
  }};
  /** @param {Point} p @param {Cell|null} v */
  const set=(p,v)=>cells.set(buildKey(p),v);
  return {ports,air,solid,set};
}

test('照明范围按完整圆形和高度计算，实测、暗点、空缺与未核实位置分别计数',async()=>{
  assert.equal(request().requestedCount,29);assert.equal(request({radius:24,verticalRadius:6}).requestedCount,23309);
  const {ports,set,air,solid}=surface();
  set(center,{...air,blockLight:5});
  set({...center,x:1},{...air,blockLight:4});
  set({...center,x:2},{...air,blockLight:null});
  set({...center,x:3},null);
  set({...center,x:-1,y:16},air);
  set({...center,x:-2,y:18},solid);
  set({...center,x:-3},solid);
  const input=request({minLight:5});
  const survey=await surveyIllumination(input,center,ports);assert.ok(survey);
  const facts=survey.readings;
  assert.equal(facts.unknownCount,2);assert.equal(facts.checkedCount,24);assert.equal(facts.confirmedCount,1);
  assert.equal(facts.darkCount,23);assert.equal(facts.blockLight,0);
  const result=illuminationResult(input,'missing',facts);
  assert.equal(result.outcome,'partial');
  const data=/** @type {Data} */(result.data);assert.equal(data.remainingCount,25);
  assert.ok(matchesIllumination(data,'partial',input));
  assert.equal(matchesIllumination(data,'achieved',input),false);
  assert.equal(matchesIllumination({...data,blockLight:5},'partial',input),false);
  assert.equal(matchesIllumination({...data,position:{...center,x:4}},'partial',input),false);
  assert.equal(matchesIllumination({...data,position:{...center,y:18}},'partial',input),false);
});

test('选点按整个范围的可见光源、保护格与占位排除，恰好等于间距时可以布设',async()=>{
  const {ports,set,air}=surface();
  const lamp={...air,stateId:2,name:torch,kind:/** @type {const} */('other'),blockLight:14};
  set({...center,x:2},lamp);set({...center,x:3},lamp);
  const input=request({minDistanceBetweenTorches:2,protect:[center]});
  const result=await surveyIllumination(input,center,{...ports,occupied:p=>p.z===1?true:p.z===-1?null:false});
  assert.ok(result);assert.equal(result.readings.confirmedCount,2);
  const points=result.selected.map(row=>row.point);
  assert.ok(points.some(p=>p.x===-1&&p.z===0));
  for(const p of points){
    assert.ok(p.x||p.z);assert.notEqual(Math.abs(p.z),1);
    assert.ok(Math.hypot(p.x-2,p.z)>=2&&Math.hypot(p.x-3,p.z)>=2);
    assert.ok(points.every(q=>p===q||Math.hypot(p.x-q.x,p.z-q.z)>=2));
  }
  const exact=await surveyIllumination(request({minDistanceBetweenTorches:2}),center,ports);
  assert.deepEqual(exact?.selected[0]?.point,center);
  const far=await surveyIllumination(request({minDistanceBetweenTorches:Number.MAX_SAFE_INTEGER}),center,ports);
  assert.deepEqual(far?.selected,[]);
});

test('受保护邻格阻止的首选点不预留间距，唯一暗点受阻时不安排制作',async()=>{
  const {ports,air,set}=surface(),input=request();
  const permitted=(/** @type {Point} */ point)=>buildKey(point)!==buildKey(center);
  const next=await surveyIllumination(input,center,{...ports,permitted});
  assert.deepEqual(next?.selected[0]?.point,{...center,z:-1});
  for(let x=-3;x<=3;x++)for(let z=-3;z<=3;z++)if(x||z)set({x,y:17,z},{...air,blockLight:1});
  const blocked=await surveyIllumination(input,center,{...ports,permitted});
  assert.equal(blocked?.readings.darkCount,1);assert.deepEqual(blocked?.selected,[]);
});

test('垂直范围查每个可站立层，观察换代时不发布旧点，未知光照不按距离填亮',async()=>{
  const {ports,set,air,solid}=surface();
  const input=request({verticalRadius:3,minDistanceBetweenTorches:1});
  set({...center,y:19},solid);set({...center,y:20},{...air,blockLight:null});
  const result=await surveyIllumination(input,center,ports);assert.ok(result);
  assert.equal(result.readings.checkedCount,29);assert.equal(result.readings.unknownCount,1);
  assert.equal(result.selected.length,29);assert.equal(result.readings.darkCount,29);
  let n=0,time=0;
  assert.equal(await surveyIllumination(input,center,{...ports,current:()=>++n<3,now:()=>time+=10}),null);
  const missing=await surveyIllumination(input,center,{...ports,read:()=>null});
  assert.deepEqual(missing?.readings,{...unmeasured(input),position:center});
});

test('火把配方限定产出、原料种类和组件，不能把未入包的产出计作可用材料',()=>{
  const expected={id:torch,count:4,components:[]};
  const coal={itemIds:['minecraft:coal','minecraft:charcoal']},stick={itemIds:['minecraft:stick']};
  const recipe={id:torch,kind:'shaped',result:expected,ingredients:[coal,stick]};
  /** @param {object} row */
  const check=row=>torchRecipe(/** @type {NonNullable<ReturnType<typeof import('../src/bootstrap/workstationAccess.js').readBook>>} */(
    /** @type {unknown} */({complete:true,recipes:[row]})),expected);
  assert.equal(check(recipe),recipe);
  for(const change of [{id:'other'},{kind:'special'},{result:{...expected,count:8}},
    {result:{...expected,components:[{type:'minecraft:custom_name',value:'不同'}]}},
    {ingredients:[coal]},{ingredients:[stick,stick]},{ingredients:[{itemIds:[...coal.itemIds,'minecraft:diamond']},stick]}])
    assert.equal(check({...recipe,...change}),null);
  const consumed=[{item:'minecraft:coal',count:1},{item:'minecraft:stick',count:1}];
  const done={item:torch,completedBatches:1,craftedCount:4,storedCount:4,windowClosed:true,windowRef:null,consumed,remainders:[]};
  assert.ok(madeTorches(done));assert.equal(madeTorches({...done,storedCount:3}),false);
  assert.equal(madeTorches({...done,windowClosed:false}),false);
  assert.equal(madeTorches({...done,consumed:[...consumed,consumed[0]]}),false);
});

test('布设确认不替代实际光照，制作与放置未知时保留各自已确认的数字',()=>{
  const input=request({minLight:2,maxBlocks:1,autoCraft:false});
  const work={sentToServer:true,placedCount:1,consumedCount:1,craftedCount:0};
  const readings={position:null,checkedCount:29,confirmedCount:29,unknownCount:0,darkCount:0,blockLight:2};
  const done=/** @type {Data} */(illuminationResult(input,null,readings,work).data);
  assert.ok(matchesIllumination(done,'achieved',input));
  for(const changes of [{blockLight:null},{blockLight:1},{blockLight:16},{unknownCount:1},{confirmedCount:30},
    {sentToServer:false},{placedCount:2,consumedCount:2},{consumedCount:0},{craftedCount:4},{item:'minecraft:coal'}])
    assert.equal(matchesIllumination({...done,...changes},'achieved',input),false);
  const unseen=illuminationResult(input,'coverage',unmeasured(input),work);
  assert.equal(unseen.outcome,'partial');
  assert.ok(matchesIllumination(/** @type {Data} */(unseen.data),'partial',input));
  const lost=illuminationResult(input,'unknown',unmeasured(input),{...work,placedCount:0,consumedCount:null},true);
  assert.ok(matchesIllumination(/** @type {Data} */(lost.data),'unknown',input));
  assert.equal(matchesIllumination(/** @type {Data} */(lost.data),'partial',input),false);
});
