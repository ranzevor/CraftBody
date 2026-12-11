/** @typedef {'connection'|'frame'|'protocol'|'sender'|'packet'|'wireRead'|'wireWrite'|'unknown'} ConnectionFailureSource */
/** @typedef {'error'|'object'|'function'|'string'|'number'|'boolean'|'bigint'|'symbol'|'null'|'undefined'|'proxy'} ConnectionCauseCategory */
/** @typedef {Readonly<{source:ConnectionFailureSource,code:string|null,category:ConnectionCauseCategory}>} ConnectionFailureCause */
/** @typedef {Readonly<{incomingState:'handshaking'|'login'|'configuration'|'play'|null,outgoingState:'handshaking'|'login'|'configuration'|'play'|null}>} ConnectionFailureProtocol */
/** @typedef {Readonly<{compressionThreshold:number|null,queuedInputBytes:number|null,retainedInputBytes:number|null,queuedChunks:number|null,activeFrameBytes:number|null,encodingBytes:number|null,encodingCount:number|null,nativeJobs:number|null}>} ConnectionFailureFrame */
/** 首次失败时锁存的开发诊断。只包含固定机器码、协议阶段及有界计数。
 * @typedef {Readonly<{schemaVersion:1,code:string,causes:readonly ConnectionFailureCause[],protocol:ConnectionFailureProtocol|null,frame:ConnectionFailureFrame|null}>} ConnectionFailureDiagnostic */
export {};
