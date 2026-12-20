import { MinecraftDomainError } from '../adapters/minecraft/minecraftDomain.js';

/** @typedef {import('../contracts/physics-context.js').PhysicsReadContext} Frame */

/** 每次只签发一个节拍的读取资格。先推进边界和客户端实体，再由玩家物理决定是否提交样本。
 * @template T
 * @param {import('../contracts/physics-context.js').PhysicsContextPort} contexts
 * @param {{worldPort:{tickBorder:()=>void},entityPort:{tickClient:(frame:Frame)=>void}}} domain
 * @param {(frame:Frame)=>T} step
 * @returns {T|null} */
export function runClientFrame(contexts,domain,step) {
  const frame=contexts.tryBeginFrame(50);
  if(!frame)return null;
  try {
    domain.worldPort.tickBorder();
    try {domain.entityPort.tickClient(frame);}
    catch(error) {
      if(!(error instanceof MinecraftDomainError)||error.code!=='staleEntityTick')throw error;
      const validity=contexts.validate(frame);
      if(!validity.valid&&validity.reason==='physicsFrameExpired')return null;
      throw error;
    }
    return step(frame);
  } finally {contexts.finishFrame(frame);}
}

/** 每个运行Bot持有一个20Hz客户端节拍，过期时段跳过，关闭同步撤销回调。
 * @param {{clock:import('../contracts/kernel.js').ClockPort,isCurrent:()=>boolean,tick:(scheduledMonoMs:number)=>void,onFailure:(error:unknown)=>void}} options */
export function createRuntimeTick({clock,isCurrent,tick,onFailure}) {
  let disposed=false,generation=0,running=false;
  /** @type {(()=>void)|null} */let cancel=null;
  /** @param {number} token */
  function active(token) {return !disposed&&running&&token===generation;}
  function stop() {
    generation++;running=false;
    const release=cancel;cancel=null;release?.();
  }
  /** @param {unknown} error */
  function failed(error) {
    stop();onFailure(error);
  }
  /** @param {number} deadline @param {number} token */
  function schedule(deadline,token) {
    const release=clock.scheduleAt(deadline,()=>{
      if(!active(token))return;
      cancel=null;
      try {
        const before=isCurrent();
        if(!active(token))return;
        if(before!==true){stop();return;}
        const started=clock.nowMonoMs();
        if(!active(token))return;
        const scheduledMonoMs=started>=deadline+50?started:deadline;
        tick(scheduledMonoMs);
        if(!active(token))return;
        const after=isCurrent();
        if(!active(token))return;
        if(after!==true){stop();return;}
        const now=clock.nowMonoMs();
        if(!active(token))return;
        schedule(scheduledMonoMs+50>now?scheduledMonoMs+50:now+50,token);
      } catch(error) {if(active(token))failed(error);}
    });
    if(!active(token))release();
    else cancel=release;
  }
  function refresh() {
    if(disposed)return;
    let expected=generation;
    try {
      const current=isCurrent();
      if(disposed||generation!==expected)return;
      if(current!==true){stop();return;}
      if(running)return;
      running=true;const token=++generation;expected=token;
      const now=clock.nowMonoMs();
      if(active(token))schedule(now+50,token);
    } catch(error) {if(!disposed&&generation===expected)failed(error);}
  }
  function dispose() {
    if(disposed)return;
    disposed=true;stop();
  }
  return Object.freeze({refresh,dispose});
}
