import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { javaInt32 } from '../../contracts/java-numbers.js';
import { minecraft1211Attributes } from '../../contracts/player-attributes.js';
import data from './data/shulker-attributes-1.21.1.json' with { type:'json' };

const raw=readFileSync(new URL('./data/sin-f32le-1.21.1.bin',import.meta.url));
if(raw.length!==262144||createHash('sha256').update(raw).digest('hex')!=='cdfaec6870788e193dff3f1ddfa3ca7d3f1a897042d78365a1fe3a433be3627d')throw new TypeError('原生正弦表与1.21.1不匹配。');
const table=Float32Array.from({length:65536},(_,index)=>raw.readFloatLE(index*4));
if(data.gameVersion!=='1.21.1'||data.supplier.length!==19||data.supplier.some(row=>!minecraft1211Attributes.some(entry=>entry.key===row.key)||!Number.isFinite(row.base)))
  throw new TypeError('潜影贝属性supplier与1.21.1不匹配。');
export const minecraftShulkerSupplier=Object.freeze(data.supplier.map(row=>Object.freeze({...row})));
const factor=Math.fround(10430.378);
export const minecraftEntityMath=Object.freeze({
  sin:/** @param {number} value */value=>table[javaInt32(Math.fround(Math.fround(value)*factor))&65535],
  cos:/** @param {number} value */value=>table[javaInt32(Math.fround(Math.fround(Math.fround(value)*factor)+16384))&65535]
});
export const minecraftSinTableSha256=createHash('sha256').update(raw).digest('hex');
