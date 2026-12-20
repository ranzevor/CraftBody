import { blockScanContains } from '../contracts/block-scan.js';
import { formatBlockState } from '../contracts/block-work.js';
import { inventoryStackState } from '../inventory/inventoryItem.js';
import { chooseTreatmentItem } from '../inventory/treatmentItem.js';
import { digReason, toolValues } from '../rules/blockWorkRules.js';
import { ordinaryDrop, safeRemoval } from '../rules/gathering.js';
import { interactionStance } from './blockApproach.js';
import { pickBlockTarget } from './blockInteractionTransport.js';

/** @typedef {import('../contracts/kernel.js').Position} Point */
/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/gather.js').GatherRequest} Request */
/** @typedef {import('../contracts/gather.js').GatherReason} Reason */
/** @typedef {import('./blockInteractionTransport.js').Domain} Domain */
/** @typedef {import('./gatherControl.js').GatherPorts} Ports */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryTransactionSnapshot} Snapshot */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryStack} Stack */
/** @typedef {import('../contracts/block-rules.js').BlockStateRule} Rule */
/** @typedef {Readonly<{slot:number,stack:Stack|null,speed:number}>} MiningChoice */
/** @typedef {Readonly<{target:Point,stateId:number,block:string,tool:MiningChoice}>} Harvest */

/** 普通工具每次挖掘消耗一点耐久，实际损耗仍须等待该槽的服务端回包。
 * @param {Stack} stack */
export function ordinaryTool(stack){
  if(!/^minecraft:(wooden|stone|iron|golden|diamond|netherite)_(pickaxe|axe|shovel|hoe)$/.test(stack.id)||
    chooseTreatmentItem('dig',[stack])!==0)return false;
  const tool=/** @type {{damage_per_block?:number}|undefined} */(stack.components.find(c=>c.type==='minecraft:tool')?.value);
  const enchantments=/** @type {{levels?:unknown[]}|undefined} */(stack.components.find(c=>c.type==='minecraft:enchantments')?.value);
  return tool?.damage_per_block===1&&(!enchantments||Array.isArray(enchantments.levels)&&!enchantments.levels.length);
}

/** 先确认有效组件允许取得掉落，再比较实际速度。同速时保留主手，其次选择快捷栏。
 * @param {Request} request @param {Rule} rule @param {Snapshot} state @param {number} selected
 * @param {Parameters<typeof toolValues>[2]} readTag @returns {MiningChoice|null} */
export function chooseMiningTool(request,rule,state,selected,readTag){
  if(digReason(rule)||ordinaryDrop(rule.name)!==request.item||!request.blocks.includes(rule.name)||
    !Number.isInteger(selected)||selected<0||selected>8)return null;
  const main=36+selected,exact=request.toolSlot!==undefined||request.tool!==undefined;
  const slots=request.toolSlot!==undefined?[request.toolSlot]:
    [...new Set([main,...Array.from({length:9},(_,i)=>36+i),...Array.from({length:27},(_,i)=>9+i),45])];
  /** @type {MiningChoice|null} */let best=null;
  for(const slot of slots){
    const stack=inventoryStackState(state.slots[slot]).stack;
    if(request.tool&&stack?.id!==request.tool)continue;
    const tool=!!stack&&ordinaryTool(stack);
    if(!tool&&(exact||slot!==main||stack&&(stack.id==='minecraft:debug_stick'||
      stack.components.some(c=>c.type==='minecraft:tool'||c.type==='minecraft:max_damage'))))continue;
    const values=toolValues(stack,rule,readTag);
    if(!values?.correct||!Number.isFinite(values.speed)||values.speed<=0||best&&values.speed<=best.speed)continue;
    best=Object.freeze({slot,stack,speed:values.speed});
  }
  return best;
}

/** @param {Domain} domain @returns {Point|null} */
export function gatherFeet(domain){
  const {x,y,z}=domain.playerPort.snapshot().position.position;
  return x===null||y===null||z===null||![x,y,z].every(Number.isFinite)?null:{x,y,z};
}

