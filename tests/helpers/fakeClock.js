export class FakeClock {
  /** @param {number} [initialMonoMs] */
  constructor(initialMonoMs=0) { this.time=initialMonoMs;this.serial=0;/** @type {Map<number,{deadline:number,callback:()=>void}>} */ this.tasks=new Map(); }
  nowMonoMs() {return this.time;}
  get pendingCount() {return this.tasks.size;}
  /** @param {number} deadline @param {()=>void} callback */
  scheduleAt(deadline,callback) {
    if(!Number.isFinite(deadline)||deadline<0) throw new RangeError('期限无效。');
    const id=++this.serial;this.tasks.set(id,{deadline,callback});
    return ()=>{this.tasks.delete(id);};
  }
  /** @param {number} deadline @param {AbortSignal} [signal] */
  waitUntil(deadline,signal) {
    return new Promise(/** @param {(value?:void)=>void} resolve */ (resolve,reject)=>{
      if(signal?.aborted) {reject(new DOMException('等待已取消。','AbortError'));return;}
      const abort=()=>{cancel();signal?.removeEventListener('abort',abort);reject(new DOMException('等待已取消。','AbortError'));};
      const cancel=this.scheduleAt(deadline,()=>{signal?.removeEventListener('abort',abort);resolve();});
      signal?.addEventListener('abort',abort,{once:true});
    });
  }
  /** @param {number} target @param {{deferCallbacks?:boolean}} [options] */
  advanceTo(target,{deferCallbacks=false}={}) {
    if(!Number.isFinite(target)||target<this.time) throw new RangeError('单调时钟不能倒退。');
    if(deferCallbacks) {this.time=target;return;}
    while(true) {
      const due=[...this.tasks].filter(([,t])=>t.deadline<=target).sort((a,b)=>a[1].deadline-b[1].deadline||a[0]-b[0])[0];
      if(!due) break;
      this.time=Math.max(this.time,due[1].deadline);this.tasks.delete(due[0]);due[1].callback();
    }
    this.time=target;
  }
  flush() {this.advanceTo(this.time);}
}
