/** @param {unknown} value @param {number} tileCount @returns {readonly import('../contracts/viewer.js').ViewerTextureAnimation[]} */
export function validateViewerAnimations(value, tileCount) {
  if (!Number.isSafeInteger(tileCount) || tileCount < 1 || tileCount > 65536 || !Array.isArray(value) || value.length > 1024) throw new TypeError('纹理动画目录无效。');
  const seen = new Set(); let frames = 0;
  return Object.freeze(value.map(entry => {
    if (!entry || Object.keys(entry).length !== 3 || !Number.isSafeInteger(entry.texture) || entry.texture < 0 || entry.texture >= tileCount ||
        seen.has(entry.texture) || typeof entry.interpolate !== 'boolean' || !Array.isArray(entry.frames) || !entry.frames.length || entry.frames.length > 1024) throw new TypeError('纹理动画条目无效。');
    seen.add(entry.texture); frames += entry.frames.length;
    if (frames > 16384) throw new RangeError('纹理动画帧数超过上限。');
    const sequence = entry.frames.map((/** @type {any} */ frame) => {
      if (!frame || Object.keys(frame).length !== 2 || !Number.isSafeInteger(frame.texture) || frame.texture < 0 || frame.texture >= tileCount ||
          !Number.isSafeInteger(frame.durationTicks) || frame.durationTicks < 1 || frame.durationTicks > 2147483647) throw new TypeError('纹理动画帧无效。');
      return Object.freeze({ texture: frame.texture, durationTicks: frame.durationTicks });
    });
    return Object.freeze({ texture: entry.texture, frames: Object.freeze(sequence), interpolate: entry.interpolate });
  }));
}
/** @param {import('../contracts/viewer.js').ViewerTextureAnimation} animation @param {number} tick */
export function sampleViewerAnimation(animation, tick) {
  if (!Number.isSafeInteger(tick) || tick < 0) throw new TypeError('纹理动画时间无效。');
  const duration = animation.frames.reduce((sum, frame) => sum + frame.durationTicks, 0);
  let time = tick % duration;
  for (let index = 0; index < animation.frames.length; index++) {
    const frame = animation.frames[index];
    if (time < frame.durationTicks) return { current: frame.texture, next: animation.frames[(index + 1) % animation.frames.length].texture,
      blend: animation.interpolate ? time / frame.durationTicks : 0 };
    time -= frame.durationTicks;
  }
  throw new RangeError('纹理动画时间无法定位。');
}
/** @param {readonly import('../contracts/viewer.js').ViewerTextureAnimation[]} input @param {number} tileCount */
export function createViewerAnimationMap(input, tileCount) {
  const animations = validateViewerAnimations(input, tileCount), data = new Float32Array(tileCount * 4);
  for (let index = 0; index < tileCount; index++) { data[index * 4] = index; data[index * 4 + 1] = index; }
  let lastTick = -1;
  /** @param {number} tick */
  function update(tick) {
    if (!Number.isSafeInteger(tick) || tick < 0) throw new TypeError('纹理动画时间无效。');
    if (tick === lastTick) return false;
    let changed = false;
    for (const animation of animations) {
      const frame = sampleViewerAnimation(animation, tick), offset = animation.texture * 4;
      if (data[offset] !== frame.current || data[offset + 1] !== frame.next || data[offset + 2] !== Math.fround(frame.blend)) changed = true;
      data[offset] = frame.current; data[offset + 1] = frame.next; data[offset + 2] = frame.blend;
    }
    lastTick = tick; return changed;
  }
  update(0);
  return Object.freeze({ data, update });
}
