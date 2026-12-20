import { ingredientChoiceSchema, recipeOutputSchema, recipeQueryParameters, recipeStations, recipeKinds } from './recipe-query.js';

/** @typedef {import('./recipe-query.js').RecipeWorkstation} Station */
/** @typedef {import('./recipe-query.js').RecipeEntry} Recipe */
/** @typedef {Readonly<{recipeId:string,craftBatches?:number,minOutputCount?:number,maxExtraOutput?:number}>} MaterialsRequest */
/** @typedef {Readonly<{ingredient:import('./recipe-query.js').IngredientChoice,count:number}>} MaterialGroup */
/** @typedef {Readonly<{scope:'server_recipes',recipeId:string,kind:string|null,workstation:Station|null,
 * status:typeof statuses[number],craftBatches:number|null,output:Recipe['result'],materials:readonly MaterialGroup[]|null}>} MaterialsData */
/** @typedef {Readonly<{scope:'builtin_workstation',gameVersion:'1.21.1',windowOptions:'unobserved',workstation:Station,
 * inputs:readonly ('material'|'fuel'|'template'|'base'|'addition')[],capacity:1|3|4|9,heat:'none'|'fuel'|'lit'}>} WorkstationData */

const statuses = /** @type {const} */ (['calculated','truncated','dynamic','unsupported','not_found','unresolved','output_mismatch','overflow']);
const amount = {type:'integer',minimum:1,maximum:2147483647};
const {recipeId,workstation} = recipeQueryParameters.properties;

export const workstationParameters={properties:{workstation,operationRef:{type:'string',minLength:1,maxLength:200},cursor:{type:'string',minLength:1,maxLength:200}}};
// 两个来源恰好省略一个，游标只能随已取得的动态选项提交。
export const workstationSource={oneOf:[{properties:{workstation:false}},{properties:{operationRef:false}}],
  dependentRequired:{cursor:['operationRef']}};
export const materialsParameters = {properties:{
  recipeId,craftBatches:amount,minOutputCount:amount,maxExtraOutput:{...amount,minimum:0}
},required:['recipeId']};

/** @param {Record<string,unknown>} properties */
const record = properties => ({type:'object',properties,minProperties:Object.keys(properties).length,additionalProperties:false});

export const materialsSchema = record({
  scope:{const:'server_recipes'},recipeId:{type:'string',maxLength:210,pattern:'^[a-z0-9_.-]+:[a-z0-9/._-]+$'},
  kind:{enum:[...recipeKinds,null]},workstation:{enum:[...recipeStations,null]},status:{enum:statuses},
  craftBatches:{...amount,type:['integer','null']},output:{anyOf:[recipeOutputSchema,{type:'null'}]},
  materials:{type:['array','null'],items:record({ingredient:ingredientChoiceSchema,count:amount}),minItems:1,maxItems:9}
});

export const workstationSchema = record({
  scope:{const:'builtin_workstation'},gameVersion:{const:'1.21.1'},windowOptions:{const:'unobserved'},
  workstation:{enum:recipeStations},inputs:{enum:[['material'],['material','fuel'],['template','base','addition']]},
  capacity:{enum:[1,3,4,9]},heat:{enum:['none','fuel','lit']}
});
