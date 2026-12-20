import { dismountResult } from '../contracts/dismount.js';
import { createExitControl } from './exitControl.js';

/** @typedef {import('../contracts/entity-client.js').PassengerState} PassengerState */
/** @typedef {import('./exitControl.js').Domain & {entityPort:{passenger:()=>PassengerState|null}}} Domain */
const reasons=Object.freeze(/** @type {const} */({
  already:'alreadyDismounted',busy:'dismountBusy',unavailable:'ridingUnavailable',unconfirmed:'dismountUnconfirmed',
  cancelled:'cancelled',expired:'expired',notSent:'notSent',writeUnconfirmed:'writeUnconfirmed'
}));

/** @param {import('./exitControl.js').Ports<Domain>} ports */
export function createDismountControl(ports){
  const {run,...transport}=createExitControl(ports,{
    kind:'dismount',
    read(domain,player){
      const state=domain.entityPort.passenger();
      return state&&player.coverage.player&&!player.deathObserved?state.ride??false:null;
    },
    same:(a,b)=>a===b,
    // 1.21.1 载具输入标志的第二位请求离开。两个轴都为零，不附加驾驶或跳跃输入。
    packet:()=>({name:'steer_vehicle',params:{sideways:0,forward:0,jump:2}}),
    result:reason=>dismountResult(reason===null?null:reasons[reason]),
    observe(domain,player,ride,floor){
      const state=domain.entityPort.passenger();
      if(!state||!player.coverage.player)return 'changed';
      if(state.ride===ride)return 'waiting';
      return state.ride===null&&state.departed===ride&&state.sequence>floor?'confirmed':'changed';
    }
  });
  return Object.freeze({...transport,dismount:run});
}
