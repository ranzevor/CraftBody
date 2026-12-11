import { parse } from 'acorn';
import { isBuiltin } from 'node:module';
import { dirname, resolve, relative, sep } from 'node:path';

const bannedPackages = /(?:^|[/:])mineflayer(?:$|[-/.@])/i;
/** @type {Record<string,string[]>} */
const layers = {
  contracts: ['contracts'],
  safety: ['safety', 'contracts'],
  sessions: ['sessions', 'contracts', 'safety'],
  scheduler: ['scheduler', 'sessions', 'contracts', 'safety'],
  world: ['world', 'contracts'],
  rules: ['rules', 'contracts'],
  physics: ['physics', 'world', 'safety', 'contracts'],
  inventory: ['inventory', 'world', 'safety', 'contracts'],
  interaction: ['interaction', 'inventory', 'world', 'physics', 'safety', 'contracts'],
  perception: ['perception', 'world', 'inventory', 'contracts'],
  navigation: ['navigation', 'world', 'physics', 'safety', 'perception', 'inventory', 'interaction', 'contracts'],
  actions: ['actions', 'navigation', 'world', 'physics', 'safety', 'perception', 'inventory', 'interaction', 'contracts'],
  application: ['application', 'rules', 'sessions', 'scheduler', 'contracts', 'actions', 'navigation', 'world', 'physics', 'inventory', 'interaction', 'perception', 'safety'],
  management: ['management', 'application', 'sessions', 'scheduler', 'contracts'],
  viewer: ['viewer', 'world', 'inventory', 'contracts'],
  adapters: ['adapters', 'contracts'],
  workers: ['workers', 'contracts'],
};

/** @param {any} node @param {(node:any)=>void} visit */
function walk(node, visit) {
  if (!node || typeof node !== 'object') return;
  if (typeof node.type === 'string') visit(node);
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) for (const item of value) walk(item, visit);
    else if (value && typeof value === 'object') walk(value, visit);
  }
}

/** @param {any} node */
function propertyName(node) {
  if (!node.computed && node.property.type === 'Identifier') return node.property.name;
  return node.property.type === 'Literal' ? node.property.value : null;
}

/**
 * @param {string} content
 * @param {string} file
 * @param {string} root
 * @param {string[]} publicEntries
 * @param {string[]} [typeEntries]
 */
