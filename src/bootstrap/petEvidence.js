/** @typedef {import('../contracts/entity-network.js').EntityNetworkRecord} Entity */
/** @typedef {import('../contracts/entity-care.js').EntityRequest} Request */

/** @param {Entity} row */
function petState(row){
  const flags=row.metadata.find(entry=>entry.key===17),owner=row.metadata.find(entry=>entry.key===18);
  const age=row.metadata.find(entry=>entry.key===16),health=row.metadata.find(entry=>entry.key===9);
  if(flags&&(flags.type!=='byte'||typeof flags.value!=='number'||!Number.isInteger(flags.value)||flags.value<0||flags.value>7)||
    owner&&(owner.type!=='optional_uuid'||owner.value!==null&&typeof owner.value!=='string')||
    age&&(age.type!=='boolean'||age.value!==false)||health&&(health.type!=='float'||typeof health.value!=='number'||
      !Number.isFinite(health.value)||health.value<=0))return null;
  const bits=Number(flags?.value??0);
  return {sitting:!!(bits&1),tamed:!!(bits&4),flagsAt:flags?.sequence??0,ownerAt:owner?.sequence??0,owner:owner?.value??null};
}

/** 身份只在同一连接内比较。状态 6 表示本次未驯服，状态 7 还需确认驯服位和本角色归属。
 * @param {Request} request @param {Entity} original @param {(owner:unknown)=>boolean} belongs */
export function petChange(request,original,belongs){
  const tame=request.intent==='tame',sit=request.operation==='sit',before=petState(original);
  /** @param {string} reason */
  const deny=reason=>({ok:/** @type {const} */(false),reason,already:false});
  if(!before)return deny('unsupported');
  if(tame){
    if(before.tamed||before.owner!==null)return deny('tamed');
  }else{
    if(!before.tamed||!belongs(before.owner))return deny('notOwner');
    if(before.sitting===sit)return {ok:/** @type {const} */(false),already:true,reason:null};
  }
  let outcome=0,invalid=false,changed=false;
  /** @param {number} status @param {number} sequence @param {number} floor */
  function event(status,sequence,floor){
    if(!tame||status!==6&&status!==7||sequence<=floor)return;
    if(outcome)invalid=true;
    else outcome=status;
  }
  /** @param {Entity|null} row @param {number|null} floor */
  function check(row,floor){
    if(invalid)return false;
    if(!row||row.entityId!==original.entityId||row.incarnation!==original.incarnation||
      row.type.name!==original.type.name)return false;
    const state=petState(row);
    if(!state||!before)return false;
    if(floor===null)return before.sitting===state.sitting&&before.tamed===state.tamed&&before.owner===state.owner&&
      state.flagsAt===before.flagsAt&&state.ownerAt===before.ownerAt;
    if(!tame){
      if(!state.tamed||!belongs(state.owner)||changed&&state.sitting!==sit)return false;
      if(state.sitting===sit&&state.flagsAt>floor)changed=true;
      return true;
    }
    if(state.owner!==null&&!belongs(state.owner)||outcome===6&&(state.tamed||state.owner!==null))return false;
    const ours=state.tamed&&state.flagsAt>floor&&state.ownerAt>floor&&belongs(state.owner);
    if(changed&&!ours)return false;
    if(ours)changed=true;
    return true;
  }
  return {ok:/** @type {const} */(true),check,event,confirmed:()=>!invalid&&(tame?outcome===6||outcome===7&&changed:changed),
    rejected:()=>tame&&outcome===6&&!invalid,changed:()=>changed&&!invalid};
}
