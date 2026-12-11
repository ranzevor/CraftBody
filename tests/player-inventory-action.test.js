import test from 'node:test';
import assert from 'node:assert/strict';
import { createActionResult } from '../src/contracts/action-result.js';
import { playerApplicationFixture } from './helpers/playerApplication.js';
import { PlayerToolError } from '../src/application/playerTools.js';

const signal = new AbortController().signal;
const flush = async () => { for (let i = 0; i < 80; i++) await Promise.resolve(); };

test('穿戴与卸装使用有限参数和实际装备结果，操作请求去重',async t=>{
  const calls=/** @type {unknown[]} */([]);
  const f=playerApplicationFixture({inventoryActions:{transfer:async()=>({status:'notSent',requested:0,moved:0,reason:'sourceEmpty',clicks:[]}),
    equipment:async(kind,input)=>{calls.push({kind,input});return createActionResult('achieved',{equipmentSlot:'head',item:'minecraft:iron_helmet',
      fromSlot:kind==='equip'?9:5,toSlot:kind==='equip'?5:9,displacedToSlot:null,movedCount:1,changed:true,message:null});}}});t.after(f.close);
  for(const invalid of [{intent:'equip'},{intent:'equip',from:8},{intent:'equip',from:9,equipmentSlot:'saddle'},
    {intent:'equip',from:9,to:5},{intent:'unequip',to:9},{intent:'unequip',equipmentSlot:'head',to:45}])
    await assert.rejects(f.application.call('manage_inventory',invalid,{requestKey:'bad-gear',signal}),e=>e instanceof PlayerToolError&&e.code==='invalidParameters');
  for(const args of [{intent:'equip',from:9,item:'iron_helmet',equipmentSlot:'head'},{intent:'unequip',equipmentSlot:'head',to:9}]){
    const req={requestKey:args.intent,signal}, accepted=/** @type {any} */(await f.application.call('manage_inventory',args,req));
    assert.deepEqual(await f.application.call('manage_inventory',args,req),accepted);await flush();
    const state=/** @type {any} */(await f.application.call('inspect_operations',{intent:'status',operationRef:accepted.operation.ref},{requestKey:'check-'+args.intent,signal}));
    assert.equal(state.data.operation.outcome,'achieved');assert.equal(state.data.operation.data.item,'minecraft:iron_helmet');
  }
  assert.equal(calls.length,2);
});

test('热栏接受0至8整数，重复请求共用操作及实际选择终态',async t=>{
  /** @type {number[]} */const calls=[];
  const f=playerApplicationFixture({inventoryActions:{
    transfer:async()=>({status:'notSent',requested:0,moved:0,reason:'sourceEmpty',clicks:[]}),
    hotbar:async index=>{calls.push(index);return {status:'selected',selectedHotbarSlot:index,sentToServer:true,serverCorrectionSlot:null};}
  }});t.after(f.close);
  for(const args of [{intent:'hotbar'},{intent:'hotbar',hotbarIndex:-1},{intent:'hotbar',hotbarIndex:9},
    {intent:'hotbar',hotbarIndex:1.5},{intent:'hotbar',hotbarIndex:'8'},{intent:'hotbar',hotbarIndex:8,to:44}])
    await assert.rejects(f.application.call('manage_inventory',args,{requestKey:'invalid',signal}),e=>e instanceof PlayerToolError&&e.code==='invalidParameters');
  for(const index of [0,8]){
    const args={intent:'hotbar',hotbarIndex:index},request={requestKey:'select-'+index,signal};
    const accepted=/** @type {any} */(await f.application.call('manage_inventory',args,request));
    assert.deepEqual(await f.application.call('manage_inventory',args,request),accepted);await flush();
    const result=/** @type {any} */(await f.application.call('inspect_operations',{intent:'status',operationRef:accepted.operation.ref},{requestKey:'get-'+index,signal}));
    assert.equal(result.data.operation.outcome,'achieved');
    assert.deepEqual(result.data.operation.data,{requestedHotbarSlot:index,selectedHotbarSlot:index,sentToServer:true,serverCorrectionSlot:null,message:null});
  }
  assert.deepEqual(calls,[0,8]);
});

