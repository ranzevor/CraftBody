import { entitiesParameters, entityParameters } from './entity-observation.js';
import { resourceLocation } from './resource-location.js';

/** @typedef {Readonly<{range:number,distance:number} & ({entityRefs:readonly string[],species?:never}|{species:string,entityRefs?:never})>} FleeTarget */
/** @typedef {Pick<import('./entity-observation.js').EntityObservationPort,'read'|'list'>} FleeObservations */

const {radius:range,species,limit}=entitiesParameters.properties;
const entityRefs=Object.freeze({type:'array',minItems:1,maxItems:limit.maximum,uniqueItems:true,
  items:entityParameters.properties.entityRef});
export const fleeFields=Object.freeze({entityRefs,species,range,distance:{...range,type:'number'}});
export const fleeSelector=Object.freeze([
  {properties:{entityRefs:true,species:false},required:['entityRefs']},
  {properties:{species:true,entityRefs:false},required:['species']}
]);

/** @param {Record<string,any>} args */
export function validFlee(args){
  const {entityRefs:refs,species:name,distance=16,range:radius=range.maximum}=args;
  if(!Number.isInteger(radius)||radius<range.minimum||radius>range.maximum||
    !Number.isFinite(distance)||distance<fleeFields.distance.minimum||distance>radius)return false;
  if(refs===undefined)return typeof name==='string'&&name.length<=species.maxLength&&
    new RegExp(species.pattern,'u').test(name)&&resourceLocation(name).length<=species.maxLength;
  if(name!==undefined||!Array.isArray(refs)||refs.length<entityRefs.minItems||refs.length>entityRefs.maxItems)return false;
  for(const ref of refs){
    if(typeof ref!=='string'||ref.length<entityRefs.items.minLength||[...ref].length>entityRefs.items.maxLength)return false;
  }
  return new Set(refs).size===refs.length;
}

/** @param {Record<string,any>} args @returns {FleeTarget} */
export function fleeTarget(args){
  const {entityRefs:refs,species:name,distance=16,range:radius=range.maximum}=args;
  return Object.freeze(refs===undefined?{species:resourceLocation(name),distance,range:radius}:
    {entityRefs:Object.freeze([...refs]),distance,range:radius});
}
