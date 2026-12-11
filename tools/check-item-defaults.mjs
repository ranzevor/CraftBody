import { checkItemDefaults } from './lib/item-defaults-checks.mjs';
const checked = checkItemDefaults({requireGenerated:true});
process.stdout.write(JSON.stringify({ scope: 'locally_generated_official_prototypes', items: checked.items, componentTypes: checked.componentTypes, actualGame: false }) + '\n');
