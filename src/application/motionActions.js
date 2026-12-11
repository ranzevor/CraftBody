import { createActionResult } from '../contracts/action-result.js';

export class MotionControlError extends Error {
  /** @param {string} code @param {string} message @param {boolean} [uncertain] */
  constructor(code, message, uncertain = false) {
    super(message);
    this.name = 'MotionControlError';
    this.code = code;
    this.uncertain = uncertain;
  }
}

/** @typedef {Readonly<{status:'sent'|'dropped',reason?:string,packets?:number,packetNames?:readonly string[]}>} MotionReceipt */

/** 累计本次控制实际消耗帧的写入收据。部分写入保留已接受的包数。
 * @returns {{observe:(send:Promise<MotionReceipt>|null,resource?:'motion'|'view'|'both')=>Promise<void>,settle:()=>Promise<void>,sent:()=>boolean,dropped:()=>boolean,uncertain:()=>boolean}} */
export function createMotionReceipts() {
  let sent = false, dropped = false, uncertain = false;
  /** @type {Set<Promise<void>>} */ const pending = new Set();
  /** @param {Promise<MotionReceipt>|null} send @param {'motion'|'view'|'both'} [resource] */
  function observe(send, resource = 'both') {
    if (!send) return Promise.resolve();
    const tracked = send.then(receipt => {
      const count = receipt.packets ?? 0;
      const names = receipt.packetNames;
      /** @param {string} name */
      const relevant = name => resource === 'both' || name === 'position_look' ||
        (resource === 'view' ? name === 'look' : name !== 'look');
      sent ||= names ? names.slice(0, count).some(relevant) : receipt.status === 'sent' || count > 0;
      if (receipt.status === 'dropped' && (!names || names.slice(count).some(relevant))) {
        dropped = true;
        uncertain ||= receipt.reason === 'writeUncertain' || receipt.reason === 'sendFailed';
      }
    }, () => { uncertain = true; }).finally(() => pending.delete(tracked));
    pending.add(tracked);
    return tracked;
  }
  return { observe, settle: async () => { await Promise.all(pending); },
    sent: () => sent, dropped: () => dropped, uncertain: () => uncertain };
}

/** 跟踪一次有界输入实际获得的物理步进和纯转向。失去邻区覆盖时保留已走过的距离。
 * @param {{x:number,y:number,z:number,yaw:number,pitch:number}} start */
export function createMotionInputProgress(start) {
  /** @typedef {import('../contracts/player-physics.js').PlayerPhysicsTickResult} Tick */
  /** @type {Tick|null} */ let physical = null;
  /** @type {Tick|null} */ let latest = null;
  let ticksStepped = 0, missingMovement = false;
  return {
    /** @param {Tick} tick */
    consume(tick) {
      latest = tick;
      if (tick.status === 'stepped') { physical = tick; ticksStepped++; }
    },
    missMovement() { missingMovement = true; },
    /** @param {{yaw:number,pitch:number}|null} written */
    snapshot(written) {
      const previous = physical?.step?.position ?? start;
      const endPosition = latest?.status === 'oriented' && written ?
        Object.freeze({ ...previous, yaw: written.yaw, pitch: written.pitch }) : previous;
      return { ticksStepped, missingMovement, physical, latest, endPosition };
    }
  };
}

/** 构造跳跃动作终态结果；清理未完整收敛或存在未知发送效果时自动降级为unknown。
 * @param {{startY:number,peakY:number,endY:number,tookOff:boolean,landed:boolean,horizontalDisplacement:number,sentToServer:boolean,uncertain:boolean,interrupted:boolean,dropped?:boolean}} state
 * @returns {import('../contracts/action-result.js').ActionResult} */
export function jumpMotionResult(state) {
  /** @param {boolean} recoveryUnknown */
  function project(recoveryUnknown) {
    const unknown = state.uncertain || recoveryUnknown;
    const heightGain = Math.max(0, state.peakY - state.startY);
    /** @type {import('../contracts/action-result.js').ActionOutcome} */ let outcome = 'unmet';
    if (unknown) outcome = 'unknown';
    else if (state.tookOff && state.landed && state.sentToServer && !state.dropped) outcome = 'achieved';
    else if (state.tookOff && state.sentToServer) outcome = 'partial';
    const message = outcome === 'achieved' ? null :
      outcome === 'unknown' ? '跳跃发送或收尾状态未确认，请先查询角色位置。' :
      outcome === 'partial' ? (state.landed ? '已观察到落地，部分移动包未送达。' : '已起跳，尚未确认落地。') :
      state.tookOff ? '本地已起跳，移动包未送达。' : '未观察到本次跳跃起飞。';
    return {
      outcome,
      data: {
        startY: state.startY,
        peakY: state.peakY,
        endY: state.endY,
        heightGain,
        tookOff: state.tookOff,
        landed: state.landed,
        horizontalDisplacement: state.horizontalDisplacement,
        sentToServer: state.sentToServer,
        message
      }
    };
  }
  const initial = project(false);
  return createActionResult(initial.outcome, initial.data, cleanup => {
    const final = project(cleanup.status !== 'settled' || cleanup.unknownEffects === null || cleanup.unknownEffects.length > 0);
    return createActionResult(final.outcome, final.data);
  });
}
