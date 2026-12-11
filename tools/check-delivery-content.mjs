import { checkDeliveryContent } from './lib/delivery-content-checks.mjs';
const result = await checkDeliveryContent({ delivery: true });
process.stdout.write(`初始化交付内容校验通过：${result.files} 个文件，${result.licenseFiles} 条当前包许可记录。\n`);
