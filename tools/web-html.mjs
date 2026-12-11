const tags = new Set(['html', 'head', 'meta', 'title', 'link', 'script', 'body', 'a', 'header', 'span', 'main',
  'section', 'p', 'h1', 'h2', 'h3', 'form', 'label', 'select', 'option', 'input', 'button', 'footer', 'nav',
  'div', 'article', 'details', 'summary', 'pre', 'br']);
const booleanAttributes = new Set(['hidden', 'required', 'disabled', 'checked', 'selected', 'multiple']);
/** 构建只准入这套可核对的HTML子集；值必须双引号，不静默忽略其他HTML语法。
 * @param {string} html @param {boolean} publicPage
 * @param {ReadonlyMap<string,Readonly<{file:string,public:boolean}>>} routes */
export function checkWebHtml(html, publicPage, routes) {
  let last = 0, doctype = false;
  /** @type {number|null} */ let scriptStart = null;
  for (const match of html.matchAll(/<[^>]*>/g)) {
    const index = /** @type {number} */ (match.index);
    if (html.slice(last, index).includes('<')) throw new Error('HTML标记未闭合。');
    last = index + match[0].length;
    if (/^<!doctype html>$/i.test(match[0])) {
      if (doctype || scriptStart !== null) throw new Error('HTML文档声明重复或位置无效。');
      doctype = true; continue;
    }
    const tag = /^<(\/?)([A-Za-z][A-Za-z0-9:-]*)([\s\S]*?)>$/.exec(match[0]);
    if (!tag || !tags.has(tag[2].toLowerCase())) throw new Error('HTML标记不在准入子集中。');
    const name = tag[2].toLowerCase(), closing = tag[1] === '/';
    if (scriptStart !== null) {
      if (!closing || name !== 'script' || html.slice(scriptStart, index).trim()) throw new Error('HTML脚本必须使用外部本地ESM。');
      scriptStart = null;
    } else if (closing && name === 'script') throw new Error('HTML脚本结束标记无对应入口。');
    if (closing) { if (tag[3].trim()) throw new Error('HTML结束标记不能含属性。'); continue; }
    let rest = tag[3].replace(/\/\s*$/, '');
    /** @type {Map<string,string|null>} */ const attributes = new Map();
    while (rest.length) {
      const whitespace = /^\s+/.exec(rest);
      if (!whitespace) throw new Error('HTML属性必须以空白分隔。');
      rest = rest.slice(whitespace[0].length); if (!rest) break;
      const attribute = /^([A-Za-z_:][A-Za-z0-9_:.-]*)(?:\s*=\s*"([^"<>]*)")?/.exec(rest);
      if (!attribute) throw new Error('HTML属性语法无效。');
      const key = attribute[1].toLowerCase(), value = attribute[2] ?? null;
      if (attributes.has(key) || key.startsWith('on') || key === 'style' || key === 'srcdoc' ||
          value === null && !booleanAttributes.has(key)) throw new Error('HTML资源或属性未准入；属性值必须使用双引号。');
      attributes.set(key, value); rest = rest.slice(attribute[0].length);
    }
    for (const key of ['src', 'href']) if (attributes.has(key)) {
      const path = attributes.get(key);
      if (typeof path !== 'string') throw new Error('HTML资源属性缺少值。');
      if (key === 'href' && path.startsWith('#')) continue;
      const route = routes.get(path);
      if (!route || publicPage && !route.public) throw new Error('HTML资源不在相应访问闭包中。');
    }
    if (name === 'meta' && attributes.has('http-equiv')) throw new Error('HTML不能添加隐式导航或策略入口。');
    if (name === 'form' && (attributes.get('method')?.toLowerCase() !== 'post' ||
        !['/api/session', '/api/player/call'].includes(attributes.get('action') ?? ''))) throw new Error('HTML写入表单必须显式POST到已准入入口。');
    if ([...attributes.keys()].some(key => key === 'form' || key.startsWith('form'))) throw new Error('HTML不能覆盖表单目标、方法或关联。');
    if (name === 'script') {
      const src = attributes.get('src'), route = typeof src === 'string' ? routes.get(src) : null;
      if (attributes.get('type') !== 'module' || !route?.file.endsWith('.js')) throw new Error('HTML脚本必须为外部本地ESM。');
      scriptStart = last;
    }
  }
  if (!doctype || scriptStart !== null || html.slice(last).includes('<')) throw new Error('HTML文档或脚本未完整闭合。');
}
