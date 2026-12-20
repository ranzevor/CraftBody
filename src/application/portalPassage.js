import { otherDimension, portalArrivalMessage } from '../contracts/portal.js';

/** @typedef {import('../contracts/kernel.js').Position} Point */
/** @typedef {import('../contracts/portal.js').PortalRequest} Request */

/** 出口位置只由同次传送收取一次。稍后重读操作时，不用当前维度或当前脚位代替。
 * @param {Record<string,any>} args @param {import('../contracts/kernel.js').SessionSnapshot} session */
export function portalPassage(args,session){
  const {x,y,z}=args,destination=otherDimension(session.dimensionRef);
  /** @type {Request} */
  const request=Object.freeze({target:x===undefined?null:Object.freeze({x,y,z}),
    dimension:args.dimension??null,fixedPosition:args.fixedPosition===true});
  /** @type {Point|null} */let arrival=null;
  /** @type {import('../contracts/portal.js').ReceiveArrival} */
  function receive(dimension,position){
    if(!destination||dimension!==destination||request.dimension!==null&&dimension!==request.dimension||arrival||
      !position||![position.x,position.y,position.z].every(Number.isFinite)||
      Math.abs(position.x)>30000000||Math.abs(position.z)>30000000||position.y< -2048||position.y>=2048)return false;
    arrival=Object.freeze({x:position.x,y:position.y,z:position.z});
    return true;
  }
  /** @param {{arrived:boolean,position:Point|null,sentToServer:boolean,message:string|null}} facts @param {string} outcome */
  function matches(facts,outcome){
    if(!facts||facts.arrived!==(outcome==='achieved')||request.fixedPosition&&facts.sentToServer)return false;
    if(!facts.arrived)return !arrival;
    const point=facts.position;
    return !!(destination&&point&&arrival&&point.x===arrival.x&&point.y===arrival.y&&point.z===arrival.z&&
      facts.message===portalArrivalMessage(destination));
  }
  return Object.freeze({request,receive,matches});
}
