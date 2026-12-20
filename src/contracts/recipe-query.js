/** @typedef {'crafting_table'|'furnace'|'blast_furnace'|'smoker'|'campfire'|'stonecutter'|'smithing_table'} RecipeWorkstation */
/** @typedef {Readonly<{item?:string,ingredient?:string,recipeId?:string,workstation?:RecipeWorkstation,limit?:number,cursor?:string}>} RecipeQueryRequest */
/** @typedef {Readonly<{items:readonly string[],total:number,role?:'template'|'base'|'addition'}>} IngredientChoice */
/** @typedef {Readonly<{recipeId:string,recipeRef:string|null,type:string,kind:string,workstation:RecipeWorkstation,
 * result:Readonly<{item:string,count:number,hasComponentChanges:boolean}>|null,ingredients:readonly IngredientChoice[]|null,
 * width?:number,height?:number,grid?:'2x2'|'3x3'|'unsupported',cookingTime?:number,experience?:number|null}>} RecipeEntry */
/** @typedef {Readonly<{scope:'server_recipes',gameVersion:'1.21.1',windowOptions:'unobserved',matched:number,unresolvedCount:number,
 * unknownMatches:number,complete:boolean,truncated:boolean,nextCursor:string|null,recipes:readonly RecipeEntry[]}>} RecipeQueryData */
/** @typedef {Readonly<{list:(options?:RecipeQueryRequest)=>RecipeQueryData,dispose:()=>void}>} RecipeQueryPort */

const stations = Object.freeze(['crafting_table','furnace','blast_furnace','smoker','campfire','stonecutter','smithing_table']);
const kinds = Object.freeze(['shaped','shapeless','cooking','stonecutting','smithingTransform','smithingTrim','special']);
const reference = {type:'string',minLength:1,maxLength:200};
const selector = {...reference,pattern:'^(?:[a-z0-9_.-]+:)?[a-z0-9/._-]+$'};
const limit = {type:'integer',minimum:1,maximum:20};
export const recipeQueryParameters = {properties:{
  item:selector,ingredient:selector,recipeId:selector,workstation:{type:'string',minLength:6,maxLength:14,enum:stations},
  limit,cursor:reference
},required:[]};

export const recipeChoiceLimit = 32;
/** @param {Record<string,unknown>} properties @param {string[]} [required] */
const record = (properties, required = Object.keys(properties)) => ({type:'object',properties,required,additionalProperties:false});
const count = {type:'integer',minimum:0,maximum:2147483647};
const flag = {type:'boolean'};
const item = {...reference,pattern:'^[a-z0-9_.-]+:[a-z0-9/._-]+$'};
const choice = record({
  items:{type:'array',items:item,maxItems:recipeChoiceLimit,uniqueItems:true},total:count,role:{enum:['template','base','addition']}
},['items','total']);
const result = record({item,count:{...count,minimum:1},hasComponentChanges:flag});
export { choice as ingredientChoiceSchema, result as recipeOutputSchema, stations as recipeStations, kinds as recipeKinds };
const fields = record({
  recipeId:{type:'string',maxLength:32777,pattern:'^[a-z0-9_.-]+:[a-z0-9/._-]*$'},recipeRef:{...reference,type:['string','null']},
  type:{type:'string',pattern:'^minecraft:[a-z_]+$',maxLength:80},
  kind:{enum:kinds},
  workstation:{enum:stations},result:{anyOf:[result,{type:'null'}]},
  ingredients:{type:['array','null'],items:choice,maxItems:9},width:count,height:count,
  grid:{enum:['2x2','3x3','unsupported']},cookingTime:{type:'integer',minimum:-2147483648,maximum:2147483647},
  experience:{type:['number','null']}
},['recipeId','recipeRef','type','kind','workstation','result','ingredients']);

const empty = {type:'null'};
const row = {
  ...fields,
  allOf:[
    {if:{properties:{kind:{enum:['special','smithingTrim']}}},then:{properties:{result:empty}},else:{properties:{result:{type:'object'}}}},
    {if:{properties:{kind:{const:'special'}}},then:{properties:{recipeRef:empty,ingredients:empty,workstation:{const:'crafting_table'}}}},
    {if:{properties:{kind:{enum:['shaped','shapeless']}}},
      then:{properties:{grid:true,workstation:{const:'crafting_table'}},required:['grid'],
        if:{properties:{grid:{const:'unsupported'}}},then:{properties:{recipeRef:empty}},else:{properties:{ingredients:{type:'array',minItems:1}}}},
      else:{properties:{grid:false}}},
    {if:{properties:{kind:{const:'shaped'}}},then:{properties:{width:true,height:true},required:['width','height']},
      else:{properties:{width:false,height:false}}},
    {if:{properties:{kind:{const:'cooking'}}},
      then:{properties:{recipeRef:empty,cookingTime:true,experience:true,workstation:{enum:['furnace','blast_furnace','smoker','campfire']}},required:['cookingTime','experience']},
      else:{properties:{cookingTime:false,experience:false}}},
    {if:{properties:{kind:{const:'stonecutting'}}},then:{properties:{workstation:{const:'stonecutter'}}}},
    {if:{properties:{kind:{enum:['smithingTrim','smithingTransform']}}},then:{properties:{
      recipeRef:empty,workstation:{const:'smithing_table'},ingredients:{type:'array',minItems:3,maxItems:3,
        prefixItems:['template','base','addition'].map(role=>({type:'object',properties:{role:{const:role}},required:['role']}))}
    }}}
  ]
};

export const recipeQueryResultSchema = {
  ...record({
    scope:{const:'server_recipes'},gameVersion:{const:'1.21.1'},windowOptions:{const:'unobserved'},
    matched:count,unresolvedCount:count,unknownMatches:count,complete:flag,truncated:flag,
    nextCursor:{...reference,type:['string','null']},recipes:{type:'array',items:row,maxItems:limit.maximum}
  }),
  allOf:[
    {if:{properties:{truncated:{const:true}}},then:{properties:{nextCursor:reference,complete:{const:false},recipes:{type:'array',minItems:1}}},
      else:{properties:{nextCursor:{type:'null'}}}},
    {if:{properties:{unknownMatches:{const:0},truncated:{const:false}}},then:{properties:{complete:{const:true}}},else:{properties:{complete:{const:false}}}},
    {if:{properties:{matched:{const:0}}},then:{properties:{recipes:{const:[]},truncated:{const:false}}},else:{properties:{recipes:{type:'array',minItems:1}}}}
  ]
};
