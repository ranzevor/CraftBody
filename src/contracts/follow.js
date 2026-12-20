import { entitiesParameters, entityParameters } from './entity-observation.js';
import { walkingParameters } from './walking.js';

/** @typedef {Readonly<{entityRef?:string,nearest?:string,name?:string,range:number,distance:number,holdMs?:number}>} FollowTarget */
/** @typedef {Pick<import('./entity-observation.js').EntityObservationPort,'read'|'list'>} FollowObservations */

export const followFields=Object.freeze({entityRef:entityParameters.properties.entityRef,
  nearest:entitiesParameters.properties.species,name:entitiesParameters.properties.name,
  range:entitiesParameters.properties.radius,
  distance:{...walkingParameters.distance,minimum:1},holdMs:{type:'integer',minimum:1,maximum:119999}});
export const followSelector=Object.freeze([
  {properties:{entityRef:true,name:false,nearest:false},required:['entityRef']},{properties:{nearest:true,entityRef:false},required:['nearest']}
]);

/** @param {Record<string,any>} args @returns {FollowTarget} */
export function followTarget(args){
  const {entityRef,nearest,name,distance=3,range=32,holdMs}=args;
  return Object.freeze({
    ...(entityRef!==undefined?{entityRef}:{nearest:nearest?.includes(':')?nearest:'minecraft:'+nearest}),
    ...(name!==undefined?{name}:{}),distance,range,...(holdMs!==undefined?{holdMs}:{})});
}
