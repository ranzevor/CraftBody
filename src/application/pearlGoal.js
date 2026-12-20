import { pearlArrival, pearlDistance } from '../contracts/pearl-navigation.js';

/** @typedef {import('../contracts/pearl-navigation.js').Point} Point */
/** @typedef {import('../contracts/pearl-navigation.js').Travel} Travel */

/** 终态落点与原操作绑定，之后的视角调整或走动不改写它。
 * @param {Record<string,any>} args */
export function pearlGoal(args){
  const {x,y,z,from,hand,distance=pearlDistance,minHealth=1}=args;
  /** @type {import('../contracts/pearl-navigation.js').PearlRequest} */
  const request=Object.freeze({target:Object.freeze({x,y,z}),distance,minHealth,from,hand});
  /** @type {Point|null} */let arrival=null;
  let restored=false;
  /** @param {Point} point @param {boolean} handReady */
  function receive(point,handReady){
    if(typeof handReady!=='boolean')return false;
    if(arrival||!point||![point.x,point.y,point.z].every(Number.isFinite)||Math.max(Math.abs(point.x),Math.abs(point.z))>30000000||
      point.y< -2048||point.y>=2048)return false;
    restored=handReady;arrival=Object.freeze({x:point.x,y:point.y,z:point.z});
    return true;
  }
  /** @param {Travel} facts @param {string} outcome */
  function matches(facts,outcome){
    if(!facts)return false;
    if(!arrival)return !facts.arrived&&facts.position===null&&(outcome==='unknown'||
      outcome===(facts.sentToServer?'partial':'unmet'));
    const checked=pearlArrival(request,arrival,restored);
    return facts.sentToServer&&facts.position?.x===arrival.x&&facts.position.y===arrival.y&&facts.position.z===arrival.z&&
      outcome===checked.outcome&&facts.arrived===/** @type {Travel} */(checked.data).arrived&&facts.message===/** @type {Travel} */(checked.data).message;
  }
  return Object.freeze({request,receive,matches});
}
