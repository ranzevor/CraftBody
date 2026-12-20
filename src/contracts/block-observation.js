import { blockStatePattern } from './block-work.js';

const reasons=/** @type {const} */(['not_loaded','not_visible','not_synced','out_of_bounds','out_of_range','unsupported','expired']);
/** @typedef {typeof reasons[number]} BlockObservationReason */
/** @typedef {Readonly<{
 * position:Readonly<import('./kernel.js').Position>,dimension:string|null,
 * block:string|null,face:import('./block-work.js').Face|null,reason:BlockObservationReason|null,
 * coverage:Readonly<{strategy:'direct_line_of_sight',complete:boolean}>
 * }>} BlockObservation */

/** @param {Record<string,unknown>} properties */
const record=properties=>({type:'object',properties,minProperties:Object.keys(properties).length,additionalProperties:false});
const horizontal={type:'integer',minimum:-33554432,maximum:33554431};
const empty={const:null};
// 未知只说明当前查不到的原因，禁止附带不可见方块的状态或命中面。
export const blockObservationSchema={
  ...record({
    position:record({x:horizontal,y:{type:'integer',minimum:-2048,maximum:2047},z:horizontal}),
    dimension:{type:['string','null'],minLength:1,maxLength:200},
    block:{type:['string','null'],minLength:1,maxLength:200,pattern:blockStatePattern},
    face:{enum:['down','up','north','south','west','east',null]},
    reason:{enum:[...reasons,null]},
    coverage:record({strategy:{const:'direct_line_of_sight'},complete:{type:'boolean'}})
  }),
  if:{properties:{reason:empty}},
  then:{
    properties:{dimension:{type:'string'},block:{type:'string'},coverage:{type:'object',properties:{complete:{const:true}}}},
    if:{properties:{block:{enum:['minecraft:air','minecraft:cave_air','minecraft:void_air']}}},
    then:{properties:{face:empty}},
    else:{properties:{face:{type:'string'}}}
  },
  else:{properties:{block:empty,face:empty,coverage:{type:'object',properties:{complete:{const:false}}}}}
};
