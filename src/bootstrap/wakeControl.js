import { restState, wakeResult } from '../contracts/wake.js';
import { createExitControl } from './exitControl.js';

/** @typedef {import('./exitControl.js').Domain} Domain */
/** @typedef {Readonly<{poseSequence:number,bedSequence:number}>} Bed */
const reasons=Object.freeze(/** @type {const} */({
  already:'alreadyAwake',busy:'wakeBusy',unavailable:'wakeUnavailable',unconfirmed:'wakeUnconfirmed',
  cancelled:'cancelled',expired:'expired',notSent:'notSent',writeUnconfirmed:'writeUnconfirmed'
}));

/** @param {import('./exitControl.js').Ports<Domain>} ports */
export function createWakeControl(ports){
  const {run,...transport}=createExitControl(ports,{
    kind:'wake',
    /** @returns {Bed|false|null} */
    read(domain,player){
      const state=restState(player);
      if(!state)return null;
      return state.sleeping?{poseSequence:state.poseSequence,bedSequence:state.bedSequence}:false;
    },
    // 重复收到睡眠姿态不会开始新一轮睡眠。提交前仍须复核两项输入均未改变。
    same:(a,b,phase)=>a.bedSequence===b.bedSequence&&(phase==='pending'||a.poseSequence===b.poseSequence),
    packet:entityId=>({name:'entity_action',params:{entityId,actionId:'stop_sleeping',jumpBoost:0}}),
    result:reason=>wakeResult(reason===null?null:reasons[reason]),
    observe(domain,player,bed,floor){
      // 两次读取之间可能换床再离床，不能用最终空值确认原动作。
      if((player.position.lastSleepingMove?.sequence??0)>bed.bedSequence)return 'changed';
      const state=restState(player);
      if(state&&!state.sleeping&&state.poseSequence>floor&&state.bedSequence>floor)return 'confirmed';
      return state?.sleeping&&state.bedSequence!==bed.bedSequence?'changed':'waiting';
    }
  });
  return Object.freeze({...transport,wake:run});
}
