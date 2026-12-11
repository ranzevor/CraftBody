import { readdir, readFile, stat, lstat } from 'node:fs/promises';
import { resolve, relative, dirname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJson } from './contracts.mjs';
import { inspectModule } from './module-checks.mjs';

export const projectRoot = fileURLToPath(new URL('../../', import.meta.url));

/** @param {string} directory @returns {Promise<string[]>} */
export async function listFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = await Promise.all(entries.map(async (entry) => {
    const fullPath = resolve(directory, entry.name);
    if (entry.isSymbolicLink()) throw new Error(`工程目录禁止符号链接：${fullPath}`);
    return entry.isDirectory() ? listFiles(fullPath) : [fullPath];
  }));
  return files.flat();
}

/** @param {string} directory @returns {Promise<string[]>} */
export async function listOptionalFiles(directory) {
  let entry;
  try { entry = await lstat(directory); }
  catch (error) { if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT') return []; throw error; }
  if (!entry.isDirectory() || entry.isSymbolicLink()) throw new Error('可选文档路径必须为普通目录。');
  return listFiles(directory);
}


/** 运行依赖声明、lock根及实际传递闭包必须同时保留运行分类。
 * @param {any} pkg @param {any} lock */
export function assertRuntimeDependencyClosure(pkg,lock){
 const runtime={ajv:'8.20.0',ws:'8.22.0'};
 if(JSON.stringify(pkg.dependencies)!==JSON.stringify(runtime)||Object.hasOwn(pkg.devDependencies??{},'ajv'))throw new Error('生产配置加载器必须声明已准入Ajv运行依赖。');
 if(JSON.stringify(lock.packages?.['']?.dependencies)!==JSON.stringify(runtime)||Object.hasOwn(lock.packages?.['']?.devDependencies??{},'ajv'))throw new Error('lock根运行依赖分类与声明不同。');
 /** @param {string} parent @param {string} name */
 function locate(parent,name){
  let prefix=parent;
  for(;;){
   const key=(prefix?prefix+'/':'')+'node_modules/'+name;
   if(Object.hasOwn(lock.packages,key))return key;
   if(!prefix)throw new Error('运行依赖闭包缺失：'+name);
   const nested=prefix.lastIndexOf('/node_modules/');prefix=nested<0?'':prefix.slice(0,nested);
  }
 }
 const pending=Object.keys(runtime).map(name=>locate('',name)),visited=new Set();
 while(pending.length){
  const key=/** @type {string} */(pending.pop());if(visited.has(key))continue;visited.add(key);
  const entry=lock.packages[key];
  if(entry.dev===true||!entry.version||!entry.integrity||!entry.license)throw new Error('运行依赖闭包被降为开发依赖或缺少准入：'+key);
  for(const name of Object.keys(entry.dependencies??{}))pending.push(locate(key,name));
 }
 return Object.freeze([...visited].sort());
}

export async function checkDependencies() {
  const lock = await readJson(new URL('../../package-lock.json', import.meta.url));
  const pkg = await readJson(new URL('../../package.json', import.meta.url));
  if (pkg.private !== true || pkg.version !== '0.1.0') throw new Error('初始工程包边界不匹配。');
  assertRuntimeDependencyClosure(pkg,lock);
  const banned = /(?:^|[/:])mineflayer(?:-pathfinder)?(?:$|[/.@])/i;
  for (const [key, entry] of Object.entries(lock.packages)) {
    const value = /** @type {Record<string, any>} */ (entry);
    const declarations = [...Object.entries(value.dependencies ?? {}), ...Object.entries(value.optionalDependencies ?? {})];
    for (const candidate of [key, value.name ?? '', value.resolved ?? '', ...declarations.flat()]) {
      if (banned.test(String(candidate))) throw new Error(`包含禁用依赖：${key}`);
    }
    if (key && (!value.version || !value.integrity || !value.license)) {
      throw new Error(`依赖缺少版本、完整性或许可：${key}`);
    }
  }
  for (const [name, version] of Object.entries({...pkg.dependencies,...pkg.devDependencies})) {
    if (!/^\d+\.\d+\.\d+$/.test(String(version))) throw new Error(`直接依赖未固定版本：${name}`);
    if (lock.packages[`node_modules/${name}`]?.version !== version) throw new Error(`声明与锁文件不同：${name}`);
  }
  const admission = await readJson(new URL('../../docs/dependencies.json', import.meta.url));
  const actual = Object.entries(lock.packages).filter(([key]) => key).map(([key, entry]) => {
    const item = /** @type {Record<string, any>} */ (entry);
    return { path: key, version: item.version, license: item.license, integrity: item.integrity };
  }).sort((a, b) => a.path.localeCompare(b.path));
  if (JSON.stringify(actual) !== JSON.stringify(admission.packages)) throw new Error('依赖准入清单与锁文件不同。');
  return actual.length;
}

export async function checkSourceBoundaries() {
  const admission = await readJson(new URL('../../docs/dependencies.json', import.meta.url));
  const entries = admission.publicEntries.map(/** @param {any} item */ (item) => item.entry).filter(/** @param {string} entry */ (entry) => ['acorn', 'ajv/dist/2020.js', 'ws', 'pngjs'].includes(entry));
  const typeEntries = admission.publicEntries.flatMap(/** @param {any} item */ (item) => item.typeEntries ?? []);
  let checked = 0;
  for (const directory of ['src', 'bin', 'tools', 'tests']) {
    for (const file of await listFiles(resolve(projectRoot, directory))) {
      if (/\.(?:cjs|ts|tsx|jsx)$/.test(file)) throw new Error('工程自有代码仅接受 JavaScript ESM：' + relative(projectRoot, file));
      if (!/\.(?:js|mjs)$/.test(file)) continue;
      const content = await readFile(file, 'utf8');
      const inspection = inspectModule(content, file, projectRoot, entries, typeEntries);
      for (const target of inspection.targets) await stat(target);
      checked++;
    }
  }
  return checked;
}


/** @param {string} line */
function markdownContainer(line) {
  let text=line,quotes=0,indent=0;
  for(;;) {
    const quote=text.match(/^ {0,3}>[ \t]?/);
    if(!quote)break;
    quotes++;text=text.slice(quote[0].length);
  }
  for(;;) {
    const item=text.match(/^( {0,3})(?:[-+*]|\d{1,9}[.)])([ \t]+)/);
    if(!item)break;
    const padding=item[2].length>4?1:item[2].length;
    const consumed=item[0].length-item[2].length+padding;
    indent+=consumed;text=text.slice(consumed);
  }
  return {text,quotes,indent};
}

