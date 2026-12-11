import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { mkdtemp, mkdir, writeFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collectHeadingAnchors, collectDocumentationLinks, checkDocumentationLink, checkDocumentationLinks, listFiles, listOptionalFiles } from '../tools/lib/project-checks.mjs';

test('可选文档目录缺省可为空，已有目录仍扫描且不接受链接', async t => {
  const root = await mkdtemp(join(tmpdir(), 'craftbody-docs-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const optional = join(root, 'optional'), file = join(optional, 'guide.md');
  assert.deepEqual(await listOptionalFiles(optional), []);
  await assert.rejects(listFiles(optional));
  await mkdir(optional); await writeFile(file, '# Guide\n');
  assert.deepEqual(await listOptionalFiles(optional), [file]);
  await assert.rejects(listOptionalFiles(file));
  const link = join(root, 'linked');
  await symlink(optional, link, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(listOptionalFiles(link));
});

test('文档锚点支持多级中文、大小写、标点与重复标题', () => {
  const anchors = collectHeadingAnchors('# CraftBody\n## Viewer 与同步\n### Schema 编译与边界校验\n## source-027\n## Viewer 与同步\n');
  assert.ok(anchors.has('viewer-与同步'));
  assert.ok(anchors.has('schema-编译与边界校验'));
  assert.ok(anchors.has('source-027'));
  assert.ok(anchors.has('viewer-与同步-1'));
  assert.equal(anchors.has('unknown'), false);
});

test('新增贡献、维护与来源入口引用实际项目文件', async () => {
  assert.ok(await checkDocumentationLinks() > 300);
});


test('代码围栏中的标题不占用锚点，真实标题内inline code文本继续参与命名',()=>{
  const tick='\x60';
  const anchors=collectHeadingAnchors([
    '# Same',tick.repeat(4),'# Same',tick.repeat(3),'# Fake','~~~',
    tick.repeat(4),'# Same','## '+tick+'visible item'+tick,
  ].join('\n'));
  assert.deepEqual([...anchors],['same','same-1','visible-item']);
});

test('反引号及波浪线围栏按字符和长度闭合，代码中的JS调用及伪链接不提取',()=>{
  for(const marker of ['\x60','~']) {
    const fence=marker.repeat(4),other=(marker==='~'?'\x60':'~').repeat(5);
    const content=[
      '[before](README.md)',fence+'js','out[method](value)',
      '[hidden](../outside.md#missing)',marker.repeat(3),other,
      '[hidden](C:/hidden.md)',fence+' trailing text','[hidden](missing.md)',
      '    '+fence,'[hidden](missing-again.md)','   '+marker.repeat(5)+'\t',
      '[after](docs/engineering.md)',
    ].join('\n');
    assert.deepEqual(collectDocumentationLinks(content),['README.md','docs/engineering.md']);
  }
});

test('围栏支持三格以内缩进与CRLF，未闭合块止于EOF，非法opening不吞正文',()=>{
  const tick='\x60';
  for(let indent=0;indent<=3;indent++) {
    const prefix=' '.repeat(indent),content=prefix+tick.repeat(3)+'js\r\nout[method](value)\r\n'
      +prefix+tick.repeat(3)+'\r\n[real](README.md)';
    assert.deepEqual(collectDocumentationLinks(content),['README.md']);
  }
  assert.deepEqual(collectDocumentationLinks('[before](README.md)\n~~~js\n[hidden](missing.md)'),['README.md']);
  assert.deepEqual(collectDocumentationLinks('    '+tick.repeat(3)+'js\n[real](README.md)'),['README.md']);
  assert.deepEqual(collectDocumentationLinks(tick.repeat(3)+' invalid'+tick+'\n[real](README.md)'),['README.md']);
  assert.deepEqual(collectDocumentationLinks('~~~ '+tick+'\n[hidden](missing.md)\n~~~\n[real](README.md)'),['README.md']);
});

test('inline code只由同长度完整反引号结束，转义只影响代码外的opening',()=>{
  const tick='\x60';
  for(const width of [1,2,3]) {
    const delimiter=tick.repeat(width),shorter=width>1?tick.repeat(width-1):'';
    const content='[before](README.md) '+delimiter+' out[method](value) '
      +tick.repeat(width+1)+' [hidden](missing.md) '+shorter+' [hidden](missing-again.md) '
      +delimiter+' [after](docs/engineering.md)';
    assert.deepEqual(collectDocumentationLinks(content),['README.md','docs/engineering.md']);
  }
  assert.deepEqual(collectDocumentationLinks('\\'+tick+' [real](README.md) '+tick),['README.md']);
  assert.deepEqual(collectDocumentationLinks(tick+'[hidden](missing.md)\\'+tick+' [real](README.md)'),['README.md']);
  assert.deepEqual(collectDocumentationLinks('\\\\'+tick+'[hidden](missing.md)'+tick),[]);
  assert.deepEqual(collectDocumentationLinks('\\'+tick.repeat(2)+'[hidden](missing.md)'+tick+' [real](README.md)'),['README.md']);
});


test('跨行inline code不跨段落或围栏，未配对delimiter保留真实链接',()=>{
  const tick='\x60';
  for(const ending of ['\n','\r\n']) {
    assert.deepEqual(collectDocumentationLinks(tick+'line'+ending+'[hidden](missing.md)'+tick+' [real](README.md)'),['README.md']);
    assert.deepEqual(collectDocumentationLinks(tick+'unclosed'+ending+ending+'[real](README.md) '+tick),['README.md']);
    const fenced=tick+'unclosed'+ending+tick.repeat(3)+'js'+ending+'[hidden](missing.md)'+ending
      +tick.repeat(3)+ending+'[real](README.md) '+tick;
    assert.deepEqual(collectDocumentationLinks(fenced),['README.md']);
  }
  assert.deepEqual(collectDocumentationLinks(tick+'unclosed\n## [real](README.md) '+tick),['README.md']);
});

test('代码过滤保留标签中的inline code与原始目标，不能拼出伪链接',()=>{
  const tick='\x60';
  assert.deepEqual(collectDocumentationLinks('['+tick+'item'+tick+'](README.md)'),['README.md']);
  assert.deepEqual(collectDocumentationLinks('[name'+tick+'](missing.md)'+tick+'](README.md)'),['README.md']);
  assert.deepEqual(collectDocumentationLinks('[name]'+tick+'(missing.md)'+tick),[]);
  assert.deepEqual(collectDocumentationLinks('[real](file'+tick+'x'+tick+'.md)'),['file'+tick+'x'+tick+'.md']);
  assert.deepEqual(collectDocumentationLinks('[unclosed\n~~~js\nout[method](value)\n~~~\n](missing.md)'),[]);
});

test('离开代码后仍检查本机路径、项目边界、缺失文件及失效锚点',async()=>{
  const tick='\x60',file=fileURLToPath(new URL('../README.md',import.meta.url));
  /** @type {[string,RegExp|{code:string}][]} */const invalidLinks=[
    ['C:/hidden.md',/文档包含本机路径/],['file:/hidden.md',/文档包含本机路径/],
    ['../outside.md',/文档引用越过项目边界/],
    ['documentation-link-test-missing.md',{code:'ENOENT'}],
    ['README.md#documentation-link-test-missing-anchor',/未找到来源锚点/],
  ];
  for(const [href,error] of invalidLinks) {
    const content='[invalid]('+href+')';
    assert.deepEqual(collectDocumentationLinks(tick+content+tick),[]);
    assert.deepEqual(collectDocumentationLinks('~~~\n'+content+'\n~~~'),[]);
    assert.deepEqual(collectDocumentationLinks(content),[href]);
    await assert.rejects(()=>checkDocumentationLink(file,href),error);
  }
  assert.equal(await checkDocumentationLink(file,'README.md#'+encodeURIComponent('开发与验证')),true);
  assert.equal(await checkDocumentationLink(file,'https://example.com/missing#anchor'),false);
});


test('链接目标中的反引号保持路径字符，不与后续正文或代码配对',async()=>{
  const tick='\x60',file=fileURLToPath(new URL('../README.md',import.meta.url));
  assert.deepEqual(collectDocumentationLinks('[real](foo'+tick+'bar.md) and '+tick+' tail'),['foo'+tick+'bar.md']);
  assert.deepEqual(collectDocumentationLinks('[real](foo'+tick+'bar.md) next '+tick+'[hidden](missing.md)'+tick),['foo'+tick+'bar.md']);
  assert.deepEqual(collectDocumentationLinks('['+tick+'label'+tick+'](foo'+tick+'bar.md) '+tick+'[hidden](missing.md)'+tick),['foo'+tick+'bar.md']);
  assert.deepEqual(collectDocumentationLinks(tick+'[hidden](foo'+tick+'bar.md) [real](README.md)'),['README.md']);
  const href='../outside'+tick+'x.md';
  assert.deepEqual(collectDocumentationLinks('[real]('+href+') next '+tick+'tail'),[href]);
  await assert.rejects(()=>checkDocumentationLink(file,href),/文档引用越过项目边界/);
});

test('未闭合inline delimiter不能跨列表、引用或分隔线，容器内跨行代码保持有效',()=>{
  const tick='\x60';
  for(const prefix of ['- ','+ ','* ','1. ','1) ','> ','> - ']) {
    assert.deepEqual(collectDocumentationLinks(tick+'unclosed\n'+prefix+'[real](README.md) '+tick),['README.md']);
  }
  for(const separator of ['---','* * *','___']) {
    assert.deepEqual(collectDocumentationLinks(tick+'unclosed\n'+separator+'\n[real](README.md) '+tick),['README.md']);
  }
  assert.deepEqual(collectDocumentationLinks('> '+tick+'line\n> [hidden](missing.md) '+tick+'\n[real](README.md)'),['README.md']);
  assert.deepEqual(collectDocumentationLinks('- '+tick+'line\n  [hidden](missing.md) '+tick+'\n\n[real](README.md)'),['README.md']);
});

test('列表和引用中的代码围栏正确结束，围栏载荷中的容器标记不能提前闭合',()=>{
  const tick='\x60',fence=tick.repeat(3);
  for(const [opening,continuation] of [['- ','  '],['> ','> '],['> - ','>   '],['  - ','    ']]) {
    const content=opening+fence+'js\n'+continuation+'out[method](value)\n'
      +continuation+fence+'\n[real](README.md)';
    assert.deepEqual(collectDocumentationLinks(content),['README.md']);
  }
  assert.deepEqual(collectDocumentationLinks(fence+'js\n- '+fence+'\n[hidden](missing.md)\n'+fence+'\n[real](README.md)'),['README.md']);
  assert.deepEqual(collectDocumentationLinks('> '+fence+'js\n>> '+fence+'\n> [hidden](missing.md)\n> '+fence+'\n[real](README.md)'),['README.md']);
  assert.deepEqual(collectDocumentationLinks('- '+fence+'js\n  out[method](value)\n[real](README.md)'),['README.md']);
  assert.deepEqual(collectDocumentationLinks('> '+fence+'js\n> out[method](value)\n[real](README.md)'),['README.md']);
});