test('精确数量转移与分栈只传入已声明参数，失败保留请求数量', async t => {
  /** @type {{from:number,to:number,count?:number}[]} */const calls = [];
  const f = playerApplicationFixture({ inventoryActions: {
    transfer: async input => { calls.push(input); return { status: 'notSent', requested: input.count ?? 16, moved: 0, reason: 'targetFull', clicks: [] }; },
    split: async input => { calls.push(input); return { status: 'completed', requested: input.count, moved: input.count, reason: null, clicks: [] }; }
  } });
  t.after(f.close);
  for (const intent of ['transfer', 'split']) {
    const accepted = /** @type {any} */(await f.application.call('manage_inventory', { intent, from: 36, to: 37, count: 5 }, { requestKey: intent, signal }));
    await flush();
    const status = /** @type {any} */(await f.application.call('inspect_operations', { intent: 'status', operationRef: accepted.operation.ref }, { requestKey: 'read-' + intent, signal }));
    assert.equal(status.data.operation.outcome, intent === 'split' ? 'achieved' : 'unmet');
    assert.equal(status.data.operation.data.requestedCount, 5); assert.equal(status.data.operation.data.movedCount, intent === 'split' ? 5 : 0);
  }
  assert.deepEqual(calls, [{ from: 36, to: 37, count: 5 }, { from: 36, to: 37, count: 5 }]);
  for (const args of [{ intent: 'split', from: 36, to: 37 }, { intent: 'transfer', from: 36, to: 37, count: 0 },
    { intent: 'split', from: 36, to: 37, count: 100 }, { intent: 'swap', from: 36, to: 37, count: 5 }]) {
    await assert.rejects(f.application.call('manage_inventory', args, { requestKey: 'bad', signal }), e => e instanceof PlayerToolError && e.code === 'invalidParameters');
  }
  assert.equal(calls.length, 2);
});

test('交换中断后的已确认归还进入同一终态，原接受回执保持可复用', async t => {
  let complete = () => {};
  /** @type {import('../src/contracts/inventory-transaction.js').InventoryRecoveryProgress|null} */let progress = null;
  const f = playerApplicationFixture({ inventoryActions: {
    transfer: async () => ({ status: 'notSent', requested: 0, moved: 0, reason: 'sourceEmpty', clicks: [] }),
    swap: async (input, context) => {
      assert.deepEqual(input, { from: 36, to: 37 });
      f.bots[0].operations.register(context, () => { progress = { kind: 'swap', fromCount: 16, toCount: 7, swapped: true }; });
      await new Promise(/** @param {(value?:void)=>void} resolve */resolve => { complete = resolve; });
      return { status: 'unknown', fromCount: 16, toCount: 7, swapped: null, confirmedSteps: 1, reason: 'cancelled', clicks: [] };
    },
    readProgress: () => progress
  } });
  t.after(f.close);
  const args = { intent: 'swap', from: 36, to: 37 };
  const accepted = /** @type {any} */(await f.application.call('manage_inventory', args, { requestKey: 'swap', signal }));
  await flush();
  await f.application.call('control_operations', { intent: 'interrupt', operationRef: accepted.operation.ref }, { requestKey: 'stop', signal });
  complete(); await flush();
  const status = /** @type {any} */(await f.application.call('inspect_operations', { intent: 'status', operationRef: accepted.operation.ref }, { requestKey: 'status', signal }));
  assert.equal(status.data.operation.state, 'completed'); assert.equal(status.data.operation.outcome, 'achieved');
  assert.deepEqual(status.data.operation.data, { fromSlot: 36, toSlot: 37, fromCount: 16, toCount: 7, swapped: true, message: null });
  assert.deepEqual(await f.application.call('manage_inventory', args, { requestKey: 'swap', signal }), accepted);
  progress = { kind: 'swap', fromCount: 16, toCount: 7, swapped: false };
  const stable = /** @type {any} */(await f.application.call('inspect_operations', { intent: 'status', operationRef: accepted.operation.ref }, { requestKey: 'stable', signal }));
  assert.equal(stable.data.operation.data.swapped, true);
});

test('归还效果未知时交换状态与剩余数量均保留未知，已确认数量保持', async t => {
  const f = playerApplicationFixture({ unknownEffects: true, inventoryActions: {
    transfer: async () => ({ status: 'partial', requested: 16, moved: 4, reason: 'cancelled', clicks: [] }),
    swap: async () => ({ status: 'partial', fromCount: 16, toCount: 7, swapped: false, confirmedSteps: 2, reason: 'cancelled', clicks: [] }),
    readProgress: () => null
  } });
  t.after(f.close);
  for (const intent of ['transfer', 'swap']) {
    const accepted = /** @type {any} */(await f.application.call('manage_inventory', { intent, from: 36, to: 37 }, { requestKey: intent, signal }));
    await flush();
    const status = /** @type {any} */(await f.application.call('inspect_operations', { intent: 'status', operationRef: accepted.operation.ref }, { requestKey: 'read-' + intent, signal }));
    assert.equal(status.data.operation.outcome, 'unknown'); assert.equal(status.data.operation.error.code, 'EFFECT_UNCONFIRMED');
    if (intent === 'swap') assert.equal(status.data.operation.data.swapped, null);
    else { assert.equal(status.data.operation.data.movedCount, 4); assert.equal(status.data.operation.data.remainingCount, null); }
  }
});

