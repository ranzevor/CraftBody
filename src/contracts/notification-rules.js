/** @typedef {'blocks'|'mobs'} WatchGroup */
/** @typedef {Readonly<{watch:WatchGroup,names:readonly string[],change?:'add'|'remove'}>} EditRules */
/** @typedef {Readonly<{blocks:readonly string[],mobs:readonly string[]}>} Focus */
/** @typedef {Readonly<{watch:WatchGroup,name:string,position:Readonly<import('./kernel.js').Position>,dimension:string}>} Notice */
/** @typedef {Readonly<{accepts:(group:WatchGroup,id:string)=>boolean,
 * subscribe:(receive:(notice:Notice)=>void,focus:Focus)=>{update:(rules:Focus)=>void,release:()=>void}}>} NotificationPort */
export const ruleLimit=64;
const inputName={type:'string',minLength:1,maxLength:80,pattern:'^(?:minecraft:)?[a-z0-9_]+$'};
const canonical={...inputName,pattern:'^minecraft:[a-z0-9_]+$'};
const group={type:'string',minLength:4,maxLength:6,enum:['blocks','mobs']};
const entries={type:'array',minItems:0,maxItems:ruleLimit,uniqueItems:true,items:inputName};
export const replaceRules={properties:{watch:group,names:entries},required:['watch','names']};
export const updateRules={
  properties:{watch:group,change:{type:'string',enum:['add','remove'],minLength:3,maxLength:6},
    names:{...entries,minItems:1}},required:['watch','change','names']
};
const targets={...entries,items:canonical};
export const focusSchema={type:'object',properties:{blocks:targets,mobs:targets},
  required:['blocks','mobs'],additionalProperties:false};
const point={type:'object',properties:{x:{type:'number'},y:{type:'number'},z:{type:'number'}},
  required:['x','y','z'],additionalProperties:false};
export const noticeSchema={type:'object',additionalProperties:false,required:['watch','name','dimension','position'],
  properties:{watch:group,name:canonical,dimension:{type:'string',minLength:1,maxLength:200},position:point},
  if:{properties:{watch:{const:'blocks'}}},then:{properties:{position:{type:'object',
    properties:{x:{type:'integer'},y:{type:'integer'},z:{type:'integer'}}}}}};
export const recentLimit=16;
export const notificationSchema={type:'object',additionalProperties:false,required:['rules','recent','truncated'],
  properties:{rules:focusSchema,recent:{type:'array',maxItems:recentLimit,items:noticeSchema},truncated:{type:'boolean'}}};
export const ruleResultSchema={type:'object',additionalProperties:false,required:['rules','changed'],
  properties:{rules:focusSchema,changed:{type:'boolean'}}};

/** @param {unknown} input @param {boolean} update @returns {readonly string[]|null} */
export function notificationNames(input,update){
  if(!Array.isArray(input)||input.length>ruleLimit||update&&!input.length)return null;
  const seen=new Set(),pattern=new RegExp(inputName.pattern,'u');
  for(const name of input){
    if(typeof name!=='string'||name.length>inputName.maxLength||!pattern.test(name))return null;
    const id=name.startsWith('minecraft:')?name:'minecraft:'+name;
    if(seen.has(id)||id.length>canonical.maxLength)return null;
    seen.add(id);
  }
  return Object.freeze([...seen].sort());
}
/** @param {unknown} input @returns {input is Notice} */
export function validNotice(input){
  if(!input||typeof input!=='object'||Object.keys(input).length!==4)return false;
  const {watch,name,position,dimension}=/** @type {Notice} */(input);
  return (watch==='blocks'||watch==='mobs')&&typeof name==='string'&&name.length<=80&&
    /^minecraft:[a-z0-9_]+$/u.test(name)&&typeof dimension==='string'&&dimension.length>=1&&dimension.length<=200&&
    !!position&&typeof position==='object'&&Object.keys(position).length===3&&
    [position.x,position.y,position.z].every(n=>Number.isFinite(n)&&(watch==='mobs'||Number.isSafeInteger(n)));
}
