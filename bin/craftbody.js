#!/usr/bin/env node
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { access } from 'node:fs/promises';
import { loadConfiguration } from '../src/bootstrap/configuration.js';
import { startCraftBodyService, ServiceStartError } from '../src/bootstrap/service.js';
import { managementWebSourceSha256 } from '../src/contracts/web-build.js';
import { itemRulesSetupHint } from '../src/contracts/item-rules.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const usage = 'CraftBody 0.1.0\n用法：node bin/craftbody.js [--config 文件] [配置覆盖选项]\n--check-config  只核配置，不启动网络或读取Web凭据\n--help          显示帮助\n--version       显示版本\n配置覆盖：--data-root、--log-level、--web-host、--web-port、--minecraft-host、--minecraft-port。\n默认MCP使用stdio；Web按配置启用。Web构建运行npm run build:web，制品目录可用CRAFTBODY_WEB_ASSETS指定。\n';
/** 仅终止本CLI宿主；资源未知时保留失败退出，不等待残留句柄无限维持进程。 */
function stopFailedHost() {
  process.exitCode = 1;
  const deadline = setTimeout(() => process.exit(1), 100); deadline.unref();
}
const argv = process.argv.slice(2);
if (argv.length === 1 && argv[0] === '--help') process.stdout.write(usage);
else if (argv.length === 1 && argv[0] === '--version') process.stdout.write('CraftBody 0.1.0\n');
else {
  const controller = new AbortController();
  const stop = () => controller.abort('signal');
  process.once('SIGINT', stop); process.once('SIGTERM', stop);
  try {
    if (process.version !== 'v22.15.0') throw new Error('runtimeVersion');
    const configOnly = argv.filter(value => value === '--check-config').length;
    if (configOnly > 1) throw new Error('duplicateOption');
    const loaded = await loadConfiguration({ argv: argv.filter(value => value !== '--check-config'), env: process.env, cwd: process.cwd() });
    if (configOnly) process.stderr.write('CraftBody配置有效；未启动连接。\n');
    else {
      let webDirectory;
      if (loaded.config.web.enabled) {
        if (loaded.config.web.auth.mode === 'localToken' && !process.stderr.isTTY) throw new Error('localLoginNeedsTerminal');
        webDirectory = process.env.CRAFTBODY_WEB_ASSETS ? resolve(process.cwd(), process.env.CRAFTBODY_WEB_ASSETS) : resolve(root, 'web-dist');
        if (!process.env.CRAFTBODY_WEB_ASSETS) {
          try { await access(webDirectory); }
          catch (error) { if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') throw error;
            webDirectory = resolve(root, 'var', 'web-builds', managementWebSourceSha256); }
        }
      }
      const service = await startCraftBodyService({ configuration: loaded.config, environment: process.env, input: process.stdin, output: process.stdout,
        webDirectory, signal: controller.signal,
        onLocalLogin: login => { process.stderr.write('CraftBody本机登录：' + login.origin + '\n一次性口令（' + Math.floor(login.expiresInMs / 1000) + '秒）：' + login.token + '\n'); },
        onIssue: issue => {
          const state=issue.code==='workerRestarting'?'正在重启角色进程':issue.code==='workerRestarted'?'已重启角色进程':'角色状态需要处理';
          process.stderr.write('CraftBody'+state+'：'+issue.botName+' ['+issue.code+']\n');
        } });
      const result = await service.done;
      if (result.status !== 'closed') { process.stderr.write('CraftBody服务未正常结束：' + result.status + '\n'); stopFailedHost(); }
    }
  } catch (error) {
    const code = error instanceof ServiceStartError ? error.code : error instanceof Error && ['runtimeVersion', 'duplicateOption', 'localLoginNeedsTerminal'].includes(error.message) ? error.message : 'configurationOrStartup';
    const missingRules = error instanceof ServiceStartError && error.code === 'autoConnect' && error.cause instanceof Error &&
      'code' in error.cause && error.cause.code === 'itemRulesUnavailable';
    process.stderr.write('CraftBody启动失败：' + code + '。' + (missingRules ? itemRulesSetupHint : '请检查配置、运行版本和构建资源。') + '\n');
    process.exitCode = 1;
    if (error instanceof ServiceStartError && error.cleanup.status !== 'closed') stopFailedHost();
  } finally { process.off('SIGINT', stop); process.off('SIGTERM', stop); }
}
