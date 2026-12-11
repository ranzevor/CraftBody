import { deepStrictEqual } from 'node:assert';
import { parse } from 'acorn';
import { archivedSingleBotNames, archivedGatewayNames } from './migration-baselines.mjs';

/** @param {string} text @param {string} receiver */
function registeredNames(text, receiver) {
  const program = parse(text, { ecmaVersion: 'latest', sourceType: 'module' });
  return program.body.flatMap(statement => {
    if (statement.type !== 'ExpressionStatement') return [];
    const expression = statement.expression;
    if (expression.type !== 'CallExpression' || expression.callee.type !== 'MemberExpression') return [];
    const callee = expression.callee;
    if (callee.object.type !== 'Identifier' || callee.object.name !== receiver || callee.computed ||
        callee.property.type !== 'Identifier' || !['tool', 'registerTool'].includes(callee.property.name)) return [];
    const name = expression.arguments[0];
    if (name?.type !== 'Literal' || typeof name.value !== 'string') throw new Error('归档固定入口必须使用字面量名称。');
    return [name.value];
  });
}

/** 核对显式提供的来源文本，不加载或执行旧服务。
 * @param {string} singleBotText @param {string} gatewayText */
export function assertArchivedRegistrations(singleBotText, gatewayText) {
  const singleBot = registeredNames(singleBotText, 'server');
  const gateway = registeredNames(gatewayText, 'gateway');
  deepStrictEqual(singleBot.sort(), [...archivedSingleBotNames].sort(), '归档单Bot入口与迁移来源基线不同，请逐项核对新增、缺失或重复入口。');
  deepStrictEqual(gateway.sort(), [...archivedGatewayNames].sort(), '归档网关固定入口与迁移来源基线不同，请逐项核对新增、缺失或重复入口。');
  return { singleBot: singleBot.length, gateway: gateway.length };
}
