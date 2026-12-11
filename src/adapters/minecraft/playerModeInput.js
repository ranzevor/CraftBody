import { readDataRecord } from '../../contracts/data-record.js';

export class PlayerModeInputError extends TypeError {
  /** @param {string} message */
  constructor(message){super(message);this.name='PlayerModeInputError';this.code='invalidPlayerModeInput';}
}
/** CHANGE_GAME_MODE按官方f32加法及Mth.floor解释，其他事件不成为玩家模式输入。 @param {unknown} params @param {number} sequence */
export function playerModeInput(params,sequence) {
  const input=readDataRecord(params,['reason','gameMode']);
  if(input.reason!=='change_game_mode')return null;
  const rawValue=input.gameMode;
  if(typeof rawValue!=='number'||!Object.is(rawValue,Math.fround(rawValue)))throw new PlayerModeInputError('模式事件需要完整f32参数。');
  const roundedValue=Math.fround(rawValue+Math.fround(0.5));
  const integer=Number.isNaN(roundedValue)?0:roundedValue>=2147483647?2147483647:roundedValue<=-2147483648?-2147483648:Math.trunc(roundedValue)||0;
  const roundedId=roundedValue<Math.fround(integer)?(integer-1)|0:integer;
  const gamemode=roundedId>=0&&roundedId<=3?roundedId:0;
  return Object.freeze({sequence,rawValue,roundedId,gamemode:/** @type {import('../../contracts/player-state.js').PlayerGamemode} */(gamemode)});
}
