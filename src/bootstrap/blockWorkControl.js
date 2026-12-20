import { createActionResult, settleActionResult } from '../contracts/action-result.js';
import { woodenFence } from '../contracts/build.js';
import { cropForItem, harvestReason } from '../contracts/crops.js';
import { parseBlockState, matchesBlockState, formatBlockState, placementCandidates } from '../contracts/block-work.js';
import { minecraftBlockRules } from '../adapters/minecraft/blockRulesData.js';
import { inventoryStackState } from '../inventory/inventoryItem.js';
import { planEquipment } from '../inventory/equipment.js';
import { inventoryTransactionSnapshot } from '../inventory/inventoryTransactionSnapshot.js';
import { minecraftEntityMath } from '../adapters/minecraft/entityCollisionData.js';
import { pickBlockTarget } from './blockInteractionTransport.js';
import { withinBlockReach } from '../world/blockInteractionRay.js';
import { destroyProgress, digReason, fallsWhenUnsupported, knownSolidSupport, matchesDugBlock,
  placeable, placementState, targetAccepts } from '../rules/blockWorkRules.js';

/** @typedef {import('../contracts/kernel.js').Position} Position */
/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/kernel.js').ControlLease} Lease */
/** @typedef {import('../contracts/action-result.js').ActionResult} Action */
/** @typedef {import('../contracts/block-work.js').DigRequest} Dig */
/** @typedef {import('../contracts/block-work.js').PlaceRequest} Place */
/** @typedef {import('../contracts/block-work.js').Face} Face */
/** @typedef {import('../contracts/block-work.js').BlockStateFilter} Filter */
/** @typedef {import('../contracts/block-work.js').BlockWorkResult} Result */
/** @typedef {import('../contracts/block-rules.js').BlockStateRule} Rule */
/** @typedef {import('../contracts/block-rules.js').CollisionBox} Box */
/** @typedef {import('../contracts/world-state.js').WorldBlockValue} Block */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryStackState} StackState */
/** @typedef {import('../world/blockInteractionRay.js').Hit} Hit */
/** @typedef {ReturnType<typeof import('../adapters/minecraft/minecraftDomain.js').createMinecraftDomain>} Domain */
/** @typedef {Readonly<{current:()=>boolean,begin:(floor:number)=>boolean,jump?:(known:boolean)=>void}>} BlockWorkGuard */
/** @typedef {Readonly<{kind:'dig'|'place',target:Position,candidates:readonly Readonly<{position:Position,face?:Face}>[],
 * hand:Readonly<{slot:number,before:StackState}>,crop?:true,guard?:BlockWorkGuard,preflight:(domain:Domain,hit:Hit)=>string|null,
 * matchesBlock:(block:Block)=>boolean,progress?:(domain:Domain,hit:Hit,onGround:boolean|null)=>number|null}>} BlockWorkSpec */
/** @typedef {{getDomain:()=>Domain|null,
 * visible?:(position:Position,signal:AbortSignal)=>import('../contracts/block-observation.js').BlockObservation,
 * equipMain:(item:string,context:Context)=>Promise<Action>,
 * withControls:(context:Context,run:(lease:Lease)=>Promise<Action>,rise?:BlockWorkGuard)=>Promise<Action>,
 * execute:(spec:BlockWorkSpec,context:Context,lease:Lease)=>Promise<Result>}} Ports */

const nonBlocking = new Set(['item','experience_orb','area_effect_cloud','lightning_bolt',
  'marker','block_display','item_display','text_display'].map(name => 'minecraft:' + name));
const f = Math.fround;

/** @param {Domain} domain */
function mainHand(domain) {
  const main = domain.inventoryPort.equipment().slots?.main;
  return main && main.resolved ? {slot:main.slot,before:inventoryStackState(main.item)} : null;
}

/** 标签取自此服务器。眼位采用 Entity#updateFluidOnEyes 的块坐标和 float 液面。
 * @param {Domain} domain @param {Context} context */
