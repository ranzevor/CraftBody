import { aimAtBlock, traceBlockView, withinBlockReach, isChest } from '../world/blockInteractionRay.js';
import { isFurnace } from '../rules/furnaceRules.js';
import { createEntityPickTest } from '../world/entityPickRay.js';
import { createActionResult } from '../contracts/action-result.js';
import { readOrderedWriteAttempt } from '../adapters/minecraft/orderedPacketSender.js';

/** @typedef {import('../contracts/kernel.js').Position} Position */
/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/kernel.js').ControlLease} Lease */
/** @typedef {import('../contracts/effects.js').EffectIntent} Intent */
/** @typedef {import('../world/blockInteractionRay.js').Hit} Hit */
/** @typedef {ReturnType<typeof import('../adapters/minecraft/minecraftDomain.js').createMinecraftDomain>} Domain */
/** @typedef {NonNullable<ReturnType<ReturnType<typeof import('../adapters/minecraft/minecraftConnectionDriver.js').createMinecraftConnectionDriver>['createConnection']>['gamePort']>} Game */
/** @typedef {{context:Context,lease:Lease,domain:Domain,issuer:Game['issuerPort'],target:Position,hit:Hit,blockId:number,
 * mode:number,refusal:string|null,windowGeneration:number,scope:import('../contracts/inventory-window.js').WindowScope,menuType:string,sequence:number,packet:Readonly<{name:string,params:Record<string,any>}>,
 * confirmation:'targetBlockEventAndMenu'|'ownMenuAtValidTarget',entered:boolean,sent:boolean,uncertain:boolean,ack:boolean,openedBlock:boolean,windowRef:string|null,windowRevision:number,
 * effect:object|null,confirmed:boolean,finish:()=>void}} Binding */
const resources=Object.freeze(/** @type {import('../contracts/kernel.js').ControlResource[]} */(['hand','view','window']));

/** @param {Position} a @param {Position} b */
function samePosition(a,b){return a.x===b.x&&a.y===b.y&&a.z===b.z;}
/** @param {Hit} hit */
function cursor(hit){return {cursorX:Math.fround(hit.point.x-hit.position.x),cursorY:Math.fround(hit.point.y-hit.position.y),cursorZ:Math.fround(hit.point.z-hit.position.z)};}

/** 每条连接的方块预测序号由所有使用/挖掘操作共享。 */
export function createBlockSequence(){
  /** @type {WeakMap<object,number>} */const issued=new WeakMap();
  /** @param {object} issuer */
  return issuer=>{const next=(issued.get(issuer)??0)+1;if(next>2147483647)return null;issued.set(issuer,next);return next;};
}

/** @param {Domain} domain @param {Position} target @param {Context} context @param {boolean} aim
 * @param {import('../world/blockInteractionRay.js').Trig} trig @param {{menuOnly?:boolean,canUseHand?:()=>boolean,face?:import('../world/blockInteractionRay.js').Face,acceptHit?:(hit:Hit)=>string|null}} [options]
 * @returns {{hit:Hit|null,yaw:number,pitch:number,reason:string|null,blockId:number,menuType:string|null,mode?:number}} */
