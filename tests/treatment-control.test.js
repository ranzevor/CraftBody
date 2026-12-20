import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { minecraftBlockRules as rules } from '../src/adapters/minecraft/blockRulesData.js';
import { minecraftEntityMath as trig } from '../src/adapters/minecraft/entityCollisionData.js';
import { createOrderedPacketSender } from '../src/adapters/minecraft/orderedPacketSender.js';
import { createTreatmentControl } from '../src/bootstrap/treatmentControl.js';
import { createActionResult, settleActionResult } from '../src/contracts/action-result.js';
import { validatePlayerResult } from '../src/application/playerResults.js';
import { matchesTreatment } from '../src/contracts/treatment.js';
import { formatBlockState } from '../src/contracts/block-work.js';
import { FakeClock } from './helpers/fakeClock.js';

/** @typedef {Parameters<typeof createTreatmentControl>[0]} Ports */
/** @typedef {import('../src/contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../src/contracts/effects.js').EffectIntent} Intent */
/** @typedef {import('../src/contracts/kernel.js').Position} Point */
/** @typedef {import('../src/contracts/treatment.js').TreatmentData} Data */
const target={x:0,y:64,z:2},above={...target,y:65},turn=()=>new Promise(resolve=>setImmediate(resolve));
/** @param {string} name */
function block(name){const rule=rules.stateByName?.(name);assert.ok(rule);return rule;}
const air=block('air'),soil=block('dirt'),farm=block('farmland');
/** @param {number} age */
function wheat(age){
  const base=block('wheat');
  let id=base.stateId;
  while(id>0&&rules.stateById(id-1).name===base.name)id--;
  for(;id<rules.stateCount;id++){
    const rule=rules.stateById(id);
    if(rule.name!==base.name)break;
    if(rule.properties.age===String(age))return rule;
  }
  throw new Error('未找到目标年龄的小麦。');
}
const armor={condition:'minecraft:match_tool',predicate:{items:{kind:'tag',registryRef:'minecraft:item',tagRef:'minecraft:enchantable/armor'}}};
const linear={type:'minecraft:linear',base:1,per_level_above_first:1};
const chance={type:'minecraft:fraction',numerator:linear,denominator:{...linear,base:2}};

