import { recentLimit, ruleLimit, validNotice } from '../contracts/notification-rules.js';

/** @typedef {import('../contracts/notification-rules.js').EditRules} Edit */
/** @typedef {import('../contracts/notification-rules.js').Focus} Focus */
/** @typedef {import('../contracts/notification-rules.js').Notice} Notice */
/** @typedef {import('../contracts/player-application.js').OwnedPlayerBot} Bot */
/** @typedef {{rules:Focus,subscription:ReturnType<import('../contracts/notification-rules.js').NotificationPort['subscribe']>|null,session:string,history:Notice[],truncated:boolean}} State */
const empty=Object.freeze({blocks:Object.freeze([]),mobs:Object.freeze([])});

export class NotificationRuleError extends Error {}

/** 每个玩家应用独立持有规则和最近的可见记录。切换世界后只保留配置。
 * @param {(bot:Bot,notice:Notice)=>void} publish */
export function createPlayerNotifications(publish){
  /** @type {Map<Bot,State>} */const all=new Map();
  let disposed=false;
  /** @param {Bot} bot */
  function access(bot){
    if(disposed)throw new NotificationRuleError('当前玩家连接已关闭。');
    let state=all.get(bot);
    if(!state){
      state={rules:empty,session:'',history:[],truncated:false,subscription:null};
      all.set(bot,state);
    }
    const view=bot.session.inspect();
    const session=JSON.stringify([view.sessionRef,view.epoch,view.dimensionEpoch,view.dimensionRef]);
    if(state.session!==session||view.state!=='ready'||view.isolated){
      state.history=[];state.truncated=false;state.session=session;
    }
    return state;
  }
  /** @param {Bot} bot */
  function read(bot){
    const {rules,history,truncated}=access(bot);
    return {rules,recent:history.slice(),truncated};
  }
  /** @param {Bot} bot @param {Edit} edit */
  function edit(bot,{watch,names,change}){
    const port=bot.notifications;
    if(!port)throw new Error('当前角色无法设置游戏通知。');
    if(!names.every(name=>port.accepts(watch,name)))
      throw new NotificationRuleError(watch==='blocks'?'请填写 1.21.1 中存在的方块 ID。':'请填写 1.21.1 中存在的生物 ID。');
    const state=access(bot),last=state.rules[watch],next=new Set(change?last:[]);
    for(const name of names){
      if(change==='remove')next.delete(name);
      else next.add(name);
    }
    if(next.size>ruleLimit)throw new NotificationRuleError('每类最多关注 '+ruleLimit+' 种，请先移除不需要的名称。');
    if(last.length===next.size&&last.every(name=>next.has(name)))return {rules:state.rules,changed:false};
    const rules=Object.freeze({...state.rules,[watch]:Object.freeze([...next].sort())});
    let subscription=state.subscription;
    /** @param {Notice} notice */
    function receive(notice){
      if(disposed||!subscription||state.subscription!==subscription||!validNotice(notice)||
        !state.rules[notice.watch].includes(notice.name))return;
      const view=bot.session.inspect();
      if(view.state!=='ready'||view.isolated||view.dimensionRef!==notice.dimension)return;
      access(bot);
      const {watch,name,dimension,position:{x,y,z}}=notice;
      const entry=Object.freeze({watch,name,dimension,position:Object.freeze({x,y,z})});
      state.history.push(entry);
      if(state.history.length>recentLimit){state.history.shift();state.truncated=true;}
      publish(bot,entry);
    }
    if(!rules.mobs.length&&!rules.blocks.length){
      subscription?.release();subscription=null;
    }else if(subscription)subscription.update(rules);
    else subscription=port.subscribe(receive,rules);
    state.rules=rules;state.subscription=subscription;
    state.history=state.history.filter(entry=>rules[entry.watch].includes(entry.name));
    if(!rules.blocks.length&&!rules.mobs.length)state.truncated=false;
    return {rules,changed:true};
  }
  function dispose(){
    disposed=true;
    for(const state of all.values())state.subscription?.release();
    all.clear();
  }
  return Object.freeze({read,edit,dispose});
}
