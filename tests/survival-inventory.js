import assert from 'node:assert/strict';
import { withSurvivalServer } from './helpers/survivalServer.js';
import { withPlayer } from './helpers/survivalClient.js';
import { survivalGame } from './helpers/survivalGame.js';
import { testEating, testGoldenApples } from './helpers/survivalEating.js';
import { testFoodSupply, testFoodShortage } from './helpers/survivalFoodSupply.js';
import { testGather, testGatherApproach } from './helpers/survivalGather.js';
import { testPickup } from './helpers/survivalPickup.js';
import { testDrop } from './helpers/survivalDrop.js';
import { testCrops } from './helpers/survivalCrops.js';
import { testSoup } from './helpers/survivalSoup.js';
import { testRoleEvents } from './helpers/survivalRoleEvents.js';
import { testRecovery } from './helpers/survivalRecovery.js';
import { testArrangement } from './helpers/survivalArrangement.js';
import { testObservation } from './helpers/survivalObservation.js';
import { testDismount, testEntities, testMount } from './helpers/survivalEntities.js';
import { testConditions } from './helpers/survivalConditions.js';
import { testRecipes } from './helpers/survivalRecipes.js';
import { testRedstone } from './helpers/survivalRedstone.js';
import { testFollowing } from './helpers/survivalFollow.js';
import { testTreatment } from './helpers/survivalTreatment.js';
import { testAnchors, testRest } from './helpers/survivalRest.js';
import { testPerception } from './helpers/survivalPerception.js';
import { testPatrol, testFlee } from './helpers/survivalNavigation.js';
import { testRail } from './helpers/survivalRail.js';
import { testBoat } from './helpers/survivalBoat.js';
import { testCamel, testHorse } from './helpers/survivalHorse.js';
import { testSwimming, testUpstream, testTurningStream, testStreamBends } from './helpers/survivalSwimming.js';
import { testWalking } from './helpers/survivalWalking.js';
import { testApproach } from './helpers/survivalApproach.js';
import { testPearl } from './helpers/survivalPearl.js';
import { testPortals } from './helpers/survivalPortal.js';
import { testMerchant } from './helpers/survivalMerchant.js';
import { testBreeding } from './helpers/survivalBreeding.js';
import { testPets } from './helpers/survivalPets.js';
import { testLauncher, testLauncherStartup } from './helpers/survivalLauncher.js';
import { testMelee } from './helpers/survivalMelee.js';
import { testEntityCare } from './helpers/survivalEntityCare.js';
import { testFishing } from './helpers/survivalFishing.js';
import { testSustain } from './helpers/survivalSustain.js';
import { testCrafter,testBlockedGrid } from './helpers/survivalCrafter.js';
import { testStonecutting } from './helpers/survivalCutting.js';
import { testBeacon,testStations } from './helpers/survivalStations.js';
import { testWindows } from './helpers/survivalWindows.js';
import { testNotifications } from './helpers/survivalNotifications.js';
import { testStock } from './helpers/survivalStock.js';
import { testBuilding } from './helpers/survivalBuilding.js';
import { testIllumination } from './helpers/survivalIllumination.js';
import { testBookWriting } from './helpers/survivalBookWriting.js';
import { testReading } from './helpers/survivalReading.js';

