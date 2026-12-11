import {normalizeConfigurationContract,createWorkerConfigurationContract} from '../../src/bootstrap/configuration.js';
import {readJson} from './contracts.mjs';
export {normalizeConfigurationContract,createWorkerConfigurationContract};
export async function checkConfigurationContract(){
 const defaults=await readJson(new URL('../../config/runtime.defaults.json',import.meta.url));
 const example=await readJson(new URL('../../config/runtime.example.json',import.meta.url));
 normalizeConfigurationContract(defaults,process.cwd());normalizeConfigurationContract(example,process.cwd());
}
