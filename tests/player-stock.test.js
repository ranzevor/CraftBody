import test from 'node:test';
import assert from 'node:assert/strict';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { getPlayerToolSpecs, validatePlayerParameters } from '../src/application/playerTools.js';
import { matchesStock, stockMessage } from '../src/contracts/stock.js';
import { createActionResult } from '../src/contracts/action-result.js';
import { formArguments, playerResultText } from '../web/shared.js';
import { playerApplicationFixture } from './helpers/playerApplication.js';

const spec=getPlayerToolSpecs().find(t=>t.name==='manage_inventory');
assert.ok(spec);
const accepts=new Ajv2020({strict:true}).compile(spec.inputSchema);
const target={x:8,y:17,z:10};
const stock=[{item:'bread',count:8,likeSlot:0}];
const progress={index:0,item:'minecraft:bread',requestedCount:8,plannedCount:3,movedCount:3,missingCount:2,remainingCount:2};
const request=(/** @type {string} */ requestKey)=>({requestKey,signal:new AbortController().signal});

test('整理与补货的窗口、数量和组件样本按相同的公开约束验证',()=>{
  const input={intent:'restock',stock,windowRef:'menu'};
  for(const row of [input,{intent:'organize',...target,stock:[{item:'stone',count:0}]},
    {intent:'restock',...target,stock,playerSlots:[28,27],containerSlots:[0],fixedPosition:true}]){
    assert.ok(accepts(row),JSON.stringify(accepts.errors));
    const value=validatePlayerParameters(row,'manage_inventory');
    assert.ok(Object.isFrozen(value.stock[0]));assert.equal(value.stock[0].item,'minecraft:'+row.stock[0].item);
  }
  for(const row of [{intent:'restock',stock},{...input,x:8},{...input,...target},{...input,playerSlots:[]},
    {...input,playerSlots:null},{...input,playerSlots:[1,1]},{...input,containerSlots:[90]},
    {...input,fixedPosition:false},{intent:'organize',stock,z:0,x:0},
    {...input,stock:[]},{...input,stock:[{item:'bread',count:0}]},{...input,stock:[{...stock[0],slot:23}]},
    {...input,stock:[{...stock[0],count:3565}]},{...input,stock:[{...stock[0],likeSlot:90}]}]){
    assert.equal(accepts(row),false,JSON.stringify(row));
    assert.throws(()=>validatePlayerParameters(row,'manage_inventory'),{code:'invalidParameters'});
  }
  for(const extra of [{stock:[...stock,{item:'minecraft:bread',count:5}]},{playerSlots:[10],containerSlots:[10]},
    {playerSlots:[30],containerSlots:[2]}]){
    assert.throws(()=>validatePlayerParameters({...input,...extra},'manage_inventory'),{code:'invalidParameters'});
  }
});

test('转移进度绑定请求顺序和所选容量，目标超出空间时不能用零计划伪造达标',()=>{
  const {item}=progress;
  const one={kind:/** @type {const} */('restock'),windowRef:'w',playerSlots:[9],stock:[{item,count:100}]};
  const row={index:0,item,requestedCount:100,plannedCount:0,movedCount:0,missingCount:0,remainingCount:0};
  const facts={items:[row],sentToServer:false,reason:null,message:null};
  assert.equal(matchesStock(facts,one,'achieved'),false);
  assert.equal(matchesStock({...facts,reason:'capacityExceeded',items:[{...row,remainingCount:36}]},one,'unmet'),true);
  const goals=[{item,count:1},{item:'minecraft:stone',count:1}];
  const two={...one,stock:goals};
  const items=goals.map((goal,index)=>({...row,item:goal.item,index,requestedCount:1}));
  assert.equal(matchesStock({...facts,items},two,'achieved'),false);
  assert.equal(matchesStock({...facts,items},{...two,playerSlots:[9,10]},'achieved'),true);
  assert.equal(matchesStock({...facts,items:items.slice().reverse()},{...two,playerSlots:[9,10]},'achieved'),false);
  const moved=items.map(it=>({...it,plannedCount:1,movedCount:1}));
  const fromOne={...two,playerSlots:[9,10],containerSlots:[0]};
  assert.equal(matchesStock({...facts,items:moved,sentToServer:true},fromOne,'achieved'),false);
  assert.equal(matchesStock({...facts,items:moved,sentToServer:true},{...fromOne,containerSlots:[0,1]},'achieved'),true);
});