/** @param {import('./helpers/survivalGame.js').SurvivalGame} g */
async function testBlockWork(g){
  await g.scenario('空手挖掘、拾取、原位放置和目标状态冲突',async()=>{
    await g.reset();
    const position={x:8,y:17,z:10};
    // 掉落物的初始水平速度随机。让它在角色拾取范围内自然落地，不改写掉落物或角色的速度。
    const walls=['7 17 9 7 19 11','9 17 9 9 19 11','8 17 11 8 19 11'];
    const stats=['mined','picked_up','used'];
    try{
      for(const stat of stats)await g.command('scoreboard objectives add cb_'+stat+' minecraft.'+stat+':minecraft.dirt');
      for(const wall of walls)await g.command('fill '+wall+' minecraft:stone');
      await g.command('setblock 8 17 10 minecraft:dirt');
      await g.command('tp '+g.player+' 8.5 17 9.65 0 45');
      await g.wait(()=>g.movement.x===8.5&&g.movement.y===17&&Math.abs(g.movement.z-9.65)<0.001);
      const changes=g.movement.changes;
      assert.match(await g.command('execute if block 8 17 10 minecraft:dirt'),/Test passed/);
      assert.equal(await g.stock('dirt'),0);
      const before={...g.wire};
      const dig=await g.done(await g.start('operate_block',{intent:'dig',...position,expectedState:'dirt'}));
      assert.equal(dig.outcome,'achieved');assert.equal(dig.data.dug,true);assert.equal(dig.data.sentToServer,true);
      assert.ok(g.wire.dig>before.dig);
      assert.match(await g.command('execute if block 8 17 10 minecraft:air'),/Test passed/);
      await g.sync(36,'dirt',1);
      assert.equal(await g.stock('dirt'),1);
      const request={intent:'place',...position,item:'dirt',expectedState:'air',desiredState:'dirt',face:'up'};
      const place=await g.done(await g.start('operate_block',request));
      assert.equal(place.outcome,'achieved');assert.equal(place.data.placed,true);
      assert.equal(place.data.consumedCount,1);assert.equal(place.data.sentToServer,true);
      assert.equal(g.wire.place,before.place+1);
      assert.match(await g.command('execute if block 8 17 10 minecraft:dirt'),/Test passed/);
      assert.equal(await g.stock('dirt'),0);
      const mismatch=await g.done(await g.start('operate_block',request));
      assert.equal(mismatch.outcome,'unmet');assert.equal(mismatch.data.reason,'targetMismatch');
      assert.equal(mismatch.data.sentToServer,false);assert.equal(mismatch.data.consumedCount,0);
      assert.equal(g.wire.place,before.place+1);assert.equal(await g.stock('dirt'),0);
      assert.equal(g.movement.changes,changes);
      for(const stat of stats){
        const verified=await g.command('execute if score '+g.player+' cb_'+stat+' matches 1');
        assert.match(verified,/Test passed/,stat+' '+verified);
      }
    }finally{
      for(const wall of walls)await g.command('fill '+wall+' minecraft:air');
      for(const stat of stats)await g.command('scoreboard objectives remove cb_'+stat);
    }
  });
  await g.scenario('预览和实际参考面一致，金块可自动选面，岩浆块须显式指定，逐次核对材料',async()=>{
    await g.reset();await g.set(36,'dirt',2);
    const request={intent:'place',x:8,y:17,z:9,item:'dirt',expectedState:'air',desiredState:'dirt'};
    /** @param {boolean} requireSafeSupport */
    async function preview(requireSafeSupport){
      const input={intent:'build_preview',radius:1,maxVerticalDiff:0,faceFilter:'up',requireSafeSupport};
      let cursor,found,count=0;
      do{
        assert.ok(++count<=24);
        const result=await g.call('observe_world',{...input,...(cursor?{cursor}:{})});
        assert.equal(result.outcome,'achieved');
        for(const row of result.data.candidates)if(row.position.x===8&&row.position.z===9)found=row;
        cursor=result.data.nextCursor;
        if(!cursor)assert.equal(result.data.complete,true,JSON.stringify(result.data));
      }while(cursor);
      return found;
    }
    const before=g.wire.place;
    try{
      for(const [index,name] of ['magma_block','gold_block'].entries()){
        await g.command('setblock 8 17 9 air');
        await g.command('setblock 8 16 9 '+name);
        await g.visibleBlock(8,16,9,name);await g.afterTicks(3);
        const safe=await preview(true);
        if(!index){
          assert.equal(safe,undefined);
          const skip=await g.done(await g.start('operate_block',request));
          assert.equal(skip.outcome,'unmet');assert.equal(skip.data.sentToServer,false);
          assert.equal(skip.data.consumedCount,0);assert.equal(await g.stock('dirt'),2);
          assert.match(await g.command('execute if block 8 17 9 air'),/Test passed/);
        }
        const candidate=index?safe:await preview(false);
        assert.deepEqual(candidate?.reference,{position:{x:8,y:16,z:9},block:'minecraft:'+name,face:'up'});
        assert.equal(g.wire.place,before+index);
        const placed=await g.done(await g.start('operate_block',index?request:{...request,face:candidate.reference.face}));
        assert.equal(placed.outcome,'achieved');assert.equal(placed.data.sentToServer,true);
        assert.equal(placed.data.consumedCount,1);assert.equal(g.wire.place,before+index+1);
        assert.match(await g.command('execute if block 8 17 9 dirt'),/Test passed/);
        assert.equal(await g.stock('dirt'),1-index);
      }
    }finally{
      await g.command('setblock 8 17 9 air');await g.command('setblock 8 16 9 stone');
    }
  });
}

