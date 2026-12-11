import { createActionResult, settleActionResult } from '../contracts/action-result.js';
import { parseBlockState, matchesBlockState } from '../contracts/block-work.js';
import { minecraftBlockRules } from '../adapters/minecraft/blockRulesData.js';
import { inventoryStackState } from '../inventory/inventoryItem.js';
import { planEquipment } from '../inventory/equipment.js';
import { inventoryTransactionSnapshot } from '../inventory/inventoryTransactionSnapshot.js';
import { minecraftEntityMath } from '../adapters/minecraft/entityCollisionData.js';
import { pickBlockTarget } from './blockInteractionTransport.js';
import { withinBlockReach } from '../world/blockInteractionRay.js';
import { destroyProgress, digReason, fallsWhenUnsupported, knownSolidSupport, matchesDugBlock,
  placeable, placementCandidates, placementState, targetAccepts } from '../rules/blockWorkRules.js';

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
/** @typedef {Readonly<{kind:'dig'|'place',target:Position,candidates:readonly Readonly<{position:Position,face?:Face}>[],
 * hand:Readonly<{slot:number,before:StackState}>,preflight:(domain:Domain,hit:Hit)=>string|null,
 * matchesBlock:(block:Block)=>boolean,progress?:(domain:Domain,hit:Hit,onGround:boolean|null)=>number|null}>} BlockWorkSpec */
/** @typedef {{getDomain:()=>Domain|null,equipMain:(item:string,context:Context)=>Promise<Action>,
 * withControls:(context:Context,run:(lease:Lease)=>Promise<Action>)=>Promise<Action>,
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
 * @param {Domain} domain @param {Context} context @param {Position} p @param {import('../rules/blockWorkRules.js').Occupancy} occupancy */
function occupancyReason(domain, context, p, occupancy) {
  const proposed = {minX:p.x,minY:p.y+(occupancy==='top'?0.5:0),minZ:p.z,maxX:p.x+1,maxY:p.y+(occupancy==='bottom'?0.5:1),maxZ:p.z+1};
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

/** @param {Ports} ports */
export function createBlockWorkControl(ports) {
  /** @param {'dig'|'place'} kind @param {Dig|Place} input @param {Context} context */
  async function perform(kind, input, context) {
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
      const observedBlock = domain.worldPort.readBlock(target,context).value?.rule;
      if (!observedBlock) return result('unavailableBlock');
      const start = observedBlock;
      if (expected && !matchesBlockState(expected,start)) return result('targetMismatch');
      const material = placing ? minecraftBlockRules.stateByName?.(item) ?? null : null;
      const merge = !!material?.slabType && start.name === item;
      const candidates = placing ? placementCandidates(target,input.face,merge) : [{position:target,face:input.face}];
      /** @type {Filter|null} */ let predicted = null;
      /** @param {Domain} active @param {Hit} hit @param {import('../contracts/inventory-transaction.js').InventoryStack} held */
      function checkPlacement(active,hit,held) {
        if (!material) return 'materialUnavailable';
        const support = active.worldPort.readBlock(hit.position,context).value?.rule;
        if (!support || hit.stateId !== support.stateId) return 'targetChanged';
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
        if (!material || !placeable(material)) return result('unsupportedMaterial');
        if (desired) {
          const properties = minecraftBlockRules.propertiesByName?.(item);
          if (desired.name !== item || !properties || Object.entries(desired.properties).some(([key,value]) =>
            !Object.hasOwn(properties,key) || !properties[key].includes(value))) return result('desiredStateMismatch');
        }
        if (!targetAccepts(start,material)) return result('targetOccupied');
        if (!material.slabType || merge) {
          const occupied = occupancyReason(domain,context,target,'full');
          if (occupied) return result(occupied);
        }
        if (mainHand(domain)?.before.stack?.id !== item) {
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
        const refused = digReason(start);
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
        const spec = {kind,target,hand,candidates,
          preflight(active,hit) {
            const failure = unchanged(active);
            if (failure) return failure;
            if (!placing) return held?.id === 'minecraft:debug_stick' ? 'cannotDigWithItem' : null;
            return held ? checkPlacement(active,hit,held) : 'materialUnavailable';
          },
          matchesBlock(block) {
            return placing ? !!predicted && !!block.rule && matchesBlockState(predicted,block.rule) : matchesDugBlock(start,block.rule);
          },
          ...(placing ? {} : {progress(/** @type {Domain} */ active, /** @type {Hit} */ _hit, /** @type {boolean|null} */ onGround) {
            return destroyProgress(start,hand.before.stack,active.playerPort.snapshot(),onGround,eyeInWater(active,context),
              tagRef => active.worldPort.readTag({registryRef:'minecraft:block',tagRef},context));
          }})};
        entered = true;
        const observed = await ports.execute(spec,context,lease);
        return result(observed.reason,observed);
      });
    } catch { return result(entered?'unconfirmed':'notReady',undefined,entered?'unknown':'unmet'); }
  }
  return Object.freeze({dig:(/** @type {Dig} */ request,/** @type {Context} */ context) => perform('dig', request, context),
    place:(/** @type {Place} */ request,/** @type {Context} */ context) => perform('place', request, context)});
}