function eyeInWater(domain, context) {
  const eye = domain.playerPort.snapshot().body.eyePosition;
  if (!eye) return null;
  const pos = {x:Math.floor(eye.x),y:Math.floor(eye.y),z:Math.floor(eye.z)};
  const surface = domain.worldPort.readFluidHeight(pos,context), cell = surface.cell;
  if (!cell || !surface.isCurrent()) return null;
  if (!cell.rule.fluid || f(pos.y + cell.height) <= eye.y) return false;
  const water = domain.worldPort.readTag({registryRef:'minecraft:fluid',tagRef:'minecraft:water'},context);
  if (!water.value || !water.isCurrent()) return null;
  if (!water.value.memberIds.includes(cell.rule.fluid.typeId)) return false;
  const scene = domain.entityPort.readClientSnapshot(context).value;
  return scene && scene.localVehicleId === null ? true : null;
}

/** @param {Box} a @param {Box} b */
function intersects(a, b) {
  return Math.min(a.maxX,b.maxX)-Math.max(a.minX,b.minX)>1e-7 &&
    Math.min(a.maxY,b.maxY)-Math.max(a.minY,b.minY)>1e-7 && Math.min(a.maxZ,b.maxZ)-Math.max(a.minZ,b.minZ)>1e-7;
}

/** BlockItem.canPlace 经 EntityGetter.isUnobstructed 检查占位，区别于实体移动的硬碰撞。
 * @param {Domain} domain @param {Context} context @param {Position} p @param {import('../rules/blockWorkRules.js').Occupancy|'fence'} occupancy */
function occupancyReason(domain, context, p, occupancy) {
  const proposed = {minX:p.x,minY:p.y+(occupancy==='top'?0.5:0),minZ:p.z,maxX:p.x+1,maxY:p.y+(occupancy==='bottom'?0.5:occupancy==='fence'?1.5:1),maxZ:p.z+1};
  const own = domain.playerPort.snapshot().body.boundingBox;
  if (!own) return 'playerUnavailable';
  if (intersects(own,proposed)) return 'occupiedByPlayer';
  const client = domain.entityPort.readClientSnapshot(context).value, network = domain.entityPort.readSnapshot(context).value;
  if (!client || !network || client.lastSequence !== network.lastSequence || client.entities.length !== network.entities.length) return 'entityCoverageUnavailable';
  const entities = new Map(network.entities.map(value => [value.entityId,value]));
  for (const body of client.entities) {
    const row = entities.get(body.entityId);
    if (!row || row.incarnation !== body.incarnation || row.type.name !== body.type) return 'entityCoverageUnavailable';
    // BlockItem 对完整占位查询传入 null 排除实体，同根载具中的身体也可能阻挡。
    if (nonBlocking.has(body.type) || body.armorStandMarker === true) continue;
    const mode = body.type === 'minecraft:player' && row.uuid ? domain.entityPort.readPlayerMode(row.uuid) : null;
    if (mode === 3) continue;
    const box = body.bounds ?? body.possiblePickBounds;
    if (!box) return 'entityCoverageUnavailable';
    if (!intersects(proposed,box)) continue;
    if (!body.bounds || body.type === 'minecraft:player' && mode === null) return 'entityCoverageUnavailable';
    return 'occupiedByEntity';
  }
  return null;
}

/** @param {Domain} domain @param {Position} target @param {Context} context */
function sourceReason(domain, target, context) {
  const player = domain.playerPort.snapshot();
  if (!player.coverage.player || !player.position.replyCompleted || player.deathObserved || player.vitals.client.health <= 0) return 'playerUnavailable';
  if (player.abilities.gamemode !== 0 || !player.abilities.client.mayBuild || player.abilities.client.instabuild) return 'survivalModeRequired';
  const win = domain.inventoryPort.window();
  if (!win || win.window) return 'windowInUse';
  const eye = player.body.eyePosition, range = player.attributes.attributes.find(entry => entry.key === 'player.block_interaction_range')?.value;
  if (!eye || range === undefined || !withinBlockReach(target,eye,range)) return 'outOfReach';
  const border = domain.worldPort.readBorder(context).value?.bounds;
  if (!border) return 'borderUnavailable';
  return target.x+1 <= border.minX || target.x >= border.maxX || target.z+1 <= border.minZ || target.z >= border.maxZ ? 'outsideBorder' : null;
}

/** @param {Domain} domain @param {Position} target @param {Context} context */
function snowyAbove(domain, target, context) {
  const above = domain.worldPort.readBlock({...target,y:target.y+1},context).value?.rule;
  const tag = domain.worldPort.readTag({registryRef:'minecraft:block',tagRef:'minecraft:snow'},context);
  return above && tag.value && tag.isCurrent() ? tag.value.memberIds.includes(above.blockId) : null;
}