test('库存转移通过玩家队列受理，保留部分完成并复用同请求', async t => {
  let calls = 0;
  const f = playerApplicationFixture({ inventoryTransfer: async input => {
    calls++; assert.deepEqual(input, { from: 36, to: 37 });
    return { status: 'partial', requested: 16, moved: 4, reason: 'targetCapacity', clicks: [] };
  } });
  t.after(f.close);
  const args = { intent: 'transfer', from: 36, to: 37 };
  const first = /** @type {any} */(await f.application.call('manage_inventory', args, { requestKey: 'move', signal }));
  assert.equal(first.kind, 'accepted');
  const repeated = await f.application.call('manage_inventory', args, { requestKey: 'move', signal });
  assert.deepEqual(repeated, first);
  await flush();
  const status = /** @type {any} */(await f.application.call('inspect_operations', { intent: 'status', operationRef: first.operation.ref }, { requestKey: 'status', signal }));
  assert.equal(calls, 1); assert.equal(status.data.operation.state, 'failed'); assert.equal(status.data.operation.outcome, 'partial');
  assert.deepEqual(status.data.operation.data, { fromSlot: 36, toSlot: 37, requestedCount: 16, movedCount: 4, remainingCount: 12,
    message: '目标格容量不足，剩余物品已放回来源格。' });
  for (const field of ['clicks', 'effectRef', 'source', 'stateId', 'targetCapacity']) assert.equal(JSON.stringify(status).includes(field), false);
  assert.equal(f.bots[1].queue.inspect().retained, 0);
});

test('库存未发送与未知效果分别表达，失败不冒充完成', async t => {
  for (const unknown of [false, true]) {
    const f = playerApplicationFixture({ inventoryTransfer: async () => ({ status: unknown ? 'unknown' : 'notSent', requested: 16, moved: 0,
      reason: unknown ? 'clickSendFailed' : 'targetFull', clicks: [] }) });
    t.after(f.close);
    const accepted = /** @type {any} */(await f.application.call('manage_inventory', { intent: 'transfer', from: 36, to: 37 }, { requestKey: 'move', signal }));
    await flush();
    const status = /** @type {any} */(await f.application.call('inspect_operations', { intent: 'status', operationRef: accepted.operation.ref }, { requestKey: 'status', signal }));
    assert.equal(status.data.operation.state, 'failed'); assert.equal(status.data.operation.outcome, unknown ? 'unknown' : 'unmet');
    assert.equal(status.data.operation.data.remainingCount, unknown ? null : 16);
    if (unknown) assert.equal(status.data.operation.error.code, 'EFFECT_UNCONFIRMED');
  }
});

test('已受理库存转移中断后保留已确认数量，非法参数不发出动作', async t => {
  let complete = () => {};
  const f = playerApplicationFixture({ inventoryTransfer: async () => {
    await new Promise(/** @param {(value?:void)=>void} resolve */resolve => { complete = resolve; });
    return { status: 'partial', requested: 16, moved: 4, reason: 'cancelled', clicks: [] };
  } });
  t.after(f.close);
  for (const args of [{ intent: 'transfer', from: -1, to: 37 }, { intent: 'transfer', from: 36 }, { intent: 'transfer', from: 36, to: 37, amount: 3 }]) {
    await assert.rejects(f.application.call('manage_inventory', args, { requestKey: 'bad', signal }), e => e instanceof PlayerToolError && e.code === 'invalidParameters');
  }
  assert.equal(f.bots[0].queue.inspect().retained, 0);
  const accepted = /** @type {any} */(await f.application.call('manage_inventory', { intent: 'transfer', from: 36, to: 37 }, { requestKey: 'move', signal }));
  await flush();
  await f.application.call('control_operations', { intent: 'interrupt', operationRef: accepted.operation.ref }, { requestKey: 'stop', signal });
  complete(); await flush();
  const status = /** @type {any} */(await f.application.call('inspect_operations', { intent: 'status', operationRef: accepted.operation.ref }, { requestKey: 'status', signal }));
  assert.equal(status.data.operation.state, 'interrupted'); assert.equal(status.data.operation.outcome, 'partial');
  assert.equal(status.data.operation.data.movedCount, 4); assert.equal(status.data.operation.data.remainingCount, 12);
});

test('中断后明确未知的库存结果可查询且不能确认删除', async t => {
  let complete = () => {};
  const f = playerApplicationFixture({ inventoryTransfer: async () => {
    await new Promise(/** @param {(value?:void)=>void} resolve */resolve => { complete = resolve; });
    return { status: 'unknown', requested: 16, moved: 4, reason: 'cancelled', clicks: [] };
  } });
  t.after(f.close);
  const accepted = /** @type {any} */(await f.application.call('manage_inventory', { intent: 'transfer', from: 36, to: 37 }, { requestKey: 'move', signal }));
  await flush();
  await f.application.call('control_operations', { intent: 'interrupt', operationRef: accepted.operation.ref }, { requestKey: 'stop', signal });
  complete(); await flush();
  const status = /** @type {any} */(await f.application.call('inspect_operations', { intent: 'status', operationRef: accepted.operation.ref, acknowledgeTerminal: true }, { requestKey: 'status', signal }));
  assert.equal(status.data.operation.state, 'interrupted'); assert.equal(status.data.operation.outcome, 'unknown');
  assert.equal(status.data.operation.error.code, 'EFFECT_UNCONFIRMED'); assert.equal(status.data.operation.data.movedCount, 4);
  assert.equal(status.data.operation.data.remainingCount, null); assert.equal(status.data.acknowledged, false);
  assert.equal(f.bots[0].queue.inspect().retained, 1);
});
