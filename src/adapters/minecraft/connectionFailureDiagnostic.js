import { types } from 'node:util';
import { FrameTransportError, frameTransportLimits } from './frameTransport.js';
import { ProtocolLifecycleError } from './protocolLifecycle.js';
import { OrderedPacketSenderError } from './orderedPacketSender.js';
import { PacketBoundaryError } from './packetBoundary.js';
import { WireReadError } from './wireCursor.js';
import { WireWriteError } from './wireWriter.js';

/** @typedef {import('../../contracts/connection-diagnostics.js').ConnectionFailureDiagnostic} Diagnostic */
/** @typedef {import('../../contracts/connection-diagnostics.js').ConnectionFailureCause} Cause */
/** @typedef {import('../../contracts/connection-diagnostics.js').ConnectionCauseCategory} Category */
/** @typedef {import('../../contracts/connection-diagnostics.js').ConnectionFailureSource} Source */

export class MinecraftConnectionError extends Error {
  /** @param {string} code @param {string} message @param {unknown} [cause] */
  constructor(code, message, cause) {
    super(message, { cause });
    this.name = 'MinecraftConnectionError';
    this.code = code;
  }
}

const failureCodes = new Set([
  'framingFailed', 'protocolFailed', 'orderedSendFailed', 'connectionStartFailed', 'protocolStartFailed',
  'cancelled', 'staleConnection', 'socketCleanupFailed', 'socketError', 'connectionFailed', 'connectionExpired',
]);
/** @type {Map<object,{source:Source,codes:ReadonlySet<string>}>} */
const knownErrors = new Map();
/** @param {object} prototype @param {Source} source @param {string[]} codes */
function register(prototype, source, codes) { knownErrors.set(prototype, { source, codes: new Set(codes) }); }
register(MinecraftConnectionError.prototype, 'connection', [
  ...failureCodes, 'invalidClock', 'asynchronousSessionScope', 'asynchronousSessionTransition', 'staleControlReply',
  'invalidBoundary', 'missingSender', 'asynchronousReady', 'nestedPositionCorrection', 'invalidPositionReply',
  'stalePositionReply', 'positionCompletionFailed', 'invalidTerminalState', 'wrongIncomingBoundary',
  'invalidTailCompression', 'staleConfigurationTransition', 'configurationResetFailed', 'staleConfigurationScope',
  'nestedMetadataPosition', 'unboundGameWrite', 'connectionRejected', 'gameNotReady', 'staleGameConfiguration',
  'cleanupNotReady', 'asynchronousCleanup', 'socketCloseIncomplete', 'domainCloseIncomplete',
  'senderCloseIncomplete', 'nativeCloseIncomplete', 'protocolWorkIncomplete', 'boundaryCloseIncomplete',
  'asynchronousSocketDetach', 'connectionCloseFailed', 'connectionCloseTimerFailed', 'connectionCloseExpired',
  'connectionClosing',
]);
register(FrameTransportError.prototype, 'frame', [
  'truncatedDataLength', 'invalidDataLength', 'invalidFrameLength', 'invalidClock', 'nativeJobsWaitFailed',
  'nativeJobsTimerFailed', 'nativeJobsTimeout', 'nativeJobsTimerEarly', 'packetTimeout', 'decodeQueueBudget',
  'decodeBufferBudget', 'truncatedFrame', 'invalidCompressedBody', 'decompressedLengthMismatch',
  'compressedTrailingBytes', 'emptyBody', 'uncompressedAtThreshold', 'compressedBelowThreshold',
  'packetCallbackFailed', 'packetDecodeFailed', 'inputAfterEnd', 'invalidInput', 'invalidBodyLength',
  'encodeBudget', 'compressionFailed', 'packetEncodeFailed', 'invalidCompressionThreshold',
  'invalidNativeJobsDeadline', 'nativeJobsOpen',
]);
register(ProtocolLifecycleError.prototype, 'protocol', [
  'foreignPacketStamp', 'invalidClock', 'closed', 'staleConnection', 'unguardedReply', 'staleReply',
  'wrongSendState', 'sendFailed', 'receiveSequenceExhausted', 'packetHandlerFailed', 'stalePacket',
  'invalidPositionReply', 'asyncConfiguration', 'configurationHandlerFailed', 'concurrentInput',
  'lifecycleFailed', 'alreadyStarted', 'notStarted', 'wrongReceiveState', 'disconnectHandlerFailed',
  'invalidCookie', 'invalidCompression', 'compressionRejected', 'authenticationRequired', 'identityMismatch',
  'unexpectedLoginPacket', 'invalidKeepAlive', 'invalidTeleportId', 'positionReplyCompletionFailed',
  'nestedChunkBatch', 'invalidChunkBatch', 'chunkRateFailed', 'invalidChunkRate',
]);
register(OrderedPacketSenderError.prototype, 'sender', [
  'writeFailed', 'invalidClock', 'requestCleanupFailed', 'expired', 'cancelled', 'queueBudget',
  'notConnected', 'qualificationFailed', 'requestTimerFailed', 'requestSignalFailed', 'encoderFailed',
  'invalidEncodedFrame', 'formatChangedBeforeWrite', 'formatChangeBudget', 'asynchronousCommit',
  'duplicateCommit', 'writeCapabilityExpired', 'writeCapacityChanged', 'notCommitted', 'commitRejected',
  'socketWriteFailed', 'writeUncertain', 'senderFailed', 'closed', 'cleanupFailed', 'asynchronousCleanup',
  'sendCleanupFailed', 'formatUpdateFailed', 'invalidRequest', 'senderStillOpen', 'sendSettleTimeout',
  'settleClockFailed', 'sendSettleTimerEarly', 'settleTimerFailed', 'gameCommitRejected', 'cleanupCommitRejected',
]);
register(PacketBoundaryError.prototype, 'packet', [
  'invalidBody', 'truncatedPacketId', 'invalidPacketId', 'invalidCatalog', 'invalidFactory', 'invalidScope',
  'versionMismatch', 'valueLimit', 'invalidValue', 'unboundItemWriter', 'invalidI64', 'codecConstruction',
  'disposed', 'unknownPacketId', 'fieldPreflight', 'packetSemantics', 'decodeFailed', 'packetNameMismatch',
  'incompleteConsumption', 'invalidParameters', 'invalidVarLong', 'unknownPacketName', 'encodeFailed',
  'packetIdMismatch', 'packetParameterMismatch', 'attributeMismatch', 'slotMismatch', 'varLongMismatch',
]);
register(WireReadError.prototype, 'wireRead', [
  'invalidBody', 'invalidLimit', 'invalidBudget', 'stepLimit', 'nodeLimit', 'invalidLength', 'truncated',
  'invalidVarInt', 'invalidVarLong', 'invalidCount', 'trailingBytes', 'invalidSchema', 'invalidMutf8',
  'invalidNbt', 'invalidNbtType', 'invalidNbtString', 'invalidNbtList', 'invalidNbtArray',
]);
register(WireWriteError.prototype, 'wireWrite', [
  'invalidLimit', 'invalidBudget', 'stepLimit', 'nodeLimit', 'allocationFailed', 'invalidLength', 'bodyLimit',
  'invalidInteger', 'invalidI64', 'invalidFloat', 'invalidBoolean', 'invalidBytes', 'invalidOffset', 'invalidCount',
]);

