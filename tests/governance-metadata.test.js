import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../tools/check-governance-metadata.mjs', import.meta.url));
const template = readFileSync(new URL('../.github/PULL_REQUEST_TEMPLATE.md', import.meta.url), 'utf8');
const title = 'ci(governance): 验证合并门禁';
const fields = [
  '- 来源和需求 ID：维护者请求 #1',
  '- 实际差异及接口/兼容影响：新增 CI 汇总，玩家接口保持兼容。',
  '- 行为回归覆盖的失败条件、合法邻例及预期结果：缺失字段失败，已填字段通过。',
  '- 技术审查要点与受影响调用方：核对运行器及 PR 元数据入口。',
  '- 尚未实现或实际未验的条件：尚待集成后复验。',
  '- 迁移、回退、许可与安全影响：仅影响 CI，可回退此工作流。'
];

/** @param {string} name @param {unknown} event */
function check(name, event) {
  const result = spawnSync(process.execPath, [script, name], { input: JSON.stringify(event), encoding: 'utf8' });
  if (result.error) throw result.error;
  return result;
}

/** @param {string} body @param {string} [subject] */
function pr(body, subject = title) {
  return check('pull_request', { pull_request: { title: subject, body } });
}

test('模板字段逐项填写，允许缩进续行、不同换行及文本中的命令字符', () => {
  const body = fields.join('\r\n').replace('：维护者请求 #1', ':\r\n  维护者请求 #1，示例 `$(exit 1)`');
  const result = pr(body);
  assert.equal(result.status, 0, result.stderr);
});

test('代码中的注释起始符保持可见，字段可使用列表的惰性续行', () => {
  const body = fields.join('\n');
  const examples = [
    body.replace('核对运行器及 PR 元数据入口。', '检查 `<!--` 的解析。'),
    body.replace('核对运行器及 PR 元数据入口。', '检查 ``单个 ` 和 <!--`` 的解析。'),
    '```html\n<!--\n```\n\n' + body,
    '~~~html\n<!--\n~~~~\n' + body,
    body.replace('：维护者请求 #1', '：\n维护者请求 #1'),
    body.replace('：维护者请求 #1', '：\r\n\r\n  维护者请求 #1'),
    '<!--\n```\n-->\n' + body
  ];
  for (const example of examples) {
    const result = pr(example);
    assert.equal(result.status, 0, result.stderr);
  }
});

test('真正注释内的字段和文字不计入内容，空字段不能借用相邻独立段落或块', () => {
  const body = fields.join('\n');
  for (const example of [
    '<!--\n' + body + '\n-->',
    body.replace(fields[3], '<!--\n' + fields[3] + '\n-->'),
    body.replace('维护者请求 #1', '<!--\n  内部注释\n  -->'),
    body.replace('维护者请求 #1', '\n\n独立段落'),
    body.replace('维护者请求 #1', '\n# 独立标题'),
    body.replace('维护者请求 #1', '\n- 另一项'),
    body.replace('维护者请求 #1', '\n2. 另一项'),
    body.replace('维护者请求 #1', '')
  ]) {
    assert.equal(pr(example).status, 1);
  }
});

test('PR 拒绝缺项、未填模板、重复字段、隐藏文字和错误标题', () => {
  for (const field of fields) {
    assert.equal(pr(fields.filter(other => other !== field).join('\n')).status, 1, field);
  }
  const body = fields.join('\n');
  for (const invalid of [template, body + '\n' + fields[0], body.replace('维护者请求 #1', '<!-- 待填写 -->'),
    body.replace('维护者请求 #1', 'TBD'), '```markdown\n' + body + '\n```']) {
    assert.equal(pr(invalid).status, 1);
  }
  assert.equal(pr(body, '修复检查').status, 1);
  assert.equal(pr(body, 'ci(governance): fix checks').status, 1);
});

test('合并后验证实际 push 目标及 squash 消息，拒绝缺失、过时和无说明的提交', () => {
  const after = 'a'.repeat(40), message = title + ' (#1)\n\n' + fields.join('\n');
  const head = { id: after, message };
  const result = check('push', { after, head_commit: head });
  assert.equal(result.status, 0, result.stderr);
  for (const head_commit of [null, { ...head, id: 'b'.repeat(40) }, { ...head, message: '修复 CI\n\n变更内容' },
    { ...head, message: title + '\n\n' }]) {
    assert.equal(check('push', { after, head_commit }).status, 1);
  }
});
