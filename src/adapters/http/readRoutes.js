import { findPlayerIntent } from '../../contracts/player-catalog.js';
import { HttpBoundaryError } from './requestPolicy.js';
/** @param {string} value */
function segment(value) {
  let decoded;
  try { decoded = decodeURIComponent(value); } catch { throw new HttpBoundaryError(400, 'invalidParameters', '路径编码无效。'); }
  if (!decoded || decoded.length > 200 || /[\/\\\u0000-\u001f\u007f]/.test(decoded)) throw new HttpBoundaryError(400, 'invalidParameters', '路径字段无效。');
  return decoded;
}
const playerViews = Object.freeze({
  connection: ['get_game_context', 'connection'], player: ['get_game_context', 'player'],
  world: ['get_game_context', 'world'], survival: ['get_game_context', 'survival'], death: ['get_game_context', 'death'],
  inventory: ['inspect_inventory', 'inventory'], equipment: ['inspect_inventory', 'equipment'],
  operations: ['inspect_operations', 'list']
});
/** 显式只读路由；写入和未知名称不能进入GET分发。
 * @param {string} target
 * @returns {{kind:'player'|'management',name:string,args:Record<string,unknown>}|null} */
export function resolveReadRoute(target) {
  if (target === '/api/player/roles' || target === '/api/player/capabilities') return {
    kind: 'player', name: 'get_game_context', args: { intent: target.endsWith('/roles') ? 'roles' : 'capabilities' }
  };
  const player = /^\/api\/player\/roles\/([^/]+)\/([^/]+)(?:\/([^/]+))?$/.exec(target);
  if (player) {
    const roleRef = segment(player[1]), view = player[2], extra = player[3];
    let name, intent, args;
    if (Object.hasOwn(playerViews, view) && extra === undefined) {
      [name, intent] = playerViews[/** @type {keyof typeof playerViews} */ (view)]; args = { intent, roleRef };
    } else if (view === 'item' && extra !== undefined && /^(0|[1-9][0-9]?)$/.test(extra) && Number(extra) <= 45) {
      name = 'inspect_inventory'; intent = 'item'; args = { intent, roleRef, slot: Number(extra) };
    } else if (view === 'operations' && extra !== undefined) {
      name = 'inspect_operations'; intent = 'list'; args = { intent, roleRef, cursor: segment(extra) };
    } else if (view === 'operation' && extra !== undefined) {
      name = 'inspect_operations'; intent = 'status'; args = { intent, roleRef, operationRef: segment(extra) };
    } else return null;
    if (findPlayerIntent(name, intent)?.execution !== 'directRead') throw new HttpBoundaryError(503, 'readRouteUnavailable', '只读契约不一致。');
    return { kind: 'player', name, args };
  }
  if (target === '/api/management/bots') return { kind: 'management', name: 'bots.list', args: {} };
  if (target === '/api/management/configuration') return { kind: 'management', name: 'configuration.read', args: {} };
  const management = /^\/api\/management\/bots\/([^/]+)\/(status|queue|diagnostics)$/.exec(target);
  if (management) return { kind: 'management',
    name: management[2] === 'status' ? 'bot.status' : management[2] === 'queue' ? 'queue.status' : 'diagnostics.read',
    args: { botName: segment(management[1]) } };
  return null;
}
