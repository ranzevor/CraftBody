/** @typedef {import('./kernel.js').Position} Position */
/** @typedef {import('./arrangement.js').ArrangeReason|keyof typeof documentReasons} Reason */
/** @typedef {Readonly<{slot:number,page:number,receive:(document:import('./player-content.js').DocumentResult,size:number)=>boolean}>} PageSelection */
/** @typedef {import('./arrangement.js').ContainerAccess} Access */
/** @typedef {Readonly<{item:string,count:number,likeSlot:number}>} ListedStack */
/** @typedef {null|'unresolved'|ListedStack} ContainerSlot */
/** @typedef {Readonly<{position:Position,access:Access,sentToServer:boolean,reason:Reason|null,
 * block:string|null,face:string|null,hitPoint:Position|null,hand:'main',windowRef:null,confirmation?:string|null,
 * contents?:readonly ContainerSlot[],approach?:import('./arrangement.js').ArrangeData['approach']}>} ContainerData */

const documentReasons=Object.freeze({
  bookSlotMissing:'指定槽号不在这个箱子的范围内。',
  bookMissing:'指定箱槽没有书与笔或成书，请先查看箱子内容。',
  bookPageMissing:'这本书没有指定的页码，请核对书页。',
  bookUnreadable:'未取得可读的书页，请核对书籍组件和正文。'
});
const messages=Object.freeze({
  windowChanged:'窗口已经变化，请核对角色的当前窗口。',
  inventoryUnavailable:'未能取得箱子内容，请核对站位、箱盖和当前窗口。',
  cursorOccupied:'光标上有物品，请先放回库存。',
  invalidSlots:'请指定普通箱或陷阱箱的位置。',
  itemStackUnavailable:'部分物品的组件尚未完整同步。',
  inventoryChanged:'读取期间箱子内容已变化，请重新查看。',
  modeUnsupported:'请在生存模式且手部空闲时查看箱子。',
  expired:'访问箱子的时间已到，请查看当前窗口。',
  cancelled:'访问已中断，请查看当前窗口。'
});

/** @param {Reason|null} reason */
export function contentsMessage(reason){
  if(reason&&Object.hasOwn(documentReasons,reason))return documentReasons[/** @type {keyof typeof documentReasons} */(reason)];
  return reason&&Object.hasOwn(messages,reason)?messages[/** @type {keyof typeof messages} */(reason)]:null;
}

/** 双箱的一半只在连接相邻箱子的那一面延展到格边。
 * @param {string} side @returns {readonly [number,number,number,number,number,number]} */
export function chestBounds(side){
  return [side==='west'?0:1/16,0,side==='north'?0:1/16,side==='east'?1:15/16,14/16,side==='south'?1:15/16];
}

/** @param {Position} point @param {Position} position @param {string} face @param {number|undefined} size */
function onChest(point,position,face,size){
  const side=['west','down','north','east','up','south'].indexOf(face);
  if(side===-1)return false;
  const local=[point.x-position.x,point.y-position.y,point.z-position.z],epsilon=1e-5;
  const candidates=size===27?['']:['west','north','east','south'];
  if(size===undefined)candidates.push('');
  return candidates.some(direction=>{
    const bounds=chestBounds(direction);
    return Math.abs(local[side%3]-bounds[side])<=epsilon&&
      local.every((n,i)=>n>=bounds[i]-epsilon&&n<=bounds[i+3]+epsilon);
  });
}

/** 接近结果记录脚位。按最大缩放的站立眼高与最大方块触距排除不可能的回执。
 * @param {Position} feet @param {Position} target */
export function possibleReach(feet,target){
  const height=Math.fround(1.62)*16;
  const x=Math.max(0,target.x-feet.x,feet.x-target.x-1);
  const z=Math.max(0,target.z-feet.z,feet.z-target.z-1);
  const y=Math.max(0,target.y-feet.y-height,feet.y-target.y-1);
  return x*x+y*y+z*z<=64*64;
}

/** 只引用同一份容器快照中首次出现的同组件物品，不能引用玩家槽或形成引用链。
 * @param {ContainerData} facts @param {string} outcome @param {Position} target
 * @param {{size:number|null,request:{slot:number}}} [page] */
export function matchesContents(facts,outcome,target,page){
  const {position:p,contents,reason,access,sentToServer:sent}=facts;
  if(p.x!==target.x||p.y!==target.y||p.z!==target.z)return false;
  const opened=access==='open'||access==='closed'||access==='changed';
  if(opened&&!sent||access==='unconfirmed'&&outcome!=='unknown')return false;
  if(facts.hand!=='main'||facts.windowRef!==null)return false;
  if(facts.block!==null&&facts.block!=='minecraft:chest'&&facts.block!=='minecraft:trapped_chest')return false;
  const hit=facts.hitPoint;
  if((!hit)!==(!facts.face)||(!hit)!==(!facts.block)||sent&&!hit)return false;
  if(hit&&(!facts.face||!onChest(hit,p,facts.face,page?.size??contents?.length)))return false;
  const approach=facts.approach;
  if(approach?.arrived&&(!approach.position||!possibleReach(approach.position,p)))return false;
  if(opened||contents!==undefined||access==='unconfirmed'&&facts.confirmation!=null){
    if(facts.confirmation!=='targetBlockEventAndMenu'||!sent)return false;
  }else if(facts.confirmation!=null)return false;
  const documentFailure=reason!==null&&Object.hasOwn(documentReasons,reason);
  if(page){
    if(contents!==undefined||reason==='bookSlotMissing'&&page.request.slot<27||
      page.size!==null&&(page.size!==27&&page.size!==54||page.request.slot>=page.size))return false;
    if(reason===null||documentFailure){
      if(!sent||!opened&&access!=='unconfirmed'||facts.confirmation!=='targetBlockEventAndMenu'||
          (reason===null)!==(page.size!==null))return false;
      return outcome==='unknown'||outcome===(reason!==null||access!=='closed'?'partial':'achieved');
    }
    if(page.size!==null)return false;
  }else if(documentFailure)return false;
  if(contents===undefined)return !!contentsMessage(reason)&&reason!=='itemStackUnavailable'&&
    (outcome==='unknown'||outcome===(sent||facts.approach?.sentToServer?'partial':'unmet'));
  if(!sent||!opened&&access!=='unconfirmed'||contents.length!==27&&contents.length!==54)return false;
  const incomplete=contents.includes('unresolved');
  if(reason!==(incomplete?'itemStackUnavailable':null))return false;
  for(const [slot,row] of contents.entries()){
    if(row===null||row==='unresolved')continue;
    const first=contents[row.likeSlot];
    if(row.likeSlot>slot||!first||first==='unresolved'||first.item!==row.item||first.likeSlot!==row.likeSlot)return false;
  }
  return outcome==='unknown'||outcome===(incomplete||access!=='closed'?'partial':'achieved');
}
