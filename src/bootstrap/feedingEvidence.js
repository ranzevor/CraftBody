/** @typedef {import('../contracts/entity-network.js').EntityNetworkRecord} Entity */

/** @param {Entity} row */
export function adult(row){
  const young=row.metadata.find(m=>m.key===16),health=row.metadata.find(m=>m.key===9);
  return (!young||young.type==='boolean'&&young.value===false)&&
    (!health||health.type==='float'&&typeof health.value==='number'&&health.value>0&&Number.isFinite(health.value));
}

/** 一次投喂只核对这只亲本，收到求偶状态也不能推断幼体已出生。 @param {Entity} original */
export function feedingChange(original){
  if(!adult(original))return {ok:/** @type {const} */(false),reason:'unsupported'};
  let ready=false;
  /** @param {Entity|null} row */
  function check(row){
    return !!row&&row.entityId===original.entityId&&row.incarnation===original.incarnation&&
      row.type.name===original.type.name&&adult(row);
  }
  /** @param {number} status @param {number} sequence @param {number} floor */
  function event(status,sequence,floor){if(status===18&&sequence>floor)ready=true;}
  return {ok:/** @type {const} */(true),check,event,confirmed:()=>ready,changed:()=>ready,rejected:()=>false};
}
