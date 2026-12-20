/** @typedef {import('./sendGuard.js').EffectKind} EffectKind */
/** @typedef {Readonly<{kind:EffectKind,targetRef:string|null}>} EffectDescription */
/** @typedef {Readonly<{objectRef:string,stateRevision:number}>} EffectChange */
/** @typedef {Readonly<object>} EffectRef */
/** @typedef {'accepted'|'uncertain'} SubmissionState */
/** @typedef {Readonly<{status:'confirmed'}>|Readonly<{status:'rejected',reason:string}>} ConfirmationReceipt */
/** @typedef {Readonly<{effectRef:EffectRef,description:EffectDescription,change:EffectChange}>} ConfirmedChange */
/** @typedef {Readonly<{effectRef:EffectRef,description:EffectDescription,submission:SubmissionState}>} UnknownEffect */
/** @typedef {Readonly<{operationRef:string,confirmedChanges:readonly ConfirmedChange[],unknownEffects:readonly UnknownEffect[]}>} SettlementResult */
/** @typedef {{effectRef:EffectRef,operationRef:string,description:EffectDescription,submission:SubmissionState,changes:Map<string,EffectChange>,confirmedEvidence:WeakMap<object,ConfirmationReceipt>}} EffectRecord */
/** @typedef {{records:EffectRecord[],terminal:SettlementResult|null}} OperationRecord */

const effectKinds = Object.freeze(/** @type {EffectKind[]} */ (['motion', 'view', 'dig', 'place', 'equipment', 'itemUse', 'window', 'interact', 'chat', 'wake', 'dismount']));

