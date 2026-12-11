import { randomUUID } from 'node:crypto';
import { types } from 'node:util';
import { snapshotBoundedJson } from './bounded-json.js';
import { playerCatalog } from './player-catalog.js';

/** 每个工具独立验证，目录页共用业务JSON上限；游标只在此目录实例中有效。
 * @param {unknown} input @param {{maxBytes?:number}} [options] */
export function createToolCatalogPages(input, { maxBytes = 65536 } = {}) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 262144) throw new RangeError('工具目录页限额无效。');
  if (!Array.isArray(input) || types.isProxy(input) || Object.getPrototypeOf(input) !== Array.prototype || input.length !== playerCatalog.tools.length ||
      Reflect.ownKeys(input).some((key, index) => key !== (index < input.length ? String(index) : 'length')) || Reflect.ownKeys(input).length !== input.length + 1) throw new TypeError('玩家应用必须提供固定24工具目录。');
  const tools = playerCatalog.tools.map((expected, index) => {
    const descriptor = Object.getOwnPropertyDescriptor(input, String(index));
    if (!descriptor || !Object.hasOwn(descriptor, 'value') || !descriptor.enumerable) throw new TypeError('工具目录必须是普通数据数组。');
    const tool = snapshotBoundedJson(descriptor.value);
    if (!tool || typeof tool !== 'object' || Array.isArray(tool) || tool.name !== expected.name ||
        !tool.inputSchema || typeof tool.inputSchema !== 'object' || Array.isArray(tool.inputSchema) ||
        Object.keys(tool).some(key => !['name', 'title', 'description', 'inputSchema', 'outputSchema', 'annotations', '_meta'].includes(key))) throw new TypeError('玩家工具元数据无效。');
    return tool;
  });
  /** @type {Map<string,Readonly<{tools:readonly any[],nextCursor?:string}>>} */ const pages = new Map();
  /** @type {Readonly<{tools:readonly any[],nextCursor?:string}>|null} */ let first = null;
  let offset = 0, capacity = false;
  /** @type {string|null} */ let currentCursor = null;
  while (offset < tools.length) {
    const nextCursor = randomUUID();
    /** @type {any[]} */ const selected = [];
    while (offset + selected.length < tools.length) {
      const candidate = [...selected, tools[offset + selected.length]];
      const more = offset + candidate.length < tools.length;
      try {
        // 为JSON-RPC/HTTP外壳保留节点和深度；字节预留由传输入口提供。
        snapshotBoundedJson({ tools: candidate, ...(more ? { nextCursor } : {}) }, { maxNodes: 4080, maxDepth: 30, maxBytes });
        selected.push(candidate[candidate.length - 1]);
      } catch (error) { if (!(error instanceof RangeError)) throw error; break; }
    }
    if (selected.length === 0) { capacity = true; pages.clear(); first = null; break; }
    offset += selected.length;
    const page = snapshotBoundedJson({ tools: selected, ...(offset < tools.length ? { nextCursor } : {}) }, { maxNodes: 4080, maxDepth: 30, maxBytes });
    if (currentCursor === null) first = page; else pages.set(currentCursor, page);
    currentCursor = nextCursor;
  }
  /** @param {unknown} [cursor] */
  function read(cursor) {
    if (cursor !== undefined && (typeof cursor !== 'string' || !pages.has(cursor))) throw new TypeError('工具目录游标无效。');
    if (capacity || first === null) throw new RangeError('单个工具说明超过当前传输限额。');
    return cursor === undefined ? first : /** @type {Readonly<{tools:readonly any[],nextCursor?:string}>} */ (pages.get(/** @type {string} */ (cursor)));
  }
  return Object.freeze({ read });
}
