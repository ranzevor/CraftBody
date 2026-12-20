import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeClock } from './helpers/fakeClock.js';
import { menuWindowLayout } from '../src/inventory/windowLayout.js';
import { inventoryStackState } from '../src/inventory/inventoryItem.js';
import { createInventoryTransactions, predictInventoryPickup, takeTradeChoice, takeCutChoice } from '../src/inventory/inventoryTransactions.js';
import { tradeTransition } from '../src/inventory/merchantMenu.js';
import { initialMerchant, matchesMerchant, merchantResult, resolveTrade, sameOffer, tradeGoal, tradeRequest } from '../src/contracts/merchant.js';

/** @typedef {import('../src/contracts/inventory-transaction.js').InventoryTransactionSnapshot} View */
/** @typedef {import('../src/contracts/inventory-transaction.js').InventoryStack} Stack */
/** @typedef {import('../src/contracts/entity-care.js').EntityData} Data */
const wheat='minecraft:wheat',emerald='minecraft:emerald';
const target={entityRef:'original',id:9,incarnation:7,species:'minecraft:villager'};
const offer={index:3,first:{item:wheat,count:2},second:null,output:{item:emerald,count:1},uses:2,maxUses:5,remaining:3,disabled:false};
const request=tradeRequest({tradeExecutions:2,maxInputCount:4},{target,offer});
/** @param {string} id @param {number} [count] @returns {Stack} */
const item=(id,count=1)=>({id,count,components:[{type:'minecraft:max_stack_size',value:64}],patch:[]});
/** @param {number} slot @param {Stack|null} value @param {number} sequence
 * @returns {import('../src/contracts/player-inventory.js').InventorySlot} */
const cell=(slot,value,sequence)=>({value,kind:value?'resolved':'empty',reason:null,source:{
  slot,sequence,stateId:sequence,windowId:slot===-1&&sequence>1?-1:4,kind:sequence===1?'windowItems':'setSlot'}});
/** @param {Record<number,Stack>} slots @returns {View} */
function opened(slots){
  return {scope:{sessionRef:'merchant',epoch:1,configurationEpoch:2,dimensionEpoch:3,entityRevision:4},
    windowId:4,windowRef:'current',generation:1,stateId:1,lastFullSequence:1,lastSequence:1,
    layout:menuWindowLayout('minecraft:merchant'),slots:Array.from({length:39},(_,i)=>cell(i,slots[i]??null,1)),
    cursor:cell(-1,null,1)};
}
/** @param {View} before @param {number} index @param {Stack|null} value @returns {View} */
function change(before,index,value){
  const seq=before.lastSequence+1,slot=cell(index,value,seq);
  const edit=index===-1?{cursor:slot}:{slots:before.slots.map((v,i)=>i===index?slot:v)};
  return {...before,...edit,stateId:seq,lastSequence:seq};
}

test('商人扣款与光标可先后确认，预览有余次可保持原值，售罄必须等到清空',()=>{
  const initial=opened({0:item(wheat,6),2:item(emerald)});
  const costs=[{count:2,stack:item(wheat)},{count:0,stack:null}];
  const output=inventoryStackState(initial.slots[2]);
  for(const cursorFirst of [false,true])for(const remaining of [1,3]){
    const {take}=tradeTransition(initial,costs,output,remaining);
    const first=cursorFirst?change(initial,-1,item(emerald)):change(initial,0,item(wheat,4));
    assert.equal(take(first,1),null);
    const second=cursorFirst?change(first,0,item(wheat,4)):change(first,-1,item(emerald));
    assert.equal(take(second,1),remaining===1?null:true);
    if(remaining===1)assert.equal(take(change(second,2,null),1),true);
  }
  for(const i of [0,1,2])assert.throws(()=>predictInventoryPickup(initial,i,0));
  const {check}=tradeTransition(initial,costs,output,3);
  const debit=change(initial,0,item(wheat,4));
  assert.ok(check(debit));assert.equal(check(change(debit,0,item(wheat,6))),false);
  assert.equal(check(debit),false);
  assert.equal(tradeTransition(initial,costs,output,3).check({...debit,generation:2}),false);
  assert.equal(tradeTransition(initial,costs,output,3).check({...debit,windowRef:'replacement'}),false);
});

test('直接交易只在同一商人精确匹配两项材料和所得，歧义与售罄均不另取报价',()=>{
  const priced={...offer,second:{item:'minecraft:apple',count:3}};
  const goal=tradeGoal({item:'emerald',payment:'wheat',paymentCount:2,secondPayment:'apple',secondPaymentCount:3,
    tradeExecutions:2,maxInputCount:10,entityRef:target.entityRef});
  const matched=resolveTrade(goal,target,[null,offer,null,priced]);
  assert.ok('trade' in matched);assert.equal(matched.trade.quote.offer,priced);
  assert.equal(matched.trade.quote.target,target);
  const data=initialMerchant(goal);
  const result=merchantResult({...data,sentToServer:true,changed:true,confirmedCount:2,consumedCount:10},null);
  const facts=/** @type {Data} */(result.data);
  assert.ok(matchesMerchant(facts,result.outcome,goal));
  for(const change of [{consumedCount:9},{item:wheat},{entityRef:'other'}])
    assert.equal(matchesMerchant({...facts,...change},result.outcome,goal),false);
  assert.deepEqual(resolveTrade(goal,{...target,entityRef:'x'},[priced]),{reason:'changed'});
  assert.deepEqual(resolveTrade(goal,target,[priced,{...priced,index:2}]),{reason:'ambiguousOffer'});
  assert.deepEqual(resolveTrade(goal,target,[{...priced,remaining:1}]),{reason:'stock'});
  for(const terms of [{first:{item:wheat,count:3}},{second:null},{second:{item:'minecraft:apple',count:2}},
    {output:{item:emerald,count:2}},{output:{item:'minecraft:bread',count:1}}]){
    assert.deepEqual(resolveTrade(goal,target,[null,{...priced,...terms}]),{reason:'termsMissing'});
  }
});

