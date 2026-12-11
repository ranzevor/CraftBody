import data from './data/block-rules-1.21.1.json' with { type: 'json' };
import { createMinecraftBlockRules } from './blockRulesInput.js';

export const minecraftBlockRules = createMinecraftBlockRules(data);