/** @param {string} content */
function maskFencedCode(content) {
  const lines=content.split(/(\r\n|\n|\r)/);
  let delimiter='',width=0,quotes=0,indent=0;
  for(let index=0;index<lines.length;index+=2) {
    const line=lines[index],container=markdownContainer(line);
    let text=container.text;
    if(width) {
      text=line;
      for(let count=0;count<quotes;count++) {
        const quote=text.match(/^ {0,3}>[ \t]?/);
        if(quote)text=text.slice(quote[0].length);
        else if(!/^[ \t]*$/.test(text)) {width=0;break;}
      }
      if(width&&indent) {
        const padding=text.match(/^[ \t]*/)?.[0].length??0;
        if(padding<indent&&!/^[ \t]*$/.test(text))width=0;
        else text=text.slice(Math.min(indent,padding));
      }
      if(!width)text=container.text;
    }
    const fence=text.match(/^ {0,3}(\x60{3,}|~{3,})(.*)$/);
    if(width) {
      const closes=fence&&fence[1][0]===delimiter&&fence[1].length>=width&&/^[ \t]*$/.test(fence[2]);
      lines[index]=line.replace(/[\s\S]/g,' ');
      if(closes)width=0;
    } else if(fence&&(fence[1][0]!=='\x60'||!fence[2].includes('\x60'))) {
      delimiter=fence[1][0];width=fence[1].length;quotes=container.quotes;indent=container.indent;
      lines[index]=line.replace(/[\s\S]/g,' ');
    }
  }
  return lines.join('');
}