/** 移走遮光方块后服务端可能仅同步方块变化。只在紧邻上格有满天光且直至世界顶全是已知空气时，
 * 按原版直射天光规则判断目标空气格。不改写原始光照观测。
 * @param {Domain} domain @param {Position} target @param {Context} context @param {number} revision */
function directSky(domain,target,context,revision){
  const size=domain.worldPort.readDimension(context);
  if(!size.value||size.stateRevision!==revision)return false;
  const top=size.value.minY+size.value.worldHeight;
  if(target.y+1>=top)return false;
  for(let y=target.y+1;y<top;y++){
    const cell=domain.worldPort.readBlock({...target,y},context);
    if(cell.stateRevision!==revision||!cell.value?.rule?.isAir||y===target.y+1&&cell.value.skyLight!==15)return false;
  }
  return true;
}

/** @param {Ports} ports */
export function createBlockWorkControl(ports) {
  /** @param {'dig'|'place'|'plant'|'harvest'} action @param {Dig|Place} input @param {Context} context @param {BlockWorkGuard} [guard] */
  async function perform(action, input, context, guard) {
    const planting=action==='plant',harvesting=action==='harvest';
    const kind=action==='plant'||action==='place'?'place':'dig';
    const target = Object.freeze({x:input.x,y:input.y,z:input.z}), placing = kind === 'place';
    const request = /** @type {Place} */(input);
    const expected = input.expectedState === undefined ? null : parseBlockState(input.expectedState);
    const desired = !placing || request.desiredState === undefined ? null : parseBlockState(request.desiredState);
    const itemFilter = placing ? parseBlockState(request.item) : null, item = itemFilter?.name ?? '';
    let entered = false;
    /** @param {string|null} reason @param {Result} [observed] @param {'unknown'|'unmet'|'partial'} [fallback] */
    function result(reason, observed, fallback = 'unmet') {
      const outcome = observed?.outcome ?? fallback;
      return createActionResult(outcome,{position:target,beforeBlock:observed?.beforeBlock ?? null,
        afterBlock:observed?.afterBlock ?? null,hand:'main',face:observed?.face ?? null,hitPoint:observed?.hitPoint ?? null,sentToServer:observed?.sentToServer ?? false,reason,
        ...(placing ? {item,placed:outcome==='achieved',consumedCount:observed?.consumedCount ?? ((observed ? observed.sentToServer || observed.outcome==='unknown' : entered) ? null : 0)} : {dug:outcome==='achieved'})});
    }
    try {
      if (input.expectedState !== undefined && !expected || placing && (request.desiredState !== undefined && !desired || !itemFilter || Object.keys(itemFilter.properties).length)) return result('invalidBlockState');
      const domain = ports.getDomain();
      if (!domain || context.signal.aborted) return result('notReady');
      const scope = domain.playerPort.snapshot().scope;
      const current = () => ports.getDomain() === domain && domain.playerPort.snapshot().scope === scope &&
        !context.signal.aborted && context.clock.nowMonoMs() < context.deadlineMonoMs;
      const ready = sourceReason(domain,target,context);
      if (ready) return result(ready);
      const crop=planting?cropForItem(item):null;
      if(planting&&!crop)return result('unsupportedSeed');
      if(planting&&input.face!==undefined&&input.face!=='up')return result('faceUnavailable');
      const seen=planting||harvesting?ports.visible?.(target,context.signal):null;
      if((planting||harvesting)&&(!seen||seen.reason!==null||!seen.coverage.complete))return result('cropNotVisible');
      const observedBlock = domain.worldPort.readBlock(target,context).value?.rule;
      if (!observedBlock) return result('unavailableBlock');
      const start = observedBlock;
      if(seen&&(!current()||seen.block!==formatBlockState(start)))return result('targetChanged');
      if (expected && !matchesBlockState(expected,start)) return result('targetMismatch');
      const material = placing ? minecraftBlockRules.stateByName?.(crop?.block??item) ?? null : null;
      const fence=!!guard&&placing&&woodenFence(item);
      const lamp=!!guard&&placing&&item==='minecraft:torch';
      if((fence||lamp)&&(!start.isAir||input.face!=='up'))return result('unsupportedPlacement');
      const merge = !!material?.slabType && start.name === item;
      const candidates = placing ? placementCandidates(target,planting?'up':input.face,merge) : [{position:target,face:input.face}];
      /** @type {Filter|null} */ let predicted = null;
      /** @param {Domain} active @param {Hit} hit @param {import('../contracts/inventory-transaction.js').InventoryStack} held */
      function checkPlacement(active,hit,held) {
        if (!material) return 'materialUnavailable';
        const support = active.worldPort.readBlock(hit.position,context).value?.rule;
        if (!support || hit.stateId !== support.stateId) return 'targetChanged';
        if(fence||lamp){
          if(hit.face!=='up'||hit.position.x!==target.x||hit.position.z!==target.z||hit.position.y!==target.y-1||
             !knownSolidSupport(support)||support.slabType||support.name==='minecraft:magma_block'||support.name==='minecraft:crafting_table')
            return 'unsupportedPlacement';
          const occupied=occupancyReason(active,context,target,fence?'fence':'full');
          if(occupied)return occupied;
          predicted={name:item,properties:fence?{waterlogged:'false'}:{}};
          return desired&&!matchesBlockState(desired,predicted)?'desiredStateMismatch':null;
        }
        if(crop){
          if(hit.position.x!==target.x||hit.position.z!==target.z||hit.position.y!==target.y-1||
            hit.face!=='up'||support.name!==crop.soil)return 'wrongSoil';
          if(held.id!==crop.item||held.components.some(entry=>entry.type==='minecraft:block_state'))return 'seedComponentsUnsupported';
          if(crop.light){
            const {value:cell,stateRevision}=active.worldPort.readBlock(target,context);
            if(!cell||cell.stateId!==start.stateId)return 'targetChanged';
            const {skyLight,blockLight}=cell;
            if(![skyLight,blockLight].some(n=>Number.isInteger(n)&&n!==null&&n>=8&&n<=15)&&
              !(skyLight!==null&&skyLight>=0&&skyLight<8&&cell.rule?.isAir&&directSky(active,target,context,stateRevision)))
              return skyLight===null||blockLight===null?'cropLightUnavailable':'cropLightLow';
          }
          predicted=material;
          return null;
        }
        if (!input.face && support.name === 'minecraft:magma_block') return 'unsupportedPlacement';
        const snow = item === 'minecraft:grass_block' ? snowyAbove(active,target,context) : false;
        const plan = placementState(material,start,support,hit.face,f(hit.point.y-hit.position.y),merge,snow,held);
        if (!plan) return 'unsupportedPlacement';
        if (desired && !matchesBlockState(desired,plan.state)) return 'desiredStateMismatch';
        if (fallsWhenUnsupported(item)) {
          const below = active.worldPort.readBlock({...target,y:target.y-1},context).value?.rule;
          if (!below || !knownSolidSupport(below)) return 'fallingSupportUnavailable';
        }
        const occupied = occupancyReason(active,context,target,plan.initialOccupancy);
        if (occupied) return occupied;
        if (plan.occupancy !== plan.initialOccupancy) {
          const final = occupancyReason(active,context,target,plan.occupancy);
          if (final) return final;
        }
        predicted = plan.state;
        return null;
      }
      if (placing) {
        if (!material || !crop&&!fence&&!lamp&&!placeable(material)) return result('unsupportedMaterial');
        if (desired) {
          const properties = minecraftBlockRules.propertiesByName?.(material.name);
          if (desired.name !== material.name || crop&&!matchesBlockState(desired,material) || !properties || Object.entries(desired.properties).some(([key,value]) =>
            !Object.hasOwn(properties,key) || !properties[key].includes(value))) return result('desiredStateMismatch');
        }
        if (crop?!start.isAir:!targetAccepts(start,material)) return result('targetOccupied');
        if (!crop&&(!material.slabType || merge)) {
          const occupied = occupancyReason(domain,context,target,'full');
          if (occupied) return result(occupied);
        }
        if (mainHand(domain)?.before.stack?.id !== item) {
          if(guard)return result('handUnavailable');
          const window = domain.inventoryPort.window();
          if (!window) return result('windowInUse');
          const inventory = domain.inventoryPort.snapshot();
          const plan = planEquipment('equip',{item,equipmentSlot:'main'},inventoryTransactionSnapshot(inventory,window),inventory.selected,() => null);
          if (plan.reason || plan.from === null) return result(plan.reason ?? 'materialUnavailable');
          const stack = inventoryStackState(inventory.slots[plan.from]).stack;
          if (!stack) return result('materialUnavailable');
          let visible = false, refusal = 'noPlacementSupport';
          for (const candidate of candidates) {
            const ray = pickBlockTarget(domain,candidate.position,context,true,minecraftEntityMath,
              {face:candidate.face,acceptHit:hit => checkPlacement(domain,hit,stack)});
            if (ray.hit) { visible = true; break; }
            if (ray.reason) refusal = ray.reason;
          }
          if (!visible) return result(refusal);
          if (!current() || domain.worldPort.readBlock(target,context).value?.stateId !== start.stateId) return result('targetChanged');
          let prepared;
          try { prepared = await ports.equipMain(item,context); }
          catch { return result('equipmentUnconfirmed',undefined,'unknown'); }
          if (prepared.outcome !== 'achieved') {
            /** @param {Action} equipment */
            function preparationResult(equipment) {
              const evidence = /** @type {{changed?:boolean|null}|null} */(equipment.data);
              if (equipment.outcome === 'unknown') return result('equipmentUnconfirmed',undefined,'unknown');
              if (evidence?.changed === true) return result('equipmentChanged',undefined,'partial');
              return result(equipment.outcome === 'achieved' ? 'notSent' : 'equipmentUnavailable');
            }
            const initial = preparationResult(prepared);
            return createActionResult(initial.outcome,initial.data,cleanup => preparationResult(settleActionResult(prepared,cleanup)));
          }
        }
      } else {
        const refused = harvesting?harvestReason(start):digReason(start);
        if (refused) return result(refused);
      }
      if (!current()) return result('stale');
      function unchanged(/** @type {Domain} */ active) {
        if (domain !== active || !current()) return 'stale';
        const reason = sourceReason(active,target,context);
        if (reason) return reason;
        return active.worldPort.readBlock(target,context).value?.stateId === start.stateId ? null : 'targetChanged';
      }
      return await ports.withControls(context,async lease => {
        const reason = unchanged(domain);
        if (reason) return result(reason);
        const hand = mainHand(domain), held = hand?.before.stack;
        if (!hand || placing && (!held || held.id !== item)) return result('handUnavailable');
        /** @type {BlockWorkSpec} */
        const spec = {kind,target,hand,candidates,...(guard?{guard}:{}),...(planting||harvesting?{crop:true}:{}),
          preflight(active,hit) {
            const failure = unchanged(active);
            if (failure) return failure;
            if (guard&&!guard.current()) return 'targetChanged';
            if (!placing) return held?.id === 'minecraft:debug_stick' ? 'cannotDigWithItem' : null;
            return held ? checkPlacement(active,hit,held) : 'materialUnavailable';
          },
          matchesBlock(block) {
            return placing ? !!predicted && !!block.rule && matchesBlockState(predicted,block.rule) : matchesDugBlock(start,block.rule);
          },
          ...(placing ? {} : {progress(/** @type {Domain} */ active, /** @type {Hit} */ _hit, /** @type {boolean|null} */ onGround) {
            return destroyProgress(start,hand.before.stack,active.playerPort.snapshot(),onGround,eyeInWater(active,context),
              tagRef => active.worldPort.readTag({registryRef:'minecraft:block',tagRef},context),harvesting);
          }})};
        entered = true;
        const observed = await ports.execute(spec,context,lease);
        return result(observed.reason,observed);
      },placing&&guard?.jump?guard:undefined);
    } catch { return result(entered?'unconfirmed':'notReady',undefined,entered?'unknown':'unmet'); }
  }
  /** @param {Dig} request @param {Context} context @param {BlockWorkGuard} [guard] */
  const dig=(request,context,guard)=>perform('dig',request,context,guard);
  return Object.freeze({dig,
    /** @param {Place} request @param {Context} context @param {BlockWorkGuard} [guard] */
    place:(request,context,guard) => perform('place',request,context,guard),
    plant:(/** @type {Place} */ request,/** @type {Context} */ context) => perform('plant', request, context),
    harvest:(/** @type {Dig} */ request,/** @type {Context} */ context) => perform('harvest', request, context)});
}
