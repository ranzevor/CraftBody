/** @typedef {Readonly<{keys:import('./kernel.js').ControlKeys,view:Readonly<import('./kernel.js').ControlView>|null,frameRevision:number,validUntilMonoMs:number}>} PlayerControlFrame */
/** @typedef {Readonly<{write:(frame:import('./kernel.js').ControlFrame|null,contributors:readonly import('./kernel.js').ControlContributor[])=>void,read:()=>PlayerControlFrame|null,contributed:(frame:PlayerControlFrame|null,lease:import('./kernel.js').ControlLease,resource:'motion'|'view')=>boolean,invalidate:()=>void,dispose:()=>void}>} PlayerControlInputPort */
export {};