/** @param {string} content @param {number} start @param {Map<number,number[]>} positions */
function closingBackticks(content,start,positions) {
  let end=start+1;
  while(content[end]==='\x60')end++;
  const width=end-start,entries=positions.get(width)??[];
  let low=0,high=entries.length;
  while(low<high) {
    const middle=(low+high)>>1;
    if(entries[middle]<end)low=middle+1;else high=middle;
  }
  return {next:end,closed:low===entries.length?undefined:entries[low]+width};
}

/** 链接目标中的反引号属于路径，只有标签中的代码参与正文配对。
 * @param {string} content @param {number} start @param {Map<number,number[]>} positions */
function linkDestination(content,start,positions) {
  let depth=1,index=start+1;
  for(;index<content.length;index++) {
    const character=content[index];
    if(character==='\\') {index++;continue;}
    if(character==='\x60') {
      const run=closingBackticks(content,index,positions);
      index=(run.closed??run.next)-1;continue;
    }
    if(character==='[')depth++;
    else if(character===']'&&--depth===0)break;
  }
  if(depth||content[index+1]!=='(')return undefined;
  const first=index+2;
  if(content[first]==='<') {
    let end=first+1;
    for(;end<content.length;end++) {
      if(content[end]==='\\') {end++;continue;}
      if(content[end]==='\n'||content[end]==='\r'||content[end]==='<')return undefined;
      if(content[end]==='>')return content[end+1]===')'?{start:first,end:end+1}:undefined;
    }
    return undefined;
  }
  depth=0;
  for(let end=first;end<content.length;end++) {
    const character=content[end];
    if(character==='\\') {end++;continue;}
    if(/[\x00-\x20\x7f]/.test(character))return undefined;
    if(character==='(')depth++;
    if(character===')') {
      if(!depth)return end>first?{start:first,end}:undefined;
      depth--;
    }
  }
  return undefined;
}

/** @param {string} content */
function maskInlineCode(content) {
  /** @type {Map<number,number[]>} */const positions=new Map();
  for(const run of content.matchAll(/\x60+/g)) {
    const width=run[0].length,entries=positions.get(width)??[];
    entries.push(run.index);positions.set(width,entries);
  }
  /** @type {Map<number,number>} */const destinations=new Map();
  let result='',cursor=0,index=0;
  while(index<content.length) {
    const targetEnd=destinations.get(index);
    if(targetEnd!==undefined) {index=targetEnd;continue;}
    if(content[index]==='\\'&&(content[index+1]==='\\'||content[index+1]==='\x60')) {index+=2;continue;}
    if(content[index]==='[') {
      const target=linkDestination(content,index,positions);
      if(target)destinations.set(target.start,target.end);
    }
    if(content[index]!=='\x60') {index++;continue;}
    const run=closingBackticks(content,index,positions);
    if(run.closed===undefined) {index=run.next;continue;}
    result+=content.slice(cursor,index)+content.slice(index,run.closed).replace(/[^\r\n]/g,' ');
    cursor=run.closed;index=run.closed;
  }
  return result+content.slice(cursor);
}

