import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { resolve, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { assertPublicItemContent, assertPublicItemPath } from './local-item-materials.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const licenseRoot = 'research/protocol/license-notices/';

/** @param {string} path */
function assertArtifactPath(path) {
  assert.ok(typeof path === 'string' && path && !path.startsWith('/') && !/[\\:\0]/.test(path) &&
    path.split('/').every(part => part && part !== '.' && part !== '..'), '源码材料必须使用项目内相对路径。');
}

/** 与工程的本地运行、安装和构建目录对应；严格交付不能包含这些内容。
 * @param {string} path */
export function isLocalArtifact(path) {
  const parts = path.split('/'), name = parts.at(-1) ?? '';
  return parts[0] === 'logs' || parts.some(part => ['.git', 'node_modules', 'dist', 'coverage', 'var', 'tmp'].includes(part)) ||
    name === '.env' || name.startsWith('.env.') && name !== '.env.example' || /\.(?:log|tsbuildinfo)$/.test(name) ||
    ['.DS_Store', 'Thumbs.db'].includes(name) || /^config\/local[^/]*\.json$/.test(path);
}

/** @param {string[]} paths @param {{files:{path:string}[]}} index @param {{path:string}[]} [protocolNotices] */
export function assertDeliveryFileSet(paths, index, protocolNotices = []) {
  const files = new Set(paths);
  assert.equal(files.size, paths.length, '交付文件路径重复。');
  const notices = new Set(['index.json']);
  for (const file of index.files) {
    assertArtifactPath(file.path);
    assert.ok(!notices.has(file.path), '许可文件路径重复。');
    notices.add(file.path);
  }
  for (const notice of protocolNotices) {
    assertArtifactPath(notice.path);
    assert.ok(notice.path.startsWith(licenseRoot + 'sources/'), '协议许可必须来自来源通知目录。');
    assert.ok(notices.has(notice.path.slice(licenseRoot.length)), '协议许可必须归属当前许可索引。');
  }
  for (const path of paths) {
    assertArtifactPath(path);
    assertPublicItemPath(path);
    assert.ok(!path.startsWith('research/legacy-source/') &&
      !['tools/verify-legacy-source-archive.mjs', 'tools/lib/legacy-source-archive.mjs',
        'docs/migration/source-baseline.json', 'docs/migration/legacy-source-manifest.json',
        'docs/migration/legacy-sources.md', 'docs/migration/legacy-audit.md'].includes(path),
    '初始化源码不能包含旧实现归档、工作区过程材料或专用保全入口：' + path);
    if (path.startsWith(licenseRoot)) {
      assert.ok(notices.has(path.slice(licenseRoot.length)), '许可目录包含非当前索引消费者：' + path);
    }
  }
  for (const path of notices) assert.ok(files.has(licenseRoot + path), '当前许可文件缺失：' + path);
  return { files: files.size, licenseFiles: index.files.length };
}

/** 元数据来源必须为可移植标识；原始第三方通知由许可摘要检查保持原字节。
 * @param {unknown} value @param {string} [location] */
export function assertPortableSourceMetadata(value, location = '$') {
  if (typeof value === 'string') {
    assert.ok(!/(?:^|[\s"'`])(?:[A-Za-z]:[/\\]|file:\/|\/(?:home|Users|workspace|tmp|private|Volumes)\/|\\\\[^\\\s]+\\)/.test(value),
      '来源元数据包含本机绝对路径：' + location);
  } else if (Array.isArray(value)) {
    value.forEach((item, index) => assertPortableSourceMetadata(item, location + '[' + index + ']'));
  } else if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      assertPortableSourceMetadata(key, location);
      assertPortableSourceMetadata(item, location + '.' + key);
    }
  }
}


/** 公开项目文档不能携带历史工作区定位、旧源码行号或迁移快照引用。
 * @param {string} path @param {string} text */
export function assertPublicProjectText(path, text) {
  const forbidden = [
    ['CraftBody-archive-', '历史归档仓库定位'],
    ['source-baseline.json', '历史来源基线'],
    ['legacy-source-manifest.json', '历史来源清单'],
    ['legacy-sources.md', '历史源码索引'],
  ];
  for (const [needle, label] of forbidden) assert.ok(!text.includes(needle), `公开文档包含${label}：${path}`);
  assert.ok(!/旧源 L\d+/.test(text), '公开文档包含旧源码行号：' + path);
}

/** @param {string} directory @param {{delivery?:boolean}} [options] @returns {Promise<string[]>} */
export async function listSourceFiles(directory, { delivery = false } = {}) {
  /** @param {string} current @returns {Promise<string[]>} */
  async function visit(current) {
    const files = [];
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const path = resolve(current, entry.name), local = relative(directory, path).split(sep).join('/');
      assert.ok(!entry.isSymbolicLink(), '源码材料不能为符号链接：' + local);
      if (isLocalArtifact(local)) {
        assert.ok(!delivery, '交付目录包含本地产物或配置：' + local);
        continue;
      }
      if (entry.isDirectory()) files.push(...await visit(path));
      else { assert.ok(entry.isFile(), '源码输入必须是普通文件。'); files.push(path); }
    }
    return files;
  }
  return visit(directory);
}

