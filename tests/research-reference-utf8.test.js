import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { TextDecoder } from 'node:util';
import { parse } from 'acorn';

test('七个实际参考复跑器UTF8读取保留前导BOM，字节核对只允许CRLF归一',()=>{
  const cases=[
    ['replay-style-events-java-1.21.1.mjs','decode'],
    ['replay-style-inheritance-java-1.21.1.mjs','decode'],
    ['replay-component-domain-java-1.21.1.mjs','decode'],
    ['replay-component-text-java-1.21.1.mjs','decode'],
    ['replay-domain-uuid-java-1.21.1.mjs','decode'],
    ['replay-selector-java-1.21.1.mjs','decodeUtf8'],
    ['replay-strict-optional-java-1.21.1.mjs','decode'],
  ];
  for(const [file,name] of cases) {
    const source=readFileSync(new URL('../tools/'+file,import.meta.url),'utf8');
    const ast=parse(source,{ecmaVersion:'latest',sourceType:'module'});
    const functions=ast.body.filter(node=>node.type==='FunctionDeclaration'&&node.id?.name===name);
    assert.equal(functions.length,1,file);
    const node=functions[0];
    const read=/** @type {(bytes:Uint8Array)=>string} */(runInNewContext('('+source.slice(node.start,node.end)+')',{TextDecoder}));
    const text='{"name":"fixture","value":"雪🚀"}\n',expected=Buffer.from(text);
    const normalize=/** @param {Uint8Array} bytes */bytes=>Buffer.from(read(bytes).replace(/\r\n/g,'\n'));
    assert.deepEqual(normalize(expected),expected,file);
    assert.deepEqual(normalize(Buffer.from(text.replace(/\n/g,'\r\n'))),expected,file);
    const bom=Buffer.concat([Buffer.from([0xef,0xbb,0xbf]),expected]);
    assert.equal(read(bom).charCodeAt(0),0xfeff,file);
    assert.deepEqual(normalize(bom),bom,file);
    assert.notDeepEqual(normalize(bom),expected,file);
    assert.throws(()=>JSON.parse(read(bom).split('\n')[0]),SyntaxError,file);
    assert.notDeepEqual(normalize(Buffer.from(text.replace(/\n/g,'\r'))),expected,file);
    assert.throws(()=>read(Buffer.from([0xc0,0xaf])),error=>
      error instanceof TypeError&&/** @type {TypeError&{code?:string}} */(error).code==='ERR_ENCODING_INVALID_ENCODED_DATA',file);
    assert.deepEqual(normalize(Buffer.from('{"value":"\ufeff"}\n')),Buffer.from('{"value":"\ufeff"}\n'),file);
  }
});
