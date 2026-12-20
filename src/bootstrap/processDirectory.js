import { lstat, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';

/** 子进程被超时终止时无法执行自己的 finally。父进程在 close 后释放本次创建的目录。 */
export async function createProcessDirectory(){
  const parent=await realpath(tmpdir());
  const directory=await mkdtemp(join(parent,'craftbody-process-'));
  const identity=await lstat(directory,{bigint:true});
  if(!identity.isDirectory())throw new Error('子进程临时目录不可用。');
  /** @type {Promise<void>|null} */let closing=null;
  async function cleanup(){
    const current=await lstat(directory,{bigint:true});
    if(!current.isDirectory()||current.ino!==identity.ino||current.dev!==identity.dev||
       current.birthtimeNs!==identity.birthtimeNs||relative(directory,await realpath(directory))!==''||
       !/^craftbody-process-[a-zA-Z0-9]{6}$/.test(relative(parent,directory))){
      throw new Error('子进程临时目录身份已改变。');
    }
    await rm(directory,{recursive:true,maxRetries:5,retryDelay:200});
  }
  const environment=Object.freeze({TEMP:directory,TMP:directory,TMPDIR:directory});
  return Object.freeze({directory,environment,release:()=>closing??=cleanup()});
}
