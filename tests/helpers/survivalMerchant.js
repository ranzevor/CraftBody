import assert from 'node:assert/strict';

const farmer='summon minecraft:villager 8.5 17 10.5 {Tags:["cb_market"],NoAI:1b,Silent:1b,PersistenceRequired:1b,VillagerData:{profession:"minecraft:farmer",level:2,type:"minecraft:plains"},Offers:{Recipes:[{buy:{id:"minecraft:wheat",count:2},sell:{id:"minecraft:emerald",count:1},uses:1,maxUses:6,demand:0,priceMultiplier:0.05f},{buy:{id:"minecraft:emerald",count:3},buyB:{id:"minecraft:apple",count:2},sell:{id:"minecraft:bread",count:4},uses:1,maxUses:7,demand:2,priceMultiplier:0.25f}]}}';
const selector='@e[tag=cb_market,limit=1]';

/** @param {import('./survivalGame.js').SurvivalGame} g @param {boolean} blocked */
export async function testMerchant(g,blocked){
  /** @param {string} label @param {()=>Promise<void>} run */
  const scenario=(label,run)=>g.scenario(label,async()=>{
    await g.reset();
    try{await run();}
    finally{
      await g.command('kill @e[tag=cb_market]');
      await g.afterTicks(22);
    }
  });
  /** @param {string} [command] */
  async function summon(command=farmer){
    assert.match(await g.command(command),/Summoned/);
    await g.afterTicks(8);
  }
  async function closed(){
    assert.equal((await g.call('inspect_inventory',{intent:'window'})).data.window,null);
    assert.equal((await g.call('inspect_inventory',{intent:'inventory'})).data.inventory.cursor.status,'empty');
  }
  /** @param {number} [index] */
  async function uses(index=0){
    const text=await g.command('data get entity '+selector+' Offers.Recipes['+index+'].uses');
    const match=text.match(/: (\d+)$/);
    assert.ok(match,text);
    return Number(match[1]);
  }
  /** @param {number} [index] @param {string} [key] @param {string} [entityRef] */
  async function visit(index=0,key,entityRef){
    const input={intent:'offers',...(entityRef?{entityRef}:{nearest:'villager',radius:8}),timeoutMs:12000};
    const before={...g.wire},ref=await g.start('access_object',input,key),result=await g.done(ref);
    assert.equal(result.outcome,'achieved',JSON.stringify(result));
    assert.equal(result.data.sentToServer,true);assert.equal(result.data.changed,true);
    assert.equal(result.data.consumedCount,0);
    assert.equal(g.wire.interact,before.interact+1);assert.equal(g.wire.close,before.close+1);
    assert.equal(g.wire.trade,before.trade);assert.equal(g.wire.click,before.click);await closed();
    const query={intent:'workstation',operationRef:ref};
    const menu=(await g.call('query_rules',query)).data;
    assert.equal(menu.entityRef,result.data.entityRef);assert.equal(menu.workstation,'merchant');
    assert.equal(menu.operationRef,ref);assert.equal(menu.offers.length,result.data.confirmedCount);
    assert.deepEqual((await g.call('query_rules',query)).data,menu);
    if(key){
      assert.equal(await g.start('access_object',input,key),ref);
      assert.equal((await g.recover(key)).ref,ref);assert.equal(g.wire.interact,before.interact+1);
    }
    return {...menu.offers[index],operationRef:ref,entityRef:menu.entityRef};
  }
  /** @param {string} offerRef @param {number} [times] @param {number} [max] */
  const buy=(offerRef,times=1,max=64)=>({intent:'execute',offerRef,tradeExecutions:times,maxInputCount:max,timeoutMs:11000});
  /** @param {object} input */
  const order=async input=>g.done(await g.start('trade',input));
  if(blocked){
    await scenario('原商人成交后暂缓光标和扣款回包，中断后不虚报零消耗，也不重发第二次交易',async()=>{
      await summon();await g.set(36,'wheat',6);
      const input=buy((await visit()).offerRef,2,4),before={...g.wire},resume=g.holdAfterClick(1);
      try{
        const ref=await g.start('trade',input,'pending-trade');
        await g.wait(async()=>await uses()===2);
        await g.call('control_operations',{intent:'interrupt',operationRef:ref});
        const result=await g.done(ref);
        assert.equal(result.outcome,'unknown',JSON.stringify(result));
        assert.equal(result.data.sentToServer,true);assert.equal(result.data.changed,null);
        assert.equal(result.data.confirmedCount,0);assert.equal(result.data.consumedCount,null);
        assert.equal(await g.start('trade',input,'pending-trade'),ref);
        assert.equal(g.wire.trade,before.trade+1);assert.equal(g.wire.click,before.click+1);
        assert.equal(g.wire.drop,before.drop);assert.equal(await uses(),2);
      }finally{resume();}
    });
    return;
  }

  await scenario('村民身后的掉落物视线不确定，仍可按物种读价，前方生物遮挡时不发交互',async()=>{
    await summon();
    const background='cb_market_background',front='cb_market_front';
    try{
      await g.command('summon minecraft:item 8.5 17.1 14.5 {Tags:["'+background+'"],NoGravity:1b,PickupDelay:32767s,Item:{id:"minecraft:stone",count:1}}');
      await g.afterTicks(6);
      const page=async(/** @type {string} */ species)=>(await g.call('observe_world',{intent:'entities',
        shape:'sphere',radius:8,species})).data;
      const hidden=await page('item');
      assert.equal(hidden.status,'inconclusive',JSON.stringify(hidden));
      assert.equal(hidden.entities.length,0);
      const market=await page('villager');
      assert.equal(market.entities.length,1);assert.equal(market.coverage.complete,true,JSON.stringify(market.coverage));
      const first=await visit(0,'merchant-background');
      assert.equal(first.entityRef,market.entities[0].entityRef);assert.equal(first.remaining,5);
      await g.command('summon minecraft:cow 8.5 17 9.5 {Tags:["'+front+'"],Silent:1b,NoAI:1b}');
      await g.afterTicks(6);
      const before=g.wire.interact,blocked=await g.done(await g.start('access_object',
        {intent:'offers',nearest:'villager',radius:8,timeoutMs:12000}));
      assert.equal(blocked.outcome,'unmet',JSON.stringify(blocked));assert.equal(blocked.data.sentToServer,false);
      assert.equal(g.wire.interact,before);assert.equal(await uses(),1);await closed();
    }finally{
      await g.command('kill @e[tag='+front+']');await g.command('kill @e[tag='+background+']');
    }
  });
  await scenario('关窗后按原报价成交两次，预览保持不变时逐份确认扣款和入包，退还余料且重放不再选价',async()=>{
    await summon();await g.set(36,'wheat',6);
    const row=await visit(0,'merchant-list');
    assert.deepEqual(row.first,{item:'minecraft:wheat',count:2});assert.equal(row.second,null);
    assert.deepEqual(row.output,{item:'minecraft:emerald',count:1});assert.equal(row.remaining,5);
    const before={...g.wire},input=buy(row.offerRef,2,4),ref=await g.start('trade',input,'trade-twice');
    const answer=await g.done(ref);
    assert.equal(answer.outcome,'achieved',JSON.stringify(answer));assert.equal(answer.data.sentToServer,true);
    assert.equal(answer.data.confirmedCount,2);assert.equal(answer.data.consumedCount,4);
    assert.equal(answer.data.item,'minecraft:emerald');assert.equal(answer.data.changed,true);
    assert.equal(await uses(),3);assert.equal(await g.stock('wheat'),2);assert.equal(await g.stock('emerald'),2);
    assert.equal(await g.start('trade',input,'trade-twice'),ref);assert.equal((await g.recover('trade-twice')).ref,ref);
    assert.equal(g.wire.trade,before.trade+1);assert.equal(g.wire.interact,before.interact+1);
    assert.equal(g.wire.click,before.click+6);assert.equal(g.wire.close,before.close+1);await closed();
    assert.equal((await order(buy(row.offerRef))).data.reason,'priceChanged');
    assert.equal(g.wire.trade,before.trade+1);assert.equal(await uses(),3);await closed();
  });

  await scenario('双材料动态报价核对调整价格与投入上限，成交只扣四绿宝石两苹果，退还两格余料',async()=>{
    await summon();await g.set(36,'emerald',9);await g.set(9,'apple',5);
    const row=await visit(1);
    assert.deepEqual(row.first,{item:'minecraft:emerald',count:4});
    assert.deepEqual(row.second,{item:'minecraft:apple',count:2});assert.equal(row.remaining,6);
    const before={...g.wire};
    const denied=await order(buy(row.offerRef,1,5));
    assert.equal(denied.data.reason,'budget');assert.equal(denied.data.sentToServer,false);
    assert.equal((await order(buy(row.offerRef,7))).data.reason,'stock');
    assert.equal(g.wire.interact,before.interact);assert.equal(g.wire.trade,before.trade);
    const answer=await order(buy(row.offerRef,1,6));
    assert.equal(answer.outcome,'achieved',JSON.stringify(answer));
    assert.equal(answer.data.confirmedCount,1);assert.equal(answer.data.consumedCount,6);
    assert.equal(await uses(1),2);assert.equal(await uses(),1);
    assert.equal(await g.stock('emerald'),5);assert.equal(await g.stock('apple'),3);assert.equal(await g.stock('bread'),4);
    assert.equal(g.wire.click,before.click+6);assert.equal(g.wire.drop,before.drop);await closed();
  });

  await scenario('不预先开窗，指定两项材料和每笔所得，价格或数量有差异时不支付，精确匹配只成交一次',async()=>{
    await summon();await g.set(36,'emerald',9);await g.set(9,'apple',5);
    const input={intent:'execute',item:'bread',outputCount:4,payment:'emerald',paymentCount:4,
      secondPayment:'apple',secondPaymentCount:2,nearest:'villager',radius:5,maxInputCount:6};
    const before={...g.wire};
    for(const different of [{paymentCount:3},{secondPaymentCount:1},{outputCount:3}]){
      const result=await order({...input,...different});
      assert.equal(result.data.reason,'termsMissing',JSON.stringify(result));
      assert.equal(result.data.sentToServer,false);assert.equal(result.data.consumedCount,0);await closed();
    }
    assert.equal(g.wire.trade,before.trade);assert.equal(g.wire.click,before.click);
    assert.equal(await g.stock('emerald'),9);assert.equal(await uses(1),1);
    const ref=await g.start('trade',input,'direct-price');
    const result=await g.done(ref);assert.equal(result.outcome,'achieved',JSON.stringify(result));
    assert.equal(result.data.confirmedCount,1);assert.equal(result.data.consumedCount,6);
    assert.equal(result.data.item,'minecraft:bread');
    assert.equal(await g.start('trade',input,'direct-price'),ref);
    const conflict={message:JSON.stringify({code:-32600,message:'Request id conflict'})};
    await assert.rejects(g.start('trade',{...input,item:'minecraft:bread',payment:'minecraft:emerald',
      secondPayment:'minecraft:apple',tradeExecutions:1,fixedPosition:false},'direct-price'),conflict);
    await assert.rejects(g.start('trade',{...input,paymentCount:3},'direct-price'),conflict);
    assert.equal((await g.recover('direct-price')).ref,ref);
    assert.equal(g.wire.interact,before.interact+4);assert.equal(g.wire.trade,before.trade+1);
    assert.equal(g.wire.close,before.close+4);assert.equal(await uses(1),2);
    assert.equal(await g.stock('bread'),4);assert.equal(await g.stock('apple'),3);
    assert.equal(await g.stock('emerald'),5);await closed();
  });

  await scenario('两项相同报价存在歧义时不按明细交易，传回原报价引用才能选择指定项',async()=>{
    const original=farmer.slice(farmer.indexOf('{buy:'),farmer.indexOf('},{buy:')+1);
    await summon(farmer.replace(original,original+','+original));
    await g.set(36,'wheat',4);
    const before={...g.wire};
    const answer=await order({intent:'execute',item:'emerald',payment:'wheat',paymentCount:2});
    assert.equal(answer.data.reason,'ambiguousOffer',JSON.stringify(answer));
    assert.equal(g.wire.trade,before.trade);assert.equal(g.wire.click,before.click);
    assert.equal(await uses(),1);assert.equal(await uses(1),1);
    const row=await visit(1,undefined,answer.data.entityRef);
    const result=await order(buy(row.offerRef));assert.equal(result.outcome,'achieved',JSON.stringify(result));
    assert.equal(await uses(),1);assert.equal(await uses(1),2);
    assert.equal(await g.stock('emerald'),1);assert.equal(await g.stock('wheat'),2);await closed();
  });

  await scenario('售罄时仍有余料，须等待预览清空，回读零次不再选价',async()=>{
    await summon(farmer.replace('maxUses:6','maxUses:2'));await g.set(36,'wheat',6);
    const row=await visit();
    assert.equal(row.remaining,1);
    const result=await order(buy(row.offerRef));
    assert.equal(result.outcome,'achieved',JSON.stringify(result));
    assert.equal(await g.stock('wheat'),4);assert.equal(await g.stock('emerald'),1);await closed();
    const sold=await visit(0,undefined,row.entityRef),before={...g.wire};
    assert.equal(sold.remaining,0);assert.equal((await order(buy(sold.offerRef))).data.reason,'stock');
    assert.equal(g.wire.interact,before.interact);assert.equal(g.wire.trade,before.trade);assert.equal(await uses(),2);
  });

  await scenario('报价跨堆重选时接纳尚未更新的旧余量，按每次三小麦成交二十二次',async()=>{
    await summon(farmer.replace('count:2','count:3').replace('maxUses:6','maxUses:24'));
    await g.set(36,'wheat',64);await g.set(9,'wheat',2);
    const row=await visit(),before={...g.wire};
    const result=await order({...buy(row.offerRef,22,66),timeoutMs:14000});
    assert.equal(result.outcome,'achieved',JSON.stringify(result));
    assert.equal(result.data.confirmedCount,22);assert.equal(result.data.consumedCount,66);
    assert.equal(await uses(),23);assert.equal(await g.stock('wheat'),0);assert.equal(await g.stock('emerald'),22);
    assert.equal(g.wire.trade,before.trade+2);assert.equal(g.wire.click,before.click+44);
    assert.equal(g.wire.drop,before.drop);await closed();
  });

  await scenario('商人材料不足或有同名组件变体时不选价，原材料与交易次数保持不变',async()=>{
    await summon();await g.set(36,'wheat',1);
    const row=await visit(),before={...g.wire};
    assert.equal((await order(buy(row.offerRef))).data.reason,'materials');
    await g.set(9,'wheat[minecraft:custom_data={sample:1b}]',3);
    const answer=await order(buy(row.offerRef));
    assert.equal(answer.data.reason,'materials');assert.equal(answer.data.sentToServer,false);
    assert.equal(g.wire.trade,before.trade);assert.equal(g.wire.click,before.click);
    assert.equal(await g.stock('wheat'),4);assert.equal(await uses(),1);await closed();
  });

  await scenario('开窗写出后中断，迟到的原商人窗口只关一次，后续仍能访问并读价',async()=>{
    await summon();
    const before={...g.wire},resume=g.holdAfter('interact');
    const ref=await g.start('access_object',{intent:'offers',nearest:'villager',timeoutMs:9000});
    try{
      await g.wait(async()=>g.wire.interact===before.interact+1);
      await g.call('control_operations',{intent:'interrupt',operationRef:ref});
    }finally{resume();}
    const result=await g.done(ref);
    assert.equal(result.state,'interrupted',JSON.stringify(result));
    assert.equal(result.outcome,'partial',JSON.stringify(result));
    assert.equal(result.data.changed,true);
    assert.equal(result.data.sentToServer,true);assert.equal(result.data.confirmedCount,0);
    assert.equal(g.wire.trade,before.trade);assert.equal(g.wire.close,before.close+1);await closed();
    assert.equal((await visit()).remaining,5);
  });

  await scenario('交易开窗期间释放原报价，回包恢复后不选择或取货，原操作不能再次回读',async()=>{
    await summon();await g.set(36,'wheat',6);
    const row=await visit(),before={...g.wire},resume=g.holdAfter('interact');
    const ref=await g.start('trade',buy(row.offerRef));
    try{
      await g.wait(async()=>g.wire.interact===before.interact+1);
      const released=await g.call('inspect_operations',{intent:'status',operationRef:row.operationRef,acknowledgeTerminal:true});
      assert.equal(released.data.acknowledged,true);
    }finally{resume();}
    const result=await g.done(ref);
    assert.equal(result.outcome,'unmet',JSON.stringify(result));
    assert.equal(result.data.reason,'priceChanged');assert.equal(result.data.sentToServer,false);assert.equal(result.data.consumedCount,0);
    await assert.rejects(g.call('query_rules',{intent:'workstation',operationRef:row.operationRef}),/OBSERVATION_UNAVAILABLE/);
    await assert.rejects(g.start('trade',buy(row.offerRef)),/OBSERVATION_UNAVAILABLE/);
    assert.equal(await uses(),1);assert.equal(await g.stock('wheat'),6);
    assert.equal(g.wire.trade,before.trade);assert.equal(g.wire.click,before.click);await closed();
  });

  await scenario('选价后暂缓回包再中断，等原报价自动装填并退回全部材料，不取成品',async()=>{
    await summon();await g.set(36,'wheat',6);
    const row=await visit(),before={...g.wire},resume=g.holdAfter('trade');
    const ref=await g.start('trade',buy(row.offerRef,2));
    try{
      await g.wait(async()=>g.wire.trade===before.trade+1);
      await g.call('control_operations',{intent:'interrupt',operationRef:ref});
    }finally{resume();}
    const result=await g.done(ref);
    assert.equal(result.outcome,'unmet',JSON.stringify(result));
    assert.equal(result.data.sentToServer,false);assert.equal(result.data.consumedCount,0);assert.equal(await uses(),1);
    assert.equal(await g.stock('wheat'),6);assert.equal(await g.stock('emerald'),0);
    assert.equal(g.wire.trade,before.trade+1);assert.equal(g.wire.click,before.click+2);
    assert.equal(g.wire.close,before.close+1);assert.equal(g.wire.drop,before.drop);await closed();
  });

  await scenario('取货写出后中断，迟到的原物品入包并退回余款，不成交第二次',async()=>{
    await summon();await g.set(36,'wheat',6);
    const row=await visit(),before={...g.wire},resume=g.holdAfterClick(1);
    const ref=await g.start('trade',buy(row.offerRef,2));
    try{
      await g.wait(async()=>await uses()===2);
      await g.call('control_operations',{intent:'interrupt',operationRef:ref});
    }finally{resume();}
    const result=await g.done(ref);
    assert.equal(result.outcome,'partial',JSON.stringify(result));
    assert.equal(result.data.confirmedCount,1);assert.equal(result.data.consumedCount,2);
    assert.equal(result.data.sentToServer,true);assert.equal(await uses(),2);
    assert.equal(await g.stock('wheat'),4);assert.equal(await g.stock('emerald'),1);
    assert.equal(g.wire.trade,before.trade+1);assert.equal(g.wire.click,before.click+4);
    assert.equal(g.wire.close,before.close+1);assert.equal(g.wire.drop,before.drop);await closed();
  });

  await scenario('流浪商人报价只向原实体兑现，恰好两小麦时支付格清空并取得一件成品',async()=>{
    await summon(farmer.replace('minecraft:villager','minecraft:wandering_trader')
      .replace(/VillagerData:\{[^}]+\},/,'DespawnDelay:48000,'));
    await g.set(36,'wheat',2);
    const page=(await g.call('observe_world',{intent:'entities',shape:'sphere',radius:8,
      category:'mob',species:'wandering_trader'})).data;
    assert.equal(page.entities.length,1,JSON.stringify(page));
    const row=await visit(0,undefined,page.entities[0].entityRef),before={...g.wire};
    const result=await order(buy(row.offerRef));
    assert.equal(result.outcome,'achieved',JSON.stringify(result));
    assert.equal(result.data.confirmedCount,1);assert.equal(result.data.consumedCount,2);
    assert.equal(g.wire.trade,before.trade+1);assert.equal(g.wire.click,before.click+2);
    assert.equal(await uses(),2);assert.equal(await g.stock('wheat'),0);assert.equal(await g.stock('emerald'),1);
    await closed();
  });

  await scenario('固定站位超距时不发交互，自动接近指定村民，回读和再访都不改变对象',async()=>{
    await summon(farmer.replace('8.5 17 10.5','8.5 17 14.5'));
    await g.set(36,'wheat',2);
    const page=(await g.call('observe_world',{intent:'entities',shape:'sphere',radius:10,category:'mob',species:'villager'})).data;
    assert.equal(page.entities.length,1,JSON.stringify(page));
    const entityRef=page.entities[0].entityRef,before={...g.wire};
    const fixed=await g.done(await g.start('access_object',{intent:'offers',entityRef,fixedPosition:true}));
    assert.equal(fixed.data.reason,'outOfReach',JSON.stringify(fixed));assert.equal(g.wire.interact,before.interact);
    const row=await visit(0,undefined,entityRef);
    const result=await order({...buy(row.offerRef),fixedPosition:true});
    assert.equal(result.outcome,'achieved',JSON.stringify(result));
    assert.equal(result.data.entityRef,entityRef);assert.equal(await g.stock('emerald'),1);assert.equal(await uses(),2);
    await closed();
  });

  await scenario('原商人调价或被同位置同职业的新实体替换时，不把原索引用于新报价',async()=>{
    await summon();await g.set(36,'wheat',6);
    const row=await visit(),before={...g.wire};
    await g.command('data modify entity '+selector+' Offers.Recipes[0].buy.count set value 3');
    const changed=await order(buy(row.offerRef));
    assert.equal(changed.data.reason,'priceChanged');assert.equal(changed.data.sentToServer,false);await closed();
    await g.command('kill '+selector);await g.afterTicks(23);await summon();
    const calls=g.wire.interact,replaced=await order(buy(row.offerRef));
    assert.equal(replaced.data.reason,'changed');assert.equal(replaced.data.sentToServer,false);
    assert.equal(g.wire.interact,calls);assert.equal(g.wire.trade,before.trade);assert.equal(g.wire.click,before.click);
    assert.equal(await g.stock('wheat'),6);assert.equal(await uses(),1);
  });
}
