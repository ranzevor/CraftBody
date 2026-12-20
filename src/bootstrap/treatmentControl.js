import { readOrderedWriteAttempt } from '../adapters/minecraft/orderedPacketSender.js';
import { minecraftBlockRules } from '../adapters/minecraft/blockRulesData.js';
import { createActionResult, settleActionResult } from '../contracts/action-result.js';
import { formatBlockState, matchesBlockState, parseBlockState } from '../contracts/block-work.js';
import { initialTreatment, treatmentResult, treatmentEffect, planTreatment, requiresAirAbove } from '../contracts/treatment.js';
import { countMatchingInventory, inventoryStackState, sameInventoryItem, sameInventoryStackState } from '../inventory/inventoryItem.js';
import { chooseTreatmentItem, treatmentCost } from '../inventory/treatmentItem.js';
import { interactionStance } from './blockApproach.js';
import { pickBlockTarget } from './blockInteractionTransport.js';
import { withTreatmentHand } from './treatmentHand.js';

/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/kernel.js').ControlLease} Lease */
/** @typedef {import('../contracts/kernel.js').Position} Point */
/** @typedef {import('../contracts/effects.js').EffectIntent} Intent */
/** @typedef {import('../contracts/action-result.js').ActionResult} Action */
/** @typedef {import('../contracts/treatment.js').TreatmentRequest} Request */
/** @typedef {import('../contracts/treatment.js').TreatmentData} Data */
/** @typedef {import('../contracts/treatment.js').TreatmentPlan} Plan */
/** @typedef {import('./treatmentHand.js').PreparedTreatmentHand} Hand */
/** @typedef {import('./blockInteractionTransport.js').Domain} Domain */
/** @typedef {import('./blockInteractionTransport.js').Game} Game */
/** @typedef {import('../world/blockInteractionRay.js').Hit} Hit */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryTransactionSnapshot} Snapshot */
/** @typedef {import('../contracts/inventory-transaction.js').HandPreparationPorts &
 * Pick<import('./blockInteractionTransport.js').BlockInteractionPorts,'getDomain'|'getGame'|'trig'|'viewReady'|'register'|'confirm'|'validate'|'canUseHand'> &
 * Pick<Parameters<typeof import('./blockApproach.js').createBlockApproach>[0],'visible'|'valid'|'reach'> & {
 * nextSequence:(issuer:object)=>number|null,
 * withControls:(context:Context,run:(lease:Lease)=>Promise<Action>)=>Promise<Action>,
 * orient:(yaw:number,pitch:number,context:Context,lease:Lease)=>Promise<boolean>}} Ports */
/** @typedef {{domain:Domain,context:Context,target:Point,above:Point,plan:Plan,initialId:number,aboveId:number|null,
 * input:Request,data:Data,invalid:boolean,click:Click|null}} Watch */
/** @typedef {{game:Game,lease:Lease,hand:Hand,hit:Hit,sequence:number,before:Snapshot,
 * floor:number,entered:boolean,effect:object|null,ack:boolean,blockSeen:boolean,confirmed:boolean,revision:number|null,
 * lastBlock:number|null,costSeen:boolean,stopped:boolean}} Click */

const resources=Object.freeze(/** @type {import('../contracts/kernel.js').ControlResource[]} */(['view','hand','window']));
/** @param {Point} a @param {Point} b */
const same=(a,b)=>a.x===b.x&&a.y===b.y&&a.z===b.z;
/** @param {Hit} hit */
function local(hit){
  return {x:Math.fround(hit.point.x-hit.position.x),y:Math.fround(hit.point.y-hit.position.y),z:Math.fround(hit.point.z-hit.position.z)};
}

/** 费用判定必须同时匹配原手和同组件物品总量。变成另一耐久值时还要核对新组件组净增。
 * @param {Hand} hand @param {Snapshot} before @param {Snapshot} after */
export function treatmentDelta(hand,before,after){
  const {stack,slot}=hand,remaining=inventoryStackState(after.slots[slot]).stack;
  if(before.generation!==after.generation||before.scope!==after.scope||before.windowId!==0||after.windowId!==0||
    after.cursor?.kind!=='empty'||!sameInventoryStackState(inventoryStackState(before.slots[slot]),{stack,count:stack.count}))return null;
  const cost=treatmentCost(stack,remaining);
  if(cost.consumedCount===null)return null;
  const original=countMatchingInventory(before,stack),current=countMatchingInventory(after,stack);
  if(remaining&&!sameInventoryItem(stack,remaining)){
    if(current!==original-1||countMatchingInventory(after,remaining)!==countMatchingInventory(before,remaining)+1)return null;
  }else if(current!==original-cost.consumedCount)return null;
  return cost;
}