test('剩余次数相同也必须比较已用次数、上限、原索引和两项成本，不接受伪造的成功',()=>{
  assert.ok(sameOffer({...offer},offer));
  for(const edit of [{maxUses:6,uses:3},{index:4},{disabled:true},{second:offer.first},
    {first:{...offer.first,count:1}},{output:{...offer.output,count:2}}])assert.equal(sameOffer({...offer,...edit},offer),false);
  const data={...initialMerchant(request),sentToServer:true,changed:true,confirmedCount:2,consumedCount:4};
  const good=merchantResult(data,null);
  assert.ok(matchesMerchant(/** @type {Data} */(good.data),good.outcome,request));
  const unknown=merchantResult({...data,consumedCount:null,changed:null},null);
  const facts=/** @type {Data} */(unknown.data);
  assert.equal(unknown.outcome,'unknown');assert.equal(facts.reason,'unconfirmed');
  assert.doesNotMatch(facts.message??'',/已完成/);
  for(const code of ['stock','budget','materials','space']){
    const result=merchantResult(data,code);
    assert.equal(matchesMerchant(/** @type {Data} */(result.data),result.outcome,request),false);
  }
});

/** @param {'normal'|'payment'|'preview'|'store'|'full'} mode */
async function purchase(mode){
  let view=opened({30:item(wheat,6)});
  const clock=new FakeClock(),signal=new AbortController().signal;
  const context=/** @type {import('../src/contracts/kernel.js').ActionContext} */(/** @type {unknown} */(
    {...view.scope,clock,signal,operationRef:'buy',deadlineMonoMs:1200}));
  const lease=/** @type {import('../src/contracts/kernel.js').ControlLease} */(/** @type {unknown} */({state:'granted'}));
  const data=initialMerchant(request);
  /** @type {number[]} */const writes=[];
  let choices=0,confirmed=0;
  /** @type {ReturnType<typeof createInventoryTransactions>} */let service;
  /** @param {number} index @param {Stack|null} value */
  function set(index,value){
    view=change(view,index,value);
    service.observe();
  }
  service=createInventoryTransactions({snapshot:()=>view,validate:()=>({valid:true}),sendClick:async(cmd,ctx,grant,fence)=>{
    assert.equal(cmd.quickMove,undefined);assert.equal(cmd.button,0);
    assert.equal(ctx,context);assert.equal(lease,grant);assert.ok(fence.beforeSend());
    const i=cmd.slot;writes.push(i);
    if(i===2){
      const cost=inventoryStackState(view.slots[0]);
      set(0,item(wheat,cost.count-2));set(-1,item(emerald));
    }else{
      assert.ok(i>=3);
      if(mode==='store'){
        set(0,item('minecraft:apple'));set(0,item(wheat,4));
      }
      set(i,item(emerald,inventoryStackState(view.slots[i]).count+1));set(-1,null);
    }
    return {status:'sent',effectRef:{}};
  }});
  const reason=await service.trade(request,data,context,lease,{
    current:()=>true,confirm:()=>{confirmed++;},standard:id=>item(id),confirmChoice:()=>true,
    sendChoice:async proof=>{
      assert.equal(takeTradeChoice(proof,context,{...lease}),null);
      assert.equal(takeCutChoice(proof,context,lease),null);
      const selection=takeTradeChoice(proof,context,lease);
      assert.ok(selection);assert.ok(selection.current());assert.equal(selection.index,3);
      assert.equal(takeTradeChoice(proof,context,lease),null);
      choices++;selection.begin();
      set(0,item(wheat,6));
      if(mode==='payment'){set(0,null);set(0,item(wheat,6));}
      set(2,item(emerald));
      if(mode==='preview'){set(2,null);set(2,item(emerald));}
      set(30,null);
      if(mode==='full'){
        const seq=view.lastSequence+1;
        const slots=view.slots.map((slot,i)=>({...cell(i,inventoryStackState(slot).stack,seq),
          source:{kind:/** @type {const} */('windowItems'),windowId:4,stateId:seq,sequence:seq,slot:i}}));
        view={...view,slots,stateId:seq,lastSequence:seq,lastFullSequence:seq};service.observe();
      }
      return {status:'sent',effectRef:{}};
    }});
  return {reason,data,writes,choices,confirmed,canReturn:()=>service.canReturnWindowInputs(context)};
}

test('原报价只能选择一次。空值回退与入包途中付款格被改后恢复均会锁存冲突，同内容整窗更新合法',async()=>{
  for(const mode of /** @type {const} */(['normal','full','payment','preview','store'])){
    const result=await purchase(mode);
    assert.equal(result.choices,1);
    if(mode==='normal'||mode==='full'){
      assert.equal(result.reason,null);assert.equal(result.data.confirmedCount,2);assert.equal(result.data.consumedCount,4);
      assert.deepEqual(result.writes,[2,3,2,3]);assert.equal(result.confirmed,4);assert.ok(result.canReturn());
    }else{
      assert.equal(result.reason,'unconfirmed');
      assert.deepEqual(result.writes,mode==='store'?[2,3]:[]);
      assert.equal(result.data.confirmedCount,mode==='store'?1:0);
    }
  }
});