export function inspectModule(content, file, root, publicEntries, typeEntries = []) {
  const source = relative(root, file).split(sep).join('/');
  const core = source.startsWith('src/');
  /** @type {string[]} */
  const comments = [];
  const tree = parse(content, { ecmaVersion: 2025, sourceType: 'module', onComment: (block, text) => { if (block && text.startsWith('*')) comments.push(text); } });
  /** @type {string[]} */
  const imports = [];
  const processBindings = new Set(['process']);
  const permitsStdout = source.startsWith('src/adapters/mcp/');
  /** @param {any} node @returns {boolean} */
  const isProcessReference = (node) => Boolean(node && (
    node.type === 'Identifier' && processBindings.has(node.name) ||
    node.type === 'MemberExpression' && (['globalThis', 'global'].includes(node.object.name) && propertyName(node) === 'process' || propertyName(node) === 'default' && isProcessReference(node.object)) ||
    node.type === 'AwaitExpression' && node.argument.type === 'ImportExpression' && node.argument.source.value === 'node:process'
  ));
  /** @type {any[]} */
  const declarations = [];
  const fsBindings = new Set();
  const fsWrites = new Set();
  const writeNames = new Set(['write', 'writeSync', 'writev', 'writevSync']);
  walk(tree, (node) => {
    if (node.type === 'VariableDeclarator') declarations.push(node);
    if (node.type === 'ImportDeclaration' && node.source.value === 'node:fs') {
      for (const binding of node.specifiers) {
        if (binding.type === 'ImportSpecifier' && writeNames.has(binding.imported.name ?? binding.imported.value)) fsWrites.add(binding.local.name);
        if (['ImportDefaultSpecifier', 'ImportNamespaceSpecifier'].includes(binding.type)) fsBindings.add(binding.local.name);
      }
    }
    if (node.type === 'ImportDeclaration' && node.source.value === 'node:process') {
      for (const binding of node.specifiers) {
        if (binding.type === 'ImportSpecifier' && (binding.imported.name ?? binding.imported.value) === 'stdout' && core && !permitsStdout) throw new Error('运行模块不能导入 MCP stdout：' + source);
        if (['ImportDefaultSpecifier', 'ImportNamespaceSpecifier'].includes(binding.type)) processBindings.add(binding.local.name);
      }
    }
  });
  let expanded = true;
  while (expanded) {
    expanded = false;
    for (const declaration of declarations) {
      if (declaration.id.type === 'ObjectPattern' && isProcessReference(declaration.init)) {
        for (const field of declaration.id.properties) {
          if ((field.key?.name ?? field.key?.value) === 'default' && field.value?.type === 'Identifier' && !processBindings.has(field.value.name)) { processBindings.add(field.value.name); expanded = true; }
        }
      }
      if (declaration.id.type === 'Identifier' && isProcessReference(declaration.init) && !processBindings.has(declaration.id.name)) {
        processBindings.add(declaration.id.name);
        expanded = true;
      }
    }
  }
  walk(tree, (node) => {
    if (['ImportDeclaration', 'ExportNamedDeclaration', 'ExportAllDeclaration'].includes(node.type) && node.source) imports.push(node.source.value);
    if (node.type === 'ImportExpression') {
      if (node.source.type !== 'Literal' || typeof node.source.value !== 'string') throw new Error('动态导入必须使用已准入的固定模块路径：' + source);
      imports.push(node.source.value);
    }
    if (node.type === 'Identifier' && ['require', 'createRequire', 'eval', 'Function'].includes(node.name)) throw new Error('ESM 模块禁止不透明加载或运行时生成代码：' + source);
    if (!core) return;
    if (node.type === 'CallExpression' && !permitsStdout && (node.callee.type === 'Identifier' && fsWrites.has(node.callee.name) || node.callee.type === 'MemberExpression' && fsBindings.has(node.callee.object.name) && writeNames.has(propertyName(node.callee))) && node.arguments[0]?.value === 1) throw new Error('运行模块不能通过文件描述符写入 MCP stdout：' + source);
    if (node.type === 'ExportNamedDeclaration' && node.source?.value === 'node:process' && node.specifiers.some(/** @param {any} binding */ (binding) => (binding.local.name ?? binding.local.value) === 'stdout') && !permitsStdout) throw new Error('运行模块不能重导出 MCP stdout：' + source);
    if (node.type === 'Identifier' && node.name === 'console') throw new Error('运行模块必须使用项目日志接口：' + source);
    if (node.type === 'MemberExpression' && ['globalThis', 'global'].includes(node.object.name) && propertyName(node) === 'console') throw new Error('运行模块必须使用项目日志接口：' + source);
    if (node.type === 'MemberExpression' && isProcessReference(node.object) && propertyName(node) === 'stdout' && !permitsStdout) throw new Error('运行模块不能直接访问 MCP stdout：' + source);
    if (node.type === 'VariableDeclarator' && node.id.type === 'ObjectPattern' && isProcessReference(node.init) && node.id.properties.some(/** @param {any} field */ (field) => (field.key?.name ?? field.key?.value) === 'stdout') && !permitsStdout) throw new Error('运行模块不能提取 MCP stdout：' + source);
  });
  /** @type {string[]} */
  const typeImports = [];
  for (const comment of comments) {
    if (!/@(?:typedef|type|param|returns?|extends|implements|augments|satisfies|import)\b/.test(comment)) continue;
    for (const match of comment.matchAll(/\bimport\s*\(\s*(['"][^'"]+['"])\s*\)/g)) {
      const ast = /** @type {any} */ (parse('import(' + match[1] + ')', { ecmaVersion: 2025, sourceType: 'module' }));
      typeImports.push(ast.body[0].expression.source.value);
    }
    for (const match of comment.matchAll(/@import\s+[\s\S]*?\bfrom\s+['"]([^'"]+)['"]/g)) typeImports.push(match[1]);
  }
  const targets = [];
  for (const { specifier, typeOnly } of [...imports.map((specifier) => ({ specifier, typeOnly: false })), ...typeImports.map((specifier) => ({ specifier, typeOnly: true }))]) {
    if (bannedPackages.test(specifier)) throw new Error('模块引入禁用高层包：' + source);
    if (specifier.startsWith('node:')) {
      if (!isBuiltin(specifier) || core && specifier === 'node:console') throw new Error('Node 内置入口无效或不属于运行日志契约：' + source);
      continue;
    }
    if (!specifier.startsWith('.')) {
      if ((core && !(['src/bootstrap/configuration.js', 'src/application/playerResults.js'].includes(source) && ['ajv/dist/2020.js',...(typeOnly?['ajv']:[])].includes(specifier) || ['src/adapters/events/managementWebSocket.js', 'src/adapters/events/viewerWebSocket.js'].includes(source) && specifier === 'ws')) || !(typeOnly ? [...publicEntries, ...typeEntries] : publicEntries).includes(specifier)) throw new Error('外部模块入口未准入：' + source + ' -> ' + specifier);
      continue;
    }
    const target = resolve(dirname(file), specifier);
    const location = relative(root, target).split(sep).join('/');
    if (location === '..' || location.startsWith('../') || /^[A-Za-z]:/.test(location)) throw new Error('模块导入越过项目边界：' + source);
    if (source.startsWith('bin/') && !['src/bootstrap/', 'src/contracts/'].some(prefix => location.startsWith(prefix))) throw new Error('CLI仅能调用启动和固定契约入口：' + source);
    if (core) {
      if (!location.startsWith('src/')) throw new Error('运行模块不能依赖工程、测试或来源材料：' + source);
      const layer = source.split('/')[1];
      const targetLayer = location.split('/')[1];
      const allowed = layer === 'adapters' && ['mcp', 'http', 'events'].includes(source.split('/')[2])
        ? [...layers.adapters, 'application', ...(source.split('/')[2] === 'mcp' ? [] : ['management', 'viewer'])] : layers[layer];
      if (layer !== 'bootstrap' && !allowed?.includes(targetLayer)) throw new Error('模块依赖方向错误：' + source + ' -> ' + location);
    }
    targets.push(target);
  }
  return { source, imports, typeImports, targets };
}
