import { requireComponentDecodeBudget } from './componentDecodeBudget.js';

export class ComponentNbtEncounterError extends Error {
  /** @param {'missingOrigin'|'treeBin'} reason */
  constructor(reason) {super('NBT源Map遍历次序尚未支持此构造路径。');this.name='ComponentNbtEncounterError';this.code='nbtMapEncounterUnsupported';this.reason=reason;}
}
/** 固定JDK21默认put-only非树桶规则；不是可注册来源或通用HashMap。
 * 调用方必须先私有来源核验，结果本身没有领域签发资格。
 * @param {readonly string[]} keys @param {unknown} sharedBudget
 * @param {(nodes:number,bytes:number)=>void} [charge] Ops内部双限额预占；不签发来源。
 * @returns {readonly string[]} */
export function deriveDefaultNbtEncounter(keys,sharedBudget,charge) {
  const budget=requireComponentDecodeBudget(sharedBudget),reserve=charge??budget.reserve;
  /** @typedef {{key:string,hash:number,next:Link|null}} Link */
  /** @param {number} index */
  function digits(index){budget.step();let count=1;for(;index>=10;index=Math.floor(index/10)){budget.step();count++;}return count;}
  /** @param {number} capacity */
  function table(capacity) {
    let bytes=0;for(let i=0;i<capacity;i++)bytes+=digits(i);
    reserve(capacity+1,bytes);return /** @type {(Link|null)[]} */(Array(capacity).fill(null));
  }
  let capacity=0,threshold=0,size=0;
  reserve(1,0);
  /** @type {(Link|null)[]} */
  let buckets=[];
  function resize() {
    const oldCapacity=capacity;capacity=oldCapacity?oldCapacity*2:16;threshold=capacity*3/4;
    const next=table(capacity);
    for(let i=0;i<oldCapacity;i++) {
      budget.step();let node=buckets[i];
      // 用链表复用节点做稳定low/high拆分，不分配未计费的split数组。
      /** @type {Link|null} */let lowHead=null,lowTail=null,highHead=null,highTail=null;
      while(node) {
        budget.step();const after=node.next;
        if((node.hash&oldCapacity)===0){if(lowTail)lowTail.next=node;else lowHead=node;lowTail=node;}
        else {if(highTail)highTail.next=node;else highHead=node;highTail=node;}
        node=after;
      }
      if(lowTail){lowTail.next=null;next[i]=lowHead;}
      if(highTail){highTail.next=null;next[i+oldCapacity]=highHead;}
    }
    buckets=next;
  }
  for(const key of keys) {
    budget.step();let hash=0;
    for(let i=0;i<key.length;i++){budget.step();hash=(Math.imul(hash,31)+key.charCodeAt(i))|0;}
    hash=(hash^(hash>>>16))>>>0;
    if(!capacity)resize();
    const index=hash&(capacity-1);
    /** @type {Link|null} */let node=buckets[index],tail=null;
    let chain=0,exists=false;
    while(node){budget.step();chain++;if(node.hash===hash&&node.key===key){exists=true;break;}tail=node;node=node.next;}
    if(exists)continue;
    // putVal在已有8节点链追加第9项后treeifyBin；capacity<64实际是提前resize。
    if(chain>=8&&capacity>=64)throw new ComponentNbtEncounterError('treeBin');
    reserve(4,11);
    /** @type {Link} */const added={key,hash,next:null};
    if(tail)tail.next=added;else buckets[index]=added;
    if(chain>=8)resize();
    size++;if(size>threshold)resize();
  }
  reserve(1,0);/** @type {string[]} */const result=[];
  for(const head of buckets){budget.step();for(let node=head;node;node=node.next){budget.step();reserve(1,digits(result.length));result.push(node.key);}}
  budget.step(result.length+1);return Object.freeze(result);
}