/** @param {import('node:test').TestContext} t @param {string} [protection] @param {number} [from] */
function fixture(t,protection='unbreaking',from=36){
  const clock=new FakeClock(),life=new AbortController(),operation=new AbortController();
  const access={valid:true,lease:true,expireReading:false,interruptReadingBlock:false};
  const insert=protection==='eye',fertilize=protection==='meal'||insert;
  const scope={sessionRef:'treatment',epoch:1,dimensionEpoch:1,configurationEpoch:1,entityRevision:1};
  const context=/** @type {Context} */(/** @type {unknown} */({...scope,clock,signal:operation.signal,deadlineMonoMs:500}));
  const selection={scope,selected:0,source:'server'},slots=Array(46).fill({kind:'empty'});
  const enchantment=protection==='unbreakable'?{type:'minecraft:unbreakable',value:{showInTooltip:false}}:
    {type:protection==='stored'?'minecraft:stored_enchantments':'minecraft:enchantments',
      value:{levels:[{id:'minecraft:unbreaking',level:protection==='zeroLevel'?0:2}]}};
  let sequence=10,lastSequence=10,lastFullSequence=10,exchanges=0,written=0,confirmed=0;
  /** @param {number} damage */
  function hoe(damage){
    return {id:'minecraft:iron_hoe',count:1,components:[{type:'minecraft:max_stack_size',value:1},
      {type:'minecraft:max_damage',value:250},{type:'minecraft:damage',value:damage},
      ...(protection==='ordinary'?[]:[enchantment])]};
  }
  /** @param {number} count */
  const meal=count=>({id:insert?'minecraft:ender_eye':'minecraft:bone_meal',count,components:[{type:'minecraft:max_stack_size',value:64}]});
  slots[from]={kind:'resolved',value:fertilize?meal(2):hoe(3),source:{kind:'windowItems',windowId:0,sequence:10,slot:from}};
  if(from!==36)slots[36]={kind:'resolved',value:{id:'minecraft:dirt',count:1,components:[]}};
  /** @type {Ports['snapshot']} */
  const snapshot=()=>{
    if(access.expireReading)clock.advanceTo(500,{deferCallbacks:true});
    return /** @type {any} */({scope,windowId:0,layout:{kind:'player'},generation:1,stateId:4,lastSequence,
      lastFullSequence,cursor:{kind:'empty'},slots:[...slots]});
  };
  const bodies={value:{binding:{...scope,worldRevision:1},entities:[],lastSequence:1,localVehicleId:null}};
  const view={x:0.5,y:65,z:0.5,yaw:0,pitch:0},dimension='minecraft:overworld';
  const frame=block('end_portal_frame');
  function filledFrame(){
    for(let id=frame.stateId;id>=0;id--){
      const row=rules.stateById(id);
      if(row.name!==frame.name)break;
      if(row.properties.facing===frame.properties.facing&&row.properties.eye==='true')return row;
    }
    throw new Error('未取得同向已嵌眼门框。');
  }
  let ground=insert?frame:fertilize?wheat(6):soil,upper=air;
  /** @param {Point} p */
  const read=p=>p.x===0&&p.z===2?p.y===64?ground:p.y===65?upper:air:air;
  const domain=/** @type {NonNullable<ReturnType<Ports['getDomain']>>} */(/** @type {unknown} */({
    playerPort:{snapshot:()=>({scope,coverage:{player:true},identity:{entityId:1,resolvedDimension:{dimensionRef:dimension}},
      abilities:{gamemode:0},metadataFlags:{living:{usingItemRequested:false}},position:{position:view,replyCompleted:true},
      body:{eyePosition:{...view,y:66.62}},attributes:{attributes:[{key:'player.block_interaction_range',value:4.5}]}})},
    entityPort:{readSnapshot:()=>bodies,readClientSnapshot:()=>bodies},
    inventoryPort:{snapshot,window:()=>({generation:1,window:null}),
      itemDamageEffects:()=>protection==='absent'?null:[{requirements:{condition:'minecraft:inverted',term:armor},
        effect:{type:'minecraft:remove_binomial',chance:protection==='zeroChance'?0:chance}}]},
    worldPort:{receiveSequence:()=>sequence,readBorder:()=>({value:{bounds:{minX:-16,maxX:16,minZ:-16,maxZ:16}}}),
      readTag:()=>({isCurrent:()=>protection!=='stale',value:{registryRef:'minecraft:item',tagRef:'minecraft:enchantable/armor',
        memberRefs:protection==='excluded'?['minecraft:iron_hoe']:[]}}),
      readBlock(/** @type {Point} */ p){
        if(access.interruptReadingBlock)operation.abort();
        return {stateRevision:sequence,value:{stateId:read(p).stateId,rule:read(p)}};
      }}
  }));
  const socket=Object.assign(new EventEmitter(),{write(/** @type {Buffer} */ bytes,/** @type {()=>void} */ done){
    written++;done();return true;
  }});
  const sender=createOrderedPacketSender({socket,clock,signal:life.signal,isCurrent:()=>true,isConnected:()=>true,
    encode:async body=>body,onFailure:()=>{}});
  /** @type {ReturnType<typeof createTreatmentControl>} */let control;
  const game=/** @type {NonNullable<ReturnType<Ports['getGame']>>} */(/** @type {unknown} */({
    issuerPort:{issueIntent:(/** @type {Intent} */ value)=>value},
    async send(/** @type {Intent} */ intent){
      assert.equal(control.encode(intent,context).name,'block_place');
      await sender.enqueue(Buffer.from([0x38]),{signal:operation.signal,deadlineMonoMs:500,
        commit:write=>control.write(intent,()=>write())});
      control.submitted(intent,context,false);
    }
  }));
  control=createTreatmentControl({trig,getDomain:()=>domain,getGame:()=>game,selection:()=>/** @type {any} */(selection),
    snapshot,valid:()=>access.valid,validate:()=>access.lease,register:()=>({}),confirm:()=>{confirmed++;return true;},
    viewReady:(yaw,pitch)=>view.yaw===yaw&&view.pitch===pitch,nextSequence:()=>4,
    orient:async(yaw,pitch)=>{Object.assign(view,{yaw,pitch});return true;},
    visible:position=>({position,block:formatBlockState(read(position)),dimension,reason:null,face:'up',
      coverage:{complete:true,strategy:'direct_line_of_sight'}}),
    withControls:(_,run)=>run(/** @type {any} */({})),reach:async()=>assert.fail(),selectHotbar:async()=>assert.fail(),
    async changeEquipment(){
      exchanges++;[slots[36],slots[from]]=[slots[from],slots[36]];
      return createActionResult('achieved',{});
    }});
  t.after(async()=>{life.abort();sender.stop();await sender.settle(clock.time+100);assert.equal(clock.pendingCount,0);});
  /** @param {string} event */
  function receive(event){
    // 先送回包，再恢复等候中的动作，覆盖计时器或取消回调尚未收尾的窗口。
    if(event==='deadline'||event==='almost')return clock.advanceTo(event==='deadline'?500:499,{deferCallbacks:true});
    if(event==='cancel')return operation.abort();
    if(event==='lease'){access.lease=false;return;}
    if(event==='context'){access.valid=false;return;}
    if(event==='resume'){access.valid=true;access.lease=true;return;}
    if(event==='expireReading'){access.expireReading=true;return;}
    if(event==='interruptReadingBlock'){access.interruptReadingBlock=true;return;}
    sequence++;
    if(event==='ack')control.acknowledge(domain,4);
    else if(event==='column')control.observeColumn(domain,0,0);
    else if(event==='block'||event==='blocked'){
      const position=event==='block'?target:above;
      if(event==='block'){
        ground=insert?filledFrame():fertilize?wheat(7):farm;
        if(insert){assert.equal(ground.properties.eye,'true');assert.equal(ground.properties.facing,frame.properties.facing);}
      }else upper=soil;
      control.observeBlocks(domain,[{position,stateId:read(position).stateId}],sequence);
    }else{
      lastSequence=sequence;
      if(event==='full')lastFullSequence=sequence;
      if(event==='move'||event==='undo'){
        slots[12]={kind:event==='move'?'resolved':'empty',value:event==='move'?meal(1):null,
          source:{windowId:0,kind:'setSlot',slot:12,sequence}};
      }else if(event!=='other'){
        const kind=event==='full'||event==='oldFull'?'windowItems':'setSlot';
        const windowId=event==='external'?2:event==='raw'?-2:0;
        slots[36]={kind:'resolved',value:fertilize?meal(event==='use'?1:2):hoe(event==='wear'?4:3),
          source:{windowId,kind,slot:event==='wrongSlot'?37:36,sequence:event==='old'?10:sequence}};
      }
      control.observeWindow(domain);
    }
  }
  /** @param {string[]} events @param {import('../src/contracts/operation.js').OperationCleanupResult['status']} [status] */
  async function run(events,status='settled'){
    /** @type {import('../src/contracts/treatment.js').TreatmentRequest} */
    const request=Object.freeze({...target,operation:insert?'insert':fertilize?'fertilize':'till',from,fixedPosition:true});
    const pending=control.prepare(request)(context);
    await turn();
    if(!written)assert.fail('预期方块处理写出，实际为 '+JSON.stringify(await Promise.race([pending,turn()])));
    assert.equal(written,1);
    for(const event of events)receive(event);
    clock.advanceTo(Math.max(25,clock.time));await turn();clock.advanceTo(500);
    const result=settleActionResult(await pending,{status,releasedResources:[],unknownEffects:[],confirmedChanges:[],issues:[]});
    const data=/** @type {Data} */(result.data);
    assert.ok(matchesTreatment(data,result.outcome,request));assert.equal(written,1);
    return {outcome:result.outcome,data,confirmed,exchanges};
  }
  return {run,slots};
}

