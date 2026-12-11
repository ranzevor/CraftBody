/** @typedef {import('./player-identity.js').PlayerEntityScope} EntityScope */
/** @typedef {{clock:import('./kernel.js').ClockPort,isCurrent:(scope:EntityScope)=>boolean,onPositionInvalidation:(scope:EntityScope)=>boolean,onSleepingPositionInvalidation?:(scope:EntityScope)=>boolean,onDeath:(scope:EntityScope)=>boolean,metadataComplex?:import('./player-metadata.js').PlayerMetadataComplexPorts,onMetadataEntry?:(scope:EntityScope,receipt:import('./player-metadata.js').PlayerMetadataReceipt)=>boolean}} PlayerEntityPorts */
/** @typedef {Readonly<{lastSequence:number,attributes:readonly import('./player-attributes.js').AttributeSnapshot[]}>} PlayerAttributesState */
/** @typedef {Readonly<{scope:EntityScope,identity:import('./player-identity.js').PlayerIdentitySnapshot,attributes:PlayerAttributesState,vitals:import('./player-state.js').PlayerVitalsSnapshot,abilities:import('./player-state.js').PlayerAbilitiesSnapshot,position:import('./player-position.js').PlayerPositionSnapshot,body:import('./player-body.js').PlayerBodySnapshot,metadata:import('./player-metadata.js').PlayerMetadataSnapshot,metadataFlags:import('./player-metadata-flags.js').PlayerMetadataFlags,effects:import('./player-effects.js').PlayerEffectsSnapshot,lastModeEvent:import('./player-state.js').ServerModeEventInput|null,deathObserved:boolean,coverage:Readonly<{healthInput:boolean,abilitiesInput:boolean,player:boolean,position:boolean}>}>} PlayerEntitySnapshot */
/** @typedef {Readonly<{
 * binding:EntityScope,
 * snapshot:()=>PlayerEntitySnapshot,
 * applyHealth:(input:unknown)=>import('./player-state.js').PlayerVitalsSnapshot,
 * applyMetadataHealth:(input:unknown)=>import('./player-state.js').PlayerVitalsSnapshot,
 * applyMetadataEntry:(input:unknown)=>import('./player-metadata.js').PlayerMetadataReceipt,
 * applyAbilities:(input:unknown)=>import('./player-state.js').PlayerAbilitiesSnapshot,
 * applyGamemode:(input:unknown)=>import('./player-state.js').PlayerAbilitiesSnapshot,
 * applyModeEvent:(input:unknown)=>import('./player-state.js').PlayerAbilitiesSnapshot,
 * applyAttributes:(input:unknown)=>PlayerAttributesState,
 * applyVelocity:(input:unknown)=>import('./player-position.js').PlayerPositionSnapshot,
 * applyEffect:(input:unknown)=>import('./player-effects.js').PlayerEffectsSnapshot,
 * removeEffect:(input:unknown)=>import('./player-effects.js').PlayerEffectsSnapshot,
 * tickEffects:()=>import('./player-effects.js').PlayerEffectsSnapshot,
 * applyPosition:(input:unknown)=>import('./player-position.js').PositionCorrectionReply,
 * physicalPort:Readonly<{update:(input:unknown)=>import('./player-position.js').PlayerPositionSnapshot,prepareBody:()=>import('./player-body.js').PlayerBodySnapshot,setPose:(pose:number)=>import('./player-body.js').PlayerBodySnapshot,readMovementSpeed:(sprinting:boolean)=>number}>,
 * activateCopiedMetadata:()=>boolean,
 * respawn:(input:unknown)=>PlayerEntityPort,
 * dispose:()=>boolean
 * }>} PlayerEntityPort */
/** @typedef {(options:PlayerEntityPorts & {identityInput:unknown})=>PlayerEntityPort} PlayerEntityFactory */
