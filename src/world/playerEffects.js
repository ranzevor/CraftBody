import { playerStateRecord, playerInteger, playerStateSequence, rejectPlayerState } from './playerStateData.js';
import { resourceLocation } from '../contracts/resource-location.js';

/** 当前玩家的状态效果按服务器更新替换，到期保留成员直到明确移除。
 * @param {{scope:import('../contracts/player-identity.js').PlayerEntityScope,isCurrent:()=>boolean,sequenceFloor:number}} options */
export function createPlayerEffects({scope,isCurrent,sequenceFloor}) {
  /** @type {Map<string,import('../contracts/player-effects.js').PlayerEffect>} */let effects=new Map();
  let disposed=false,busy=false,revision=0,lastSequence=sequenceFloor;
  function current() {
    if(disposed||isCurrent()!==true||disposed)rejectPlayerState('stalePlayerEffects','当前状态效果所属实体已失效。');
  }
  /** @returns {import('../contracts/player-effects.js').PlayerEffectsSnapshot} */
  function snapshot() {
    current();return Object.freeze({scope,revision,lastSequence,effects:Object.freeze([...effects.values()])});
  }
  /** @param {unknown} input */
  function apply(input) {
    if(busy)rejectPlayerState('concurrentPlayerUpdate','状态效果更新不能重入。');
    busy=true;
    try {
      current();const value=playerStateRecord(input,['sequence','effect','amplifier','durationTicks','flags']);
      const sequence=playerStateSequence(value.sequence,lastSequence),effect=resourceLocation(value.effect);
      const rawAmplifier=playerInteger(value.amplifier,'状态效果等级',-2147483648,2147483647);
      const durationTicks=playerInteger(value.durationTicks,'状态效果时长',-2147483648,2147483647);
      const flags=playerInteger(value.flags,'状态效果标志',0,255);
      const next=Object.freeze({effect,rawAmplifier,amplifier:Math.max(0,Math.min(255,rawAmplifier)),durationTicks,flags,
        ambient:Boolean(flags&1),visible:Boolean(flags&2),showIcon:Boolean(flags&4),blend:Boolean(flags&8),sequence});
      current();effects.set(effect,next);revision++;lastSequence=sequence;return snapshot();
    } finally {busy=false;}
  }
  /** @param {unknown} input */
  function remove(input) {
    if(busy)rejectPlayerState('concurrentPlayerUpdate','状态效果更新不能重入。');
    busy=true;
    try {
      current();const value=playerStateRecord(input,['sequence','effect']);
      const sequence=playerStateSequence(value.sequence,lastSequence),effect=resourceLocation(value.effect);
      current();effects.delete(effect);revision++;lastSequence=sequence;return snapshot();
    } finally {busy=false;}
  }
  function tick() {
    if(busy)rejectPlayerState('concurrentPlayerUpdate','状态效果更新不能重入。');
    busy=true;
    try {
      current();let changed=false;
      const next=new Map([...effects].map(([key,effect])=>{
        if(effect.durationTicks<=0)return [key,effect];
        changed=true;return [key,Object.freeze({...effect,durationTicks:effect.durationTicks-1})];
      }));
      current();if(changed){effects=next;revision++;}
      return snapshot();
    } finally {busy=false;}
  }
  function dispose() {if(disposed)return false;disposed=true;effects.clear();return true;}
  return Object.freeze({snapshot,apply,remove,tick,dispose});
}
