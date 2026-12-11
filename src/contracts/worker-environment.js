/** worker环境白名单不包含NODE_OPTIONS、凭据或父进程全量环境。
 * @param {Readonly<Record<string,string|undefined>>} environment @param {NodeJS.Platform} platform */
export function createWorkerEnvironment(environment,platform) {
 const names=platform==='win32'?['SystemRoot','WINDIR','COMSPEC','PATHEXT','TEMP','TMP']:['TMPDIR','LANG','LC_ALL','TZ'];
 /** @type {Record<string,string>} */const result={};
 for(const name of names){
  const key=platform==='win32'?Object.keys(environment).find(key=>key.toLowerCase()===name.toLowerCase()):name;
  const value=key===undefined?undefined:environment[key];if(value!==undefined)result[name]=value;
 }
 return Object.freeze(result);
}
