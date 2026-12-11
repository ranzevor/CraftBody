/** @param {bigint} seed */
export function createViewerRandom(seed) {
  let state = (seed ^ 0x5deece66dn) & 0xffffffffffffn;
  /** @param {number} bits */
  function next(bits) {
    state = (state * 0x5deece66dn + 11n) & 0xffffffffffffn;
    const value = state >> BigInt(48 - bits);
    return Number(bits === 32 ? BigInt.asIntN(32,value) : value);
  }
  /** @param {number} bound */
  function nextInt(bound) {
    if (!Number.isInteger(bound) || bound < 1 || bound > 2147483647) throw new RangeError('随机整数范围无效。');
    if ((bound & -bound) === bound) return Number(BigInt(bound) * BigInt(next(31)) >> 31n);
    let bits, value;
    do { bits = next(31); value = bits % bound; } while ((bits - value + bound - 1 | 0) < 0);
    return value;
  }
  return Object.freeze({ nextInt, nextDouble: () => (next(26) * 134217728 + next(27)) / 9007199254740992,
    nextLong: () => BigInt.asIntN(64,(BigInt(next(32)) << 32n) + BigInt(next(32))) });
}