/** @param {unknown} value @param {readonly string[]} fields @returns {Record<string,unknown>|null} */
function readFiniteData(value, fields) {
  try {
    if (!value || typeof value !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return null;
    const keys = Reflect.ownKeys(value);
    if (keys.length !== fields.length || keys.some(key => typeof key !== 'string' || !fields.includes(key))) return null;
    /** @type {Record<string,unknown>} */
    const data = Object.create(null);
    for (const field of fields) {
      const descriptor = Object.getOwnPropertyDescriptor(value, field);
      if (!descriptor || !('value' in descriptor) || !descriptor.enumerable) return null;
      data[field] = descriptor.value;
    }
    return data;
  } catch { return null; }
}

/** @param {unknown} value */
function isThenable(value) {
  return value !== null && (typeof value === 'object' || typeof value === 'function') && typeof (/** @type {{then?:unknown}} */ (value)).then === 'function';
}

/** @param {{sessionRef:string,verifyEvidence:(effectRef:EffectRef,evidenceRef:object)=>EffectChange|null}} options */
export function createEffectLedger({ sessionRef, verifyEvidence }) {
  if (typeof sessionRef !== 'string' || !sessionRef) throw new TypeError('效果账本需要有效会话引用。');
  if (typeof verifyEvidence !== 'function') throw new TypeError('效果账本需要可信证据核验端口。');
  /** @type {WeakMap<EffectRef,EffectRecord>} */
  const effects = new WeakMap();
  /** @type {Map<string,OperationRecord>} */
  const operations = new Map();

  /** @param {string} operationRef */
  function requireOperation(operationRef) {
    if (typeof operationRef !== 'string' || !operationRef) throw new TypeError('操作引用必须是非空字符串。');
  }

  /** @param {string} operationRef */
  function operation(operationRef) {
    requireOperation(operationRef);
    let record = operations.get(operationRef);
    if (!record) { record = { records: [], terminal: null }; operations.set(operationRef, record); }
    return record;
  }

  /** @param {string} operationRef @param {EffectDescription} description @param {SubmissionState} submission @returns {EffectRef} */
  function register(operationRef, description, submission) {
    requireOperation(operationRef);
    const data = /** @type {EffectDescription|null} */ (/** @type {unknown} */ (readFiniteData(description, ['kind', 'targetRef'])));
    if (!data || !effectKinds.includes(data.kind) || data.targetRef !== null && (typeof data.targetRef !== 'string' || !data.targetRef)) throw new TypeError('效果描述必须使用有限的具名契约。');
    if (submission !== 'accepted' && submission !== 'uncertain') throw new TypeError('提交状态必须为接受或潜在已发。');
    const owner = operation(operationRef);
    if (owner.terminal) throw new Error('已收尾的操作不能登记新效果。');
    const effectRef = Object.freeze({});
    const record = { effectRef, operationRef, description: Object.freeze({ kind: data.kind, targetRef: data.targetRef }), submission, changes: new Map(), confirmedEvidence: new WeakMap() };
    effects.set(effectRef, record);
    owner.records.push(record);
    return effectRef;
  }

  /** @param {EffectRef} effectRef @param {object} evidenceRef @returns {ConfirmationReceipt} */
  function confirm(effectRef, evidenceRef) {
    const record = effects.get(effectRef);
    if (!record) return Object.freeze({ status: 'rejected', reason: 'unissuedEffect' });
    if (!evidenceRef || typeof evidenceRef !== 'object') return Object.freeze({ status: 'rejected', reason: 'invalidEvidenceRef' });
    const previous = record.confirmedEvidence.get(evidenceRef);
    if (previous) return previous;
    try {
      const verified = /** @type {unknown} */ (verifyEvidence(effectRef, evidenceRef));
      if (isThenable(verified)) {
        Promise.resolve(verified).catch(() => {});
        return Object.freeze({ status: 'rejected', reason: 'invalidEvidence' });
      }
      if (verified === null) return Object.freeze({ status: 'rejected', reason: 'unverifiedEvidence' });
      const change = /** @type {EffectChange|null} */ (/** @type {unknown} */ (readFiniteData(verified, ['objectRef', 'stateRevision'])));
      if (!change) return Object.freeze({ status: 'rejected', reason: 'invalidEvidence' });
      if (typeof change.objectRef !== 'string' || !change.objectRef || !Number.isSafeInteger(change.stateRevision) || change.stateRevision < 0) return Object.freeze({ status: 'rejected', reason: 'invalidEvidence' });
      const fact = Object.freeze({ objectRef: change.objectRef, stateRevision: change.stateRevision });
      record.changes.set(JSON.stringify([fact.objectRef, fact.stateRevision]), fact);
      const receipt = Object.freeze(/** @type {ConfirmationReceipt} */ ({ status: 'confirmed' }));
      record.confirmedEvidence.set(evidenceRef, receipt);
      return receipt;
    } catch {
      return Object.freeze({ status: 'rejected', reason: 'verificationFailed' });
    }
  }

  /** @param {string} operationRef */
  function inspect(operationRef) {
    requireOperation(operationRef);
    const records = operations.get(operationRef)?.records ?? [];
    return Object.freeze({
      operationRef,
      effects: Object.freeze(records.map(record => Object.freeze({ effectRef: record.effectRef, description: record.description, submission: record.submission, confirmedChanges: Object.freeze([...record.changes.values()]) }))),
    });
  }

  /** @param {string} operationRef @returns {SettlementResult} */
  function settle(operationRef) {
    const owner = operation(operationRef);
    if (owner.terminal) return owner.terminal;
    /** @type {ConfirmedChange[]} */
    const confirmedChanges = [];
    /** @type {UnknownEffect[]} */
    const unknownEffects = [];
    for (const record of owner.records) {
      if (record.changes.size) {
        for (const change of record.changes.values()) confirmedChanges.push(Object.freeze({ effectRef: record.effectRef, description: record.description, change }));
      } else unknownEffects.push(Object.freeze({ effectRef: record.effectRef, description: record.description, submission: record.submission }));
    }
    // 终态不引用可变记录；迟到证据只更新原效果的内部观察。
    owner.terminal = Object.freeze({ operationRef, confirmedChanges: Object.freeze(confirmedChanges), unknownEffects: Object.freeze(unknownEffects) });
    return owner.terminal;
  }

  return Object.freeze({ trustedPort: Object.freeze({ register, confirm }), readPort: Object.freeze({ inspect, settle }) });
}