/** 槽位来源在库存归约时已换算成玩家窗口编号。其他槽和选槽包也会推进 lastSequence。
 * @param {Click} click @param {Snapshot} state */
function freshHand(click,state){
  const source=state.slots[click.hand.slot]?.source;
  if(!source||source.slot!==click.hand.slot||!Number.isSafeInteger(source.sequence)||
    source.sequence<=click.floor||source.sequence>state.lastSequence)return false;
  return source.kind==='windowItems'?source.windowId===0&&source.sequence===state.lastFullSequence:
    source.kind==='setSlot'&&(source.windowId===0||source.windowId===-2);
}

/** 原版耐久的工具分支使用等级线性函数之比。无法解析的概率不作免损依据。
 * @param {any} value @param {number} level */
function amount(value,level){
  if(typeof value==='number')return value;
  if(value?.type!=='minecraft:linear'||!Number.isFinite(value.base)||!Number.isFinite(value.per_level_above_first))return NaN;
  return Math.fround(value.base+Math.fround(value.per_level_above_first*(level-1)));
}

/** 只处理可核实的持有物筛选，未知标签不能被取反成命中。
 * @param {Watch} w @param {string} item @param {any} condition @returns {boolean|null} */
function matchesTool(w,item,condition){
  if(condition==null)return true;
  const invert=condition.condition==='minecraft:inverted',term=invert?condition.term:condition;
  if(term?.condition!=='minecraft:match_tool')return null;
  const predicate=term.predicate;
  if(predicate?.count?.min!=null||predicate?.count?.max!=null||Object.keys(predicate?.components??{}).length||
    Object.keys(predicate?.predicates??{}).length)return null;
  const items=predicate?.items;
  if(!items)return !invert;
  if(items.registryRef!=='minecraft:item')return null;
  if(items.kind==='direct'&&Array.isArray(items.entries))return items.entries.includes(item)!==invert;
  if(items.kind!=='tag'||typeof items.tagRef!=='string')return null;
  const tag=w.domain.worldPort.readTag({registryRef:'minecraft:item',tagRef:items.tagRef},w.context);
  if(!tag.value||!tag.isCurrent()||tag.value.registryRef!==items.registryRef||tag.value.tagRef!==items.tagRef)return null;
  return tag.value.memberRefs.includes(item)!==invert;
}

/** 绑定手中有效组件和本连接的附魔注册效果，不拿附魔名称或存储附魔推断免损。
 * @param {Watch} w @param {Hand['stack']} stack */
function canAvoidDamage(w,stack){
  if(stack.components.some(entry=>entry.type==='minecraft:unbreakable'))return true;
  const enchantments=/** @type {{levels?:readonly {id:string,level:number}[]}|undefined} */(
    stack.components.find(entry=>entry.type==='minecraft:enchantments')?.value);
  if(!Array.isArray(enchantments?.levels))return false;
  let possible=false;
  for(const {id,level} of enchantments.levels){
    if(!Number.isInteger(level)||level<1||level>255)continue;
    const effects=w.domain.inventoryPort.itemDamageEffects(id);
    if(effects===null)continue;
    if(!Array.isArray(effects))return false;
    for(const entry of effects){
      const applies=matchesTool(w,stack.id,entry.requirements);
      if(applies===false)continue;
      if(applies===null||entry.effect?.type!=='minecraft:remove_binomial')return false;
      const chance=entry.effect.chance;
      const probability=chance?.type==='minecraft:fraction'?
        Math.fround(amount(chance.numerator,level)/amount(chance.denominator,level)):amount(chance,level);
      if(!Number.isFinite(probability)||probability<=0||probability>1)return false;
      possible=true;
    }
  }
  return possible;
}

