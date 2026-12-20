/** @typedef {Readonly<import('./kernel.js').WorldReadContext & {configurationEpoch:number,entityRevision:number}>} PhysicsReadContext */
/** @typedef {Readonly<{beginFrame:(budgetMs:number)=>PhysicsReadContext,tryBeginFrame:(budgetMs:number)=>PhysicsReadContext|null,
 * validate:(context:unknown)=>import('./kernel.js').ContextValidationResult,finishFrame:(context:PhysicsReadContext)=>boolean,
 * invalidate:()=>void,dispose:()=>void}>} PhysicsContextPort */
export {};
