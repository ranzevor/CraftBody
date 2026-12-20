import { createActionResult } from '../contracts/action-result.js';
import { resourceLocation } from '../contracts/resource-location.js';
import { inventoryStackState, sameInventoryItem } from '../inventory/inventoryItem.js';
import { furnaceFuels, isFurnace } from '../rules/furnaceRules.js';
import { nearbyWorkstations, readBook, readWindow, readWindowSnapshot, useWorkstation } from './workstationAccess.js';
import { furnaceProperty, furnaceSlot, hasSmeltingRecipe, planSmelting, remainingFuel } from './furnaceSmelting.js';

/** @typedef {ReturnType<typeof import('../adapters/minecraft/minecraftDomain.js').createMinecraftDomain>} Domain */
/** @typedef {ReturnType<typeof import('../inventory/inventoryTransactions.js').createInventoryTransactions>} Transactions */
/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/kernel.js').ControlLease} Lease */
/** @typedef {import('../contracts/kernel.js').Position} Position */
/** @typedef {import('../contracts/player-application.js').FurnaceRequest} Request */
/** @typedef {import('../contracts/player-application.js').SmeltActionRequest} Smelt */
/** @typedef {import('../contracts/player-application.js').CollectActionRequest} Collect */
/** @typedef {import('../contracts/inventory-window.js').WindowState} Menu */
/** @typedef {import('../rules/furnaceRules.js').FurnaceType} Type */
/** @typedef {import('../contracts/action-result.js').ActionResult} Action */
/** @typedef {import('../contracts/action-result.js').ActionOutcome} Outcome */
/** @typedef {{outcome:Outcome,reason:string|null}} State */
/** @typedef {ReturnType<typeof import('../inventory/windowClosing.js').windowCloseResult>} Closed */
/** @typedef {Readonly<{block?:string|null,windowRef?:string|null,reason?:string|null,sentToServer?:boolean}>} Open */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryStack} Stack */
/** @typedef {{domain:Domain,lease:Lease,type:Type,ref:string,current:()=>boolean,menu:()=>Menu|null,
 * bindInput:(input:Stack)=>void,wait:(check:()=>boolean|null)=>Promise<boolean>}} Active */
const types=/** @type {const} */(['minecraft:furnace','minecraft:blast_furnace','minecraft:smoker']);
const anotherMenu=new Set(['noOutput','outputMismatch','outputInsufficient','exactOutputUnavailable','inputUnavailable','fuelUnavailable','inputCapacity','furnaceInputOccupied','furnaceOutputBlocked','furnaceFuelOccupied','recipeUnavailable']);
/** @param {string|null} reason @param {Outcome} [outcome] @returns {State} */
const state=(reason,outcome='unmet')=>({outcome,reason});

/** @param {import('./workstationAccess.js').WorkstationPorts & {transactions:Pick<Transactions,'furnaceLoad'|'furnaceCollect'> & Partial<Pick<Transactions,'workstationProgress'|'workstationConfirmed'>>,
 * close:(ref:string,context:Context,lease:Lease)=>Promise<Closed>,confirm:(click:import('../contracts/inventory-transaction.js').InventoryClickResult)=>void}} ports */
