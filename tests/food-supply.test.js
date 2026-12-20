import test from 'node:test';
import assert from 'node:assert/strict';
import { createActionResult,settleActionResult } from '../src/contracts/action-result.js';
import { foodRequest,matchesFood } from '../src/contracts/food-supply.js';
import { createFoodControl } from '../src/bootstrap/foodSupply.js';
import { noPickup,pickupResult } from '../src/contracts/pickup.js';
import { playerWindowLayout } from '../src/inventory/windowLayout.js';
import { FakeClock } from './helpers/fakeClock.js';

/** @typedef {Parameters<typeof createFoodControl>[0]} Ports */
/** @typedef {import('../src/contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../src/contracts/food-supply.js').FoodData} Data */
/** @typedef {import('../src/contracts/inventory-transaction.js').InventoryStack} Stack */
/** @typedef {import('../src/contracts/player-inventory.js').InventorySlot} Slot */

const empty=/** @type {const} */({status:'settled',releasedResources:[],confirmedChanges:[],unknownEffects:[],issues:[]});
/** @param {number} count @param {string} [label] @returns {Stack} */
function bread(count,label){
  return {id:'minecraft:bread',count,components:[
    {type:'minecraft:max_stack_size',value:64},{type:'minecraft:food',value:{nutrition:5,saturation:6}},
    ...label?[{type:'minecraft:custom_name',value:label}]:[]
  ]};
}

function kitchen(){
  const clock=new FakeClock(),signal=new AbortController();
  const scope={sessionRef:'food',epoch:1,configurationEpoch:1,dimensionEpoch:1,entityRevision:1};
  const context=/** @type {Context} */({...scope,executionGeneration:1,operationRef:'meal',contextRef:'context',
    parentContextRef:null,authorizationScope:{botRef:'test',permissions:['observe','itemUse','motion','window','interact']},
    clock,signal:signal.signal,deadlineMonoMs:5000,operationDeadlineMonoMs:5000});
  const state={stock:0,hunger:10,sample:'',generation:1,sequence:1,ingredients:3};
  /** @param {number} index @returns {Slot} */
  function slot(index){
    const value=index===9&&state.stock?bread(state.stock,state.sample):null;
    return {kind:value?'resolved':'empty',value,reason:null,
      source:{kind:'windowItems',windowId:0,stateId:1,slot:index,sequence:state.sequence}};
  }
  /** @type {Ports['snapshot']} */
  const snapshot=()=>({scope,generation:state.generation,layout:playerWindowLayout,stateId:1,windowId:0,
    slots:Array.from({length:46},(_,i)=>slot(i)),cursor:slot(-1),lastSequence:state.sequence,lastFullSequence:state.sequence});
  const domain=/** @type {NonNullable<ReturnType<Ports['getDomain']>>} */(/** @type {unknown} */({
    entityPort:{passenger:()=>({ride:null})},inventoryPort:{snapshot},
    playerPort:{snapshot:()=>({scope,coverage:{player:true},abilities:{gamemode:0},deathObserved:false,
      position:{replyCompleted:true,lastCorrection:null},vitals:{lastHealthInput:{sequence:state.sequence,food:state.hunger}}})},
    recipePort:{snapshot:()=>({complete:true,recipes:[{id:'minecraft:bread',kind:'shaped',result:bread(1),
      ingredients:Array.from({length:state.ingredients},()=>({itemIds:['minecraft:wheat']}))}]})}
  }));
  /** @type {Ports} */
  const ports={getDomain:()=>domain,valid:()=>true,readyForNextLeg:()=>true,snapshot,defaultStack:()=>bread(1),
    pickup:()=>assert.fail('不应额外拾取'),eat:async()=>assert.fail('不应额外进食'),
    workbench:{referenceFor:()=>'recipe',craft:async()=>assert.fail('不应额外制作')}};
  /** @param {Record<string,unknown>} fields */
  function prepare(fields){
    const request=foodRequest({item:'bread',...fields});
    const run=createFoodControl(ports).prepare(request);
    return async()=>{
      const result=await run(context,/** @type {any} */({}));
      const data=/** @type {Data} */(result.data);
      assert.ok(matchesFood(data,result.outcome,request),JSON.stringify(result));
      return {result,data};
    };
  }
  return {state,context,ports,prepare,signal};
}

test('采集到指定实体和另一同组件食物时，保留本人确认的部分，不把总量当成授权所得',async()=>{
  const f=kitchen();
  f.ports.pickup=input=>async()=>{
    f.state.stock=2;
    return pickupResult(input,null,{...noPickup,confirmedCount:1,storedCount:1},true);
  };
  const {result,data}=await f.prepare({sources:['drops'],entityRef:'one',targetCount:1})();
  assert.equal(result.outcome,'unknown');assert.equal(data.storedCount,1);
  assert.equal(data.finalCount,null);assert.equal(data.remainingCount,null);assert.equal(data.consumedCount,0);
});

test('已签发的组件样本不追认排队时换入的变体，配方改变不尝试开台',async()=>{
  const f=kitchen();f.state.stock=1;
  const queued=f.prepare({sources:['inventory'],targetFood:15,likeSlot:9});
  f.state.sample='新名字';
  const {result,data}=await queued();
  assert.equal(result.outcome,'unmet');assert.equal(data.sentToServer,false);
  assert.match(data.message??'',/样本/);
  f.state.ingredients=4;
  const recipe=await f.prepare({sources:['craft'],count:1})();
  assert.equal(recipe.result.outcome,'unmet');assert.match(recipe.data.message??'',/配方/);
});

test('迟到的双确认保留已吃份数，达标和部分完成分别结算。单边回执不能冒充进食成功',async()=>{
  for(const mode of ['partial','achieved','inventory','none']){
    const f=kitchen();f.state.stock=2;
    const targetFood=mode==='achieved'?15:20;
    f.ports.eat=async(_input,context,allowance)=>{
      assert.equal(context,f.context);assert.equal(allowance.initialCount,2);
      assert.equal(allowance.limit,targetFood===15?1:2);
      const facts={sentToServer:true,foodBefore:10,foodAfter:null,consumedCount:null,confirmedCount:0};
      return createActionResult('unknown',facts,()=>{
        if(mode==='none')return createActionResult('unknown',facts);
        f.state.stock=1;
        if(mode==='inventory')return createActionResult('unknown',{...facts,consumedCount:1});
        f.state.hunger=15;
        return createActionResult(mode==='partial'?'partial':'achieved',{...facts,confirmedCount:1,consumedCount:1,foodAfter:15});
      });
    };
    const {result,data}=await f.prepare({sources:['inventory'],targetFood})();
    assert.equal(result.outcome,'unknown');assert.equal(data.finalCount,null);
    const settled=settleActionResult(result,empty),facts=/** @type {Data} */(settled.data);
    assert.equal(settled.outcome,mode==='partial'||mode==='achieved'?mode:'unknown',mode);
    assert.equal(facts.consumedCount,mode==='none'?null:1);
    assert.equal(facts.finalCount,mode==='none'?null:1);
    assert.equal(facts.remainingCount,mode==='partial'?5:mode==='achieved'?0:null);
    assert.ok(matchesFood(facts,settled.outcome));assert.equal(settleActionResult(result,empty),settled);
  }
});
