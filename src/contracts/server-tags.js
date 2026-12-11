/** @typedef {Readonly<{gameVersion:'1.21.1',protocolVersion:767,dataVersion:3955,registryRefs:readonly string[],entriesByRegistry:(registryRef:string)=>readonly string[]|null}>} BuiltInRegistryCatalog */
/** @typedef {Readonly<{sessionRef:string,epoch:number,configurationEpoch:number}>} TagBinding */
/** @typedef {Readonly<{registryRef:string,tagRef:string,memberIds:readonly number[],memberRefs:readonly string[]}>} TagMembership */
/** @typedef {'stale'|'uninitialized'|'registryUnavailable'|'reductionFailed'} TagQueryReason */
/** @typedef {Readonly<{value:TagMembership|null,binding:TagBinding|null,stateRevision:number,sampledMonoMs:number,reason:TagQueryReason|null,isCurrent:()=>boolean}>} TagReadResult */
/** @typedef {Readonly<{registryRef:string,tagRef:string}>} TagQuery */
export class ServerTagError extends Error {
  /** @param {string} code @param {string} message */
  constructor(code,message){super(message);this.name='ServerTagError';this.code=code;}
}
