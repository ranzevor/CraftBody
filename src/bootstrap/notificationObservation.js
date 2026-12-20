import { parseBlockState } from '../contracts/block-work.js';

/** @typedef {import('../contracts/notification-rules.js').Focus} Focus */
/** @typedef {import('../contracts/notification-rules.js').Notice} Notice */
/** @typedef {import('../contracts/notification-rules.js').NotificationPort} Port */
/** @typedef {import('../contracts/kernel.js').Position} Position */
/** @typedef {import('../contracts/kernel.js').SessionSnapshot} Session */
/** @typedef {ReturnType<ReturnType<typeof import('./entityObservation.js').createEntityObservation>['openMobWatch']>} Entities */
/** @typedef {{focus:Focus,receive:(notice:Notice)=>void,seen:Map<string,string>}} Subscription */
/** @typedef {Readonly<{position:Position,name:string,owners:readonly Subscription[]}>} Pending */
/** 1.21.1 中继承 Mob 的实体。玩家与盔甲架同属 LivingEntity，不属于 Mob。 */
const mobs=new Set(('allay armadillo axolotl bat bee blaze bogged breeze camel cat cave_spider chicken cod cow creeper dolphin '+
  'donkey drowned elder_guardian ender_dragon enderman endermite evoker fox frog ghast giant glow_squid goat guardian hoglin '+
  'horse husk illusioner iron_golem llama magma_cube mooshroom mule ocelot panda parrot phantom pig piglin piglin_brute pillager '+
  'polar_bear pufferfish rabbit ravager salmon sheep shulker silverfish skeleton skeleton_horse slime sniffer snow_golem spider '+
  'squid stray strider tadpole trader_llama tropical_fish turtle vex villager vindicator wandering_trader warden witch wither '+
  'wither_skeleton wolf zoglin zombie zombie_horse zombie_villager zombified_piglin').split(' ').map(id=>'minecraft:'+id));

/** 方块变化只提供候选坐标，通知必须重新经过玩家观察。生物引用仅供查重，不共用玩家的分页或引用。
 * @param {{getSession:()=>Session,clock:Pick<import('../contracts/kernel.js').ClockPort,'nowMonoMs'>,
 * rules:Pick<import('../contracts/block-rules.js').BlockRulesPort,'stateById'|'stateByName'>,
 * entities:import('../contracts/entity-network.js').EntityNetworkTypes,
 * read:(position:Position,signal:AbortSignal)=>import('../contracts/block-observation.js').BlockObservation,
 * open:()=>Entities}} ports */
export function createNotificationObservation({getSession,clock,rules,entities,read,open}){
  /** @type {Set<Subscription>} */const watchers=new Set();
  /** @type {Map<string,Pending>} */const pending=new Map();
  /** @type {Entities|null} */let query=null;
  const catalog=new Set(Array.from({length:entities.typeCount},(_,i)=>entities.typeById(i).name));
  if(mobs.size!==82||[...mobs].some(id=>!catalog.has(id)))throw new Error('生物目录与 1.21.1 不符。');
  let scope='',next=0,disposed=false;
  const signal=new AbortController().signal;
  function reset(){
    pending.clear();scope='';next=0;
    query?.dispose();query=null;
    for(const row of watchers)row.seen.clear();
  }
  function current(){
    const view=getSession();
    if(view.state!=='ready'||view.isolated||!view.dimensionRef){reset();return null;}
    const key=JSON.stringify([view.sessionRef,view.epoch,view.dimensionEpoch,view.dimensionRef]);
    if(scope!==key){reset();scope=key;}
    return view.dimensionRef;
  }
  /** @type {Port} */
  const port=Object.freeze({
    accepts:(group,id)=>group==='mobs'?mobs.has(id):group==='blocks'&&rules.stateByName?.(id)?.name===id,
    subscribe(receive,focus){
      if(disposed)throw new Error('角色已关闭。');
      /** @type {Subscription} */const row={focus,receive,seen:new Map()};
      watchers.add(row);
      function prune(){
        if(!watchers.size){reset();return;}
        if(query&&![...watchers].some(w=>w.focus.mobs.length)){query.dispose();query=null;}
        for(const [key,event] of pending){
          const owners=event.owners.filter(w=>watchers.has(w)&&w.focus.blocks.includes(event.name));
          if(!owners.length)pending.delete(key);
          else if(owners.length!==event.owners.length)pending.set(key,{...event,owners});
        }
      }
      return {
        update(next){
          if(!watchers.has(row))throw new Error('游戏通知已停止。');
          row.focus=next;
          for(const [key,id] of row.seen)if(!next.mobs.includes(id))row.seen.delete(key);
          prune();
        },
        release(){if(watchers.delete(row))prune();}
      };
    }
  });
  /** @param {readonly import('../contracts/world-state.js').WorldBlockChange[]} changes */
  function blocks(changes){
    if(!watchers.size||!current())return;
    const interested=[...watchers].filter(w=>w.focus.blocks.length);
    if(!interested.length)return;
    for(const {position,stateId} of changes){
      const {x,y,z}=position,key=x+','+y+','+z;
      pending.delete(key);
      const name=rules.stateById(stateId).name;
      const owners=interested.filter(w=>w.focus.blocks.includes(name));
      if(!owners.length)continue;
      if(pending.size>=64)pending.delete(/** @type {string} */(pending.keys().next().value));
      pending.set(key,{position:{x,y,z},name,owners});
    }
  }
  /** @param {number} x @param {number} z */
  function column(x,z){
    for(const [key,{position:p}] of pending)
      if(Math.floor(p.x/16)===x&&Math.floor(p.z/16)===z)pending.delete(key);
  }
  /** @param {Subscription} row @param {Notice} entry */
  function deliver(row,entry){
    if(!watchers.has(row))return;
    try{row.receive(entry);}catch{}
  }
  function poll(){
    if(!watchers.size)return;
    const dimension=current();
    if(!dimension)return;
    let remaining=4;
    for(const [key,{position,name,owners}] of pending){
      pending.delete(key);
      const seen=read(position,signal);
      if(seen.dimension===dimension&&seen.coverage.complete&&seen.reason===null&&parseBlockState(seen.block)?.name===name&&
        seen.position.x===position.x&&seen.position.y===position.y&&seen.position.z===position.z){
        for(const row of owners)deliver(row,{dimension,watch:'blocks',name,position});
      }
      if(!--remaining)break;
    }
    const now=clock.nowMonoMs();
    if(now<next)return;
    next=now+1000;
    const interested=[...watchers].filter(w=>w.focus.mobs.length);
    if(!interested.length)return;
    query??=open();
    const page=query.list(new Set(interested.flatMap(row=>row.focus.mobs)),signal);
    if(page.dimension!==dimension)return;
    for(const row of interested){
      /** @type {Map<string,string>} */const observed=new Map();
      for(const entity of page.entities){
        if(!row.focus.mobs.includes(entity.species))continue;
        observed.set(entity.key,entity.species);
        if(row.seen.get(entity.key)!==entity.species)
          deliver(row,{dimension,watch:'mobs',name:entity.species,position:entity.position});
      }
      if(page.complete)row.seen=observed;
      else{
        for(const [key,id] of observed)row.seen.set(key,id);
        while(row.seen.size>4096)row.seen.delete(/** @type {string} */(row.seen.keys().next().value));
      }
    }
  }
  function tick(){try{poll();}catch{query?.dispose();query=null;}}
  return Object.freeze({port,blocks,column,tick,reset,dispose(){disposed=true;reset();watchers.clear();}});
}
