/** @typedef {Readonly<{width:number,height:number,eyeHeight:number,fixed:boolean}>} PlayerDimensions */
/** @typedef {Readonly<{minX:number,minY:number,minZ:number,maxX:number,maxY:number,maxZ:number}>} PlayerBoundingBox */
/** @typedef {Readonly<{sequence:number,entryOrdinal:number,pose:number}>} PlayerPoseInput */
/** @typedef {Readonly<{scope:import('./player-identity.js').PlayerEntityScope,revision:number,pose:number,scale:number|null,dimensions:PlayerDimensions,source:'construction'|'metadata'|'physicsScale'|'physicsPose',lastPoseInput:PlayerPoseInput|null,boundingBox:PlayerBoundingBox|null,eyePosition:Readonly<{x:number,y:number,z:number}>|null}>} PlayerBodySnapshot */