// 未决效果属于独立的异常退出场景，避免与正常 EOF 关闭混在同一进程。
const suites=new Map([['eating',testEating],['golden',testGoldenApples],['golden-unknown',testGoldenApples],['soup',testSoup],['arrangement',testArrangement],['blocks',testBlockWork],['treatment',testTreatment],['rest',testRest],['anchors',testAnchors],['crops',testCrops],
  ['observation',testObservation],['perception',testPerception],['entities',testEntities],['mount',testMount],['dismount',testDismount],['pickup',testPickup],['food',testFoodSupply],['gather',testGather],['gather-approach',testGatherApproach],['conditions',testConditions],['recipes',testRecipes],['redstone',testRedstone],['walking',testWalking],['swimming',testSwimming],['upstream',testUpstream],['turning',testTurningStream],['bends',testStreamBends],['nested-bends',g=>testStreamBends(g,true)],['rail',testRail],['boat',testBoat],['chest-boat',testBoat],['horse',testHorse],['horse-jump',g=>testHorse(g,true)],['donkey',testHorse],['donkey-jump',g=>testHorse(g,true)],['mule',testHorse],['mule-jump',g=>testHorse(g,true)],['skeleton-horse',testHorse],['skeleton-horse-jump',g=>testHorse(g,true)],['zombie-horse',testHorse],['zombie-horse-jump',g=>testHorse(g,true)],['camel',testCamel],['follow',testFollowing],['patrol',testPatrol],['flee',testFlee],['approach',testApproach],['stations',testStations],['cutting',testStonecutting],['crafter',testCrafter],['beacon',testBeacon],['windows',testWindows],['reading',testReading],['writing',testBookWriting],['building',testBuilding],['lighting',testIllumination],
  ['notifications',testNotifications],['stock',testStock],['drop',testDrop],['recovery',testRecovery],['events',testRoleEvents],['portals',testPortals],['sustain',testSustain],['pearl',testPearl],
  ['writing-unknown',testBookWriting],['cutting-unknown',testStonecutting],['crafter-unknown',testCrafter],['grid-unknown',testBlockedGrid],['building-unknown',testBuilding],['lighting-unknown',testIllumination],['food-unknown',testFoodSupply],['food-stock-unknown',testFoodShortage],['gather-unknown',testGatherApproach],['drop-unknown',testDrop],['eating-unknown',testEating],['sustain-unknown',testSustain],['pearl-unknown',testPearl],['arrangement-unknown',testArrangement],
  ['care',testEntityCare],['care-unknown',testEntityCare],
  ['melee',testMelee],['melee-unknown',testMelee],
  ['launcher',testLauncher],['launcher-unknown',testLauncher],['launcher-start-unknown',testLauncherStartup],
  ['pets',testPets],['pets-unknown',testPets],
  ['breeding',testBreeding],['breeding-unknown',testBreeding],
  ['merchant',testMerchant],['merchant-unknown',testMerchant],
  ['fishing',testFishing],['fishing-unknown',testFishing]]);
const selected=process.argv.slice(6);
for(const name of selected)assert.ok(suites.has(name),'未知生存场景组。');
/** @type {string[]} */const failures=[];
await withSurvivalServer(process.argv.slice(2,6),async server=>{
  for(const [name,suite] of suites){
    if(selected.length&&!selected.includes(name))continue;
    try{
      await withPlayer(server,name,async client=>{
        const game=survivalGame(server,client,failures);
        await suite(game,name.endsWith('-unknown'));
      });
    }catch(error){
      failures.push(name);
      process.stderr.write(name+' '+(error instanceof Error?error.stack:String(error))+'\n');
    }
  }
},selected.length===0||selected.includes('events'));
assert.deepEqual(failures,[],'专服场景未通过。'+failures.join('、'));