/** @param {Ports} ports */
export function createTreatmentControl(ports){
  /** @type {Watch|null} */let active=null;
  /** @type {WeakMap<Intent,Watch>} */const writes=new WeakMap();

  /** @param {Watch} w */
  function unchanged(w){
    const {domain,context,target,above}=w;
    return active===w&&!w.invalid&&domain===ports.getDomain()&&ports.valid(context)&&
      domain.worldPort.readBlock(target,context).value?.stateId===w.initialId&&
      (w.aboveId===null||domain.worldPort.readBlock(above,context).value?.stateId===w.aboveId);
  }
  /** @param {Watch} w @param {boolean} aim */
  function pick(w,aim){
    return pickBlockTarget(w.domain,w.target,w.context,aim,ports.trig,{requireVisible:true,face:w.input.face,
      canUseHand:ports.canUseHand,acceptHit:hit=>allowedFace(w,hit)?null:'wrong_face'});
  }
  /** @param {Watch} w @param {Hit} hit */
  function allowedFace(w,hit){
    return !hit.inside&&hit.stateId===w.initialId&&same(hit.position,w.target)&&
      (!w.input.face||hit.face===w.input.face)&&
      planTreatment(w.input.operation,w.plan.before,w.domain.worldPort.readBlock(w.above,w.context).value?.rule??null,hit.face).ok;
  }
  /** @param {Watch} w @param {Click} c */
  function ready(w,c){
    return !c.entered&&unchanged(w)&&c.game.issuerPort===ports.getGame()?.issuerPort&&
      ports.validate(w.context,c.lease,resources)&&c.hand.current()&&
      w.domain.playerPort.snapshot().abilities.gamemode===0&&!w.domain.playerPort.snapshot().metadataFlags.living.usingItemRequested;
  }
  /** @param {Intent} intent @param {Context} context */
  function valid(intent,context){
    const w=writes.get(intent),c=w?.click;
    if(!w||w.context!==context||!c||intent.kind!=='interact')return false;
    try{
      if(!ready(w,c))return false;
      const {hit,yaw,pitch,mode}=pick(w,false);
      return !!hit&&mode===0&&allowedFace(w,hit)&&hit.direction===c.hit.direction&&same(local(c.hit),local(hit))&&
        ports.viewReady(yaw,pitch)&&ready(w,c);
    }catch{return false;}
  }
  /** @param {Intent} intent @param {Context} context */
  function encode(intent,context){
    const w=writes.get(intent),c=w?.click;
    if(!w||!c||!valid(intent,context))throw new Error('方块处理的手部或命中已失效。');
    const {x,y,z}=local(c.hit);
    return {name:'block_place',params:{hand:c.hand.hand==='main'?0:1,location:w.target,direction:c.hit.direction,
      cursorX:x,cursorY:y,cursorZ:z,insideBlock:false,sequence:c.sequence}};
  }
  /** @param {Intent} intent @param {(intent:Intent)=>unknown} writer */
  function write(intent,writer){
    const w=writes.get(intent),c=w?.click;
    if(!w||!c)throw new Error('缺少本次方块处理凭据。');
    const floor=w.domain.worldPort.receiveSequence(),before=ports.snapshot();
    if(!valid(intent,w.context)||floor!==w.domain.worldPort.receiveSequence())throw new Error('写出前方块处理条件已变化。');
    c.entered=true;c.floor=floor;c.before=before;
    let receipt;
    try{
      receipt=writer(intent);
      if(readOrderedWriteAttempt(receipt)!==true)throw new Error('缺少方块处理写入收据。');
      w.data.sentToServer=true;
      return receipt;
    }catch(error){
      w.data.sentToServer=(readOrderedWriteAttempt(receipt)??readOrderedWriteAttempt(error))===false?false:null;
      throw error;
    }finally{
      if(w.data.sentToServer!==false)Object.assign(w.data,{hitPoint:c.hit.point,face:c.hit.face,
        consumedCount:null,durabilityUsed:null,broken:null});
    }
  }
  /** @param {Intent} intent @param {Context} context @param {boolean} uncertain */
  function submitted(intent,context,uncertain){
    const w=writes.get(intent),c=w?.click;
    if(w&&c&&!c.effect&&w.context===context&&w.data.sentToServer!==false)
      c.effect=ports.register(intent,context,uncertain);
  }

  /** 写出后只接纳原操作及租约仍有效时的证据。失效后保留已核实的单边事实，不再续接回包。
   * @param {Watch} w @param {Click} c @param {boolean} [refuting] */
  function receiving(w,c,refuting=false){
    if(active!==w||w.click!==c||w.invalid&&!refuting||c.stopped||c.confirmed||!c.entered||w.data.sentToServer!==true)return false;
    const {context}=w;
    const timely=()=>!context.signal.aborted&&context.clock.nowMonoMs()<context.deadlineMonoMs;
    try{
      if(!timely()||ports.getDomain()!==w.domain||ports.getGame()?.issuerPort!==c.game.issuerPort||
        !ports.valid(context)||!ports.validate(context,c.lease,resources)||!timely())c.stopped=true;
    }catch{c.stopped=true;}
    return !c.stopped&&(!w.invalid||refuting)&&!c.confirmed&&active===w&&w.click===c;
  }

  /** 费用被后续同批库存状态反证时，仅撤销费用，不抹去已经观察到的方块状态。
   * @param {Watch} w @param {Click} c */
  function conflict(w,c){
    w.invalid=true;c.costSeen=false;c.revision=null;
    Object.assign(w.data,{consumedCount:null,durabilityUsed:null,broken:null});
  }

  /** @param {Watch} w @param {Click} c */
  function observe(w,c){
    // 方块侧已发生冲突时，同批同窗回包只能撤销错误的费用，不能继续补证。
    const refuting=w.invalid&&c.costSeen;
    if(!receiving(w,c,refuting))return;
    const after=ports.snapshot();
    if(!receiving(w,c,refuting))return;
    if(after.scope!==c.before.scope||after.generation!==c.before.generation||after.windowId!==0){w.invalid=true;return;}
    const cost=treatmentDelta(c.hand,c.before,after);
    if(!cost)return conflict(w,c);
    if(refuting){
      if(cost.consumedCount!==w.data.consumedCount||cost.durabilityUsed!==w.data.durabilityUsed||
        cost.broken!==w.data.broken)conflict(w,c);
      return;
    }
    const actual=cost.durabilityUsed===1||cost.consumedCount===1;
    const zero=cost.durabilityUsed===0&&cost.broken===false&&w.data.changed===true&&c.ack&&c.effect!==null;
    if(freshHand(c,after)&&(actual||zero&&canAvoidDamage(w,c.hand.stack))){
      if(!receiving(w,c))return;
      if(c.costSeen&&(cost.consumedCount!==w.data.consumedCount||cost.durabilityUsed!==w.data.durabilityUsed)&&
        !(w.data.durabilityUsed===0&&cost.durabilityUsed===1))return conflict(w,c);
      c.costSeen=true;Object.assign(w.data,cost);
    }else if(c.costSeen&&!actual)return conflict(w,c);
    if(!c.ack||!c.effect||!c.blockSeen||!c.costSeen)return;
    const block=w.domain.worldPort.readBlock(w.target,w.context);
    if(!receiving(w,c))return;
    if(!block.value||block.value.stateId!==c.lastBlock){w.invalid=true;return;}
    c.revision=block.stateRevision;
  }
  /** @param {Domain|null} domain */
  function observeWindow(domain){
    const w=active,c=w?.click;
    if(!w||w.domain!==domain||!c||c.confirmed)return;
    try{if(!c.entered){if(!c.hand.current())w.invalid=true;}else observe(w,c);}catch{w.invalid=true;}
  }
  /** @param {Domain|null} domain @param {number} sequence */
  function acknowledge(domain,sequence){
    const w=active,c=w?.click;
    if(!w||w.domain!==domain||!c||sequence!==c.sequence||!receiving(w,c))return;
    c.ack=true;observeWindow(domain);
  }
  /** @param {Domain|null} domain @param {readonly import('../contracts/world-state.js').WorldBlockChange[]} changes @param {number} sequence */
  function observeBlocks(domain,changes,sequence){
    const w=active;
    if(!w||domain!==w.domain||w.invalid||w.click?.confirmed)return;
    const c=w.click;
    if(c?.entered&&!receiving(w,c))return;
    for(const {position,stateId} of changes){
      if(w.aboveId!==null&&same(position,w.above)&&stateId!==w.aboveId){w.invalid=true;break;}
      if(!same(position,w.target))continue;
      if(!c?.entered||sequence<=c.floor||w.data.sentToServer!==true){
        if(stateId!==w.initialId)w.invalid=true;
        continue;
      }
      const block=minecraftBlockRules.stateById(stateId),result=treatmentEffect(w.plan,block);
      if(!receiving(w,c))return;
      if(result.changed===null||w.data.changed&&result.changed===false){w.invalid=true;break;}
      if(w.data.changed&&w.input.operation==='fertilize'&&stateId!==c.lastBlock){w.invalid=true;break;}
      c.lastBlock=stateId;c.blockSeen=true;
      Object.assign(w.data,{afterBlock:formatBlockState(block),changed:result.changed,mature:result.mature});
    }
    observeWindow(domain);
  }
  /** @param {Domain|null} domain @param {number} x @param {number} z */
  function observeColumn(domain,x,z){
    const w=active;
    if(w&&domain===w.domain&&Math.floor(w.target.x/16)===x&&Math.floor(w.target.z/16)===z&&
      (!w.click?.entered||receiving(w,w.click)))w.invalid=true;
  }

  /** @param {Watch} w @param {Hand} hand @param {Lease} lease */
  async function interact(w,hand,lease){
    const {context,data}=w,game=ports.getGame();
    data.hand=hand.hand;data.item=hand.stack.id;
    if(!game||!unchanged(w)||!hand.current()||!ports.validate(context,lease,resources))return treatmentResult(data,'changed');
    const aim=pick(w,true);
    if(!aim.hit||aim.mode!==0||!allowedFace(w,aim.hit))return treatmentResult(data,'wrong_face');
    if(!await ports.orient(aim.yaw,aim.pitch,context,lease)||!unchanged(w)||!hand.current())return treatmentResult(data,'changed');
    const {hit,yaw,pitch,mode}=pick(w,false);
    if(!hit||mode!==0||!allowedFace(w,hit)||!ports.viewReady(yaw,pitch))return treatmentResult(data,'changed');
    const sequence=ports.nextSequence(game.issuerPort);
    if(sequence===null)return treatmentResult(data,'not_sent');
    const {x,y,z}=w.target;
    const intent=game.issuerPort.issueIntent({kind:'interact',targetRef:'block:'+x+','+y+','+z,expectedRevision:null},context);
    /** @type {Click} */
    const c={game,lease,hand,hit,sequence,before:ports.snapshot(),floor:0,entered:false,effect:null,
      ack:false,blockSeen:false,confirmed:false,revision:null,lastBlock:null,costSeen:false,stopped:false};
    w.click=c;writes.set(intent,w);
    try{
      try{await game.send(intent,context,lease);}
      catch{submitted(intent,context,true);}
      if(data.sentToServer===false)return treatmentResult(data,'not_sent');
      if(data.sentToServer===null)return treatmentResult(data,'unconfirmed',true);
      while(receiving(w,c)){
        observe(w,c);
        if(w.invalid||c.revision!==null||c.stopped)break;
        try{await context.clock.waitUntil(Math.min(context.deadlineMonoMs,context.clock.nowMonoMs()+25),context.signal);}
        catch{break;}
      }
      // 回调只锁存有效观察。等同批槽位归约结束再确认一次，期限后的新包不参与补证。
      if(!w.invalid&&c.revision!==null&&c.effect)c.confirmed=ports.confirm(c.effect,'block:'+x+','+y+','+z,c.revision);
      if(!c.confirmed)return treatmentResult(data,w.invalid?'changed':c.blockSeen&&!c.costSeen?'cost_unconfirmed':'unconfirmed',true);
      return treatmentResult(data,data.changed?null:'no_change');
    }catch{return treatmentResult(data,c.entered?'unconfirmed':'not_sent',c.entered);}
    finally{writes.delete(intent);w.click=null;}
  }

  /** @param {Data} data @param {import('./treatmentHand.js').TreatmentHandResult} result */
  function project(data,result){
    const {action,handStatus,reason,hand,item}=result;
    /** @param {Action|null} receipt */
    function finish(receipt){
      const facts=/** @type {Data} */(receipt?.data??data);
      const fields={...facts,handStatus,item:facts.item??item,hand:facts.hand??hand};
      if(handStatus==='changed'||handStatus==='unknown'){
        const unknown=handStatus==='unknown'||receipt?.outcome==='unknown';
        const issue=reason==='unconfirmed'?fields.reason??reason:reason??fields.reason??'equipment_changed';
        return createActionResult(unknown?'unknown':'partial',{...fields,reason:issue});
      }
      return receipt?createActionResult(receipt.outcome,fields):treatmentResult(fields,reason??'stopped');
    }
    const draft=finish(action);
    return action?createActionResult(draft.outcome,draft.data,cleanup=>finish(settleActionResult(action,cleanup))):draft;
  }

  /** 精确来源在接纳时绑定栈，移动和装备前均重新核对。
   * @param {Request} input */
  function prepare(input){
    const domain=ports.getDomain(),from=input.from;
    const original=from!==undefined&&domain?inventoryStackState(domain.inventoryPort.snapshot().slots[from]):null;
    /** @param {Context} context */
    return async context=>{
      const data=initialTreatment(input),target=Object.freeze({...data.position}),above={...target,y:target.y+1};
      if(active||!domain||domain!==ports.getDomain()||!ports.valid(context))return treatmentResult(data,'not_ready');
      const start=domain.playerPort.snapshot(),window=domain.inventoryPort.window();
      if(!window||window.window||start.deathObserved||start.abilities.gamemode!==0)return treatmentResult(data,'not_ready');
      const {scope}=start;
      const available=()=>{
        if(ports.getDomain()!==domain||!ports.valid(context))return false;
        const player=domain.playerPort.snapshot(),win=domain.inventoryPort.window();
        return player.scope===scope&&player.coverage.player&&!player.deathObserved&&player.abilities.gamemode===0&&
          !player.metadataFlags.living.usingItemRequested&&win?.generation===window.generation&&win.window===null;
      };
      const supplied=()=>{
        const state=ports.snapshot();
        if(from!==undefined){
          const source=inventoryStackState(state.slots[from]);
          return !!original&&sameInventoryStackState(source,original)&&chooseTreatmentItem(input.operation,[source.stack],input.item)!==null;
        }
        const stocks=state.slots.slice(9,46).map(slot=>inventoryStackState(slot).stack);
        return chooseTreatmentItem(input.operation,stocks,input.item)!==null;
      };
      let walking=false;
      try{
        const initial=domain.worldPort.readBlock(target,context).value,seen=ports.visible(target,context.signal);
        if(!available()||!initial?.rule||seen.reason||!seen.coverage.complete||seen.block!==formatBlockState(initial.rule)||
          seen.dimension!==start.identity.resolvedDimension.dimensionRef)return treatmentResult(data,'not_visible');
        data.beforeBlock=seen.block;
        const expected=parseBlockState(input.expectedState);
        if(input.expectedState!==undefined&&(!expected||!matchesBlockState(expected,initial.rule)))
          return treatmentResult(data,'target_mismatch');
        const needsAir=requiresAirAbove(input.operation,initial.rule.name);
        const upper=needsAir?domain.worldPort.readBlock(above,context).value:null;
        const plan=planTreatment(input.operation,initial.rule,upper?.rule??null,input.face??'up');
        if(!plan.ok)return treatmentResult(data,plan.reason);
        if(!supplied())return treatmentResult(data,'item_unavailable');
        /** @type {Watch} */
        const w={domain,context,target,above,plan,initialId:initial.stateId,aboveId:upper?.stateId??null,input,data,invalid:false,click:null};
        active=w;
        const current=()=>available()&&unchanged(w);
        if(!current())return treatmentResult(data,'changed');
        const direct=pick(w,true);
        if(!direct.hit||!allowedFace(w,direct.hit)){
          if(input.fixedPosition||!context.authorizationScope.permissions.includes('motion'))
            return treatmentResult(data,direct.reason==='outOfReach'?'out_of_reach':'wrong_face');
          const eye=start.body.eyePosition,y=start.position.position.y;
          const range=start.attributes.attributes.find(a=>a.key==='player.block_interaction_range')?.value;
          if(!eye||y===null||!range||!Number.isFinite(range)||range>64)return treatmentResult(data,'not_ready');
          const stance=interactionStance(domain,target,context,ports.trig,eye.y-y,range,initial.stateId,current,input.face);
          if(!stance)return treatmentResult(data,'out_of_reach');
          walking=true;
          const moved=await ports.reach({x:target.x+0.5,y:target.y,z:target.z+0.5},context,stance);
          walking=false;
          data.approach=/** @type {Data['approach']} */(moved.data);
          if(moved.outcome!=='achieved')return treatmentResult(data,'approach_failed',moved.outcome==='unknown');
          if(!current()||!pick(w,true).hit)return treatmentResult(data,'changed');
        }
        if(!current()||!supplied())return treatmentResult(data,'changed');
        const held=await withTreatmentHand(input,context,{available,snapshot:ports.snapshot,selection:ports.selection,
          selectHotbar:ports.selectHotbar,changeEquipment:ports.changeEquipment,
          execute:hand=>ports.withControls(context,lease=>interact(w,hand,lease))});
        return project(data,held);
      }catch{return treatmentResult(data,'unconfirmed',walking||data.sentToServer!==false);}
      finally{active=null;}
    };
  }
  return Object.freeze({prepare,owns:(/** @type {Intent} */ intent)=>writes.has(intent),valid,encode,write,submitted,
    observeBlocks,observeWindow,observeColumn,acknowledge});
}