/** 仅取自有数据字段，未知错误的访问器和文本均不参与摘要。
 * @param {unknown} value @param {string} name @returns {unknown} */
function ownValue(value, name) {
  if (value === null || typeof value !== 'object' || types.isProxy(value)) return undefined;
  return Object.getOwnPropertyDescriptor(value, name)?.value;
}
/** @param {unknown} value @returns {Category} */
function category(value) {
  if (value === null) return 'null';
  if (types.isProxy(value)) return 'proxy';
  if (types.isNativeError(value)) return 'error';
  return typeof value;
}
/** @param {unknown} value @returns {readonly Cause[]} */
function causes(value) {
  /** @type {Cause[]} */ const result = [];
  const seen = new Set();
  while (result.length < 4 && !seen.has(value)) {
    seen.add(value);
    const rule = value !== null && typeof value === 'object' && !types.isProxy(value) && types.isNativeError(value)
      ? knownErrors.get(Object.getPrototypeOf(value)) : undefined;
    const code = rule ? ownValue(value, 'code') : undefined;
    result.push(Object.freeze({ source: rule?.source ?? 'unknown',
      code: typeof code === 'string' && rule?.codes.has(code) ? code : null, category: category(value) }));
    if (!rule) break;
    const next = ownValue(value, 'cause');
    if (next === undefined) break;
    value = next;
  }
  return Object.freeze(result);
}
/** @param {unknown} value @param {number} maximum */
function count(value, maximum) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? Math.min(value, maximum) : null;
}
/** @param {unknown} value @returns {import('./protocolLifecycle.js').ProtocolState|null} */
function phase(value) {
  return value === 'handshaking' || value === 'login' || value === 'configuration' || value === 'play' ? value : null;
}

/** @param {{code:string,cause:unknown,protocol:unknown,frame:unknown}} input @returns {Diagnostic} */
export function createConnectionFailureDiagnostic({ code, cause, protocol, frame }) {
  const threshold = ownValue(frame, 'compressionThreshold');
  return Object.freeze({ schemaVersion: 1, code: failureCodes.has(code) ? code : 'unknown', causes: causes(cause),
    protocol: protocol === null ? null : Object.freeze({ incomingState: phase(ownValue(protocol, 'incomingState')),
      outgoingState: phase(ownValue(protocol, 'outgoingState')) }),
    frame: frame === null ? null : Object.freeze({
      compressionThreshold: typeof threshold === 'number' && Number.isSafeInteger(threshold) && threshold >= 0 && threshold <= 2147483647 ? threshold : null,
      queuedInputBytes: count(ownValue(frame, 'queuedInputBytes'), frameTransportLimits.maxInputBytes),
      retainedInputBytes: count(ownValue(frame, 'retainedInputBytes'), frameTransportLimits.maxInputBytes),
      queuedChunks: count(ownValue(frame, 'queuedChunks'), frameTransportLimits.maxInputChunks),
      activeFrameBytes: count(ownValue(frame, 'activeFrameBytes'), frameTransportLimits.maxFrameBytes),
      encodingBytes: count(ownValue(frame, 'encodingBytes'), frameTransportLimits.maxEncodeBytes),
      encodingCount: count(ownValue(frame, 'encodingCount'), frameTransportLimits.maxEncodeOperations),
      nativeJobs: count(ownValue(frame, 'nativeJobs'), frameTransportLimits.maxEncodeOperations + 1),
    }),
  });
}