export function createFurnaceControl(ports){
  /** @type {{domain:Domain,position:Position,reference:string,type:Type}|null} */ let known=null;
  /** @type {Set<()=>void>} */const watchers=new Set();
  function observe(){for(const check of watchers)check();}
  function disconnect(){known=null;observe();}
  /** @param {Domain} domain @param {Position} position @param {Action} action */
  function remember(domain,position,action){
    const data=/** @type {Open} */(action.data);
    if(action.outcome==='achieved'&&isFurnace(data.block)&&data.windowRef&&readWindow(domain)?.windowRef===data.windowRef){
      known={domain,position:Object.freeze({...position}),type:data.block,reference:data.windowRef};
    }
  }
  /** @param {Context} context @param {()=>boolean|null} read */
  function waitFor(context,read){
    const probe=()=>{try{return read();}catch{return false;}};
    const first=probe();
    if(first!==null||context.signal.aborted)return Promise.resolve(first===true);
    return new Promise(/** @param {(value:boolean)=>void} resolve */resolve=>{
      let cancel=()=>{};
      const finish=(/** @type {boolean} */ ok)=>{cancel();watchers.delete(check);context.signal.removeEventListener('abort',abort);resolve(ok);};
      const abort=()=>finish(false);
      const check=()=>{const value=probe();if(value!==null)finish(value);};
      cancel=context.clock.scheduleAt(context.deadlineMonoMs,abort);
      watchers.add(check);context.signal.addEventListener('abort',abort,{once:true});
      if(context.signal.aborted)abort();else check();
    });
  }

  /** @param {Request} request @param {Context} context @param {Lease|undefined} held @param {Record<string,unknown>} data
   * @param {(type:Type)=>boolean} supported @param {(active:Active)=>Promise<State>} perform @param {string|null} [unavailable]
   * @param {()=>boolean} [sameSource] */
  async function operate(request,context,held,data,supported,perform,unavailable=null,sameSource=()=>true){
    const domain=ports.getDomain(),requested=request.x===undefined||request.y===undefined||request.z===undefined?null:{x:request.x,y:request.y,z:request.z};
    const accepts=(/** @type {string} */ block)=>isFurnace(block)&&(!request.workstation||block==='minecraft:'+request.workstation)&&supported(block);
    const initial={...data}; const item=resourceLocation(request.item);
    /** @type {Position|null} */let target=requested;
    /** @type {Type|null} */let type=null;
    /** @type {string|null} */let ref=null;
    /** @type {boolean|null} */let closed=null;
    function result(/** @type {State} */ status){
      const active=ref!==null&&ports.getDomain()===domain&&readWindow(domain)?.windowRef===ref;
      const facts={item,workstation:target,workstationType:type,windowRef:active?ref:null,
        windowClosed:!active&&closed===false?null:closed,...data,reason:status.reason};
      const {takenCount,storedCount,loadedInput,loadedFuel}=data;
      if(ref&&typeof loadedInput==='number'&&typeof loadedFuel==='number'&&status.outcome==='unknown'){
        return createActionResult(status.outcome,facts,()=>{
          const deposit=ports.transactions.workstationProgress?.(context,ref)?.deposited;
          return createActionResult(status.outcome,{...facts,loadedInput:loadedInput+(deposit?.slot==='input'?deposit.count:0),
            loadedFuel:loadedFuel+(deposit?.slot==='fuel'?deposit.count:0)});
        });
      }
      if(typeof takenCount!=='number'||typeof storedCount!=='number'||!ref)return createActionResult(status.outcome,facts);
      const reference=ref;
      return createActionResult(status.outcome,facts,cleanup=>{
        const recovery=ports.transactions.workstationProgress?.(context,reference);
        if(!recovery)return createActionResult(status.outcome,facts);
        const taken=takenCount+recovery.takenCount,stored=storedCount+recovery.storedCount;
        const observed={...facts,takenCount:taken,storedCount:Math.min(taken,stored)};
        if(!active||!taken||taken!==data.requestedCount||stored!==taken||
          !ports.transactions.workstationConfirmed?.(context,reference,cleanup))return createActionResult(status.outcome,observed);
        if(!opened)return createActionResult('partial',{...observed,stage:'output_collected',reason:'workstationCleanupIncomplete'});
        if(ports.getDomain()!==domain||readWindow(domain)?.windowRef!==reference)
          return createActionResult('partial',{...observed,windowRef:null,windowClosed:null,stage:'output_collected',reason:'furnaceScopeChanged'});
        return createActionResult('achieved',{...observed,stage:'output_collected',reason:null});
      });
    }
    if(!domain||held&&!ports.valid(context,held))return result(state('workstationUnavailable'));
    /** @type {number} */let mode;
    try{mode=domain.playerPort.snapshot().abilities.gamemode;}catch{return result(state('playerModeUnavailable'));}
    if(![0,1,2].includes(mode))return result(state(mode===3?'spectatorFurnace':'playerModeUnavailable'));
    if(unavailable)return result(state(unavailable));
    const snapshot=readWindowSnapshot(domain);
    if(!snapshot)return result(state('workstationUnavailable'));
    const opened=snapshot.window;
    if(request.windowRef!==undefined&&request.windowRef!==opened?.windowRef)return result(state('staleWindow'));
    if(opened){
      if(!isFurnace(opened.layout.type))return result(state('windowInUse'));
      if(!accepts(opened.layout.type))return result(state('workstationMismatch'));
      const pos=known?.domain===domain&&known.reference===opened.windowRef?known.position:null;
      if(requested&&(!pos||requested.x!==pos.x||requested.y!==pos.y||requested.z!==pos.z))return result(state('workstationMismatch'));
      target=pos;type=opened.layout.type;ref=opened.windowRef;closed=false;
    }
    /** @param {Lease} lease @param {string} [expected] @param {()=>boolean} [beforeOpen] */
    const run=async(lease,expected,beforeOpen)=>{
      const current=()=>ports.getDomain()===domain&&ports.valid(context,lease);
      const candidates=opened?[{position:target,block:type}]:requested?[{position:requested,block:expected}]:
        nearbyWorkstations(domain,context,current,accepts,ports.visible);
      let last=state('workstationUnavailable');
      for await(const {position,block} of candidates){
        const ready=()=>current()&&sameSource()&&domain.playerPort.snapshot().abilities.gamemode===mode&&(!beforeOpen||beforeOpen());
        if(!ready())return result(state('furnaceScopeChanged'));
        if(!opened){
          if(!position||!isFurnace(block)||!accepts(block))return result(state('workstationMismatch'));
          Object.assign(data,initial);target=position;type=block;ref=null;closed=null;
          const action=await ports.open(position,context,lease,block,ready),info=/** @type {Open} */(action.data);
          if(action.outcome!=='achieved'||!info.windowRef||info.block!==block){
            last=state(info.reason??'workstationUnavailable',action.outcome==='unknown'||info.sentToServer?'unknown':'unmet');
            if(last.outcome==='unknown'){target=position;type=block;return result(last);}
            continue;
          }
          ref=info.windowRef;closed=false;
        }
        if(!type||!ref)return result(state('furnaceWindowUnavailable'));
        const activeType=type,reference=ref;
        const menu=()=>{const value=ports.getDomain()===domain?readWindow(domain):null;return value?.windowRef===reference&&value.layout.type===activeType?value:null;};
        const valid=()=>{try{return current()&&menu()!==null&&domain.playerPort.snapshot().abilities.gamemode===mode&&
          (!position||domain.worldPort.readBlock(position,context).value?.rule?.name===activeType);}catch{return false;}};
        /** @type {Stack|null} */let input=null;
        let changed=false;
        // 同名异组件原料即使随即被取走，也不能把下一件成品认领为本次加工。
        function checkInput(){
          if(!input||changed)return;
          try{
            const selected=menu();
            if(!selected)return;
            const raw=furnaceSlot(selected,0).stack;
            if(raw&&!sameInventoryItem(raw,input))changed=true;
          }catch{changed=true;}
        }
        const processing=()=>{checkInput();return !changed&&valid();};
        const wait=(/** @type {()=>boolean|null} */ check)=>waitFor(context,()=>processing()?check():false);
        if(await wait(()=>menu()?.lastFullSequence!=null?true:null)){
          const m=menu();
          if(!m||m.layout.containerSlots!==3||m.slots.slice(0,3).some(slot=>slot?.kind!=='empty'&&slot?.kind!=='resolved'))last=state('furnaceInventoryUnavailable');
          else{
            try{
              last=await perform({domain,lease,type:activeType,ref:reference,menu,current:processing,wait,
                bindInput:stack=>{input=stack;watchers.add(checkInput);checkInput();}});
              if(changed)last=state('furnaceContentsChanged',last.outcome==='achieved'?'partial':last.outcome);
            }
            catch{last=state('furnaceEffectUnconfirmed','unknown');}
            finally{watchers.delete(checkInput);}
          }
        }else last=state('furnaceWindowUnavailable');
        if(opened||last.outcome==='unknown')return result(last);
        if(!valid())return result(state(last.reason??'workstationCleanupIncomplete',last.outcome==='achieved'?'partial':last.outcome));
        let close;
        try{close=await ports.close(reference,context,lease);}catch{closed=null;return result(state('workstationCleanupIncomplete','unknown'));}
        closed=close.data.closed;
        if(close.outcome!=='achieved')return result(state(last.reason??'workstationCleanupIncomplete',close.outcome==='unknown'?'unknown':last.outcome==='unmet'?'unmet':'partial'));
        if(requested||last.outcome!=='unmet'||!last.reason||!anotherMenu.has(last.reason))return result(last);
      }
      return result(last);
    };
    return useWorkstation(ports,context,held,{domain,mode,initial:snapshot,target:requested,fixedPosition:request.fixedPosition===true,
      accepts,sameSource,changed:'furnaceScopeChanged',run,reject:(reason,outcome)=>result(state(reason,outcome))});
  }

  /** @param {Smelt} request @param {Context} context @param {Lease} [lease] */
  async function smelt(request,context,lease){
    const domain=ports.getDomain(),book=domain?readBook(domain):null,requestedStage=request.stage??'start';
    /** @type {{requestedStage:typeof requestedStage,stage:null|'loaded'|'processing_started'|'output_ready',recipeId:string|null,input:string|null,
     * fuel:string|null,loadedInput:number,loadedFuel:number,outputCount:number|null}} */
    const data={requestedStage,stage:null,recipeId:null,input:null,fuel:null,loadedInput:0,loadedFuel:0,outputCount:null};
    const supported=(/** @type {Type} */ type)=>!!book&&hasSmeltingRecipe(book.recipes,type,request);
    const unavailable=!book?.complete?'recipesUnavailable':!types.some(type=>(!request.workstation||'minecraft:'+request.workstation===type)&&supported(type))?'recipeUnavailable':null;
    const sameBook=()=>{
      const live=domain&&readBook(domain);
      return !!book&&live?.complete===true&&live.recipes===book.recipes&&live.revision===book.revision&&
        live.configurationEpoch===book.configurationEpoch&&live.sessionEpoch===book.sessionEpoch;
    };
    return operate(request,context,lease,data,supported,async active=>{
      if(!book||!domain)return state('recipesUnavailable');
      const needFuel=requestedStage!=='load'||request.fuel!==undefined||request.fuelCount!==undefined;
      if(needFuel&&!await active.wait(()=>{
        const menu=active.menu();
        if(!menu||!sameBook())return false;
        return [0,2].every(key=>furnaceProperty(menu,key)!==null)?true:null;
      }))return state('furnacePropertiesUnavailable');
      const first=active.menu();
      if(!first||!sameBook()||!active.current())return state('furnaceScopeChanged');
      const currentOutput=furnaceSlot(first,2);
      data.outputCount=!currentOutput.stack||currentOutput.stack.id===resourceLocation(request.item)?currentOutput.count:0;
      const fuels=needFuel?furnaceFuels(name=>domain.worldPort.readTag({registryRef:'minecraft:item',tagRef:name},context)):null;
      const plan=planSmelting(book.recipes,active.type,request,first,fuels);
      if(typeof plan==='string')return state(plan);
      active.bindInput(plan.inputStack);
      data.recipeId=plan.recipeId;data.input=plan.input;data.fuel=plan.fuel;
      const current=()=>active.current()&&sameBook()&&(!fuels||fuels.isCurrent());
      const transfer={current,confirm:ports.confirm};
      const required=request.itemCount??1;
      const load=await ports.transactions.furnaceLoad({windowRef:active.ref,slot:'input',item:plan.input,sourceStack:plan.inputStack,count:required,output:plan.output.id,outputStack:plan.output},context,active.lease,transfer);
      data.loadedInput=load.movedCount;
      if(load.status!=='completed')return state(load.reason,load.status==='notSent'?'unmet':load.status);
      const deposit=load.firstInputDeposit;
      if(deposit){
        const raw=inventoryStackState(deposit.slots[0]),out=inventoryStackState(deposit.slots[2]);
        if((raw.stack&&!sameInventoryItem(raw.stack,plan.inputStack))||(requestedStage!=='load'&&out.stack&&!sameInventoryItem(out.stack,plan.output)))return state('furnaceContentsChanged','partial');
        plan.inputBefore=raw.count;
        plan.outputBefore=out.count;
        plan.outputGain=out.count?required:plan.output.count+required-1;
      }else if(requestedStage!=='load')return state('furnaceBaselineUnavailable','partial');
      const beforeProgress=deposit?.properties?.find(entry=>entry.property===2)?.value;
      const afterInput=active.menu();
      if(!afterInput||!current())return state('furnaceScopeChanged','partial');
      const rawAfter=furnaceSlot(afterInput,0),outputAfter=furnaceSlot(afterInput,2);
      if(rawAfter.stack&&!sameInventoryItem(rawAfter.stack,plan.inputStack)||outputAfter.stack&&!sameInventoryItem(outputAfter.stack,plan.output)&&requestedStage!=='load')return state('furnaceContentsChanged','partial');
      data.outputCount=outputAfter.stack?.id===plan.output.id?outputAfter.count:0;
      const gained=Math.max(0,data.outputCount-plan.outputBefore);
      const made=Math.max(0,Math.min(required,plan.inputBefore+required-rawAfter.count,
        plan.outputBefore?gained:gained-plan.output.count+1));
      let started=made>0||(beforeProgress!==undefined&&(furnaceProperty(afterInput,2)??0)>beforeProgress&&
        (furnaceProperty(afterInput,0)??0)>0&&rawAfter.stack!==null);
      let fuelPlan={fuel:plan.fuel,fuelStack:plan.fuelStack,fuelCount:plan.fuelCount};
      if(requestedStage!=='load'&&request.fuel===undefined&&request.fuelCount===undefined){
        if(made===required||requestedStage==='start'&&started)fuelPlan={fuel:null,fuelStack:null,fuelCount:0};
        else{
          const recalculated=remainingFuel(request,active.type,afterInput,fuels,plan,required-made);
          if(typeof recalculated==='string')return state(recalculated,'partial');
          fuelPlan=recalculated;
        }
      }
      data.fuel=fuelPlan.fuel;
      if(fuelPlan.fuel&&fuelPlan.fuelCount>0){
        if(!current())return state('furnaceScopeChanged','partial');
        const fuel=await ports.transactions.furnaceLoad({windowRef:active.ref,slot:'fuel',item:fuelPlan.fuel,...(fuelPlan.fuelStack?{sourceStack:fuelPlan.fuelStack}:{}),count:fuelPlan.fuelCount,
          ...(fuelPlan.fuel==='minecraft:lava_bucket'?{fuelRemainder:'minecraft:bucket'}:{})},context,active.lease,transfer);
        data.loadedFuel=fuel.movedCount;
        if(fuel.status!=='completed')return state(fuel.reason,fuel.status==='unknown'?'unknown':'partial');
      }
      data.stage='loaded';
      if(requestedStage==='load')return state(null,'achieved');
      const initial=active.menu();
      if(!initial||!current())return state('furnaceScopeChanged','partial');
      let previous=furnaceProperty(afterInput,2);
      /** @type {string|null} */ let stop=null;
      const achieved=await active.wait(()=>{
        const menu=active.menu();
        if(!menu||!current()){stop='furnaceScopeChanged';return false;}
        const raw=furnaceSlot(menu,0),out=furnaceSlot(menu,2);
        if(raw.stack&&!sameInventoryItem(raw.stack,plan.inputStack)||out.stack&&!sameInventoryItem(out.stack,plan.output)){stop='furnaceContentsChanged';return false;}
        data.outputCount=out.count;
        const completed=Math.max(0,plan.inputBefore+data.loadedInput-raw.count);
        const outputGain=out.count-plan.outputBefore;
        const progress=furnaceProperty(menu,2),burning=furnaceProperty(menu,0);
        const produced=outputGain>0&&completed>0;
        if(produced||progress!==null&&previous!==null&&progress>previous&&burning!==null&&burning>0&&raw.stack)started=true;
        previous=progress;
        if(started)data.stage='processing_started';
        if(requestedStage==='start'&&started)return true;
        if(started&&outputGain>=plan.outputGain&&completed>=required){data.stage='output_ready';return true;}
        return null;
      });
      return achieved?state(null,'achieved'):state(stop??'furnaceStageUnconfirmed','partial');
    },unavailable,sameBook);
  }

  /** @param {Collect} request @param {Context} context @param {Lease} [lease] */
  function collect(request,context,lease){
    /** @type {{requestedCount:number|null,takenCount:number,storedCount:number,stage:null|'output_collected'}} */
    const data={requestedCount:request.itemCount??null,takenCount:0,storedCount:0,stage:null};
    return operate(request,context,lease,data,()=>true,async active=>{
      const menu=active.menu();if(!menu)return state('furnaceWindowUnavailable');
      const out=furnaceSlot(menu,2),item=resourceLocation(request.item);
      if(!out.stack){data.requestedCount=request.itemCount??0;return state('noOutput');}
      if(out.stack.id!==item)return state('outputMismatch');
      // 全取在本次读取处锁定数量；期间新产出的物品留在炉内。
      const count=request.itemCount??out.count;
      data.requestedCount=count;
      const moved=await ports.transactions.furnaceCollect({windowRef:active.ref,item,count},context,active.lease,{current:active.current,confirm:ports.confirm});
      data.takenCount=moved.movedCount;data.storedCount=moved.storedCount;
      if(moved.status==='completed')data.stage='output_collected';
      return state(moved.reason,moved.status==='completed'?'achieved':moved.status==='notSent'?'unmet':moved.status);
    });
  }
  return Object.freeze({smelt,collect,observe,remember,disconnect});
}
