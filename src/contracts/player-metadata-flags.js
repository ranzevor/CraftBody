/** @typedef {import('./player-metadata.js').PlayerMetadataSource} Source */
/** @typedef {Readonly<{raw:number,onFire:boolean,crouching:boolean,sprinting:boolean,swimming:boolean,invisible:boolean,glowing:boolean,fallFlying:boolean,source:Source}>} PlayerSharedFlags */
/** @typedef {Readonly<{raw:number,usingItemRequested:boolean,offHandFlag:boolean,spinAttacking:boolean,requestedHand:'main'|'off'|null,clientUsingItem:boolean|null,source:Source}>} PlayerLivingFlags */
/** @typedef {Readonly<{shared:PlayerSharedFlags,living:PlayerLivingFlags}>} PlayerMetadataFlags */
