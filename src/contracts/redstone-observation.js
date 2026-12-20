import { blockObservationSchema } from './block-observation.js';
import { redstoneMechanism } from './redstone.js';

const kinds=/** @type {const} */(['lever','button','door','trapdoor','gate','repeater','comparator',
  'lamp','torch','wire','pressure_plate','weighted_pressure_plate']);
/** @typedef {typeof kinds[number]} RedstoneKind */
/** @typedef {import('./block-observation.js').BlockObservation} Block */
/** @typedef {Readonly<Omit<Block,'reason'> & {reason:Block['reason']|'not_redstone',kind:RedstoneKind|null,
 * powered:boolean|null,open:boolean|null,lit:boolean|null,power:number|null,delay:number|null,
 * locked:boolean|null,mode:'compare'|'subtract'|null}>} RedstoneObservation */

/** 观察能读取铁门的开合，不赋予徒手操作铁门的能力。
 * @param {string} name @returns {RedstoneKind|null} */
export function observedRedstoneKind(name){
  switch(name){
    case 'minecraft:iron_door':return 'door';
    case 'minecraft:iron_trapdoor':return 'trapdoor';
    case 'minecraft:redstone_lamp':return 'lamp';
    case 'minecraft:redstone_torch':case 'minecraft:redstone_wall_torch':return 'torch';
    case 'minecraft:redstone_wire':return 'wire';
    case 'minecraft:light_weighted_pressure_plate':case 'minecraft:heavy_weighted_pressure_plate':return 'weighted_pressure_plate';
    default:return name.endsWith('_pressure_plate')?'pressure_plate':redstoneMechanism(name);
  }
}

const flag={type:'boolean'};
const empty={const:null};
const values={
  powered:flag,open:flag,lit:flag,locked:flag,
  power:{type:'integer',minimum:0,maximum:15},
  delay:{type:'integer',minimum:1,maximum:4},
  mode:{enum:['compare','subtract']}
};
/** @type {Readonly<Record<keyof typeof values,readonly RedstoneKind[]>>} */
export const redstoneStateFields={
  powered:['lever','button','door','trapdoor','gate','repeater','comparator','pressure_plate'],
  open:['door','trapdoor','gate'],lit:['lamp','torch'],locked:['repeater'],
  power:['wire','weighted_pressure_plate'],delay:['repeater'],mode:['comparator']
};

const {position,dimension,face,coverage,reason}=blockObservationSchema.properties;
const properties={
  position,dimension,face,coverage,reason:{anyOf:[reason,{const:'not_redstone'}]},
  block:{type:['string','null'],maxLength:200,pattern:'^minecraft:[a-z0-9_]+$'},
  kind:{enum:[...kinds,null]},...Object.fromEntries(Object.keys(values).map(key=>[key,{}]))
};
const known={type:'string'};
/** @param {boolean} complete */
const observed=complete=>({type:'object',properties:{complete:{const:complete}}});
export const redstoneObservationSchema={
  type:'object',properties,minProperties:Object.keys(properties).length,additionalProperties:false,
  allOf:[
    {if:{properties:{reason:empty}},then:{properties:{kind:known,face:known}},else:{properties:{kind:empty}}},
    {if:{properties:{reason:{enum:[null,'not_redstone']}}},
      then:{properties:{dimension:known,block:known,coverage:observed(true)}},
      else:{properties:{block:empty,face:empty,coverage:observed(false)}}},
    ...Object.entries(values).map(([key,schema])=>({
      if:{properties:{kind:{enum:redstoneStateFields[/** @type {keyof typeof values} */(key)]}}},
      then:{properties:{[key]:schema}},else:{properties:{[key]:empty}}
    }))
  ]
};
