import { readFileSync } from 'node:fs';

/** @param {string} text */
function templateFields(text) {
  const fields = [];
  let field;
  let fence = '';
  for (const line of text.replace(/<!--[\s\S]*?(?:-->|$)/gu, '').split(/\r?\n/u)) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/u.exec(line);
    if (fence) {
      if (marker && marker[1].startsWith(fence) && !marker[2].trim()) fence = '';
      continue;
    }
    if (marker) { fence = marker[1]; continue; }

    const entry = /^[-*] +([^：:]+?)[：:][ \t]*(.*)$/u.exec(line);
    if (entry) {
      field = { label: entry[1].trim(), value: entry[2].trim() };
      fields.push(field);
    } else if (field && /^(?: {2,}|\t)\S/u.test(line)) {
      field.value += ' ' + line.trim();
    } else if (line.trim()) {
      field = undefined;
    }
  }
  return fields;
}

/** @param {unknown} title */
function checkTitle(title) {
  const subject = typeof title === 'string' && !/[\r\n]/u.test(title) &&
    /^[a-z][a-z0-9-]*\([^\s():]+\): (\S.*)$/u.exec(title);
  if (!subject || !/\p{Script=Han}/u.test(subject[1])) {
    throw new Error('标题须符合贡献指南中的 type(scope): 中文描述。');
  }
}

/** @param {unknown} body */
function checkPullRequestBody(body) {
  const template = readFileSync(new URL('../.github/PULL_REQUEST_TEMPLATE.md', import.meta.url), 'utf8');
  const labels = templateFields(template).map(field => field.label);
  if (!labels.length || new Set(labels).size !== labels.length) throw new Error('PR 模板字段缺失或重复。');
  const fields = templateFields(typeof body === 'string' ? body : '');
  for (const label of labels) {
    const matches = fields.filter(field => field.label === label);
    const value = matches[0]?.value.trim() ?? '';
    if (matches.length !== 1 || !/[\p{L}\p{N}]/u.test(value) || /^(?:TODO|TBD|待填写|待补充)$/iu.test(value)) {
      throw new Error('请按 PR 模板填写一次该字段：' + label);
    }
  }
}

try {
  const event = JSON.parse(readFileSync(0, 'utf8'));
  if (process.argv[2] === 'pull_request') {
    checkTitle(event.pull_request?.title);
    checkPullRequestBody(event.pull_request?.body);
  } else if (process.argv[2] === 'push') {
    if (!event.after || event.head_commit?.id !== event.after || typeof event.head_commit.message !== 'string') {
      throw new Error('push 事件缺少与目标提交一致的元数据。');
    }
    const [title, ...body] = event.head_commit.message.split(/\r?\n/u);
    checkTitle(title);
    if (!body.join('\n').trim()) throw new Error('合并提交缺少变更说明。');
  } else {
    throw new Error('不支持的治理检查事件。');
  }
} catch (error) {
  process.stderr.write((error instanceof Error ? error.message : String(error)) + '\n');
  process.exitCode = 1;
}