test('原槽或完整窗口的零损耗回执可早于或晚于方块和确认包，暂借的锄归还原槽',async t=>{
  for(const events of [['slot','ack','block'],['ack','full','block'],['block','ack','raw'],['slot','other','block','ack']]){
    const f=fixture(t,'unbreaking',12),result=await f.run(events);
    assert.equal(result.outcome,'achieved',JSON.stringify(result));
    assert.equal(result.data.durabilityUsed,0);assert.equal(result.data.consumedCount,0);
    assert.equal(result.data.handStatus,'restored');assert.equal(result.exchanges,2);
    assert.equal(f.slots[12].value.id,'minecraft:iron_hoe');assert.equal(result.confirmed,1);
  }
});

test('只有确认包、其他槽、旧回执或其他窗口不能确认零损耗',async t=>{
  for(const event of ['none','other','wrongSlot','old','oldFull','external']){
    const result=await fixture(t,'unbreakable').run(['block','ack',...(event==='none'?[]:[event])]);
    assert.equal(result.outcome,'unknown',event);assert.equal(result.confirmed,0);
    assert.equal(result.data.reason,'cost_unconfirmed');assert.equal(result.data.durabilityUsed,null);
    assert.equal(result.data.changed,true);
  }
});

test('没有有效免损机制时，原槽不变也不足以确认费用',async t=>{
  for(const kind of ['ordinary','stored','absent','zeroLevel','zeroChance','stale','excluded']){
    const result=await fixture(t,kind).run(['slot','ack','block']);
    assert.equal(result.outcome,'unknown',kind);assert.equal(result.data.reason,'cost_unconfirmed');
    assert.equal(result.confirmed,0);
  }
  const fixed=await fixture(t,'unbreakable').run(['block','full','ack']);
  assert.equal(fixed.outcome,'achieved');assert.equal(fixed.data.durabilityUsed,0);
});

