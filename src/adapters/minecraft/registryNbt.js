import { NbtDataError,nbtDataLimits,snapshotNbtData } from '../../contracts/nbt-data.js';

/** @typedef {import('../../contracts/nbt-data.js').NbtData} RegistryNbt */
/** @typedef {import('../../contracts/nbt-data.js').NbtUsage} NbtUsage */

export const registryNbtLimits = nbtDataLimits;
/** @type {Readonly<Record<string,string>>} */
const registryErrorCodes = Object.freeze({
  invalidNbtData:'invalidRegistryData',
  invalidNbtTag:'invalidRegistryNbt',
  nbtNodeLimit:'registryNodeLimit',
  nbtTextLimit:'registryTextLimit',
  nbtDepthLimit:'registryDepthLimit',
});
/** @type {Readonly<Record<string,string>>} */
const registryErrorMessages = Object.freeze({
  nbtNodeLimit:'单条注册NBT节点超过上限。',
  nbtTextLimit:'单条注册NBT文本超过上限。',
  nbtDepthLimit:'注册数据循环引用或嵌套超过上限。',
});

export class RegistryDataError extends Error {
  /** @param {string} code @param {string} message */
  constructor(code,message) {super(message);this.name='RegistryDataError';this.code=code;}
}

/**
 * 注册条目固定接受 Compound 根；保留共享快照的 signed 载荷、完整冻结树与默认预算。
 * @param {unknown} source
 * @returns {Readonly<{value:RegistryNbt,usage:Readonly<NbtUsage>}>}
 */
export function snapshotRegistryNbt(source) {
  try {
    return snapshotNbtData(source);
  } catch(error) {
    if(!(error instanceof NbtDataError)||!registryErrorCodes[error.code])throw error;
    const message=registryErrorMessages[error.code]
      ??(error.message==='NBT 根类型不在调用方接受的范围内。'
        ?'动态注册条目需要完整compound NBT。'
        :error.message.replace(/^NBT /,'注册NBT'));
    throw new RegistryDataError(registryErrorCodes[error.code],message);
  }
}