/** @param {Domain} domain @param {Point} position @param {Context} context */
export function canRemove(domain,position,context){
  const feet=gatherFeet(domain);
  return !!feet&&safeRemoval(position,feet,p=>domain.worldPort.readBlock(p,context).value?.rule??null);
}

/** 绑定开工时的区域中心，沿方块观察服务的距离、y、z、x 顺序取第一处安全来源。
 * @param {Ports} ports @param {Domain} domain @param {Request} input @param {Context} context
 * @param {import('../contracts/block-scan.js').BlockScanRequest} area @param {Set<string>} visited
 * @param {()=>boolean} current @returns {Harvest|Reason} */
export function chooseGatherTarget(ports,domain,input,context,area,visited,current){
  const scan=ports.openBlocks(),cursors=new Set();
  /** @type {Reason} */let refusal='exhausted';
  try{
    /** @type {string|undefined} */let cursor;
    do{
      if(!current())return 'changed';
      const page=scan.read({...area,...cursor?{cursor}:{}},context.signal);
      if(!page.dimension||page.dimension!==domain.playerPort.snapshot().identity.resolvedDimension.dimensionRef||
         page.coverage.strategy!=='direct_line_of_sight'||!current())return 'unavailable';
      for(const {position:target,block} of page.blocks){
        if(visited.has(keyFor(target))||!blockScanContains(area,target))continue;
        const cell=domain.worldPort.readBlock(target,context).value;
        if(!cell?.rule||formatBlockState(cell.rule)!==block||!area.names?.includes(cell.rule.name))return 'changed';
        if(!canRemove(domain,target,context)){refusal='protected';continue;}
        const main=ports.selection().selected;
        if(main===null)return 'equipment';
        const tool=chooseMiningTool(input,cell.rule,ports.snapshot(),main,
          tagRef=>domain.worldPort.readTag({registryRef:'minecraft:block',tagRef},context));
        if(!tool){refusal='equipment';continue;}
        if(input.fixedPosition&&!pickBlockTarget(domain,target,context,true,ports.trig).hit){refusal='unreachable';continue;}
        return {target,stateId:cell.stateId,block,tool};
      }
      cursor=page.nextCursor??undefined;
      if(cursor&&(cursors.has(cursor)||cursors.size>=257))return 'unavailable';
      if(cursor)cursors.add(cursor);
      if(page.coverage.reasons.some(r=>r==='expired'||r==='not_synced')&&refusal==='exhausted')refusal='unavailable';
    }while(cursor);
    return refusal;
  }finally{scan.dispose();}
}

/** @param {Point} p */
export function keyFor(p){return p.x+','+p.y+','+p.z;}

/** @param {Ports} ports @param {Domain} domain @param {Request} input @param {Context} context
 * @param {Harvest} selected @param {()=>boolean} current */
export async function approachGatherTarget(ports,domain,input,context,selected,current){
  const {target,stateId}=selected;
  const pick=()=>pickBlockTarget(domain,target,context,true,ports.trig).hit?.stateId===stateId;
  if(pick())return {arrived:true,sent:false,unknown:false};
  if(!input.fixedPosition&&context.authorizationScope.permissions.includes('motion')){
    const player=domain.playerPort.snapshot(),eye=player.body.eyePosition,y=player.position.position.y;
    const range=player.attributes.attributes.find(row=>row.key==='player.block_interaction_range')?.value;
    if(eye&&y!==null&&range&&range>0&&range<=64){
      const stance=interactionStance(domain,target,context,ports.trig,eye.y-y,range,stateId,current);
      if(stance&&current()){
        const walked=await ports.reach({x:target.x+0.5,y:target.y,z:target.z+0.5},context,stance);
        const sent=/** @type {{sentToServer:boolean}} */(walked.data).sentToServer;
        return {arrived:walked.outcome==='achieved'&&current()&&pick(),sent,unknown:walked.outcome==='unknown'};
      }
    }
  }
  return {arrived:false,sent:false,unknown:false};
}
