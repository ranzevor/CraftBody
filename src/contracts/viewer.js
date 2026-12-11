import { parseWebScalarMessage } from './web-events.js';

export const viewerProtocolVersion = 1;
export const viewerMeshLimits = Object.freeze({ sectionBlocks: 4096, sectionEdge: 16, maxModelFaces: 128, maxMeshFaces: 65536 });
export const viewerStateLimits = Object.freeze({ messageBytes: 262144, sections: 512, biomes: 4096, entities: 4096, sectionBatch: 4, biomeBatch: 64, entityBatch: 128, effects: 128 });

/** @typedef {'west'|'east'|'down'|'up'|'north'|'south'} ViewerFaceDirection */
/** @typedef {Readonly<{sessionRef:string,epoch:number,dimensionEpoch:number,dimensionRef:string,minY:number,height:number,hashedBiomeSeed?:string|null}>} ViewerScope */
/** @typedef {Readonly<{x:number,y:number,z:number,yaw:number,pitch:number,eyeHeight:number}>} ViewerCamera */
/** x/y/z为区段坐标，状态按局部y*256+z*16+x排列。光照为2048字节的低位优先半字节数组。
 * @typedef {Readonly<{x:number,y:number,z:number,revision:number,blockStates:readonly number[],skyLight:readonly number[]|null,blockLight:readonly number[]|null,biomeIds?:readonly number[]|null}>} ViewerSection */
/** @typedef {Readonly<{x:number,y:number,z:number,revision:number,biomeIds:readonly number[]}>} ViewerBiomeSection */
/** @typedef {Readonly<{id:number,temperature:number,downfall:number,grassColor:number|null,foliageColor:number|null,waterColor:number,grassColorModifier:'none'|'dark_forest'|'swamp'}>} ViewerBiome */
/** @typedef {Readonly<{ref:string,type:string,x:number,y:number,z:number,yaw:number,pitch:number}>} ViewerEntity */
/** @typedef {Readonly<{slot:number,status:'resolved'|'empty'|'unobserved'|'unresolved',item:string|null,count:number|null,displayName:string|null,damage:number|null,maxDamage:number|null}>} ViewerInventorySlot */
/** @typedef {Readonly<{selectedSlot:number|null,slots:readonly ViewerInventorySlot[]}>|null} ViewerInventory */
/** @typedef {Readonly<{streamRef:string,sequence:number,schemaVersion:1}>} ViewerEnvelope */
/** 同一快照各帧使用相同snapshotRef并保持连续序号。snapshotEnd前缓存，完成后原子替换。
 * @typedef {ViewerEnvelope & Readonly<{type:'snapshotStart',snapshotRef:string,resourceRevision:string,scope:ViewerScope,camera:ViewerCamera|null,inventory:ViewerInventory,biomePalette?:readonly ViewerBiome[]|null}>} ViewerSnapshotStart */
/** @typedef {ViewerEnvelope & Readonly<{type:'snapshotSection',snapshotRef:string,section:ViewerSection}>} ViewerSnapshotSection */
/** @typedef {ViewerEnvelope & Readonly<{type:'snapshotBiomes',snapshotRef:string,biomes:readonly ViewerBiomeSection[]}>} ViewerSnapshotBiomes */
/** @typedef {ViewerEnvelope & Readonly<{type:'snapshotEntities',snapshotRef:string,entities:readonly ViewerEntity[]}>} ViewerSnapshotEntities */
/** @typedef {ViewerEnvelope & Readonly<{type:'snapshotEnd',snapshotRef:string}>} ViewerSnapshotEnd */
/** @typedef {ViewerEnvelope & Readonly<{type:'update',scope:ViewerScope,camera?:ViewerCamera|null,sections?:readonly ViewerSection[],unloadedSections?:readonly Readonly<{x:number,y:number,z:number}>[],biomes?:readonly ViewerBiomeSection[],unloadedBiomes?:readonly Readonly<{x:number,y:number,z:number}>[],entities?:readonly ViewerEntity[],removedEntities?:readonly string[],inventory?:ViewerInventory}>} ViewerUpdate */
/** @typedef {Readonly<{name:'particle',x:number,y:number,z:number,remainingMs:number,data:Readonly<{color:number,size:number,count:number,velocity:readonly number[]}>}>|Readonly<{name:'damage',x:number,y:number,z:number,remainingMs:number,data:Readonly<{entityRef:string|null,strength:number}>}>} ViewerEffect */
/** @typedef {ViewerEnvelope & Readonly<{type:'effects',scope:ViewerScope,effects:readonly ViewerEffect[]}>} ViewerEffects */
/** @typedef {ViewerSnapshotStart|ViewerSnapshotSection|ViewerSnapshotBiomes|ViewerSnapshotEntities|ViewerSnapshotEnd|ViewerUpdate|ViewerEffects} ViewerMessage */
/** @typedef {Readonly<{texture:number,frames:readonly Readonly<{texture:number,durationTicks:number}>[],interpolate:boolean}>} ViewerTextureAnimation */
/** @typedef {Readonly<{url:string,columns:number,rows:number,animations?:readonly ViewerTextureAnimation[],colormaps?:Readonly<{grass:string,foliage:string}>}>} ViewerAtlas */
/** @typedef {Readonly<{revision:string,models:readonly Readonly<{stateId:number,model:ViewerBlockModel}>[],aliases?:readonly Readonly<{stateId:number,modelStateId:number}>[],atlas:ViewerAtlas,nextCursor:string|null}>} ViewerModelsPage */
/** @typedef {Readonly<{mimeType:'image/png',bytes:Uint8Array}>} ViewerResource */
/** @typedef {Readonly<{next:()=>Promise<IteratorResult<ViewerMessage>>,close:()=>Promise<void>}>} ViewerStream */
/** 单Bot只读来源。HTTP和WebSocket在调用前核验身份及Bot权限，关闭与撤权通过signal传播。
 * @typedef {Readonly<{models:(input:{cursor?:string,signal:AbortSignal})=>Promise<ViewerModelsPage>,resource:(input:{revision:string,name:string,signal:AbortSignal})=>Promise<ViewerResource>,open:(input:{signal:AbortSignal})=>Promise<ViewerStream>}>} ViewerSource */
