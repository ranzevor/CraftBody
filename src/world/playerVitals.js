import { playerStateRecord, playerStateSequence, playerFloat32, playerInteger, playerMaxHealth, rejectPlayerState } from './playerStateData.js';

/** @typedef {import('../contracts/player-state.js').PlayerVitalsSnapshot} Snapshot */
/** @typedef {import('../contracts/player-state.js').PlayerVitalsClient} Client */
/** @typedef {import('../contracts/player-state.js').ServerHealthInput} HealthInput */
/** @typedef {import('../contracts/player-state.js').MetadataHealthInput} MetadataInput */
/** @typedef {import('../contracts/player-state.js').MetadataHealthEntryInput} MetadataEntry */

/** @param {number} maximum @param {number} latest */
function state(maximum,latest) {
  let disposed=false;
  /** @type {Client} */let client=Object.freeze({health:maximum,food:20,saturation:5,healthSource:Object.freeze({kind:'default',sequence:null})});
  /** @type {HealthInput|null} */let lastHealthInput=null;
  /** @type {MetadataInput|MetadataEntry|null} */let lastMetadataHealthInput=null;
  /** @type {number|null} */let metadataEntryOrdinal=null;

  function current() {if(disposed)rejectPlayerState('disposedPlayerVitals','玩家健康实例已关闭。');}
  /** @returns {Snapshot} */
  function snapshot() {current();return Object.freeze({lastSequence:latest,client,lastHealthInput,lastMetadataHealthInput});}
  /** @param {unknown} input */
  function applyHealth(input) {
    current();
    const record=playerStateRecord(input,['sequence','health','food','saturation','maxHealth']);
    const sequence=playerStateSequence(record.sequence,latest),health=playerFloat32(record.health,'健康值'),
      food=playerInteger(record.food,'食物值',-2147483648,2147483647),saturation=playerFloat32(record.saturation,'食物饱和度'),
      maxHealth=playerMaxHealth(record.maxHealth);
    // 官方setHealth仅对健康值夹取；范围内负零及NaN按Java浮点语义保留。
    const applied=health<0?0:Math.min(health,maxHealth);
    const next=Object.freeze({health:applied,food,saturation,healthSource:Object.freeze({kind:/** @type {const} */('serverHealth'),sequence,maxHealth})});
    const raw=Object.freeze({sequence,health,food,saturation});
    current();client=next;lastHealthInput=raw;latest=sequence;metadataEntryOrdinal=null;return snapshot();
  }
  /** @param {unknown} input @param {boolean} withOrdinal */
  function applyMetadata(input,withOrdinal) {
    current();
    const record=playerStateRecord(input,withOrdinal?['sequence','entryOrdinal','health']:['sequence','health']);
    const ordinal=withOrdinal?playerInteger(record.entryOrdinal,'metadata条目顺序',0,Number.MAX_SAFE_INTEGER):null;
    const continuation=ordinal!==null&&metadataEntryOrdinal!==null&&record.sequence===latest&&ordinal>metadataEntryOrdinal;
    if(ordinal!==null&&record.sequence===latest&&!continuation)rejectPlayerState('stalePlayerSequence','metadata条目需要新的包线序，或当前包内更大的条目位置。');
    const sequence=continuation?latest:playerStateSequence(record.sequence,latest),health=playerFloat32(record.health,'metadata健康值');
    const position=ordinal===null?{}:{entryOrdinal:ordinal};
    const next=Object.freeze({...client,health,healthSource:Object.freeze({kind:/** @type {const} */('serverMetadata'),sequence,...position})});
    const raw=Object.freeze({sequence,...position,health});
    current();client=next;lastMetadataHealthInput=raw;latest=sequence;metadataEntryOrdinal=ordinal;return snapshot();
  }
  /** @param {unknown} input */
  function applyMetadataHealth(input) {return applyMetadata(input,false);}
  /** @param {unknown} input */
  function applyMetadataEntry(input) {return applyMetadata(input,true);}
  /** @param {number} maxHealth */
  function respawn(maxHealth) {current();return state(playerMaxHealth(maxHealth),latest);}
  function dispose() {if(disposed)return false;disposed=true;lastHealthInput=null;lastMetadataHealthInput=null;return true;}
  return Object.freeze({applyHealth,applyMetadataHealth,applyMetadataEntry,snapshot,respawn,dispose});
}

/** @param {number} [maxHealth] */
export function createPlayerVitals(maxHealth=20) {return state(playerMaxHealth(maxHealth),0);}
