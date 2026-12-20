import { matchesDocument } from '../contracts/player-content.js';
import { validatePlayerResult } from './playerResults.js';

/** @typedef {import('../contracts/kernel.js').SessionSnapshot} Session */
/** @typedef {import('../contracts/player-content.js').DocumentResult} Document */
/** 操作只保留选定的一页。窗口关闭后不引用原窗口、槽对象或整本书。
 * @param {string} operationRef @param {Session} session @param {number} slot @param {number} page */
export function createAccessedPage(operationRef,session,slot,page){
  const {sessionRef,epoch}=session;
  /** @type {Document|null} */let saved=null;
  /** @type {number|null} */let size=null;
  /** @type {import('../contracts/container-contents.js').PageSelection} */
  const request=Object.freeze({slot,page,
    /** @param {Document} input @param {number} count */
    receive(input,count){
      if(saved||count!==27&&count!==54||slot>=count||!matchesDocument({slot,page},input)||
        input.status!=='observed'||input.windowRef!==null)return false;
      const result=validatePlayerResult('read_content',{kind:'result',outcome:'achieved',
        data:{...input,operationRef}},'document');
      saved=Object.freeze(/** @type {Document} */(result.data));
      size=count;
      return true;
    }
  });
  return Object.freeze({request,get size(){return size;},
    /** @param {Session} current */
    read(current){
      // 服务端校正位置或切换维度会使动作停止，但不会撤销本连接已经取得的文字。
      return current.sessionRef===sessionRef&&current.epoch===epoch?saved:null;
    }
  });
}
