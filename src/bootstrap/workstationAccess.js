import { setImmediate as yieldTurn } from 'node:timers/promises';
import { withinBlockReach } from '../world/blockInteractionRay.js';
import { formatBlockState } from '../contracts/block-work.js';

/** @typedef {ReturnType<typeof import('../adapters/minecraft/minecraftDomain.js').createMinecraftDomain>} Domain */
/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/kernel.js').ControlLease} Lease */
/** @typedef {import('../contracts/kernel.js').Position} Position */
/** @typedef {import('../contracts/action-result.js').ActionResult} Action */
/** @typedef {import('../contracts/action-result.js').ActionOutcome} Outcome */
/** @typedef {import('../contracts/inventory-window.js').WindowSnapshot} WindowSnapshot */
/** @typedef {(position:Position,signal:AbortSignal)=>import('../contracts/block-observation.js').BlockObservation} Visible */
/** @typedef {Readonly<{
 * fixedPosition:boolean,accepts:(block:string)=>boolean,current:()=>boolean,
 * run:(lease:Lease,block:string,current:()=>boolean)=>Promise<Action>,reject:(reason:string,outcome:Outcome)=>Action
 * }>} VisitOptions */
/** @typedef {{getDomain:()=>Domain|null,valid:(context:Context,lease:Lease)=>boolean,
 * withControls?:(context:Context,run:(lease:Lease)=>Promise<Action>)=>Promise<Action>,
 * visit?:(target:Position,context:Context,options:VisitOptions)=>Promise<Action>,visible?:Visible,
 * open:(position:Position,context:Context,lease:Lease,block:string,current?:()=>boolean)=>Promise<Action>}} WorkstationPorts */

/** 连接进入配置阶段时仍可能持有相同的 domain，此时库存/配方端口已经解除绑定。
 * @param {Domain|null} domain */
export function readWindowSnapshot(domain) {
  try { return domain?.inventoryPort.window() ?? null; }
  catch { return null; }
}
/** @param {Domain|null} domain */
export function readWindow(domain) {
  return readWindowSnapshot(domain)?.window ?? null;
}
/** @param {Domain} domain */
export function readBook(domain) {
  try { return domain.recipePort.snapshot(); }
  catch { return null; }
}

/** 只把实际可见且与当前地图一致的状态用于选站或报告炉型。
 * @param {Domain} domain @param {Position} p @param {Context} context @param {Visible|undefined} visible */
function visibleType(domain,p,context,visible) {
  if (!visible) return null;
  const seen = visible(p,context.signal);
  if (seen.reason !== null || !seen.coverage.complete || !seen.block ||
      seen.position.x !== p.x || seen.position.y !== p.y || seen.position.z !== p.z) return null;
  const rule = domain.worldPort.readBlock(p,context).value?.rule;
  return rule && formatBlockState(rule) === seen.block ? rule.name : null;
}

/** 未持有窗口且指定目标时，先接近再持有手部、视角和窗口。先前已经打开的窗口只在原地复用。
 * @param {WorkstationPorts} ports @param {Context} context @param {Lease|undefined} held
 * @param {{domain:Domain,mode:number,initial:WindowSnapshot,target:Position|null,fixedPosition:boolean,
 * accepts:VisitOptions['accepts'],sameSource:()=>boolean,changed:string,reject:VisitOptions['reject'],
 * run:(lease:Lease,block?:string,beforeOpen?:()=>boolean)=>Promise<Action>}} options */
export async function useWorkstation(ports,context,held,options) {
  const {domain,mode,initial,target,fixedPosition,accepts,sameSource,changed,reject,run}=options;
  function current() {
    try {
      if (ports.getDomain() !== domain || !sameSource()) return false;
      const actor=domain.playerPort.snapshot(),live=readWindowSnapshot(domain);
      if (actor.abilities.gamemode !== mode || actor.deathObserved || !live || live.scope !== initial.scope ||
          live.generation !== initial.generation || live.window?.windowRef !== initial.window?.windowRef) return false;
      return held ? ports.valid(context,held) : !context.signal.aborted && context.clock.nowMonoMs()<context.deadlineMonoMs;
    } catch { return false; }
  }
  if (!current()) return reject(changed,'unmet');
  if (target && !initial.window) {
    /** @type {VisitOptions['run']} */
    const enter=async (lease,block,guard)=>{
      const before=()=>current() && guard() && ports.valid(context,lease);
      if (!before()) return reject(changed,'unmet');
      if (!accepts(block)) return reject('workstationMismatch','unmet');
      return run(lease,block,before);
    };
    if (held) {
      const block=visibleType(domain,target,context,ports.visible);
      return block ? enter(held,block,()=>true) : reject('workstationUnavailable','unmet');
    }
    if (!ports.visit) return reject('workstationUnavailable','unmet');
    return ports.visit(target,context,{fixedPosition,accepts,current,run:enter,reject});
  }
  /** @param {Lease} lease */
  const use=async lease=>current() && ports.valid(context,lease) ? run(lease) : reject(changed,'unmet');
  if (held) return use(held);
  return ports.withControls ? ports.withControls(context,use) : reject('workstationUnavailable','unmet');
}

/** 按离眼位的格层访问当前触及范围，显式坐标仍在真实交互的最终视线检查中核验。
 * @param {Domain} domain @param {Context} context @param {()=>boolean} current @param {(block:string)=>boolean} matches
 * @param {Visible|undefined} visible */
export async function* nearbyWorkstations(domain, context, current, matches, visible) {
  const player = domain.playerPort.snapshot(), eye = player.body.eyePosition;
  const reach = player.attributes.attributes.find(value => value.key === 'player.block_interaction_range')?.value;
  if (!eye || typeof reach !== 'number' || !Number.isFinite(reach) || reach <= 0 || reach > 64) return;
  const cx = Math.floor(eye.x), cy = Math.floor(eye.y), cz = Math.floor(eye.z);
  let inspected = 0;
  for (let r = 0; r <= Math.ceil(reach) + 1; r++) {
    for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) {
      const step = r && Math.abs(dx) < r && Math.abs(dy) < r ? 2*r : 1;
      for (let dz = -r; dz <= r; dz += step) {
        if (++inspected % 128 === 0) await yieldTurn();
        if (!current()) return;
        const p = {x: cx + dx, y: cy + dy, z: cz + dz};
        if (!withinBlockReach(p, eye, reach)) continue;
        const name = domain.worldPort.readBlock(p, context).value?.rule?.name;
        if (name && matches(name) && visibleType(domain,p,context,visible)===name && current()) yield {position:p,block:name};
      }
    }
  }
}