export function pickBlockTarget(domain,target,context,aim,trig,{menuOnly=false,canUseHand,face,acceptHit}={}){
  const player=domain.playerPort.snapshot(),eye=player.body.eyePosition,pos=player.position.position;
  const range=player.attributes.attributes.find(a=>a.key==='player.block_interaction_range')?.value;
  if(!eye||!player.coverage.player||!player.position.replyCompleted||typeof pos.yaw!=='number'||typeof pos.pitch!=='number'||typeof range!=='number'||
    !Number.isFinite(range)||range<=0||range>64)return {hit:null,yaw:0,pitch:0,reason:'playerUnavailable',blockId:-1,menuType:null};
  const mode=player.abilities.gamemode;
  if(![0,1,2,3].includes(mode))return {hit:null,yaw:0,pitch:0,reason:'playerModeUnavailable',blockId:-1,menuType:null};
  if(mode!==3&&canUseHand?.()===false)return {hit:null,yaw:0,pitch:0,reason:'secondaryUse',blockId:-1,menuType:null};
  if(!withinBlockReach(target,eye,range))return {hit:null,yaw:0,pitch:0,reason:'outOfReach',blockId:-1,menuType:null};
  const border=domain.worldPort.readBorder(context).value?.bounds;
  if(!border)return {hit:null,yaw:0,pitch:0,reason:'borderUnavailable',blockId:-1,menuType:null};
  if(target.x+1<=border.minX||target.x>=border.maxX||target.z+1<=border.minZ||target.z>=border.maxZ)return {hit:null,yaw:0,pitch:0,reason:'outsideBorder',blockId:-1,menuType:null};
  /** @type {Map<string,import('../contracts/world-state.js').WorldBlockValue|null>} */const cells=new Map();
  /** @param {Position} cell */
  const read=cell=>{
    const key=cell.x+','+cell.y+','+cell.z;
    if(!cells.has(key))cells.set(key,domain.worldPort.readBlock(cell,context).value);
    return cells.get(key)??null;
  };
  const expected=read(target)?.rule,table=expected?.name==='minecraft:crafting_table';
  if(!expected||(menuOnly&&!table&&!isFurnace(expected.name)&&!isChest(expected.name)))return {hit:null,yaw:0,pitch:0,reason:expected?'unsupportedTarget':'unavailableBlock',blockId:-1,menuType:null};
  const menuType=!menuOnly?null:table?'minecraft:crafting':isFurnace(expected.name)?expected.name:
    expected.properties.type==='single'?'minecraft:generic_9x3':'minecraft:generic_9x6';
  let entityTest=null;
  try{entityTest=createEntityPickTest(domain.entityPort.readSnapshot(context).value,domain.entityPort.readClientSnapshot(context).value,
    player.identity.entityId,context,domain.entityPort.readPlayerMode);}catch{ /* 当前世界尚未提供可读的实体镜像。 */ }
  if(!entityTest)return {hit:null,yaw:0,pitch:0,reason:'entityCoverageUnavailable',blockId:expected.blockId,menuType,mode};
  const ray=aim?aimAtBlock(target,eye,range,read,trig,entityTest,face,acceptHit):
    {...traceBlockView(eye,pos.yaw,pos.pitch,range,read,trig),yaw:pos.yaw,pitch:pos.pitch};
  if(ray.hit&&!samePosition(ray.hit.position,target))return {...ray,hit:null,reason:'occluded',blockId:expected.blockId,menuType};
  if(ray.hit&&face&&ray.hit.face!==face)return {...ray,hit:null,reason:'faceUnavailable',blockId:expected.blockId,menuType,mode};
  const obstruction=!aim&&ray.hit?entityTest(eye,ray.hit.point):null;
  return {...ray,...(obstruction?{hit:null,reason:obstruction}:{}),blockId:expected.blockId,menuType,mode};
}

/** @param {{getDomain:()=>Domain|null,getGame:()=>Game|null,viewReady:(yaw:number,pitch:number)=>boolean,canUseHand?:()=>boolean,nextSequence?:(issuer:object)=>number|null,
 * trig:import('../world/blockInteractionRay.js').Trig,validate:(context:Context,lease:Lease,resources:readonly import('../contracts/kernel.js').ControlResource[])=>boolean,
 * register:(intent:Intent,context:Context,uncertain:boolean)=>object,
 * confirm:(effect:object,ref:string,revision:number)=>boolean}} ports */
