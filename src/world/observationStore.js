import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { deepFreeze } from '../contracts/immutable.js';

/** @import { WorldReadContext, ClockPort, SessionScope, ContextValidationResult, Observation, ObservationReason, Position, PositionCoverage, PositionObservation } from '../contracts/kernel.js' */
/** @typedef {{dimensionRef:string,minY:number,worldHeight:number,border?:{minX:number,maxX:number,minZ:number,maxZ:number}}} DimensionData */
/** @typedef {{accepted:boolean,reason:ObservationReason,stateRevision:number,continuityRef?:string}} UpdateReceipt */
/** @typedef {{value:unknown,stateRevision:number,sampledMonoMs:number}} StoredValue */
/** @typedef {{position:Position,validFromMonoMs:number,validUntilMonoMs:number,continuityRef:string}} PositionInput */
/** @typedef {{position:Position,coverage:PositionCoverage,stateRevision:number,sampledMonoMs:number}} StoredPosition */
/** @typedef {{sessionRef:string,clock:ClockPort,getScope:()=>SessionScope,validateContext:(context:WorldReadContext)=>ContextValidationResult,requiredBlockRules?:readonly string[],maxPositionSamples?:number}} StoreOptions */

/** @param {unknown} value @returns {unknown} */
function copyData(value) {
  const ancestors = new Set();
  /** @param {unknown} item @returns {unknown} */
  function copy(item) {
    if (item === null || typeof item === 'string' || typeof item === 'boolean') return item;
    if (typeof item === 'number' && Number.isFinite(item)) return item;
    if (typeof item !== 'object' || item === null || ancestors.has(item)) {
      throw new TypeError('观察值必须是无环、有限的普通数据。');
    }
    const prototype = Object.getPrototypeOf(item);
    if (!Array.isArray(item) && prototype !== Object.prototype && prototype !== null) {
      throw new TypeError('观察值不能包含库对象或可变集合。');
    }
    ancestors.add(item);
    let result;
    if (Array.isArray(item)) {
      for (const key of Reflect.ownKeys(item)) {
        if (key === 'length') continue;
        const descriptor = Object.getOwnPropertyDescriptor(item, key);
        if (typeof key !== 'string' || !/^(?:0|[1-9]\d*)$/.test(key)
          || Number(key) >= item.length || !descriptor || !('value' in descriptor)) {
          throw new TypeError('观察数组只能包含完整的数据元素。');
        }
      }
      result = Array.from({ length: item.length }, (_, index) => {
        const descriptor = Object.getOwnPropertyDescriptor(item, String(index));
        if (!descriptor || !('value' in descriptor)) throw new TypeError('观察数组不能包含空缺或访问器。');
        return copy(descriptor.value);
      });
    }
    else {
      /** @type {Record<string,unknown>} */
      const entries = {};
      for (const key of Reflect.ownKeys(item)) {
        if (typeof key !== 'string') throw new TypeError('观察值不能包含符号字段。');
        const descriptor = Object.getOwnPropertyDescriptor(item, key);
        if (!descriptor || !('value' in descriptor)) throw new TypeError('观察值不能包含访问器。');
        Object.defineProperty(entries, key, { value: copy(descriptor.value), enumerable: true });
      }
      result = entries;
    }
    ancestors.delete(item);
    return result;
  }
  return deepFreeze(copy(value));
}

/** @param {number} value */
function checkTime(value) {
  if (!Number.isFinite(value) || value < 0) throw new TypeError('采样时间必须是非负单调时刻。');
}

/** @param {Position} position @param {boolean} block */
function checkPosition(position, block = false) {
  if (!position || ![position.x, position.y, position.z].every(Number.isFinite)) {
    throw new TypeError('位置必须包含有限的三维坐标。');
  }
  if (block && ![position.x, position.y, position.z].every(Number.isInteger)) {
    throw new TypeError('方块位置必须使用整数坐标。');
  }
}

/** @param {string} key */
function checkRuleKey(key) {
  if (typeof key !== 'string' || !key.length || key.trim() !== key) {
    throw new TypeError('规则键不能为空或包含首尾空白。');
  }
}

/** @param {SessionScope} scope @param {string} sessionRef */
function checkScope(scope, sessionRef) {
  if (!scope || scope.sessionRef !== sessionRef
    || ![scope.epoch, scope.dimensionEpoch, scope.executionGeneration].every((value) => Number.isSafeInteger(value) && value >= 0)) {
    throw new TypeError('观察存储必须绑定有效的会话代次。');
  }
}

/** @param {Position} position */
function positionKey(position) { return position.x + ',' + position.y + ',' + position.z; }

