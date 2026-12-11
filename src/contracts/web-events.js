/** 消息只接受标量字段，并检查解析后的重复键与Unicode转义别名。
 * @param {string} text @param {string[]} [allowedFields] */
export function parseWebScalarMessage(text, allowedFields = ['schemaVersion', 'type', 'csrfToken', 'botName', 'cursor']) {
  let offset = 0;
  const whitespace = () => { while (/[\x20\t\r\n]/.test(text[offset] ?? '') && offset < text.length) offset++; };
  function string() {
    if (text[offset] !== '"') throw new TypeError('事件消息字符串无效。');
    const start = offset++;
    while (offset < text.length) {
      const char = text[offset++];
      if (char === '\\') offset++;
      else if (char === '"') return /** @type {string} */ (JSON.parse(text.slice(start, offset)));
    }
    throw new TypeError('事件消息字符串未结束。');
  }
  /** @type {Record<string,any>} */ const result = Object.create(null);
  whitespace(); if (text[offset++] !== '{') throw new TypeError('事件消息必须是对象。');
  for (;;) {
    whitespace(); const key = string(); whitespace();
    if (Object.hasOwn(result, key) || !allowedFields.includes(key) || text[offset++] !== ':') throw new TypeError('事件消息字段无效或重复。');
    whitespace();
    if (text[offset] === '"') result[key] = string();
    else { const token = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/.exec(text.slice(offset)); if (!token) throw new TypeError('事件消息值无效。'); result[key] = Number(token[0]); offset += token[0].length; }
    whitespace(); const delimiter = text[offset++]; if (delimiter === '}') break; if (delimiter !== ',') throw new TypeError('事件消息分隔符无效。');
  }
  whitespace();
  if (offset !== text.length) throw new TypeError('事件消息包含多余内容。');
  return Object.freeze(result);
}
/** @param {string} text */
export function parseWebEventSubscription(text) {
  const result = parseWebScalarMessage(text);
  if (result.schemaVersion !== 1 || result.type !== 'subscribe' || typeof result.csrfToken !== 'string' ||
      !/^[A-Za-z0-9_-]{43}$/.test(result.csrfToken) || typeof result.botName !== 'string' || !result.botName || result.botName.length > 64 ||
      /[\u0000-\u001f\u007f]/.test(result.botName) || Object.hasOwn(result, 'cursor') && (typeof result.cursor !== 'string' || result.cursor.length > 512)) throw new TypeError('事件订阅版本或参数无效。');
  return Object.freeze(result);
}
