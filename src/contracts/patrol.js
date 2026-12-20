import { walkingParameters } from './walking.js';

const routes=Object.freeze(/** @type {const} */(['clockwise','counterclockwise']));
/** @typedef {Readonly<{centerX?:number,centerY?:number,centerZ?:number,radius:number,
 * route:typeof routes[number],laps?:number}>} PatrolTarget */

export const patrolFields=Object.freeze({
  centerX:walkingParameters.x,centerY:walkingParameters.y,centerZ:walkingParameters.z,
  radius:{type:'integer',minimum:2,maximum:32},route:{type:'string',minLength:9,maxLength:16,enum:routes},
  laps:{type:'integer',minimum:1,maximum:64}
});

/** 省略中心时以开始执行时的脚位为中心。
 * @param {Record<string,any>} args @returns {PatrolTarget} */
export function patrolTarget(args){
  const {centerX,centerY,centerZ,radius=10,route='clockwise',laps}=args;
  return Object.freeze({...(centerX!==undefined?{centerX}:{}),...(centerY!==undefined?{centerY}:{}),
    ...(centerZ!==undefined?{centerZ}:{}),radius,route,...(laps!==undefined?{laps}:{})});
}
