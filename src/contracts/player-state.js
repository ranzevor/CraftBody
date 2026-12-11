/** @typedef {0|1|2|3} PlayerGamemode */
/** @typedef {Readonly<{kind:'default',sequence:null}|{kind:'serverHealth',sequence:number,maxHealth:number}|{kind:'serverMetadata',sequence:number,entryOrdinal?:number}|{kind:'serverAbilities',sequence:number}|{kind:'gamemode',sequence:number|null,gamemode:PlayerGamemode,previousEntityMode:boolean}>} PlayerStateSource */
/** @typedef {Readonly<{sequence:number,health:number,food:number,saturation:number}>} ServerHealthInput */
/** @typedef {Readonly<{sequence:number,health:number}>} MetadataHealthInput */
/** @typedef {Readonly<{sequence:number,entryOrdinal:number,health:number}>} MetadataHealthEntryInput */
/** @typedef {Readonly<{health:number,food:number,saturation:number,healthSource:PlayerStateSource}>} PlayerVitalsClient */
/** @typedef {Readonly<{lastSequence:number,client:PlayerVitalsClient,lastHealthInput:ServerHealthInput|null,lastMetadataHealthInput:MetadataHealthInput|MetadataHealthEntryInput|null}>} PlayerVitalsSnapshot */
/** @typedef {Readonly<{invulnerable:boolean,flying:boolean,mayfly:boolean,instabuild:boolean,mayBuild:boolean,flyingSpeed:number,walkingSpeed:number}>} PlayerAbilitiesClient */
/** @typedef {Readonly<Record<keyof PlayerAbilitiesClient,PlayerStateSource>>} PlayerAbilitiesSources */
/** @typedef {Readonly<{sequence:number,rawValue:number,roundedId:number,gamemode:PlayerGamemode}>} ServerModeEventInput */
/** @typedef {Readonly<{sequence:number,flags:number,flyingSpeed:number,walkingSpeed:number,origin:'server'|'previousEntity'}>} ServerAbilitiesInput */
/** @typedef {Readonly<{lastSequence:number,gamemode:PlayerGamemode,client:PlayerAbilitiesClient,sources:PlayerAbilitiesSources,lastAbilitiesInput:ServerAbilitiesInput|null,lastModeInput:Readonly<{sequence:number,gamemode:PlayerGamemode}>|null}>} PlayerAbilitiesSnapshot */

export class PlayerStateError extends Error {
  /** @param {string} code @param {string} message */
  constructor(code,message) {super(message);this.name='PlayerStateError';this.code=code;}
}