/** 提取正文链接，代码保留行与偏移，含inline code的真实标签仍可读取。 @param {string} content */
export function collectDocumentationLinks(content) {
  const visible=maskFencedCode(content);
  /** @type {{start:number,end:number}[]} */const ranges=[];
  let start=0,quoteDepth=0;
  for(const row of visible.matchAll(/[^\r\n]*(?:\r\n|\n|\r|$)/g)) {
    if(!row[0].length)continue;
    const line=row[0].replace(/(?:\r\n|\n|\r)$/,''),container=markdownContainer(line);
    const heading=/^ {0,3}#{1,6}(?:[ \t]|$)/.test(container.text);
    const item=container.indent>0,quoteBoundary=container.quotes!==quoteDepth;
    const thematic=/^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/.test(container.text);
    if(/^[ \t]*$/.test(line)||heading||thematic||item||quoteBoundary) {
      if(row.index>start)ranges.push({start,end:row.index});
      start=row.index;
      if(/^[ \t]*$/.test(line)||heading||thematic) {
        if(heading)ranges.push({start:row.index,end:row.index+row[0].length});
        start=row.index+row[0].length;
      }
    }
    quoteDepth=container.quotes;
  }
  if(start<visible.length)ranges.push({start,end:visible.length});
  const links=[];
  for(const range of ranges) {
    const text=maskInlineCode(visible.slice(range.start,range.end));
    for(const match of text.matchAll(/\[[^\]]*\]\(<?([^)>]+)>?\)/g)) {
      const offset=range.start+match.index+match[0].lastIndexOf(match[1]);
      links.push(content.slice(offset,offset+match[1].length));
    }
  }
  return links;
}

/** @param {string} content */
export function collectHeadingAnchors(content) {
  const anchors = new Set();
  const counts = new Map();
  for (const line of maskFencedCode(content).split(/\r?\n/)) {
    const match = line.match(/^#{1,6}\s+(.+?)(?:\s+#+)?$/);
    if (!match) continue;
    const base = match[1].toLowerCase().replace(/[^\p{L}\p{N}\p{M}_\-\s]/gu, '').trim().replace(/\s/g, '-');
    const duplicate = counts.get(base) ?? 0;
    counts.set(base, duplicate + 1);
    anchors.add(duplicate ? base + '-' + duplicate : base);
  }
  return anchors;
}

/** @param {string} file @param {string} href */
export async function checkDocumentationLink(file,href) {
  if (/^https?:\/\//.test(href)) return false;
  const [pathPart, anchor] = href.split('#');
  if (/^(?:[A-Za-z]:|\/|file:)/.test(pathPart)) throw new Error(`文档包含本机路径：${file}`);
  const target = pathPart ? resolve(dirname(file), pathPart) : file;
  const location = relative(projectRoot, target);
  if (location === '..' || location.startsWith(`..${sep}`)) throw new Error(`文档引用越过项目边界：${href}`);
  await stat(target);
  if (anchor) {
    const linked = await readFile(target, 'utf8');
    if (!collectHeadingAnchors(linked).has(decodeURIComponent(anchor))) throw new Error(`未找到来源锚点：${href}`);
  }
  return true;
}

export async function checkDocumentationLinks() {
  const researchRoot=resolve(projectRoot,'research/protocol');
  const researchEntries=await readdir(researchRoot,{withFileTypes:true});
  const researchDocs=[];
  for(const entry of researchEntries)if(entry.name.endsWith('.md')) {
    if(!entry.isFile()||entry.isSymbolicLink())throw new Error('工程研究文档必须为普通文件：'+entry.name);
    researchDocs.push(resolve(researchRoot,entry.name));
  }
  const rootDocs=[];
  for(const entry of await readdir(projectRoot,{withFileTypes:true}))if(entry.name.endsWith('.md')) {
    if(!entry.isFile()||entry.isSymbolicLink())throw new Error('根项目文档必须为普通文件：'+entry.name);
    rootDocs.push(resolve(projectRoot,entry.name));
  }
  const files = [...rootDocs, ...await listFiles(resolve(projectRoot, 'docs')), ...await listOptionalFiles(resolve(projectRoot, 'governance')), ...researchDocs];
  let checked = 0;
  for (const file of files.filter((entry) => entry.endsWith('.md'))) {
    const content = await readFile(file, 'utf8');
    for (const href of collectDocumentationLinks(content)) {
      if(await checkDocumentationLink(file,href))checked++;
    }
  }
  return checked;
}
