import assert from 'node:assert/strict';

/** @param {import('./survivalGame.js').SurvivalGame} g */
export async function testReading(g){
  /** @param {number} slot @param {number} [page] @param {string} [windowRef] */
  async function document(slot,page=1,windowRef){
    const result=await g.call('read_content',{intent:'document',slot,page,...(windowRef?{windowRef}:{})});
    assert.equal(result.outcome,'achieved');
    return result.data;
  }
  /** @param {string} source @param {number} [limit] */
  async function chat(source,limit=16){
    const result=await g.call('read_content',{intent:'chat',source,limit});
    assert.equal(result.outcome,'achieved');
    return result.data;
  }
  await g.scenario('公共聊天分别核对写出与本人回显，同一请求不会重复广播',async()=>{
    await g.reset();
    const wire={...g.wire};
    const args={intent:'send',channel:'public',message:'小麦 2 → 1 🌾',confirmEcho:true,timeoutMs:8000};
    const first=await g.call('send_chat',args,'chat-echo');
    assert.equal(first.outcome,'achieved',JSON.stringify(first));
    assert.deepEqual(first.data,{channel:'public',sentToServer:true,echo:'observed',reason:null,message:null});
    assert.deepEqual(await g.call('send_chat',args,'chat-echo'),first);
    const plain={intent:'send',message:'查看背包'};
    const sent=await g.call('send_chat',plain,'chat-write');
    assert.equal(sent.outcome,'achieved');
    assert.equal(sent.data.sentToServer,true);assert.equal(sent.data.echo,'not_requested');
    const messages=async()=>/** @type {any[]} */((await chat('player')).messages);
    await g.wait(async()=>(await messages()).some(row=>row.text===plain.message));
    const seen=await messages();
    for(const expected of [args.message,plain.message]){
      const matching=seen.filter(row=>row.text===expected);
      assert.equal(matching.length,1);assert.equal(matching[0].source,'player');
    }
    assert.deepEqual(g.wire,{...wire,chat:wire.chat+2});
  });

  await g.scenario('已发聊天在回显前到期，收到迟到原文也不改写原回执或再次广播',async()=>{
    await g.reset();
    const before={...g.wire},resume=g.holdAfter('chat');
    const args={intent:'send',message:'延后核对',confirmEcho:true,timeoutMs:1200},key='late-chat';
    try{
      const result=await g.unconfirmed('send_chat',args,key);
      assert.equal(result.data.sentToServer,true);assert.equal(result.data.echo,'unconfirmed');
      assert.equal(result.data.reason,'echoUnconfirmed');
      resume();
      const matches=async()=>/** @type {any[]} */((await chat('player')).messages).filter(row=>row.text===args.message);
      await g.wait(async()=>(await matches()).length===1);
      assert.deepEqual(await g.unconfirmed('send_chat',args,key),result);
      assert.equal((await matches()).length,1);assert.equal(g.wire.chat,before.chat+1);
    }finally{resume();}
  });
  await g.scenario('背包中的书与笔、成书和空页分别读回，正文不包含样式中的交互数据',async()=>{
    await g.reset();
    await g.set(9,'writable_book[minecraft:writable_book_content={pages:["第一页","第二页",""]}]',1);
    const page=JSON.stringify({text:'正文',extra:[{text:'末尾'}],clickEvent:{action:'suggest_command',value:'hidden-action'}});
    await g.set(10,'written_book[minecraft:written_book_content={title:"测试题名",author:"Writer",pages:[\''+page+'\']}]',1);
    await g.set(11,'bread',1);
    const before={...g.wire};
    const first=await document(9);
    assert.equal(first.text,'第一页');assert.equal(first.pageCount,3);assert.equal(first.hasNext,true);
    assert.equal((await document(9,2)).text,'第二页');
    assert.equal((await document(9,3)).text,'');
    assert.equal((await document(9,4)).status,'out_of_range');
    const signed=await document(10);
    assert.equal(signed.title,'测试题名');assert.equal(signed.author,'Writer');assert.equal(signed.hasNext,false);
    assert.equal(signed.text,'正文末尾');assert.doesNotMatch(JSON.stringify(signed),/hidden-action/);
    assert.equal((await document(11)).status,'not_book');
    assert.equal((await document(12)).status,'empty_slot');
    assert.equal(await g.stock('written_book'),1);
    assert.equal(await g.stock('writable_book'),1);
    assert.deepEqual(g.wire,before);
  });
  await g.scenario('自动取得指定箱槽书页，关窗换书后用原操作读取，确认释放后失效',async()=>{
    await g.reset();
    const target={x:8,y:17,z:10};
    await g.command('setblock 8 17 10 chest[facing=north]');
    await g.command('item replace block 8 17 10 container.2 with writable_book[writable_book_content={pages:["first","selected","last"]}] 1');
    await g.visibleBlock(8,17,10,'chest');
    const input={intent:'content',...target,slot:2,page:2};
    const before={...g.wire},key='page-from-chest';
    const ref=await g.start('access_object',input,key),result=await g.done(ref);
    assert.equal(result.outcome,'achieved',JSON.stringify(result));assert.equal(result.data.sentToServer,true);
    assert.equal(result.data.access,'closed');assert.equal(result.data.windowRef,null);assert.equal(result.data.contents,undefined);
    assert.equal(g.wire.place,before.place+1);assert.equal(g.wire.close,before.close+1);assert.equal(g.wire.click,before.click);
    assert.equal(await g.stock('writable_book'),0);
    assert.match(await g.command('data get block 8 17 10 Items'),/selected/);
    await g.command('item replace block 8 17 10 container.2 with bread 1');
    const after={...g.wire};
    const read=async()=>(await g.call('read_content',{intent:'document',operationRef:ref})).data;
    assert.equal(await g.start('access_object',input,key),ref);assert.equal((await g.recover(key)).ref,ref);
    const page=await read();assert.equal(page.operationRef,ref);assert.equal(page.slot,2);assert.equal(page.page,2);
    assert.equal(page.text,'selected');assert.equal(page.pageCount,3);assert.equal(page.hasNext,true);assert.equal(page.windowRef,null);
    await g.command('tp '+g.player+' 9.5 17 8.5 0 0');
    await g.wait(async()=>(await g.call('get_game_context',{intent:'player'})).data.player?.position?.x===9.5);
    assert.deepEqual(await read(),page);
    const released=await g.call('inspect_operations',{intent:'status',operationRef:ref,acknowledgeTerminal:true});
    assert.equal(released.data.acknowledged,true);await assert.rejects(read(),/OBSERVATION_UNAVAILABLE/);
    assert.deepEqual(g.wire,after);
  });
  await g.scenario('非书籍、页码越界和单箱背包段不提供书页，访问后各自关窗',async()=>{
    await g.reset();
    await g.command('setblock 8 17 10 chest[facing=north]');
    await g.command('item replace block 8 17 10 container.1 with writable_book[writable_book_content={pages:["only"]}] 1');
    await g.command('item replace block 8 17 10 container.2 with bread 1');
    await g.visibleBlock(8,17,10,'chest');
    await g.set(9,'writable_book[writable_book_content={pages:["own"]}]',1);
    for(const {slot,reason} of [{slot:1,reason:'bookPageMissing'},{slot:2,reason:'bookMissing'},{slot:27,reason:'bookSlotMissing'}]){
      const before={...g.wire};
      const ref=await g.start('access_object',{intent:'content',x:8,y:17,z:10,slot,page:2,fixedPosition:true});
      const result=await g.done(ref);
      assert.equal(result.outcome,'partial',JSON.stringify(result));assert.equal(result.data.reason,reason);
      assert.equal(result.data.access,'closed');assert.equal(result.data.sentToServer,true);
      assert.equal(g.wire.place,before.place+1);assert.equal(g.wire.close,before.close+1);assert.equal(g.wire.click,before.click);
      await assert.rejects(g.call('read_content',{intent:'document',operationRef:ref}),/OBSERVATION_UNAVAILABLE/);
    }
    assert.equal((await document(9)).text,'own');assert.equal(await g.stock('writable_book'),1);
  });
  await g.scenario('读取当前箱中书页不转移物品，关窗后不复用旧引用',async()=>{
    await g.reset();
    const target={x:8,y:17,z:10};
    await g.command('setblock 8 17 10 chest[facing=north]');
    await g.command('item replace block 8 17 10 container.0 with writable_book[writable_book_content={pages:["in chest"]}] 1');
    await g.visibleBlock(target.x,target.y,target.z,'chest');
    const opened=await g.done(await g.start('access_object',{intent:'open',...target}));
    assert.equal(opened.outcome,'achieved',JSON.stringify(opened));
    const windowRef=opened.data.windowRef,before={...g.wire};
    await g.wait(async()=>(await document(0,1,windowRef)).text==='in chest');
    assert.equal((await document(0)).status,'window_changed');
    assert.deepEqual(g.wire,before);
    assert.equal(await g.stock('writable_book'),0);
    assert.match(await g.command('data get block 8 17 10 Items'),/in chest/);
    assert.equal((await g.call('access_object',{intent:'close',windowRef})).outcome,'achieved');
    assert.equal((await document(0,1,windowRef)).status,'window_changed');
  });
  /** @param {'front'|'back'} [side] */
  async function text(side){
    const result=await g.call('read_content',{intent:'visible_text',x:8,y:17,z:10,...(side?{side}:{})});
    assert.equal(result.outcome,'achieved');
    return result.data;
  }
  /** @param {string} label */
  function face(label){
    const lines=[label,'',{text:'样式',extra:[{text:'正文'}],clickEvent:{action:'suggest_command',value:'hidden-sign-entry'}},'末尾'];
    return '{messages:['+lines.map(line=>JSON.stringify(JSON.stringify(line))).join(',')+']}';
  }
  const surfaces='{front_text:'+face('正面')+',back_text:'+face('背面')+',is_waxed:1b}';
  await g.scenario('告示牌只读眼前一侧，更新后不复用文字，遮挡和替换时不返回正文',async()=>{
    await g.reset();
    await g.command('setblock 8 17 10 oak_sign[rotation=8]'+surfaces);
    const before={...g.wire};
    await g.wait(async()=>(await text()).status==='observed');
    const first=await text('front');
    assert.deepEqual(first.lines,['正面','','样式正文','末尾']);
    assert.equal(first.side,'front');assert.equal(first.block,'minecraft:oak_sign');
    assert.doesNotMatch(JSON.stringify(first),/hidden-sign-entry|背面/);
    assert.equal((await text('back')).status,'not_visible');
    await g.command('data merge block 8 17 10 {front_text:'+face('更新')+'}');
    await g.wait(async()=>(await text()).lines?.[0]==='更新');
    await g.command('setblock 8 17 10 oak_sign[rotation=0]'+surfaces);
    await g.wait(async()=>(await text()).side==='back');
    assert.equal((await text('back')).lines[0],'背面');
    assert.equal((await text('front')).lines,null);
    try{
      await g.command('fill 8 17 9 8 19 9 stone');
      await g.wait(async()=>(await text()).status==='not_visible');
      assert.equal((await text()).lines,null);
    }finally{await g.command('fill 8 17 9 8 19 9 air');}
    await g.wait(async()=>(await text()).side==='back');
    await g.command('setblock 8 17 10 stone');
    await g.wait(async()=>(await text()).status==='not_sign');
    assert.equal((await text()).lines,null);
    assert.deepEqual(g.wire,before);
  });
  await g.scenario('墙上告示牌和悬挂式告示牌分别核对牌面类型、四行文字与正反面',async()=>{
    await g.reset();
    try{
      await g.command('setblock 8 17 11 stone');
      const before={...g.wire};
      for(const id of ['oak_wall_sign[facing=north]','birch_hanging_sign[rotation=8,attached=true]']){
        await g.command('setblock 8 17 10 '+id+surfaces);
        const block='minecraft:'+id.split('[')[0];
        try{await g.wait(async()=>(await text()).block===block);}
        catch(error){assert.fail(id+' '+JSON.stringify(await text())+' '+String(error));}
        assert.deepEqual((await text()).lines,['正面','','样式正文','末尾']);
        assert.equal((await text('back')).lines,null);
        assert.match(await g.command('data get block 8 17 10 front_text.messages'),/hidden-sign-entry/);
        if(id.startsWith('oak_wall_sign')){
          // 同格上方的支撑块遮住墙牌上沿，移走后才能完整读到。悬挂牌安装在该支撑块下方。
          await g.command('setblock 8 18 10 stone');
          await g.wait(async()=>(await text()).status==='not_visible');
          assert.equal((await text()).lines,null);
          await g.command('setblock 8 18 10 air');
          await g.wait(async()=>(await text()).block===block);
          await g.command('setblock 8 18 10 stone');
        }
      }
      assert.deepEqual(g.wire,before);
    }finally{
      await g.command('setblock 8 17 10 air');
      await g.command('setblock 8 17 11 air');
      await g.command('setblock 8 18 10 air');
    }
  });
  /** @param {string} screen @param {object} [fields] */
  async function panel(screen,fields={}){
    const response=await g.call('read_content',{intent:'visible_text',screen,...fields});
    assert.equal(response.outcome,'achieved');
    assert.equal(response.data.screen,screen);
    return response.data;
  }
  await g.scenario('当前名单只读已列出的游戏名称，计分侧栏只返回展示中的条目和实际格式',async()=>{
    await g.reset();
    const before={...g.wire};
    const list=await panel('players');
    assert.equal(list.status,'observed');
    assert.ok(list.lines.some(/** @param {any} row */row=>row.text===g.player),JSON.stringify(list));
    assert.doesNotMatch(JSON.stringify(list),/properties|uuid|latency|signature/i);
    assert.equal((await panel('scoreboard')).status,'not_displayed');
    await g.command('scoreboard objectives add cb_view dummy {"text":"采集进度"}');
    try{
      await g.command('scoreboard players set Apples cb_view 5');
      await g.command('scoreboard players set Pears cb_view 4');
      await g.command('scoreboard players set #Private cb_view 30');
      await g.command('scoreboard players display name Apples cb_view {"text":"苹果"}');
      await g.command('scoreboard players display numberformat Pears cb_view fixed {"text":"已收"}');
      assert.equal((await panel('scoreboard')).status,'not_displayed');
      await g.command('scoreboard objectives setdisplay sidebar cb_view');
      await g.wait(async()=>(await panel('scoreboard')).lines.length===3);
      const area=await panel('scoreboard',{limit:2});
      assert.equal(area.hasNext,true);assert.equal(area.truncated,true);
      assert.equal(area.lines[0].source,'heading');assert.equal(area.lines[0].text,'采集进度');
      assert.equal(area.lines[1].text,'苹果');assert.equal(area.lines[1].detail,'5');
      const more=await panel('scoreboard',{offset:2});
      assert.equal(more.lines.length,1);assert.equal(more.hasNext,false);
      assert.deepEqual([more.lines[0].text,more.lines[0].detail],['Pears','已收']);
      assert.doesNotMatch(JSON.stringify([area,more]),/Private|Apples|cb_view/);
      await g.command('scoreboard players reset Apples cb_view');
      await g.wait(async()=>(await panel('scoreboard')).lines.length===2);
      await g.command('scoreboard objectives setdisplay sidebar');
      await g.wait(async()=>(await panel('scoreboard')).status==='not_displayed');
      assert.equal((await panel('scoreboard')).lines.length,0);
      assert.deepEqual(g.wire,before);
    }finally{await g.command('scoreboard objectives remove cb_view');}
  });
  await g.scenario('自定义容器标题必须绑定当前菜单，关窗后不再显示旧名称',async()=>{
    await g.reset();
    const target={x:8,y:17,z:10};
    await g.command('setblock 8 17 10 chest[facing=north]{CustomName:\'{"text":"资料箱"}\'}');
    await g.visibleBlock(8,17,10,'chest');
    const open=await g.done(await g.start('access_object',{intent:'open',...target}));
    assert.equal(open.outcome,'achieved');
    const windowRef=open.data.windowRef,before={...g.wire};
    const caption=await panel('window',{windowRef});
    assert.equal(caption.status,'observed');
    assert.equal(caption.lines[0].text,'资料箱');assert.ok(caption.lines[0].ageMs>=0);
    assert.equal((await panel('window',{windowRef:'wrong'})).status,'window_changed');
    assert.deepEqual(g.wire,before);
    assert.equal((await g.call('access_object',{intent:'close',windowRef})).outcome,'achieved');
    const old=await panel('window',{windowRef});
    assert.equal(old.status,'window_changed');assert.deepEqual(old.lines,[]);
  });
  await g.scenario('聊天、标题和动作栏按实际来源与数量读取，不执行文字中的交互',async()=>{
    await g.reset();
    const before={...g.wire};
    const line={text:'系统正文',clickEvent:{action:'suggest_command',value:'hidden-chat-action'},extra:[{text:'一'}]};
    await g.command('tellraw '+g.player+' '+JSON.stringify(line));
    await g.command('tellraw '+g.player+' {"text":"系统正文二"}');
    await g.command('title '+g.player+' title {"text":"大标题"}');
    await g.command('title '+g.player+' subtitle {"text":"副标题"}');
    await g.command('title '+g.player+' actionbar {"text":"动作栏"}');
    await g.wait(async()=>(await chat('action_bar')).messages.at(-1)?.text==='动作栏');
    const system=await chat('system',2);
    assert.deepEqual(system.messages.map(/** @param {any} row */row=>row.text),['系统正文一','系统正文二']);
    assert.doesNotMatch(JSON.stringify(system),/hidden-chat-action/);
    assert.ok(system.messages[0].ageMs>=system.messages[1].ageMs);
    const one=await chat('system',1);
    assert.equal(one.truncated,true);assert.equal(one.messages[0].text,'系统正文二');
    const latest=await panel('messages',{source:'title',limit:1,lookbackMs:30000});
    assert.equal(latest.lines[0].text,'大标题');assert.equal(latest.lines[0].source,'title');
    assert.equal((await chat('title')).messages.at(-1)?.text,'大标题');
    assert.equal((await chat('subtitle')).messages.at(-1)?.text,'副标题');
    assert.deepEqual(g.wire,before);
  });
}
