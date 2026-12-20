/** @typedef {import('../contracts/entity-network.js').EntityNetworkRecord} Entity */
/** @typedef {import('../contracts/combat.js').DamageEvent} Damage */

/** @param {Entity} row */
export function observedHealth(row){
  const field=row.metadata.find(m=>m.key===9);
  if(field?.type!=='float'||typeof field.value!=='number'||!Number.isFinite(field.value)||field.value<0)return null;
  return {value:field.value,sequence:field.sequence};
}

/** 服务端伤害事件给出来源，不给出数值。只在一次本人直接命中后，以同一实体新旧生命值计算净损失。
 * @param {Entity} original @param {number} playerId @param {number} floor */
export function createMeleeImpact(original,playerId,floor){
  return createDamageObservation(original,floor,event=>event.kind==='minecraft:player_attack'&&
    event.cause===playerId&&event.direct===playerId&&!event.atPosition);
}

/** @param {Entity} original @param {number} floor @param {(event:Damage)=>boolean} matches */
export function createDamageObservation(original,floor,matches){
  const value=observedHealth(original),before=value&&value.sequence<=floor?value:null;
  /** @type {ReturnType<typeof observedHealth>} */let after=null;
  let hit=0,other=false,death=0,gone=false,invalid=false,revision=floor;
  // 已在本人这一击之后看到目标存活，之后的死亡不能归到这次命中。
  let survived=false,healthSequence=floor;
  /** @param {Entity|null} row */
  function observe(row){
    if(gone)return;
    if(!row||row.entityId!==original.entityId||row.incarnation!==original.incarnation||
      row.type.name!==original.type.name||row.wireTypeId!==original.wireTypeId){gone=true;return;}
    const value=observedHealth(row);
    if(!value||value.sequence<=floor||value.sequence===healthSequence)return;
    if(value.sequence<=revision){other=true;return;}
    healthSequence=value.sequence;
    revision=value.sequence;
    if(hit&&after&&after.sequence>hit&&after.value>0&&value.value===0){
      death||=value.sequence;survived=true;return;
    }
    if(!hit||value.sequence<=hit||after&&after.value!==value.value||before&&value.value>before.value)other=true;
    after=value;
    if(value.value===0&&!death)death=value.sequence;
    if(death&&value.value>0)invalid=true;
  }
  /** @param {Damage} event */
  function damage(event){
    if(gone||event.entityId!==original.entityId||event.sequence<=floor)return;
    if(event.sequence<=revision){other=true;return;}
    revision=event.sequence;
    if(!hit&&!death&&matches(event))hit=event.sequence;
    else other=true;
  }
  /** @param {number} status @param {number} sequence */
  function status(status,sequence){
    if(gone||sequence<=floor)return;
    if(sequence<=revision){other=true;return;}
    revision=sequence;
    if(status===3&&!death){
      if(hit&&after&&after.sequence>hit&&after.value>0)survived=true;
      death=sequence;
    }
    if(status===35)other=true;
  }
  function facts(){
    const alone=!!hit&&!other&&!invalid;
    const dead=invalid?null:death?true:after&&after.sequence>hit?false:null;
    const loss=alone&&before&&after&&after.sequence>hit?Math.max(0,before.value-after.value):null;
    const defeated=dead===false||survived?false:dead&&alone&&death>hit?true:null;
    return {hit:hit>0,revision:hit,loss,dead,defeated,other:other||invalid||survived,gone,
      resolved:hit>0&&(!!after&&after.sequence>hit||death>hit&&(!before||gone))};
  }
  return Object.freeze({observe,damage,status,facts});
}
