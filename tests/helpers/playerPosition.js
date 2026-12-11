/** @param {Record<string,any>} params @param {()=>boolean} [isCurrent] @returns {import('../../src/contracts/player-position.js').PositionCorrectionReply} */
export function positionReplyFixture(params,isCurrent=()=>true) {
  return Object.freeze({teleportId:params.teleportId,position:Object.freeze({x:params.x??0,y:params.y??64,z:params.z??0,yaw:params.yaw??0,pitch:params.pitch??0,onGround:/** @type {false} */(false)}),
    isCurrent,complete:()=>/** @type {true} */(true)});
}