test('角色的整理和补货复用同一请求，按服务端确认返回部分数量及未知行，拒绝错位投影',async t=>{
  const game=playerApplicationFixture();t.after(game.close);
  let calls=0;
  /** @type {import('../src/contracts/stock.js').StockData} */
  let next={items:[progress],sentToServer:true,reason:'quantityMismatch',message:'内部值',access:'closed'};
  /** @type {NonNullable<import('../src/contracts/player-application.js').InventoryActionsPort['prepareStock']>} */
  const prepareStock=input=>{
    assert.equal(input.kind,'restock');assert.equal(input.stock[0].item,'minecraft:bread');
    assert.deepEqual(input.container,target);assert.deepEqual(input.playerSlots,[27,28]);
    calls++;
    return async()=>createActionResult(next.reason==='unconfirmed'?'unknown':'partial',next);
  };
  Object.assign(game.bots[0],{inventoryActions:{prepareStock}});
  const {application:app}=game;
  const args={intent:'restock',stock:stock.map(row=>({...row})),...target,playerSlots:[27,28]};
  /** @param {string} key @param {object} [patch] */
  const call=async(key,patch={})=>/** @type {any} */(await app.call('manage_inventory',{...args,...patch},request(key)));
  /** @param {string} operationRef */
  async function status(operationRef){
    await new Promise(resolve=>setImmediate(resolve));
    return /** @type {any} */(await app.call('inspect_operations',{intent:'status',operationRef},request('status')));
  }
  const accepted=await call('one');
  assert.deepEqual(await call('one',{stock:[{...stock[0],item:'minecraft:bread'}],playerSlots:[28,27]}),accepted);
  assert.equal(calls,1);
  await assert.rejects(call('one',{intent:'organize'}),{code:'requestConflict'});
  const first=(await status(accepted.operation.ref)).data.operation;
  assert.equal(first.outcome,'partial');assert.deepEqual(first.data.items,[progress]);
  assert.equal(first.data.message,stockMessage('quantityMismatch'));
  next={...next,reason:'unconfirmed',access:'open',items:[{...progress,movedCount:null,remainingCount:null}]};
  const pending=await status((await call('two')).operation.ref);
  assert.equal(pending.data.operation.data.items[0].movedCount,null);
  next={...next,items:[{...progress,index:1}]};
  await assert.rejects(status((await call('three')).operation.ref),{code:'invalidResult'});
});

test('管理端保留库存清单、选定范围与未知转移件数',()=>{
  for(const intent of ['organize','restock']){
    const {properties,dependentRequired}=spec.inputSchema.oneOf.find((/** @type {any} */b)=>b.properties.intent.const===intent);
    const args=formArguments(properties,[['stock',JSON.stringify(stock)],['playerSlots','27,28'],['containerSlots','0，1'],
      ['windowRef','menu']],dependentRequired);
    assert.deepEqual(args,{stock,playerSlots:[27,28],containerSlots:[0,1],windowRef:'menu'});
    assert.throws(()=>formArguments(properties,[['stock','[]'],['windowRef','w']]));
    assert.throws(()=>formArguments(properties,[['stock',JSON.stringify(stock)],['playerSlots','27,27'],['windowRef','w']]));
    assert.throws(()=>formArguments(properties,[['stock',JSON.stringify(stock)]]));
    assert.throws(()=>formArguments(properties,[['stock',JSON.stringify(stock)],['windowRef','w'],['x','8'],['y','17'],['z','10']],dependentRequired));
  }
  const text=playerResultText({kind:'result',outcome:'unknown',data:{items:[{...progress,movedCount:null,remainingCount:null}],
    sentToServer:true,access:'open',message:'请核对'}});
  assert.match(text,/minecraft:bread/);assert.match(text,/已转移 尚未确认/);assert.match(text,/缺货 2/);
  assert.match(text,/窗口仍打开/);
});
