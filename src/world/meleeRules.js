import { isMinecartType } from '../contracts/entity-client.js';
import { isItemFrame, livingInteractionBounds } from './interactionBounds.js';
import { excludedFromPick } from './entityPickRay.js';

/** @typedef {import('../contracts/entity-client.js').EntityClientSnapshot} Client */
/** @typedef {import('../contracts/entity-network.js').EntityNetworkSnapshot} Network */
/** @typedef {import('../contracts/player-entity.js').PlayerEntitySnapshot} Player */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryStack} Stack */
const nonLiving=new Set(['boat','chest_boat','arrow','spectral_arrow','trident','fishing_bobber','firework_rocket',
  'egg','snowball','ender_pearl','experience_bottle','potion','painting','leash_knot','tnt','falling_block']
  .map(name=>'minecraft:'+name));

/** 武器切换后等待主手攻击速度修饰同步。只用作出手间隔，命中仍取自服务端。
 * @param {Player} player @param {Stack|null} stack */
export function meleeInterval(player,stack){
  const attribute=player.attributes.attributes.find(a=>a.key==='generic.attack_speed');
  if(!attribute||!Number.isFinite(attribute.value)||attribute.value<=0)return null;
  const name='minecraft:base_attack_speed',held=attribute.modifiers.find(mod=>mod.id===name);
  if(stack){
    const value=stack.components.find(c=>c.type==='minecraft:attribute_modifiers')?.value;
    const mods=value&&typeof value==='object'&&Reflect.get(value,'modifiers');
    const rule=Array.isArray(mods)?mods.find(m=>m.id===name):null;
    if(!rule||rule.slot!=='mainhand'||rule.type!=='minecraft:generic.attack_speed'||rule.operation!=='add_value'||
      !held||held.amount!==rule.amount||held.operation!==0||attribute.source.kind!=='server')return null;
  }else if(held)return null;
  const period=Math.fround(20/attribute.value);
  // 服务端用 (已过刻数 + 0.5F) / 间隔计算蓄力。另留一刻给两端的刻边界。
  return Number.isFinite(period)?Math.max(11,Math.ceil(period-0.5))+1:null;
}

/** 普通剑的一次挥击也可能波及主目标附近的其他生物，隔墙同样可能受影响。
 * 同时核对客户端与网络位置。无法排除旁击时，不对单一目标使用剑。
 * @param {Network} network @param {Client} client @param {number} playerId @param {number} id */
export function singleSwordTarget(network,client,playerId,id){
  const row=network.entities.find(e=>e.entityId===id),target=client.entities.find(e=>e.entityId===id);
  if(!row||!target||network.lastSequence!==client.lastSequence||network.entities.length!==client.entities.length||
    network.binding.worldRevision!==client.binding.worldRevision)return false;
  const box=livingInteractionBounds(row,target);
  if(!box)return false;
  const bodies=new Map(client.entities.map(b=>[b.entityId,b]));
  for(const other of network.entities){
    const type=other.type.name;
    if(other.entityId===id||other.entityId===playerId||excludedFromPick(type)||isItemFrame(type)||
      isMinecartType(type)||nonLiving.has(type))continue;
    const body=bodies.get(other.entityId);
    if(!body||other.incarnation!==body.incarnation||other.type.name!==body.type)return false;
    if(body.armorStandMarker)continue;
    const b=body.possiblePickBounds;
    if(!b||b.minX<box.maxX+1&&b.maxX>box.minX-1&&b.minZ<box.maxZ+1&&b.maxZ>box.minZ-1&&
      b.minY<box.maxY+0.25&&b.maxY>box.minY-0.25)return false;
    const p=other.targetPosition;
    if(p.x<b.minX||p.x>b.maxX||p.y<b.minY||p.y>b.maxY||p.z<b.minZ||p.z>b.maxZ)return false;
  }
  return true;
}
