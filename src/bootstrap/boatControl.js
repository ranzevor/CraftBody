import { riderScale, headingMatches, vehiclePositionReady, trackVehicleFrames } from './vehicleNavigation.js';
import { createRidingControl, gap } from './ridingControl.js';
import { atBoatStop } from '../contracts/walking.js';
import { boatBorderCurrent } from '../world/boatPath.js';
import { readBoat, chartBoat, boatPassageCurrent, boatVelocityMatches, redirectBoat } from './boatNavigation.js';

/** @typedef {import('./ridingControl.js').Ports & {trig:import('../physics/boatTravel.js').BoatMath}} Ports */
/** @typedef {import('./ridingControl.js').Input} Input */

const changed='驾驶席、乘客或船位校正已变化，请重新查看木船。';

/** 船体先按上一刻的按键推进。本刻视角和方向输入决定下一刻的桨位。
 * @param {readonly import('../physics/boatSteering.js').BoatSteering[]} frames @param {number} riderPitch
 * @returns {Input[]} */
function commands(frames,riderPitch){
  return frames.map(({step:{state,leftPaddle,rightPaddle},forward,turn=0},index)=>{
    const {x,y,z,yaw,pitch}=state,next=frames[index+1];
    return {view:{yaw,pitch:riderPitch},command:{kind:'boat',step:{x,y,z,yaw,pitch,leftPaddle,rightPaddle,
      forward,turn,nextForward:next?.forward??0,nextTurn:next?.turn??0}}};
  });
}

/** @param {Ports} ports */
export function createBoatNavigation(ports){
  return createRidingControl(ports,{
    mode:'boat',changed,
    mount:'请先独自登上普通木船或运输船。',
    blocked:'原航道已不可通行，请核对水流、障碍和乘客净空。',
    stalled:'木船没有持续前进，请检查船位和水道。',
    control:domain=>domain.entityPort.boatControl?.()??null,
    plan(domain,seat,goal,context){
      const first=readBoat(domain,seat,context);
      if(!first)return {reason:changed};
      if(!vehiclePositionReady(first))return {reason:'上次驾驶的船位尚未确认，请等待原船同步。'};
      const initial=chartBoat(domain,context,first,goal,ports.trig);
      const {pitch:riderPitch}=first.actor.position.position;
      if(!initial||riderPitch===null)return {position:first.position,
        reason:'请在同层开放静水中停稳船身，目标不超过 12 格，并为转向和滑行留出空间。'};
      let course=initial;
      const {start}=course;
      const inputs=commands(course.frames,riderPitch),poses=course.frames.map(frame=>frame.step.state);
      const progress=trackVehicleFrames(first,poses,
        (velocity,written)=>boatVelocityMatches(course,velocity,first,written),
        (read,position,index)=>Math.floor(position.y)===course.path.level&&
          boatPassageCurrent(domain,context,{...read,position},course,index),
        position=>atBoatStop(position,goal));
      return {origin:first,start,get end(){return course.end;},inputs,read(written,revisionDeadline){
        const read=readBoat(domain,seat,context);
        if(!read||read.actor.scope!==first.actor.scope||read.correction!==first.correction||
           read.actor.position.lastCorrection!==first.actor.position.lastCorrection||
           read.actor.position.lastVelocityInput!==first.actor.position.lastVelocityInput||
           read.passenger!==first.passenger||!read.raw.velocity||Math.floor(read.position.y)!==course.path.level)return null;
        if(revisionDeadline!==null&&read.sequence>first.sequence&&!course.turning){
          const revised=redirectBoat(domain,context,read,course,goal,ports.trig,written,revisionDeadline);
          if(revised){
            // 回包线序与前缀保持不变。本帧船位已经由上次输入决定，只能从它的下一次划桨开始转向。
            inputs.splice(written,inputs.length-written,...commands(revised.frames,riderPitch).slice(written));
            poses.splice(written+1,poses.length-written-1,...revised.frames.slice(written+1).map(frame=>frame.step.state));
            course=revised;
          }
        }
        const reported=progress(read,written);
        if(!reported)return null;
        const {index:confirmed,direction:turned}=reported;
        const {position,client,raw}=read,heading=read.heading?.yaw??null;
        const faced=!course.turning||heading!==null&&turned>0&&read.headingSequence>first.headingSequence&&
          headingMatches(heading,poses[poses.length-1].yaw);
        const velocity=raw.velocity;
        return {position,sequence:read.sequence,heading,headingSequence:read.headingSequence,ticks:client.ticks,revision:client.revision,
          moved:confirmed>0&&read.sequence>first.sequence&&gap(position,start)>0.003,
          inRange:reported.inRange,quiet:reported.steady&&faced&&!!velocity&&Math.hypot(velocity.x,velocity.y,velocity.z)<0.001,
          clear:()=>boatPassageCurrent(domain,context,read,course,confirmed),
          unchanged:()=>riderScale(domain.playerPort.snapshot())===read.actor.body.scale&&
            domain.entityPort.vehicleFrameCurrent?.(context,seat,first.correction,client.revision,
              client.binding.worldRevision,course.revision)===true&&
            boatBorderCurrent(domain,context,course.path,course.end,course.revision,position,confirmed)};
      }};
    }
  });
}