test('实际损耗覆盖先到的未变快照，写后上方冲突的具体原因不会被手部收尾抹去',async t=>{
  const worn=await fixture(t,'unbreaking').run(['slot','block','wear','ack']);
  assert.equal(worn.outcome,'achieved');assert.equal(worn.data.durabilityUsed,1);
  const conflict=await fixture(t,'ordinary').run(['wear','blocked','ack']);
  assert.equal(conflict.outcome,'unknown');assert.equal(conflict.data.reason,'changed');
  assert.equal(conflict.data.durabilityUsed,1);assert.equal(conflict.confirmed,0);
});

test('期限、取消、租约和原上下文失效后不接收成熟回包，保留先前确认的骨粉实耗',async t=>{
  for(const end of ['deadline','cancel','lease','context']){
    const result=await fixture(t,'meal').run(['use','ack',end,'block','resume']);
    assert.equal(result.outcome,'unknown',end);assert.equal(result.confirmed,0);
    assert.equal(result.data.consumedCount,1);assert.equal(result.data.sentToServer,true);
    assert.equal(result.data.afterBlock,null);assert.equal(result.data.changed,null);assert.equal(result.data.mature,null);
  }
});

test('失效前已看到成熟，迟到的扣料和区块变化不补齐或覆盖原事实',async t=>{
  for(const end of ['deadline','cancel','context','lease','expireReading']){
    const result=await fixture(t,'meal').run(['block','ack',end,'use','column','resume']);
    assert.equal(result.outcome,'unknown',end);assert.equal(result.confirmed,0);
    assert.equal(result.data.reason,'cost_unconfirmed');assert.equal(result.data.consumedCount,null);
    assert.equal(result.data.afterBlock,'minecraft:wheat[age=7]');
    assert.equal(result.data.changed,true);assert.equal(result.data.mature,true);
  }
});

test('迟到的确认包或最终读块期间的取消不能确认整次操作，保留费用和地块变化',async t=>{
  for(const end of ['deadline','cancel','context','lease','interruptReadingBlock']){
    const result=await fixture(t,'ordinary').run(['block','wear',end,'ack','resume']);
    assert.equal(result.outcome,'unknown',end);assert.equal(result.confirmed,0);
    assert.equal(result.data.changed,true);assert.equal(result.data.durabilityUsed,1);
  }
});

test('同批跨槽归还会撤销嵌眼或骨粉的实耗，不用顺序较早的手槽回包确认',async t=>{
  for(const kind of ['eye','meal']){
    for(const events of [['ack','block','use','move'],['block','use','move','ack'],['block','use','ack','move','undo'],
      ['ack','block','use','column','move'],['block','use','column','move','undo','ack']]){
      const result=await fixture(t,kind).run(events);
      assert.equal(result.outcome,'unknown',JSON.stringify(result));assert.equal(result.confirmed,0);
      assert.equal(result.data.consumedCount,null);assert.equal(result.data.changed,true);
    }
    const normal=await fixture(t,kind).run(['ack','block','use']);
    assert.equal(normal.outcome,'achieved');assert.equal(normal.confirmed,1);assert.equal(normal.data.consumedCount,1);
    const partial=await fixture(t,kind).run(['block','use']);
    assert.equal(partial.outcome,'unknown');assert.equal(partial.confirmed,0);assert.equal(partial.data.consumedCount,1);
  }
});

