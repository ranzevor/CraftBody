/** @typedef {Readonly<{scope:import('./viewer.js').ViewerScope,camera:import('./viewer.js').ViewerCamera,inventory:import('./viewer.js').ViewerInventory,
 * sections:import('./world-state.js').WorldSectionCapture,entities:readonly import('./viewer.js').ViewerEntity[],biomePalette?:readonly import('./viewer.js').ViewerBiome[]|null,isCurrent:()=>boolean}>} GameViewCapture */
/** @typedef {Readonly<{capture:()=>GameViewCapture|null}>} GameViewPort */
export {};
