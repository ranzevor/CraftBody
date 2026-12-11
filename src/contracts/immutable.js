/**
 * 冻结目录与配置快照，防止调用方改变共享契约。
 * @template T
 * @param {T} value
 * @returns {T}
 */
export function deepFreeze(value) {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value;
  /** @type {unknown[]} */ const stack = [value];
  while (stack.length) {
    const current = stack.pop();
    if (current === null || typeof current !== 'object' || Object.isFrozen(current)) continue;
    Object.freeze(current);
    if (Array.isArray(current)) {
      for (let index = 0; index < current.length; index += 1) {
        const child = current[index];
        if (child !== null && typeof child === 'object' && !Object.isFrozen(child)) stack.push(child);
      }
    } else {
      const keys = Object.keys(current);
      for (let index = 0; index < keys.length; index += 1) {
        const child = Reflect.get(current, keys[index]);
        if (child !== null && typeof child === 'object' && !Object.isFrozen(child)) stack.push(child);
      }
    }
  }
  return value;
}