/** @typedef {Readonly<{schemaVersion:1,type:'subscribe',botName:string,csrfToken:string}>|Readonly<{schemaVersion:1,type:'ack',sequence:number}>|Readonly<{schemaVersion:1,type:'ping',nonce:string}>} ViewerClientMessage */

/** @typedef {Readonly<{positions:readonly number[],uv:readonly number[],normal:readonly number[],texture:number,tint:readonly number[],cullFace:ViewerFaceDirection|null,colorSource?:'grass'|'foliage'|'water',shade?:boolean}>} ViewerModelFace */
/** @typedef {Readonly<{random:'position'|'multipart',variants:readonly Readonly<{weight:number,model:ViewerBlockModel}>[]}>} ViewerModelPart */
/** @typedef {Readonly<{solid:boolean,blocksMotion:boolean,waterOverlay:boolean,occlusion:readonly (readonly number[])[]}>} ViewerBlockRender */
/** @typedef {Readonly<{kind:'water'|'lava',amount:number,falling:boolean,ownHeight:number,stillTexture:number,flowTexture:number,overlayTexture:number|null,uvShrink?:number}>} ViewerFluidModel */
/** 遮挡位依次为west/east/down/up/north/south。cullGroup只用于相向表面可完整互相遮挡的同组模型。
 * @typedef {Readonly<{faces:readonly ViewerModelFace[],occlusionMask:number,cullGroup:string|null,layer:'solid'|'cutout'|'translucent',parts?:readonly ViewerModelPart[],render?:ViewerBlockRender,fluid?:ViewerFluidModel}>} ViewerBlockModel */
/** @typedef {Readonly<{blockStates:Uint32Array,skyLight:Uint8Array|null,blockLight:Uint8Array|null}>} ViewerSectionBoundary */
/** 边界数组各含256状态和128光照字节，X面按y*16+z、Y面按z*16+x、Z面按y*16+x排列。
 * @typedef {Readonly<{x:number,y:number,z:number,blockStates:Uint32Array,skyLight:Uint8Array|null,blockLight:Uint8Array|null,boundaries:Readonly<Record<ViewerFaceDirection,ViewerSectionBoundary|null>>,blockHalo?:Uint32Array,biomeContext?:Readonly<{seed:string|null,minY:number,height:number,palette:readonly Readonly<{id:number,grass:number|null,foliage:number|null,water:number,modifier:'none'|'dark_forest'|'swamp'}>[],sections:ReadonlyMap<string,Uint32Array>}>}>} ViewerMeshSection */

/** 观看上行只接收订阅、顺序确认和保活；重复字段按解析后的键拒绝。
 * @param {string} text @returns {ViewerClientMessage} */
export function parseViewerClientMessage(text) {
  if (typeof text !== 'string' || new TextEncoder().encode(text).length > 1024) throw new TypeError('观看请求超过上限。');
  const value = parseWebScalarMessage(text, ['schemaVersion', 'type', 'botName', 'csrfToken', 'sequence', 'nonce']);
  if (value.schemaVersion !== viewerProtocolVersion) throw new TypeError('观看协议版本无效。');
  const keys = Object.keys(value);
  if (value.type === 'subscribe' && keys.length === 4 && typeof value.botName === 'string' && value.botName.length > 0 &&
      value.botName.length <= 64 && !/[\u0000-\u001f\u007f]/.test(value.botName) && typeof value.csrfToken === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value.csrfToken)) {
    return /** @type {ViewerClientMessage} */ (value);
  }
  if (value.type === 'ack' && keys.length === 3 && Number.isSafeInteger(value.sequence) && value.sequence >= 0) return /** @type {ViewerClientMessage} */ (value);
  if (value.type === 'ping' && keys.length === 3 && typeof value.nonce === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value.nonce)) return /** @type {ViewerClientMessage} */ (value);
  throw new TypeError('观看请求字段或类型无效。');
}
