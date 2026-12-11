/** @typedef {import('../contracts/player-metadata.js').PlayerMetadataSnapshot} Metadata */
/** @typedef {import('../contracts/player-metadata-flags.js').PlayerMetadataFlags} Flags */

/** 服务器共享位与物品使用位只解释原始同步标志；真实手持物和使用动作由库存端口确认。
 * @param {Metadata} metadata @returns {Flags} */
export function playerMetadataFlags(metadata) {
  const shared=metadata.entries[0],living=metadata.entries[8];
  if(!shared||!living||typeof shared.value!=='number'||typeof living.value!=='number')
    throw new TypeError('玩家共享标志缺少已验证的metadata镜像。');
  const a=shared.value,b=living.value,usingItemRequested=(b&1)!==0;
  return Object.freeze({
    shared:Object.freeze({raw:a,onFire:(a&1)!==0,crouching:(a&2)!==0,sprinting:(a&8)!==0,
      swimming:(a&16)!==0,invisible:(a&32)!==0,glowing:(a&64)!==0,fallFlying:(a&128)!==0,source:shared.source}),
    living:Object.freeze({raw:b,usingItemRequested,offHandFlag:(b&2)!==0,spinAttacking:(b&4)!==0,
      requestedHand:/** @type {'main'|'off'|null} */(usingItemRequested?(b&2?'off':'main'):null),
      clientUsingItem:usingItemRequested?null:false,source:living.source})
  });
}
