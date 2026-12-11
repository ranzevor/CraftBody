import { playerStateRecord, playerStateSequence, playerFloat32, playerInteger, playerGamemode, rejectPlayerState } from './playerStateData.js';

/** @typedef {import('../contracts/player-state.js').PlayerGamemode} Gamemode */
/** @typedef {import('../contracts/player-state.js').PlayerStateSource} Source */
/** @typedef {import('../contracts/player-state.js').PlayerAbilitiesSnapshot} Snapshot */
/** @typedef {import('../contracts/player-state.js').ServerAbilitiesInput} ServerInput */
/** @typedef {{invulnerable:boolean,flying:boolean,mayfly:boolean,instabuild:boolean,mayBuild:boolean,flyingSpeed:number,walkingSpeed:number}} Client */
/** @typedef {Record<keyof Client,Source>} Sources */
/** @typedef {'invulnerable'|'flying'|'mayfly'|'instabuild'|'mayBuild'} Flag */

/** @param {Client} client @param {Sources} sources @param {Gamemode} gamemode @param {Source} source */
function applyMode(client,sources,gamemode,source) {
  /** @param {Flag} key @param {boolean} value */
  function set(key,value) {client[key]=value;sources[key]=source;}
  if(gamemode===1) {
    set('mayfly',true);set('instabuild',true);set('invulnerable',true);
  } else if(gamemode===3) {
    set('mayfly',true);set('instabuild',false);set('invulnerable',true);set('flying',true);
  } else {
    set('mayfly',false);set('instabuild',false);set('invulnerable',false);set('flying',false);
  }
  set('mayBuild',gamemode===0||gamemode===1);
}

/** @param {Gamemode} gamemode @param {number} latest @param {ServerInput|null} retained @param {Gamemode|null} previousMode */
function state(gamemode,latest,retained,previousMode) {
  let disposed=false;
  /** @type {Source} */const initial=Object.freeze({kind:'default',sequence:null});
  /** @type {Client} */let client={invulnerable:false,flying:false,mayfly:false,instabuild:false,mayBuild:true,flyingSpeed:Math.fround(0.05),walkingSpeed:Math.fround(0.1)};
  /** @type {Sources} */let sources={invulnerable:initial,flying:initial,mayfly:initial,instabuild:initial,mayBuild:initial,flyingSpeed:initial,walkingSpeed:initial};
  if(previousMode===null)applyMode(client,sources,0,Object.freeze({kind:'gamemode',sequence:null,gamemode:0,previousEntityMode:false}));
  else applyMode(client,sources,previousMode,Object.freeze({kind:'gamemode',sequence:null,gamemode:previousMode,previousEntityMode:true}));
  applyMode(client,sources,gamemode,Object.freeze({kind:'gamemode',sequence:null,gamemode,previousEntityMode:false}));
  /** @type {ServerInput|null} */let lastAbilitiesInput=retained;
  /** @type {Readonly<{sequence:number,gamemode:Gamemode}>|null} */let lastModeInput=null;

  function current() {if(disposed)rejectPlayerState('disposedPlayerAbilities','玩家能力实例已关闭。');}
  /** @returns {Snapshot} */
  function snapshot() {current();return Object.freeze({lastSequence:latest,gamemode,client:Object.freeze({...client}),sources:Object.freeze({...sources}),lastAbilitiesInput,lastModeInput});}
  /** @param {unknown} input */
  function applyAbilities(input) {
    current();
    const record=playerStateRecord(input,['sequence','flags','flyingSpeed','walkingSpeed']);
    const sequence=playerStateSequence(record.sequence,latest),flags=playerInteger(record.flags,'能力标记',-128,127),
      flyingSpeed=playerFloat32(record.flyingSpeed,'飞行速度'),walkingSpeed=playerFloat32(record.walkingSpeed,'步行速度');
    /** @type {Source} */const source=Object.freeze({kind:'serverAbilities',sequence});
    const next={...client,invulnerable:Boolean(flags&1),flying:Boolean(flags&2),mayfly:Boolean(flags&4),instabuild:Boolean(flags&8),flyingSpeed,walkingSpeed};
    const nextSources={...sources,invulnerable:source,flying:source,mayfly:source,instabuild:source,flyingSpeed:source,walkingSpeed:source};
    const raw=Object.freeze({sequence,flags,flyingSpeed,walkingSpeed,origin:/** @type {const} */('server')});
    current();client=next;sources=nextSources;lastAbilitiesInput=raw;latest=sequence;return snapshot();
  }
  /** @param {unknown} input */
  function applyGamemode(input) {
    current();
    const record=playerStateRecord(input,['sequence','gamemode']);
    const sequence=playerStateSequence(record.sequence,latest),nextMode=playerGamemode(record.gamemode);
    const next={...client},nextSources={...sources};
    applyMode(next,nextSources,nextMode,Object.freeze({kind:'gamemode',sequence,gamemode:nextMode,previousEntityMode:false}));
    const raw=Object.freeze({sequence,gamemode:nextMode});
    current();client=next;sources=nextSources;gamemode=nextMode;lastModeInput=raw;latest=sequence;return snapshot();
  }
  /** @param {Gamemode} nextMode */
  function respawn(nextMode) {
    current();const mode=playerGamemode(nextMode);
    const retained=lastAbilitiesInput?Object.freeze({...lastAbilitiesInput,origin:/** @type {const} */('previousEntity')}):null;
    return state(mode,latest,retained,gamemode);
  }
  function dispose() {if(disposed)return false;disposed=true;lastAbilitiesInput=null;lastModeInput=null;return true;}
  return Object.freeze({applyAbilities,applyGamemode,snapshot,respawn,dispose});
}

/** @param {Gamemode} [gamemode] */
export function createPlayerAbilities(gamemode=0) {return state(playerGamemode(gamemode),0,null,null);}
