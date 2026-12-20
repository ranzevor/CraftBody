import { validBeaconSettings, validCrafterSettings } from '../contracts/workstation-settings.js';

/** @typedef {import('../contracts/kernel.js').SessionSnapshot} Session */
/** @typedef {import('../contracts/workstation-settings.js').StationReport} Report */
/** @param {import('../contracts/workstation-settings.js').MenuItem} value */
function item(value){
  return value&&Object.freeze({item:value.item,count:value.count,hasComponentChanges:value.hasComponentChanges});
}

/** @param {string} operationRef @param {Session} session @param {Report['workstation']} [requested] */
export function createAccessedWorkstation(operationRef,{sessionRef,epoch},requested){
  /** @type {Report|null} */let saved=null;
  /** @type {import('../contracts/workstation-settings.js').ReceiveSettings} */
  function receive(settings){
    if(saved||!settings||typeof settings!=='object')return false;
    if('grid' in settings){
      if(requested==='beacon'||!validCrafterSettings(settings))return false;
      const {grid,disabledSlots,powered,preview}=settings;
      saved=Object.freeze({scope:'window_options',workstation:'crafter',operationRef,grid:Object.freeze(grid.map(item)),
        disabledSlots:Object.freeze([...disabledSlots]),powered,preview:item(preview)});
    }else{
      if(requested==='crafter'||!validBeaconSettings(settings))return false;
      const {levels,primary,secondary}=settings;
      saved=Object.freeze({scope:'window_options',workstation:'beacon',operationRef,levels,primary,secondary});
    }
    return true;
  }
  return Object.freeze({receive,get recorded(){return saved!==null;},get station(){return saved?.workstation??requested??null;},
    /** @param {Session} current */
    read(current){return current.sessionRef===sessionRef&&current.epoch===epoch?saved:null;}
  });
}
