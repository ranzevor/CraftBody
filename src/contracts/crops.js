import { parseBlockState, matchesBlockState } from './block-work.js';

/** @typedef {import('./block-work.js').BlockStateFilter} State */
/** @typedef {import('./block-work.js').PlaceRequest} Plant */
/** @typedef {import('./block-work.js').DigRequest} Harvest */
/** @typedef {Readonly<{item:string,block:string,soil:string,light:boolean,harvestAge:number|null,
 * heights:readonly number[],inset:number}>} Crop */

/** 1.21.1 的作物选取框高度和水平缩进以 1/16 格为单位。茎与火把花的终产物不在幼苗格直接判熟。
 * @param {string} item @param {string} block @param {number[]} heights
 * @param {{soil?:string,light?:boolean,harvest?:boolean,inset?:number}} [options] @returns {Crop} */
function crop(item,block,heights,{soil='farmland',light=true,harvest=true,inset=0}={}){
  return Object.freeze({item:'minecraft:'+item,block:'minecraft:'+block,soil:'minecraft:'+soil,light,
    harvestAge:harvest?heights.length-1:null,heights:Object.freeze(heights),inset});
}
const crops=[
  crop('wheat_seeds','wheat',[2,4,6,8,10,12,14,16]),
  crop('beetroot_seeds','beetroots',[2,4,6,8]),
  crop('carrot','carrots',[2,3,4,5,6,7,8,9]),
  crop('potato','potatoes',[2,3,4,5,6,7,8,9]),
  crop('nether_wart','nether_wart',[5,8,11,14],{soil:'soul_sand',light:false}),
  crop('melon_seeds','melon_stem',[2,4,6,8,10,12,14,16],{light:false,harvest:false,inset:7}),
  crop('pumpkin_seeds','pumpkin_stem',[2,4,6,8,10,12,14,16],{light:false,harvest:false,inset:7}),
  crop('torchflower_seeds','torchflower_crop',[6,10],{harvest:false,inset:5})
];
const seeds=new Map(crops.map(row=>[row.item,row])),plants=new Map(crops.map(row=>[row.block,row]));
/** @param {string} item */
export function cropForItem(item){return seeds.get(item);}
/** @param {string} name */
export function cropForBlock(name){return plants.get(name);}

/** @param {State} block */
export function harvestReason(block){
  const rule=cropForBlock(block.name);
  if(rule?.harvestAge==null||Object.keys(block.properties).length!==1||!Object.hasOwn(block.properties,'age'))return 'unsupportedCrop';
  return block.properties.age===String(rule.harvestAge)?null:'cropImmature';
}

/** @typedef {{position:import('./kernel.js').Position,beforeBlock:string|null,afterBlock:string|null,
 * face:string|null,hitPoint:import('./kernel.js').Position|null,sentToServer:boolean,reason:string|null,
 * item?:string,placed?:boolean,dug?:boolean,consumedCount?:number|null}} CropOutcome */
/** @param {Plant|Harvest} input @param {CropOutcome} facts @param {string} outcome */
export function matchesCropResult(input,facts,outcome){
  const {position:p,face,hitPoint:hit,sentToServer:sent}=facts;
  if(p.x!==input.x||p.y!==input.y||p.z!==input.z||input.face&&face&&face!==input.face)return false;
  const plant='item' in input,complete=plant?facts.placed:facts.dug;
  const seed=plant?parseBlockState(input.item)?.name:null;
  const before=parseBlockState(facts.beforeBlock),after=parseBlockState(facts.afterBlock);
  const expected=parseBlockState(input.expectedState);
  if(before&&expected&&!matchesBlockState(expected,before))return false;
  if(plant&&(facts.item!==seed||face!==null&&face!=='up'||sent&&facts.consumedCount===0))return false;
  if(outcome!=='unknown'&&complete!==(outcome==='achieved'))return false;
  if(!complete){
    if(facts.reason===null||sent&&outcome!=='unknown')return false;
    return !plant||(facts.consumedCount===null?outcome==='unknown':!sent&&facts.consumedCount===0);
  }
  if(!before||!after||!hit||!sent||!face||facts.reason!==null)return false;
  const dx=hit.x-p.x,dy=hit.y-p.y,dz=hit.z-p.z,tolerance=1e-5;
  if(dx< -tolerance||dx>1+tolerance||dz< -tolerance||dz>1+tolerance)return false;
  if(!plant){
    const source=cropForBlock(before.name);
    if(!source||source.harvestAge===null||harvestReason(before))return false;
    const edge=source.inset/16-tolerance,top=source.heights[source.harvestAge]/16+tolerance;
    return after.name==='minecraft:air'&&!Object.keys(after.properties).length&&
      dy>= -tolerance&&dy<=top&&dx>=edge&&dz>=edge&&dx<=1-edge&&dz<=1-edge;
  }
  const crop=seed?cropForItem(seed):null,desired=parseBlockState(input.desiredState);
  return !!crop&&facts.consumedCount===1&&face==='up'&&Math.abs(hit.y-p.y+(crop.soil==='minecraft:farmland'?1/16:0))<1e-5&&
    ['minecraft:air','minecraft:cave_air','minecraft:void_air'].includes(before.name)&&!Object.keys(before.properties).length&&
    after.name===crop.block&&after.properties.age==='0'&&Object.keys(after.properties).length===1&&
    (!desired||matchesBlockState(desired,after));
}