/** @param {string} path @param {string} text */
function readReferenceRows(path, text) {
  const value = path.endsWith('.jsonl') ? text.split('\n').filter(Boolean).map(line => JSON.parse(line)) : JSON.parse(text);
  assert.ok(Array.isArray(value) && value.length > 0, '协议参考必须包含用例：' + path);
  for (const row of value) assert.ok(row && typeof row === 'object' && !Array.isArray(row), '协议参考用例必须是对象：' + path);
  return value;
}

/** @param {string} inputPath @param {any[]} inputs @param {string} outputPath @param {any[]} outputs */
export function assertReferencePair(inputPath, inputs, outputPath, outputs) {
  assert.equal(outputs.length, inputs.length, '协议参考输入与结果数量不同：' + inputPath);
  const key = inputs.every(row => typeof row.name === 'string') ? 'name' : inputs.every(row => typeof row.id === 'string') ? 'id' : null;
  assert.ok(key, '协议参考用例缺少可读标识：' + inputPath);
  const names = inputs.map(row => row[key]);assert.equal(new Set(names).size, names.length, '协议参考用例标识重复：' + inputPath);
  for (let index = 0; index < inputs.length; index++) {
    assert.equal(outputs[index][key], inputs[index][key], '协议参考用例关联错位：' + inputPath + ':' + index);
    assert.ok(Object.keys(inputs[index]).length > 1, '协议参考输入缺少字段：' + inputPath + ':' + index);
    assert.ok(Object.keys(outputs[index]).length > 1, '协议参考结果缺少字段：' + outputPath + ':' + index);
  }
}

/** @param {{delivery?:boolean}} [options] */
export async function checkDeliveryContent({ delivery = false } = {}) {
  const index = JSON.parse(await readFile(resolve(root, licenseRoot, 'index.json'), 'utf8'));
  const files = await listSourceFiles(root, { delivery });
  const paths = files.map(file => relative(root, file).split(sep).join('/'));
  const protocol = JSON.parse(await readFile(resolve(root, 'research/protocol/reference/strict-optional-java-1.21.1-sources.json'), 'utf8'));
  const result = assertDeliveryFileSet(paths, index, protocol.notices);
  for (let i = 0; i < files.length; i++) assertPublicItemContent(paths[i], await readFile(files[i]));
  const decoder = new TextDecoder('utf-8', { fatal: true });
  for (const notice of protocol.notices) {
    const bytes = await readFile(resolve(root, notice.path));
    assert.equal(bytes.length, notice.bytes, '协议许可字节数不同：' + notice.path);
    assert.ok(decoder.decode(bytes).trim().length > 0, '协议许可正文为空：' + notice.path);
  }
  for (const path of paths.filter(path => path.endsWith('.md') && !path.startsWith(licenseRoot))) {
    assertPublicProjectText(path, decoder.decode(await readFile(resolve(root, path))));
  }
  /** @type {Set<string>} */
  const referenceInputs = new Set();
  for (const path of paths.filter(path => /^research\/protocol\/reference\/[^/]+-sources\.json$/.test(path))) {
    const source = JSON.parse(await readFile(resolve(root, path), 'utf8'));
    for (const artifact of source.artifacts ?? []) {
      if (/^research\/protocol\/reference\/[^/]+-inputs\.json$/.test(artifact.path)) {
        assertArtifactPath(artifact.path);
        referenceInputs.add(artifact.path);
      }
    }
  }
  for (const path of paths) {
    // 测试夹具使用合成输入；发布包与上游原始通知由许可摘要核验保持原字节。
    const originalNotice = /^(?:research\/protocol\/license-notices\/(?:packages|sources)\/|research\/protocol\/reference\/licenses\/)/.test(path);
    if (!path.endsWith('.json') || path.startsWith('tests/') || originalNotice) continue;
    if (referenceInputs.has(path)) {
      const value = JSON.parse(decoder.decode(await readFile(resolve(root, path))));
      assert.ok(value && typeof value === 'object', '协议输入必须是 JSON 结构：' + path);
      if (Array.isArray(value) && value.every(item => item && typeof item === 'object' && typeof item.name === 'string')) {
        assert.equal(new Set(value.map(item => item.name)).size, value.length, '协议输入用例名重复：' + path);
      }
      continue;
    }
    assertPortableSourceMetadata(JSON.parse(await readFile(resolve(root, path), 'utf8')), path);
  }
  const sourceFiles = new Set(paths);
  for (const inputPath of paths.filter(path => /^research\/protocol\/reference\/[^/]+-inputs\.jsonl?$/.test(path))) {
    const outputPath = inputPath.endsWith('.jsonl') ? inputPath.replace(/-inputs\.jsonl$/, '-observations.jsonl') : inputPath.replace(/-inputs\.json$/, '-results.jsonl');
    if (!sourceFiles.has(outputPath)) continue;
    const [inputText, outputText] = await Promise.all([readFile(resolve(root, inputPath), 'utf8'), readFile(resolve(root, outputPath), 'utf8')]);
    assertReferencePair(inputPath, readReferenceRows(inputPath, inputText), outputPath, readReferenceRows(outputPath, outputText));
  }
  return result;
}
