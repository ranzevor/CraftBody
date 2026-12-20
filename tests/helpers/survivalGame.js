import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { player } from './survivalServer.js';
import { wait } from './survivalClient.js';

/** @param {number} id */
function slotName(id){
  assert.ok(Number.isInteger(id)&&id>=9&&id<=45);
  return id===45?'weapon.offhand':id>=36?'hotbar.'+(id-36):'inventory.'+(id-9);
}

/** @typedef {ReturnType<typeof survivalGame>} SurvivalGame */
/** @param {import('./survivalServer.js').LocalServer} server @param {import('./survivalClient.js').SurvivalClient} client
 * @param {string[]} failures */
export function survivalGame({command},client,failures){
  const {wire,call,start}=client;
  /** @type {any} */let last=null;
  /** @param {string} ref @param {number} [timeout] */
  async function done(ref,timeout){
    last=await client.done(ref,timeout);
    return last;
  }
  /** @param {string} label @param {()=>Promise<void>} run */
  async function scenario(label,run){
    const before={...wire};
    last=null;
    try{
      await run();
      const counts=Object.entries(wire).map(([key,value])=>[key,value-before[/** @type {keyof typeof wire} */(key)]]).filter(([,n])=>n);
      process.stdout.write('通过 '+label+' '+JSON.stringify(Object.fromEntries(counts))+'\n');
    }catch(error){
      failures.push(label);
      const detail=error instanceof Error?error.stack?.split('\n').slice(0,12).join('\n'):String(error);
      process.stderr.write('未通过 '+label+' '+detail+'\n操作终态 '+JSON.stringify(last)?.slice(0,1100)+'\n');
    }
  }
  /** @param {string} instruction */
  async function readNumber(instruction){
    const response=await command(instruction);
    const match=response.match(/:\s*(-?\d+)[a-z]?\s*$/i);
    assert.ok(match,instruction+' '+response);
    return Number(match[1]);
  }
  const food=()=>readNumber('data get entity '+player+' foodLevel');
  const selected=()=>readNumber('data get entity '+player+' SelectedItemSlot');
  /** @param {string} condition */
  async function quantity(condition){
    const response=await command('execute '+condition);
    if(response.includes('Test failed'))return 0;
    const count=response.match(/Test passed(?:, count: (\d+))?/);
    assert.ok(count,response);
    return Number(count[1]??1);
  }
  /** @param {number} id @param {string} item */
  const slot=(id,item)=>quantity('if items entity '+player+' '+slotName(id)+' '+item);
  /** @param {string} item */
  async function stock(item){
    const response=await command('clear '+player+' '+item+' 0');
    if(response.includes('No items were found'))return 0;
    const found=response.match(/Found (\d+) matching item/);
    assert.ok(found,response);
    return Number(found[1]);
  }
  const inventory=async()=> (await call('inspect_inventory',{intent:'inventory'})).data.inventory;
  /** @param {number} index @param {string|null} item @param {number} count */
  async function sync(index,item,count){
    const name=item&&!item.includes(':')?'minecraft:'+item:item;
    await wait(async()=>{
      const entry=(await inventory())?.slots[index];
      return count===0?entry?.status==='empty':entry?.item?.id===name&&entry.item.count===count;
    });
  }
  /** @param {number} index @param {string} item @param {number} count */
  async function set(index,item,count){
    const result=await command('item replace entity '+player+' '+slotName(index)+' with '+item+' '+count);
    assert.ok(!/Incorrect|Unknown|Invalid|Malformed/.test(result),result);
    await sync(index,item.split('[')[0],count);
  }
  /** @param {number} expected */
  async function syncFood(expected){
    await wait(async()=> (await call('get_game_context',{intent:'survival'})).data.survival?.food===expected);
  }
  async function full(){
    await command('effect clear '+player);
    await command('effect give '+player+' minecraft:saturation 1 20 true');
    await wait(async()=>await food()===20);
    await syncFood(20);
  }
  async function hunger(){
    await full();
    await command('effect give '+player+' minecraft:hunger 5 255 true');
    await sleep(3600);
    await wait(async()=>await food()<=10,12000);
    await command('effect clear '+player+' minecraft:hunger');
    await sleep(150);
    const level=await food();
    assert.ok(level>=6&&level<=10,'夹具实际饥饿值 '+level);
    await syncFood(level);
    return level;
  }
  /** 用实际可见方块校对地图同步。库存回包不能保证地形更新也已经到达。
   * @param {number} x @param {number} y @param {number} z @param {string} name */
  async function visibleBlock(x,y,z,name){
    const id='minecraft:'+name;
    await wait(async()=>{
      const {data}=await call('observe_world',{intent:'block',x,y,z});
      return data.reason===null&&data.coverage.complete&&(data.block===id||data.block?.startsWith(id+'['));
    });
  }
  /** 等命令后的更改跨过一次完整实体与区块同步，再通过正式观察口核对目标。
   * @param {number} [count] */
  async function afterTicks(count=2){
    async function tick(){
      const line=await command('time query gametime');
      const number=line.match(/(\d+)\s*$/);assert.ok(number,line);
      return Number(number[1]);
    }
    const start=await tick();
    await wait(async()=>await tick()>=start+count);
  }
  async function reset(){
    const opened=(await call('inspect_inventory',{intent:'window'})).data.window;
    if(opened)await call('access_object',{intent:'close',windowRef:opened.windowRef});
    await command('effect clear '+player);
    await command('setblock 8 17 10 air');
    await command('kill @e[type=item]');
    await command('clear '+player);
    const position=(await call('get_game_context',{intent:'player'})).data.player?.position;
    if(position?.x!==8.5||position.y!==17||position.z!==8.5){
      await command('tp '+player+' 8.5 17 8.5 0 0');
      await wait(async()=> (await call('get_game_context',{intent:'roles'})).data.roles[0].ready);
    }
    await wait(async()=>{
      const state=await inventory();
      return state&&!state.externalWindowActive&&state.cursor.status==='empty'&&
        state.slots.slice(9).every((/** @type {any} */ s)=>s.status==='empty');
    });
    if((await inventory()).selectedHotbarSlot!==0){
      const result=await done(await start('manage_inventory',{intent:'hotbar',hotbarIndex:0}));
      assert.equal(result.outcome,'achieved',JSON.stringify(result));
      assert.equal(result.data.requestedHotbarSlot,0);assert.equal(result.data.selectedHotbarSlot,0);
      // 选槽写入和专服控制台查询走不同通道。只发一次，等服务器处理后再让下一场使用主手。
      await wait(async()=>await selected()===0);
      assert.equal((await inventory()).selectedHotbarSlot,0);
    }
    assert.equal(await selected(),0);
    await wait(async()=>{
      const pos=(await call('get_game_context',{intent:'player'})).data.player?.position;
      return pos?.x===8.5&&pos.y===17&&pos.z===8.5;
    });
  }
  return {...client,command,player,scenario,done,reset,afterTicks,visibleBlock,stock,slot,food,selected,sync,set,full,hunger,wait,sleep};
}
