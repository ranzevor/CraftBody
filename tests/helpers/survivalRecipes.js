import assert from 'node:assert/strict';

/** @typedef {import('../../src/contracts/recipe-query.js').RecipeQueryRequest} Query */
/** @typedef {import('../../src/contracts/recipe-query.js').RecipeQueryData} Page */

/** @param {import('./survivalGame.js').SurvivalGame} g */
export async function testRecipes(g) {
  /** @param {Query} fields @returns {Promise<Page>} */
  async function read(fields) {
    const before = {...g.wire};
    const reply = await g.call('query_rules',{intent:'recipes',...fields});
    assert.equal(reply.kind,'result');assert.equal(reply.outcome,'achieved');
    assert.equal(reply.operation,undefined);
    assert.deepEqual(g.wire,before,'配方读取不得发出物品使用、窗口点击或方块操作。');
    const data = reply.data;
    assert.equal(data.scope,'server_recipes');assert.equal(data.gameVersion,'1.21.1');
    assert.equal(data.windowOptions,'unobserved');assert.equal(data.unresolvedCount,0);
    assert.equal(data.truncated,data.nextCursor!==null);
    assert.equal(data.complete,!data.truncated && data.unknownMatches===0);
    return data;
  }
  /** @param {string} recipeId */
  async function byId(recipeId) {
    const page = await read({recipeId});
    assert.equal(page.matched,1);assert.equal(page.complete,true);
    assert.equal(page.recipes.length,1);assert.equal(page.recipes[0].recipeId,'minecraft:'+recipeId);
    return page.recipes[0];
  }
  async function noWindow() {
    assert.deepEqual((await g.call('inspect_inventory',{intent:'window'})).data,{status:'closed',window:null});
  }
  await g.scenario('同步配方总数、无形合成候选和切石产量，读取不打开工作站',async()=>{
    await g.reset();
    const all = await read({limit:1});
    assert.equal(all.matched,1290);assert.equal(all.recipes.length,1);assert.ok(all.nextCursor);
    const planks = await byId('oak_planks');
    assert.equal(planks.kind,'shapeless');assert.equal(planks.grid,'2x2');assert.ok(planks.recipeRef);
    assert.equal(planks.result?.item,'minecraft:oak_planks');assert.equal(planks.result?.count,4);
    assert.equal(planks.ingredients?.length,1);
    assert.ok(planks.ingredients?.[0].items.includes('minecraft:oak_log'));
    assert.ok(planks.ingredients?.[0].items.includes('minecraft:stripped_oak_log'));
    const cut = await read({workstation:'stonecutter',item:'stone_slab',ingredient:'stone'});
    assert.equal(cut.matched,1);assert.equal(cut.complete,true);
    const slab = cut.recipes[0];
    assert.equal(slab.kind,'stonecutting');assert.ok(slab.recipeRef);
    assert.equal((await byId('stone_slab_from_stone_stonecutting')).recipeRef,slab.recipeRef);
    assert.notEqual(slab.recipeRef,planks.recipeRef);
    assert.equal(slab.recipeId,'minecraft:stone_slab_from_stone_stonecutting');
    assert.equal(slab.result?.item,'minecraft:stone_slab');assert.equal(slab.result?.count,2);
    assert.equal(await g.stock('stone_slab'),0);assert.equal(await g.stock('oak_planks'),0);await noWindow();
  });

  await g.scenario('七种工作站的材料位与加热条件独立于服务器配方和当前菜单',async()=>{
    await g.reset();
    const position=async()=>g.command('data get entity '+g.player+' Pos');
    const original=await position();
    assert.match(original,/\[8\.5d, 17(?:\.0)?d, 8\.5d\]/);
    const tracked=()=>[g.movement.x,g.movement.y,g.movement.z];
    assert.deepEqual(tracked(),[8.5,17,8.5]);
    const before={...g.wire},moved=g.movement.changes;
    for(const [station,capacity,heat] of /** @type {const} */([
      ['crafting_table',9,'none'],['furnace',1,'fuel'],['blast_furnace',1,'fuel'],['smoker',1,'fuel'],
      ['campfire',4,'lit'],['stonecutter',1,'none'],['smithing_table',3,'none']
    ])){
      const result=await g.call('query_rules',{intent:'workstation',workstation:station});
      assert.equal(result.outcome,'achieved');assert.equal(result.operation,undefined);
      const row=result.data;
      assert.equal(row.scope,'builtin_workstation');assert.equal(row.gameVersion,'1.21.1');
      assert.equal(row.workstation,station);assert.equal(row.windowOptions,'unobserved');
      assert.equal(row.capacity,capacity);assert.equal(row.heat,heat);
      assert.deepEqual(row.inputs,station==='smithing_table'?['template','base','addition']:heat==='fuel'?['material','fuel']:['material']);
    }
    await noWindow();assert.deepEqual(g.wire,before);assert.equal(g.movement.changes,moved);
    assert.deepEqual(tracked(),[8.5,17,8.5]);assert.equal(await position(),original);
  });

  await g.scenario('材料按完整批次计算并保留可选原料，动态产物和数量冲突不填数',async()=>{
    await g.reset();
    const before={...g.wire};
    /** @param {string} recipeId @param {object} [args] @returns {Promise<import('../../src/contracts/production-rules.js').MaterialsData>} */
    async function needs(recipeId,args={}){
      const result=await g.call('query_rules',{intent:'materials',recipeId,...args});
      assert.equal(result.kind,'result');assert.equal(result.outcome,'achieved');
      assert.equal(result.data.scope,'server_recipes');assert.equal(result.data.recipeId,'minecraft:'+recipeId);
      return result.data;
    }
    const wood=await needs('oak_planks',{minOutputCount:5,maxExtraOutput:3});
    assert.equal(wood.craftBatches,2);assert.equal(wood.output?.count,8);
    assert.equal(wood.materials?.[0].count,2);
    assert.ok(wood.materials?.[0].ingredient.items.includes('minecraft:oak_log'));
    const mismatch=await needs('oak_planks',{minOutputCount:5,maxExtraOutput:2});
    assert.equal(mismatch.status,'output_mismatch');assert.equal(mismatch.materials,null);
    const cut=await needs('stone_slab_from_stone_stonecutting',{craftBatches:3});
    assert.equal(cut.output?.count,6);assert.equal(cut.materials?.[0].count,3);
    const trim=await needs('coast_armor_trim_smithing_template_smithing_trim');
    assert.equal(trim.status,'dynamic');assert.equal(trim.output,null);
    assert.deepEqual(trim.materials?.map(row=>row.ingredient.role),['template','base','addition']);
    assert.equal((await needs('book_cloning')).materials,null);
    assert.equal((await needs('missing_test_recipe')).status,'not_found');
    await noWindow();assert.equal(await g.stock('oak_planks'),0);assert.deepEqual(g.wire,before);
  });

  await g.scenario('炉类配方分页、游标重读及四类设备的声明刻数',async()=>{
    await g.reset();
    const expected = new Map([
      ['minecraft:smelting',['furnace',200]],['minecraft:smoking',['smoker',100]],
      ['minecraft:campfire_cooking',['campfire',600]]
    ]);
    let page = await read({item:'cooked_beef',ingredient:'beef',limit:1});
    for (let index=0;index<3;index++) {
      assert.equal(page.matched,3);assert.equal(page.recipes.length,1);
      const row = page.recipes[0];
      assert.equal(row.kind,'cooking');assert.equal(row.recipeRef,null);
      assert.ok(row.result);assert.equal(row.result.item,'minecraft:cooked_beef');assert.equal(row.result.count,1);
      assert.deepEqual([row.workstation,row.cookingTime],expected.get(row.type));
      assert.ok(expected.delete(row.type));assert.equal(row.experience,Math.fround(0.35));
      if (index===2) {assert.equal(page.nextCursor,null);break;}
      const cursor = page.nextCursor;assert.ok(cursor);
      page = await read({cursor});
      assert.deepEqual(await read({cursor}),page);
    }
    assert.equal(expected.size,0);
    const blast = await read({workstation:'blast_furnace',ingredient:'raw_iron',item:'iron_ingot'});
    assert.equal(blast.matched,1);assert.equal(blast.complete,true);
    assert.equal(blast.recipes[0].type,'minecraft:blasting');
    assert.equal(blast.recipes[0].cookingTime,100);assert.equal(blast.recipes[0].experience,Math.fround(0.7));
    assert.equal(await g.stock('cooked_beef'),0);assert.equal(await g.stock('iron_ingot'),0);await noWindow();
  });

  await g.scenario('锻造原料、动态纹饰和特殊配方不虚构固定产物',async()=>{
    await g.reset();
    const boots = await byId('netherite_boots_smithing');
    assert.equal(boots.kind,'smithingTransform');assert.equal(boots.workstation,'smithing_table');
    assert.equal(boots.result?.item,'minecraft:netherite_boots');assert.equal(boots.recipeRef,null);
    assert.deepEqual(boots.ingredients?.map(value=>[value.role,value.items]),[
      ['template',['minecraft:netherite_upgrade_smithing_template']],['base',['minecraft:diamond_boots']],
      ['addition',['minecraft:netherite_ingot']]
    ]);
    const trim = await byId('coast_armor_trim_smithing_template_smithing_trim');
    assert.equal(trim.kind,'smithingTrim');assert.equal(trim.result,null);assert.equal(trim.recipeRef,null);
    assert.deepEqual(trim.ingredients?.map(value=>value.role),['template','base','addition']);
    const special = await byId('book_cloning');
    assert.equal(special.kind,'special');assert.equal(special.type,'minecraft:crafting_special_bookcloning');
    assert.equal(special.result,null);assert.equal(special.ingredients,null);assert.equal(special.recipeRef,null);
    for (const [recipeId,item] of [[trim.recipeId,'diamond_boots'],[special.recipeId,'written_book']]) {
      const unmatched = await read({recipeId,item});
      assert.equal(unmatched.matched,0);assert.equal(unmatched.unknownMatches,1);
      assert.equal(unmatched.complete,false);assert.equal(unmatched.nextCursor,null);
    }
    assert.equal(await g.stock('netherite_boots'),0);assert.equal(await g.stock('written_book'),0);await noWindow();
  });

  await g.scenario('同步有形面包配方引用交给工作台，三份小麦入料、一个面包入包',async()=>{
    await g.reset();
    await g.command('setblock 8 17 10 minecraft:crafting_table');
    assert.match(await g.command('execute if block 8 17 10 minecraft:crafting_table'),/Test passed/);
    await g.set(9,'wheat',3);
    const bread = await byId('bread');
    assert.equal(bread.kind,'shaped');assert.equal(bread.workstation,'crafting_table');
    assert.equal(bread.grid,'3x3');assert.equal(bread.width,3);assert.equal(bread.height,1);
    assert.deepEqual(bread.ingredients?.map(cell=>cell.items),Array(3).fill(['minecraft:wheat']));
    assert.ok(bread.result);assert.equal(bread.result.item,'minecraft:bread');assert.equal(bread.result.count,1);assert.ok(bread.recipeRef);
    const input = {intent:'craft',item:bread.result.item,recipeRef:bread.recipeRef,craftBatches:1,x:8,y:17,z:10};
    const before = {...g.wire};
    const conflict = await g.done(await g.start('operate_workstation',{...input,recipeId:'oak_planks'}));
    assert.equal(conflict.state,'failed');assert.equal(conflict.outcome,'unmet');
    assert.equal(conflict.data.reason,'staleRecipeRef');assert.deepEqual(g.wire,before);
    assert.equal(await g.stock('wheat'),3);assert.equal(await g.stock('bread'),0);await noWindow();
    const key = 'survival-recipe-bread';
    const ref = await g.start('operate_workstation',input,key);
    assert.equal((await g.recover(key)).ref,ref);
    const op = await g.done(ref,30000);
    assert.equal(op.state,'completed');assert.equal(op.outcome,'achieved');
    assert.ok(g.wire.place>before.place);assert.ok(g.wire.click>before.click);
    assert.equal(op.data.recipeId,bread.recipeId);assert.equal(op.data.recipeRef,bread.recipeRef);
    assert.equal(op.data.requestedBatches,1);assert.equal(op.data.completedBatches,1);
    assert.equal(op.data.craftedCount,1);assert.equal(op.data.storedCount,1);
    assert.deepEqual(op.data.consumed,[{item:'minecraft:wheat',count:3}]);assert.deepEqual(op.data.remainders,[]);
    assert.equal(op.data.windowClosed,true);assert.equal(op.data.reason,null);await noWindow();
    const after = {...g.wire};
    assert.equal(await g.start('operate_workstation',input,key),ref);assert.deepEqual(g.wire,after);
    assert.equal(await g.stock('wheat'),0);assert.equal(await g.stock('bread'),1);
    assert.match(await g.command('execute if block 8 17 10 minecraft:crafting_table'),/Test passed/);
  });
}