export function createBlockInteractionTransport(ports){
  /** @type {WeakMap<Intent,Binding>} */const bindings=new WeakMap();
  const nextSequence=ports.nextSequence??createBlockSequence();
  /** @type {Binding|null} */let pending=null;

  /** @param {Domain} domain @param {Position} target @param {Context} context @param {boolean} aim */
  function pick(domain,target,context,aim){return pickBlockTarget(domain,target,context,aim,ports.trig,{menuOnly:true,canUseHand:ports.canUseHand});}
  /** @param {Binding} b */
  function sameEmptyWindow(b){
    const win=b.domain.inventoryPort.window();
    return win?.scope===b.scope&&win.generation===b.windowGeneration&&win.window===null;
  }
  /** @param {Intent} intent @param {Context} context */
  function qualified(intent,context){
    const b=bindings.get(intent);
    if(!b||pending!==b||b.context!==context||b.domain!==ports.getDomain()||ports.getGame()?.issuerPort!==b.issuer||
      b.entered||!ports.validate(context,b.lease,resources)||!sameEmptyWindow(b))return null;
    const ray=pick(b.domain,b.target,context,false),hit=ray.hit;
    if(!hit||ray.mode!==b.mode||hit.stateId!==b.hit.stateId||hit.direction!==b.hit.direction||hit.inside!==b.hit.inside||!ports.viewReady(ray.yaw,ray.pitch)){
      b.refusal=ray.reason??'targetChanged';return null;
    }
    const p=cursor(hit),old=b.packet.params;
    return p.cursorX===old.cursorX&&p.cursorY===old.cursorY&&p.cursorZ===old.cursorZ?b:null;
  }
  /** @param {Intent} intent @param {Context} context */
  function valid(intent,context){try{return qualified(intent,context)!==null;}catch{return false;}}
  /** @param {Intent} intent @param {Context} context */
  function encode(intent,context){
    const b=qualified(intent,context);if(!b)throw new Error('方块交互目标或视线已经改变。');return b.packet;
  }
  /** @param {Intent} intent @param {(intent:Intent)=>unknown} writer */
  function write(intent,writer){
    const b=bindings.get(intent);
    if(!b||!qualified(intent,b.context)||!ports.validate(b.context,b.lease,resources)||!sameEmptyWindow(b)||
      b.domain!==ports.getDomain()||ports.getGame()?.issuerPort!==b.issuer||b.context.signal.aborted||b.lease.state!=='granted'||
      b.context.clock.nowMonoMs()>=Math.min(b.context.deadlineMonoMs,b.lease.expiresAtMonoMs)||pending!==b)throw new Error('方块交互缺少队头命中资格。');
    b.entered=true;
    try {const receipt=writer(intent);b.sent=readOrderedWriteAttempt(receipt)===true;return receipt;}
    catch(error){b.uncertain=readOrderedWriteAttempt(error)??true;throw error;}
  }
  /** @param {Intent} intent @param {Context} context @param {boolean} uncertain */
  function submitted(intent,context,uncertain){
    const b=bindings.get(intent);
    if(b&&b.context===context&&!b.effect&&(b.sent||b.uncertain))b.effect=ports.register(intent,context,uncertain);
    if(b)check(b);
  }
  /** @param {Binding} b */
  function check(b){
    if(!b.entered||!b.sent||!b.effect||!b.ack||!b.windowRef||b.confirmed||pending!==b||b.domain!==ports.getDomain())return;
    if(b.confirmation==='targetBlockEventAndMenu'){
      if(!b.openedBlock)return;
    }else{
      const ray=pick(b.domain,b.target,b.context,false);
      if(!ray.hit||ray.mode!==b.mode||ray.hit.stateId!==b.hit.stateId||ray.menuType!==b.menuType||
        !ports.viewReady(ray.yaw,ray.pitch)||!ports.validate(b.context,b.lease,resources)||b.context.signal.aborted)return;
    }
    const observed=b.domain.inventoryPort.window(),active=observed?.window;
    if(observed?.scope!==b.scope||observed.generation!==b.windowGeneration+1||!active||active.windowRef!==b.windowRef||
      active.layout.type!==b.menuType||pending!==b||ports.getDomain()!==b.domain||ports.getGame()?.issuerPort!==b.issuer)return;
    if(ports.confirm(b.effect,b.windowRef,b.windowRevision)){b.confirmed=true;b.finish();}
  }
  /** @param {Domain|null} domain */
  function observeWindow(domain){
    const b=pending;if(!b||b.domain!==domain||domain!==ports.getDomain()||!b.entered)return;
    const snapshot=domain.inventoryPort.window(),opened=snapshot?.window;
    if(!snapshot||snapshot.scope!==b.scope||!opened||snapshot.generation!==b.windowGeneration+1||opened.layout.type!==b.menuType)return;
    b.windowRef=opened.windowRef;b.windowRevision=snapshot.lastSequence;check(b);
  }
  /** @param {Domain|null} domain @param {number} sequence */
  function acknowledge(domain,sequence){const b=pending;if(b&&domain===b.domain&&b.entered&&sequence===b.sequence){b.ack=true;check(b);}}
  /** @param {Domain|null} domain @param {Position} position @param {number} blockId @param {number} event @param {number} data */
  function blockEvent(domain,position,blockId,event,data){const b=pending;if(b&&domain===b.domain&&b.entered&&b.confirmation==='targetBlockEventAndMenu'&&b.blockId===blockId&&event===1&&data>0&&samePosition(position,b.target)){b.openedBlock=true;check(b);}}

  /** @param {Position} target @param {Context} context @param {Lease} lease @param {(yaw:number,pitch:number)=>Promise<boolean>} orient @param {string} [expectedBlock] */
  async function interact(target,context,lease,orient,expectedBlock){
    target=Object.freeze({x:target.x,y:target.y,z:target.z});
    /** @type {Hit|null} */let hit=null;
    /** @type {Binding|null} */let binding=null;
    /** @param {string|null} reason */
    function result(reason){
      const b=binding,outcome=b?.confirmed?'achieved':b?.sent||b?.uncertain?'unknown':'unmet';
      return createActionResult(outcome,{position:target,block:hit?.block??null,face:hit?.face??null,hitPoint:hit?.point??null,
        hand:'main',sentToServer:b?.sent??false,windowRef:b?.confirmed?b.windowRef:null,
        confirmation:b?.confirmed?b.confirmation:null,reason});
    }
    try{
      const domain=ports.getDomain(),game=ports.getGame();if(!domain||!game||pending||!ports.validate(context,lease,resources))return result('notReady');
      const initial=domain.inventoryPort.window();if(!initial||initial.window!==null)return result('windowInUse');
      const plan=pick(domain,target,context,true);if(!plan.hit)return result(plan.reason);
      if(expectedBlock!==undefined&&plan.hit.block!==expectedBlock)return result('targetChanged');
      if(!await orient(plan.yaw,plan.pitch))return result('viewUnavailable');
      if(domain!==ports.getDomain()||game.issuerPort!==ports.getGame()?.issuerPort||!ports.validate(context,lease,resources))return result('stale');
      const ray=pick(domain,target,context,false);hit=ray.hit;
      if(!hit||ray.mode===undefined||ray.mode!==plan.mode||!ray.menuType||!ports.viewReady(ray.yaw,ray.pitch)||hit.stateId!==plan.hit.stateId)return result(ray.reason??'targetChanged');
      const win=domain.inventoryPort.window();
      if(!win||win.scope!==initial.scope||win.generation!==initial.generation||win.window!==null)return result('windowInUse');
      const sequence=nextSequence(game.issuerPort);
      if(sequence===null)return result('sequenceExhausted');
      const intent=game.issuerPort.issueIntent({kind:'interact',targetRef:'block:'+target.x+','+target.y+','+target.z,expectedRevision:null},context);
      const packet=Object.freeze({name:'block_place',params:Object.freeze({hand:0,location:Object.freeze({...target}),direction:hit.direction,
        ...cursor(hit),insideBlock:hit.inside,sequence})});
      let finish=()=>{};const change=new Promise(/** @param {(value?:void)=>void} resolve */resolve=>{finish=resolve;});
      binding={context,lease,domain,issuer:game.issuerPort,target,hit,blockId:ray.blockId,mode:ray.mode,refusal:null,windowGeneration:win.generation,scope:win.scope,menuType:ray.menuType,sequence,
        confirmation:ray.mode!==3&&isChest(hit.block)?'targetBlockEventAndMenu':'ownMenuAtValidTarget',
        packet,entered:false,sent:false,uncertain:false,ack:false,openedBlock:false,windowRef:null,windowRevision:0,effect:null,confirmed:false,finish};
      bindings.set(intent,binding);pending=binding;
      try {await game.send(intent,context,lease);}
      catch(error){binding.uncertain||=readOrderedWriteAttempt(error)===true;submitted(intent,context,true);return result(binding.uncertain?'unconfirmed':binding.refusal??'notSent');}
      if(!binding.sent)return result(binding.refusal??'notSent');
      observeWindow(domain);
      if(!binding.confirmed&&!context.signal.aborted){
        const cancel=context.clock.scheduleAt(context.deadlineMonoMs,finish);
        try{context.signal.addEventListener('abort',finish,{once:true});if(context.signal.aborted)finish();await change;}
        finally{context.signal.removeEventListener('abort',finish);cancel();}
      }
      return result(binding.confirmed?null:'unconfirmed');
    }catch{return result(binding?.entered?'unconfirmed':'unavailable');}
    finally{if(binding&&pending===binding)pending=null;}
  }
  return Object.freeze({interact,valid,encode,write,submitted,observeWindow,acknowledge,blockEvent});
}
