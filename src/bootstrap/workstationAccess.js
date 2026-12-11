import { setImmediate as yieldTurn } from 'node:timers/promises';
import { withinBlockReach } from '../world/blockInteractionRay.js';

/** @typedef {ReturnType<typeof import('../adapters/minecraft/minecraftDomain.js').createMinecraftDomain>} Domain */
/** @typedef {import('../contracts/kernel.js').ActionContext} Context */

/** 连接进入配置阶段时仍可能持有相同的 domain，此时库存/配方端口已经解除绑定。
 * @param {Domain|null} domain */
export function readWindow(domain) {
  try { return domain?.inventoryPort.window()?.window ?? null; }
  catch { return null; }
}
/** @param {Domain} domain */
export function readBook(domain) {
  try { return domain.recipePort.snapshot(); }
  catch { return null; }
}

/** 按离眼位的格层访问当前触及范围，显式坐标仍在真实交互的最终视线检查中核验。
 * @param {Domain} domain @param {Context} context @param {()=>boolean} current @param {(block:string)=>boolean} matches */
export async function* nearbyWorkstations(domain, context, current, matches) {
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
        if (name && matches(name)) yield p;
      }
    }
  }
}
