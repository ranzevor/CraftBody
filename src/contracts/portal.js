/** @typedef {import('./kernel.js').Position} Point */
export const portalDimensions=Object.freeze(/** @type {const} */(['minecraft:overworld','minecraft:the_nether']));
/** @typedef {typeof portalDimensions[number]} PortalDimension */
/** @typedef {Readonly<{target:Point|null,dimension:PortalDimension|null,fixedPosition:boolean}>} PortalRequest */
/** @typedef {(dimension:PortalDimension,position:Point)=>boolean} ReceiveArrival */
/** @param {string|null} origin @returns {PortalDimension|null} */
export function otherDimension(origin){
  return origin===portalDimensions[0]?portalDimensions[1]:origin===portalDimensions[1]?portalDimensions[0]:null;
}

/** @param {PortalDimension} dimension */
export const portalArrivalMessage=dimension=>'已通过下界传送门，抵达 '+dimension+'。';