/**
 * 写入端仅交给会话装配中的可信观察来源。
 * requiredBlockRules 列出解释方块所需的数据集，缺项时不返回已知方块。
 * @param {StoreOptions} options
 */
export function createObservationStore(options) {
  const { sessionRef, clock, getScope, validateContext } = options;
  const requiredBlockRules = [...(options.requiredBlockRules ?? ['blockStates', 'blockCollisionShapes'])];
  const maxPositionSamples = options.maxPositionSamples ?? 4096;
  if (typeof sessionRef !== 'string' || !sessionRef.length || !clock || typeof clock.nowMonoMs !== 'function'
    || typeof getScope !== 'function' || typeof validateContext !== 'function') {
    throw new TypeError('观察存储需要会话、时钟和上下文验证端口。');
  }
  if (!requiredBlockRules.length || new Set(requiredBlockRules).size !== requiredBlockRules.length) {
    throw new TypeError('方块规则依赖必须是非空、不重复的键集合。');
  }
  requiredBlockRules.forEach(checkRuleKey);
  if (!Number.isSafeInteger(maxPositionSamples) || maxPositionSamples < 1) {
    throw new TypeError('位置样本上限必须是正整数。');
  }
  let scope = { ...getScope() };
  checkScope(scope, sessionRef);
  const storeRef = randomUUID();
  let revision = 0;
  let disposed = false;
  let lastNow = -1;
  let continuityRevision = 0;
  let continuityStartedMonoMs = 0;
  /** @type {Map<string,StoredValue>} */
  const rules = new Map();
  /** @type {Map<string,StoredValue & {position:Position}>} */
  const blocks = new Map();
  /** @type {StoredValue & {value:DimensionData}|null} */
  let dimension = null;
  /** @type {StoredPosition[]} */
  let positions = [];
  /** @type {UpdateReceipt|null} */
  let disposedReceipt = null;

  function now() {
    const value = clock.nowMonoMs();
    checkTime(value);
    if (value < lastNow) throw new RangeError('观察时钟不能倒退。');
    lastNow = value;
    return value;
  }

  function continuityRef() {
    return storeRef + ':' + scope.epoch + ':' + scope.dimensionEpoch + ':' + continuityRevision;
  }

  function refreshScope() {
    const sampledMonoMs = now();
    const current = { ...getScope() };
    checkScope(current, sessionRef);
    if (current.epoch < scope.epoch || current.epoch === scope.epoch && (current.dimensionEpoch < scope.dimensionEpoch
      || current.dimensionEpoch === scope.dimensionEpoch && current.executionGeneration < scope.executionGeneration)) {
      throw new RangeError('观察会话代次不能倒退。');
    }
    if (current.epoch !== scope.epoch || current.dimensionEpoch !== scope.dimensionEpoch) {
      rules.clear();
      blocks.clear();
      dimension = null;
      positions = [];
      continuityRevision++;
      continuityStartedMonoMs = sampledMonoMs;
      revision++;
    }
    scope = current;
    return sampledMonoMs;
  }

  /** @param {SessionScope} stamp */
  function currentStamp(stamp) {
    return !disposed && !!stamp && stamp.sessionRef === sessionRef && stamp.epoch === scope.epoch
      && stamp.dimensionEpoch === scope.dimensionEpoch && stamp.executionGeneration === scope.executionGeneration;
  }

  /** @param {SessionScope} stamp */
  function beginWrite(stamp) {
    if (disposed) return null;
    const sampledMonoMs = refreshScope();
    return currentStamp(stamp) ? sampledMonoMs : null;
  }

  /** @param {WorldReadContext} context */
  function validRead(context) {
    if (disposed) return false;
    refreshScope();
    const validation = validateContext(context);
    return validation.valid && currentStamp(context) && context.clock === clock
      && !context.signal.aborted && now() < context.deadlineMonoMs;
  }

  /** @param {ObservationReason} reason @param {boolean} accepted @returns {UpdateReceipt} */
  function receipt(reason, accepted = false) {
    return deepFreeze({ accepted, reason, stateRevision: revision });
  }

  /**
   * @template T,C
   * @param {T|null} value @param {ObservationReason} reason @param {C|null} coverage
   * @param {number} stateRevision @param {number} sampledMonoMs
   * @returns {Observation<T,C>}
   */
  function observation(value, reason, coverage, stateRevision = revision, sampledMonoMs = now()) {
    return deepFreeze({ value, reason, coverage, stateRevision, sampledMonoMs, epoch: scope.epoch, dimensionEpoch: scope.dimensionEpoch });
  }

  /** @param {Position} position */
  function insideDimension(position) {
    if (!dimension) return false;
    const data = dimension.value;
    if (position.y < data.minY || position.y >= data.minY + data.worldHeight) return false;
    if (!data.border) return true;
    return position.x >= data.border.minX && position.x < data.border.maxX
      && position.z >= data.border.minZ && position.z < data.border.maxZ;
  }

  /** @param {number} atMonoMs @param {WorldReadContext} context @returns {PositionObservation} */
  function readPosition(atMonoMs, context) {
    checkTime(atMonoMs);
    if (!validRead(context)) return observation(null, 'stale', null);
    if (atMonoMs > now()) return observation(null, 'unobservable', null);
    for (let index = positions.length - 1; index >= 0; index--) {
      const item = positions[index];
      const coverage = item.coverage;
      const exactPoint = atMonoMs === coverage.validFromMonoMs;
      if (exactPoint || atMonoMs >= coverage.validFromMonoMs && atMonoMs < coverage.validUntilMonoMs) {
        return observation(item.position, null, coverage, item.stateRevision, item.sampledMonoMs);
      }
    }
    return observation(null, positions.length ? 'stale' : 'uninitialized', null);
  }

  const readPort = Object.freeze({
    /** @param {string} key @param {WorldReadContext} context */
    readRule(key, context) {
      checkRuleKey(key);
      if (!validRead(context)) return observation(null, 'stale', null);
      const item = rules.get(key);
      return item ? observation(item.value, null, { ruleKey: key }, item.stateRevision, item.sampledMonoMs)
        : observation(null, 'uninitialized', null);
    },
    /** @param {WorldReadContext} context */
    readDimension(context) {
      if (!validRead(context)) return observation(null, 'stale', null);
      return dimension ? observation(dimension.value, null, { dimensionRef: dimension.value.dimensionRef, borderKnown: !!dimension.value.border }, dimension.stateRevision, dimension.sampledMonoMs)
        : observation(null, 'uninitialized', null);
    },
    /** @param {Position} position @param {WorldReadContext} context */
    readBlock(position, context) {
      checkPosition(position, true);
      if (!validRead(context)) return observation(null, 'stale', null);
      if (!dimension) return observation(null, 'uninitialized', null);
      if (!insideDimension(position)) return observation(null, 'outOfBounds', null);
      if (requiredBlockRules.some((key) => !rules.has(key))) return observation(null, 'uninitialized', null);
      const item = blocks.get(positionKey(position));
      return item ? observation(item.value, null, { position: item.position, dimensionRef: dimension.value.dimensionRef, ruleKeys: requiredBlockRules, borderKnown: !!dimension.value.border }, item.stateRevision, item.sampledMonoMs)
        : observation(null, 'unloaded', null);
    },
    /** @param {WorldReadContext} context @returns {PositionObservation} */
    sample(context) { return readPosition(now(), context); },
    positionAt: readPosition,
    /** @param {WorldReadContext} context */
    snapshot(context) {
      if (!validRead(context)) return observation(null, 'stale', null);
      const value = {
        scope: { ...scope },
        rules: Object.fromEntries([...rules].map(([key, item]) => [key, item.value])),
        dimension: dimension?.value ?? null,
        blocks: dimension && requiredBlockRules.every((key) => rules.has(key))
          ? [...blocks.values()].filter((item) => insideDimension(item.position)).map((item) => ({ position: item.position, value: item.value }))
          : [],
        position: readPosition(now(), context),
        continuityRef: continuityRef(),
      };
      return observation(value, null, { storedOnly: true, dimensionKnown: !!dimension, rulesComplete: requiredBlockRules.every((key) => rules.has(key)), positionKnown: value.position.value !== null });
    },
  });

  const writePort = Object.freeze({
    /** @param {string} key @param {unknown} value @param {SessionScope} stamp */
    setRule(key, value, stamp) {
      const sampledMonoMs = beginWrite(stamp);
      if (sampledMonoMs === null) return receipt('stale');
      checkRuleKey(key);
      const stored = value === null ? null : copyData(value);
      const previous = rules.get(key);
      if (previous && isDeepStrictEqual(previous.value, stored) || !previous && stored === null) return receipt(null, true);
      if (requiredBlockRules.includes(key) && previous) blocks.clear();
      revision++;
      if (stored === null) rules.delete(key);
      else rules.set(key, { value: stored, stateRevision: revision, sampledMonoMs });
      return receipt(null, true);
    },
    /** @param {DimensionData|null} value @param {SessionScope} stamp */
    setDimension(value, stamp) {
      const sampledMonoMs = beginWrite(stamp);
      if (sampledMonoMs === null) return receipt('stale');
      if (value !== null) {
        if (typeof value.dimensionRef !== 'string' || !value.dimensionRef.length || !Number.isSafeInteger(value.minY)
          || !Number.isSafeInteger(value.worldHeight) || value.worldHeight <= 0
          || !Number.isSafeInteger(value.minY + value.worldHeight)) throw new TypeError('维度需要真实名称、最低高度与正高度。');
        if (value.border && (![value.border.minX, value.border.maxX, value.border.minZ, value.border.maxZ].every(Number.isFinite)
          || value.border.minX >= value.border.maxX || value.border.minZ >= value.border.maxZ)) {
          throw new TypeError('世界边界必须是有效的有限区间。');
        }
      }
      const stored = value === null ? null : /** @type {DimensionData} */ (copyData(value));
      if (isDeepStrictEqual(dimension?.value ?? null, stored)) return receipt(null, true);
      blocks.clear();
      revision++;
      dimension = stored === null ? null : { value: stored, stateRevision: revision, sampledMonoMs };
      return receipt(null, true);
    },
    /** @param {Position} position @param {unknown} value @param {SessionScope} stamp */
    putBlock(position, value, stamp) {
      const sampledMonoMs = beginWrite(stamp);
      if (sampledMonoMs === null) return receipt('stale');
      checkPosition(position, true);
      if (dimension && !insideDimension(position)) return receipt('outOfBounds');
      const copiedPosition = { x: position.x, y: position.y, z: position.z };
      const stored = value === null ? null : copyData(value);
      revision++;
      if (stored === null) blocks.delete(positionKey(position));
      else blocks.set(positionKey(position), { value: stored, position: deepFreeze(copiedPosition), stateRevision: revision, sampledMonoMs });
      return receipt(null, true);
    },
    /** @param {Position} position @param {SessionScope} stamp */
    unloadBlock(position, stamp) {
      const sampledMonoMs = beginWrite(stamp);
      if (sampledMonoMs === null) return receipt('stale');
      checkPosition(position, true);
      blocks.delete(positionKey(position));
      revision++;
      return receipt(null, true);
    },
    /** @param {SessionScope} stamp */
    clearBlocks(stamp) {
      const sampledMonoMs = beginWrite(stamp);
      if (sampledMonoMs === null) return receipt('stale');
      blocks.clear();
      revision++;
      return receipt(null, true);
    },
    getPositionContinuityRef() {
      if (!disposed) refreshScope();
      return continuityRef();
    },
    /** @param {PositionInput} input @param {SessionScope} stamp */
    putPosition(input, stamp) {
      const sampledMonoMs = beginWrite(stamp);
      if (sampledMonoMs === null) return receipt('stale');
      checkPosition(input.position);
      checkTime(input.validFromMonoMs);
      checkTime(input.validUntilMonoMs);
      if (input.validUntilMonoMs < input.validFromMonoMs || input.validFromMonoMs > sampledMonoMs) {
        throw new TypeError('位置覆盖不能倒置或使用未来采样起点。');
      }
      if (input.continuityRef !== continuityRef() || input.validFromMonoMs < continuityStartedMonoMs) return receipt('stale');
      const last = positions.at(-1);
      if (last && input.validFromMonoMs === last.coverage.validFromMonoMs
        && input.validUntilMonoMs === last.coverage.validUntilMonoMs
        && input.continuityRef === last.coverage.continuityRef && isDeepStrictEqual(input.position, last.position)) {
        return receipt(null, true);
      }
      if (last && input.validFromMonoMs <= last.coverage.validFromMonoMs) return receipt('stale');
      if (last && input.validFromMonoMs < last.coverage.validUntilMonoMs) return receipt('stale');
      const position = deepFreeze({ x: input.position.x, y: input.position.y, z: input.position.z });
      const coverage = deepFreeze({ validFromMonoMs: input.validFromMonoMs, validUntilMonoMs: input.validUntilMonoMs, continuityRef: input.continuityRef });
      revision++;
      positions.push({ position, coverage, stateRevision: revision, sampledMonoMs: input.validFromMonoMs });
      if (positions.length > maxPositionSamples) positions.shift();
      return receipt(null, true);
    },
    /** @param {SessionScope} stamp */
    invalidatePositionContinuity(stamp) {
      const sampledMonoMs = beginWrite(stamp);
      if (sampledMonoMs === null) return receipt('stale');
      positions = [];
      continuityRevision++;
      continuityStartedMonoMs = sampledMonoMs;
      revision++;
      return deepFreeze({ accepted: true, reason: null, stateRevision: revision, continuityRef: continuityRef() });
    },
    dispose() {
      if (!disposedReceipt) {
        disposed = true;
        rules.clear();
        blocks.clear();
        positions = [];
        dimension = null;
        revision++;
        disposedReceipt = receipt(null, true);
      }
      return disposedReceipt;
    },
  });

  return Object.freeze({ readPort, writePort });
}
