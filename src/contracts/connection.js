/** @typedef {import('./kernel.js').LifecycleContext} LifecycleContext */
/** @typedef {{dimensionEpoch:number,executionGeneration:number,dimensionRef:string,synchronized:{rules:boolean,world:boolean,player:boolean,position:boolean,inventory:boolean}}} ReadyEvent */
/** @typedef {Readonly<import('./kernel.js').SessionSnapshot & {configurationEpoch:number}>} ConnectionSessionScope */
/** @typedef {Readonly<{read:()=>ConnectionSessionScope|null,beginConfiguration:(event:{configurationEpoch:number,initial:boolean})=>ConnectionSessionScope|null,bindWorld:(dimensionRef:string)=>ConnectionSessionScope|null,rebuildWorld:(dimensionRef:string,reason:'respawn'|'dimensionChange')=>ConnectionSessionScope|null,awaitRespawn:()=>ConnectionSessionScope|null,beginRespawnRequest:()=>ConnectionSessionScope|null,qualifyRespawn?:(request:RespawnRequest,consume:boolean)=>boolean,correctPosition:()=>ConnectionSessionScope|null,invalidateClientPosition:()=>ConnectionSessionScope|null}>} ConnectionSessionPort */
/** @typedef {Readonly<{sessionRef:string,sessionEpoch:number,configurationEpoch:number,state:'login'|'configuration'|'play',isCurrent:()=>boolean}>} ConnectionTerminalInputScope */
/** @typedef {Readonly<{signal:AbortSignal,isCurrent:()=>boolean}>} RespawnRequest */
/** @typedef {'written'|'notWritten'|'uncertain'} RespawnWrite */
/** @typedef {{start:()=>void|Promise<void>,close:(deadlineMonoMs:number)=>void|Promise<void>,requestRespawn?:(request:RespawnRequest)=>Promise<RespawnWrite>}} Connection */
/** @typedef {{context:LifecycleContext,sessionPort:ConnectionSessionPort,initialDimensionEpoch:number,initialExecutionGeneration:number,onReady:(event:ReadyEvent)=>void,onDisconnect:()=>void,getCleanupDeadlineMonoMs?:()=>number|null,deferCloseOnAbort?:boolean}} ConnectionOptions */
/** @typedef {{createConnection:(options:ConnectionOptions)=>Connection}} ConnectionDriver */
