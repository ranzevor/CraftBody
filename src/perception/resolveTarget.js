import { setImmediate as nextTurn } from 'node:timers/promises';
import { BlockScanError } from '../contracts/block-scan.js';
import { EntityObservationError } from '../contracts/entity-observation.js';

/** @typedef {import('../contracts/target-resolution.js').Scope} Scope */
/** @typedef {import('../contracts/block-scan.js').BlockScanResult|import('../contracts/entity-observation.js').EntitiesResult} Page */
/** @typedef {import('../contracts/block-scan.js').ObservedBlock|import('../contracts/entity-observation.js').ObservedEntity} Candidate */

/** 只沿原查询的有序快照查找。明确取最近时只需一个命中，判断唯一性时两个不同实例已足以确认歧义。
 * @param {Scope} scope @param {(scope:Scope)=>Page} read @param {AbortSignal} signal */
export async function resolveTarget(scope,read,signal){
  /** @type {Candidate[]} */const candidates=[];
  /** @type {Page['center']} */let center=null;
  /** @type {Page['dimension']} */let dimension=null;
  /** @type {import('../contracts/block-observation.js').BlockObservationReason|null} */let reason=null;
  /** @param {'resolved'|'ambiguous'|'inconclusive'|'not_found'} resolution */
  const result=resolution=>({resolution,dimension,center,radius:scope.radius,candidates,reason});
  function expired(){
    candidates.length=0;
    center=null;dimension=null;reason='expired';
    return result('inconclusive');
  }
  const cancelled=()=>'x' in scope?new BlockScanError('cancelled'):new EntityObservationError('cancelled');
  let cursor;
  const visited=new Set();
  let previous=-1;
  const limit=scope.limit===1?1:2;
  for(;;){
    if(signal.aborted)throw cancelled();
    let page;
    try{page=read(cursor?{...scope,cursor}:scope);}
    catch(error){
      if(cursor&&(error instanceof BlockScanError||error instanceof EntityObservationError)&&error.code==='cursorExpired')return expired();
      throw error;
    }
    if(signal.aborted)throw cancelled();
    if(cursor&&(dimension!==page.dimension||!center||!page.center||
      center.x!==page.center.x||center.y!==page.center.y||center.z!==page.center.z))return expired();
    center=page.center;
    dimension=page.dimension;
    for(const item of page.coverage.reasons)if(item!=='truncated')reason??=item;
    for(const row of 'blocks' in page?page.blocks:page.entities){
      const p=row.position;
      if(!center)return expired();
      const distance=(p.x-center.x)**2+(p.y-center.y)**2+(p.z-center.z)**2;
      if(distance<previous||candidates.some(prior=>'entityRef' in prior?
          'entityRef' in row&&row.entityRef===prior.entityRef:
          prior.position.x===p.x&&prior.position.y===p.y&&prior.position.z===p.z))return expired();
      previous=distance;
      candidates.push(row);
      if(candidates.length===limit)break;
    }
    if(candidates.length===2){reason=null;return result('ambiguous');}
    if(!page.nextCursor||candidates.length===limit){
      if(reason)return result('inconclusive');
      return result(candidates.length?'resolved':'not_found');
    }
    if(visited.has(page.nextCursor)||visited.size>=4096)return expired();
    cursor=page.nextCursor;visited.add(cursor);
    await nextTurn();
  }
}
