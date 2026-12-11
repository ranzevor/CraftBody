import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {assertRuntimeDependencyClosure} from '../tools/lib/project-checks.mjs';

const pkg=JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8'));
const lock=JSON.parse(readFileSync(new URL('../package-lock.json',import.meta.url),'utf8'));
test('生产配置依赖的锁定闭包包含实际 Ajv 和传递运行包',()=>{
 const paths=assertRuntimeDependencyClosure(pkg,lock);
 assert.ok(paths.includes('node_modules/ajv'));
 assert.ok(paths.includes('node_modules/fast-uri'));
 assert.ok(paths.every(path=>lock.packages[path].dev!==true));
});
test('开发分类、缺失传递包和缺失完整性不能伪装成生产可安装',()=>{
 const misclassified=structuredClone(lock);misclassified.packages['node_modules/ajv'].dev=true;
 assert.throws(()=>assertRuntimeDependencyClosure(pkg,misclassified),/闭包/);
 const missing=structuredClone(lock);delete missing.packages['node_modules/fast-uri'];
 assert.throws(()=>assertRuntimeDependencyClosure(pkg,missing),/缺失/);
 const unverified=structuredClone(lock);delete unverified.packages['node_modules/ajv'].integrity;
 assert.throws(()=>assertRuntimeDependencyClosure(pkg,unverified),/准入/);
 const onlyDev=structuredClone(pkg);delete onlyDev.dependencies;onlyDev.devDependencies.ajv='8.20.0';
 assert.throws(()=>assertRuntimeDependencyClosure(onlyDev,lock),/运行依赖/);
});

test('WS仅公开传输入口与纯JS锁定闭包，optional原生加速不进入安装范围', () => {
 assert.ok(assertRuntimeDependencyClosure(pkg,lock).includes('node_modules/ws'));
 assert.equal(lock.packages['node_modules/ws'].version,'8.22.0');
 assert.equal(lock.packages['node_modules/ws'].license,'MIT');
 for(const name of ['bufferutil','utf-8-validate'])assert.equal(Object.hasOwn(lock.packages,'node_modules/'+name),false);
 const broken=structuredClone(lock);broken.packages['node_modules/ws'].dev=true;
 assert.throws(()=>assertRuntimeDependencyClosure(pkg,broken),/闭包/);
});
