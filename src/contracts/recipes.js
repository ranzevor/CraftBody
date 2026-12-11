/** @typedef {import('./player-inventory.js').SyncedItemStack} Item */
/** @typedef {Readonly<{alternatives:readonly (Item|null)[],itemIds:readonly string[]}>} RecipeIngredient */
/** @typedef {Readonly<{id:string,type:string,kind:string,category?:string,group?:string,width?:number,height?:number,showNotification?:boolean,
 * ingredients?:readonly RecipeIngredient[],template?:RecipeIngredient,base?:RecipeIngredient,addition?:RecipeIngredient,
 * result?:Item,experience?:number,cookingTime?:number}>} Recipe */
/** @typedef {Readonly<{nodes:number,textBytes:number,steps:number,limits:Readonly<{maxNodes:number,maxTextBytes:number,maxSteps:number}>}>} RecipeBudgetUsage */
/** 同一连接配置内，完整的配方声明按修订整批替换。
 * @typedef {Readonly<{sessionEpoch:number,configurationEpoch:number,revision:number,received:boolean,complete:boolean,
 * recipes:readonly Recipe[],unresolvedRecipeIds:readonly string[],budgetUsage:RecipeBudgetUsage|null}>} RecipeSnapshot */