test('期限前一毫秒收齐的成熟、扣料与确认不受迟到冲突影响',async t=>{
  const result=await fixture(t,'meal').run(['almost','block','use','ack','deadline','blocked','column']);
  assert.equal(result.outcome,'achieved');assert.equal(result.confirmed,1);
  assert.equal(result.data.mature,true);assert.equal(result.data.consumedCount,1);
});

test('收尾不完整时降为未知，保留真实地块变化和原槽损耗',async t=>{
  const result=await fixture(t,'ordinary').run(['block','wear','ack'],'timeout');
  assert.equal(result.confirmed,1);assert.equal(result.outcome,'unknown');
  assert.equal(result.data.changed,true);assert.equal(result.data.durabilityUsed,1);
  assert.equal(result.data.reason,'unconfirmed');
  validatePlayerResult('operate_block',{kind:'result',operation:{ref:'till',state:'failed'},outcome:'unknown',data:result.data,
    error:{code:'EFFECT_UNCONFIRMED',message:'请查询',retry:'inspect_first'}},'treat');
});

test('耕作的公开终态和恢复查询同样核对土壤、点击面与实际作物生长',async t=>{
  const {data:soil}=await fixture(t).run(['block','wear','ack']);
  const crop=/** @type {Data} */({...soil,item:'minecraft:bone_meal',operation:'fertilize',beforeBlock:'minecraft:wheat[age=2]',
    afterBlock:'minecraft:wheat[age=5]',mature:false,consumedCount:1,durabilityUsed:null,broken:null});
  /** @param {Data} data @param {boolean} valid */
  function check(data,valid){
    const operation={ref:'treatment',state:'completed'};
    const reply={kind:'result',outcome:'achieved',operation,data};
    const detail={...operation,outcome:'achieved',data};
    const recovered={kind:'result',outcome:'achieved',data:{operation:detail,acknowledged:false}};
    const control={kind:'result',outcome:'not_applicable',data:{targetOperation:detail,changed:false}};
    assert.equal(matchesTreatment(data,'achieved'),valid);
    for(const [name,intent,value] of /** @type {const} */([['operate_block','treat',reply],['use_item','use',reply],
      ['inspect_operations','status',recovered],['control_operations','interrupt',control]])){
      for(const key of [intent,undefined]){
        const validate=()=>validatePlayerResult(name,value,key);
        if(valid)assert.doesNotThrow(validate);
        else assert.throws(validate,/公开输出契约/);
      }
    }
  }
  const frame=/** @type {Data} */({...crop,item:'minecraft:ender_eye',operation:'insert',mature:null,
    beforeBlock:'minecraft:end_portal_frame[eye=false,facing=north]',afterBlock:'minecraft:end_portal_frame[eye=true,facing=north]'});
  check(frame,true);check({...frame,afterBlock:'minecraft:end_portal_frame[eye=true,facing=south]'},false);
  check({...frame,consumedCount:0},false);
  const candle=/** @type {Data} */({...soil,item:'minecraft:flint_and_steel',operation:'light',
    beforeBlock:'minecraft:red_candle[candles=3,lit=false,waterlogged=false]',
    afterBlock:'minecraft:red_candle[candles=3,lit=true,waterlogged=false]'});
  check(candle,true);check({...candle,afterBlock:'minecraft:red_candle[candles=2,lit=true,waterlogged=false]'},false);
  check({...candle,broken:true,consumedCount:0},false);
  check(soil,true);check(crop,true);check({...crop,afterBlock:'minecraft:wheat[age=7]',mature:true},true);
  for(const change of /** @type {const} */([{beforeBlock:'minecraft:stone'},{face:'down'},
    {afterBlock:'minecraft:farmland[moisture=9]'},{afterBlock:'minecraft:farmland'},{afterBlock:'minecraft:dirt_path'}]))
    check({...soil,...change},false);
  for(const afterBlock of ['minecraft:wheat','minecraft:wheat[age=2]','minecraft:wheat[age=1]','minecraft:wheat[age=8]',
    'minecraft:wheat[age=7]','minecraft:carrots[age=3]'])check({...crop,afterBlock},false);
  check({...crop,beforeBlock:'minecraft:wheat'},false);
});
