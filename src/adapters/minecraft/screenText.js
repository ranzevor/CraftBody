import { createComponentDecodeBudget } from './componentDecodeBudget.js';
import { createComponentDomainOps } from './componentDomainOps.js';
import { decodeComponentStyle } from './componentStyle.js';
import { literalGameText, nbtGameText, plainGameText, readableStyle } from './gameText.js';
import { requireProtocolPacketReceipt } from './protocolLifecycle.js';

/** @typedef {import('../../contracts/player-content.js').ScreenRequest} Request */
/** @typedef {import('../../contracts/player-content.js').ScreenResult} Result */
/** @typedef {import('../../contracts/player-content.js').ScreenLine} Line */
/** @typedef {import('../../contracts/inventory-window.js').WindowSnapshot['window']} Window */
/** @typedef {ReturnType<typeof literalGameText>} Text */
/** @typedef {Readonly<{value:Text,received:number}>} Label */
/** @typedef {{name:string,listed:boolean,display:Label|undefined,mode:number|null,received:number}} Player */
/** @typedef {{color:number,prefix:Text,suffix:Text,received:number}} Team */
/** @typedef {{value:number,display:Text|undefined,format:Format,received:number}} Score */
/** @typedef {{title:Text,hearts:boolean,format:Format,scores:Map<string,Score>,received:number,incomplete:boolean}} Objective */
/** @typedef {'decimal'|'blank'|Text|undefined} Format */
const players=['player_info','player_remove','playerlist_header'];
export const screenPackets=new Set([...players,'scoreboard_display_objective','scoreboard_objective','scoreboard_score','reset_score','teams']);
const consumed=new WeakSet();
const blank=Object.freeze({text:'',truncated:false});

/** 0 为明确的空白格式，不能回退为分数。自定义显示组件失败时也不能暴露原始数字。
 * @param {number|null|undefined} id @param {unknown} styling @returns {Format} */
function format(id,styling){
  if(id==null)return undefined;
  if(id===0)return 'blank';
  if(id===2)return nbtGameText(styling,128);
  if(id!==1)return null;
  try{
    const ops=createComponentDomainOps('nbt',styling,createComponentDecodeBudget());
    return readableStyle(decodeComponentStyle(ops,ops.root))?'decimal':null;
  }catch{return null;}
}

/** 只在实际采用目标格式时计入目标的接收时间。
 * @param {Score|undefined} score @param {Objective|undefined} objective @returns {Label|undefined} */
function points(score,objective){
  if(!score||!objective)return undefined;
  const rule=score.format===undefined?objective.format:score.format;
  const received=score.format===undefined&&objective.format!==undefined?
    Math.max(score.received,objective.received):score.received;
  const value=rule===undefined||rule==='decimal'?plainGameText(String(score.value),128):rule==='blank'?blank:rule;
  return {received,value};
}

/** 队伍片段若有截断，只能给出连续的开头。后面的文字不能跨过缺口继续拼接。
 * @param {Team|undefined} team @param {Label} display @returns {Label} */
function decorate(team,display){
  if(!team)return display;
  const {prefix,suffix}=team;
  if(!prefix||!suffix||!display.value)return {value:null,received:Math.max(team.received,display.received)};
  if(prefix.truncated)return {value:prefix,received:team.received};
  if(!prefix.text&&!suffix.text)return display;
  const text=plainGameText(prefix.text+display.value.text+(display.value.truncated?'':suffix.text),512);
  return {value:text&&{text:text.text,truncated:text.truncated||display.value.truncated||suffix.truncated},
    received:Math.max(team.received,display.received)};
}

/** @param {number} now @param {Line['source']} source @param {Label} display @param {Label} [detail] @returns {Line} */
function line(now,source,display,detail){
  const readable=display.value!==null&&detail?.value!==null;
  const received=Math.max(display.received,detail?.received??0);
  return {source,text:readable?display.value.text:null,detail:readable?detail?.value?.text??null:null,
    status:readable?'observed':'unavailable',ageMs:Math.max(0,Math.floor(now-received)),
    truncated:!!(display.value?.truncated||detail?.value?.truncated)};
}

/** @param {Request} input @param {Result['status']} status @param {readonly Line[]} [rows] @param {boolean} [truncated] @returns {Result} */
function result(input,status,rows=[],truncated=false){
  const {screen,windowRef,offset=0,limit=16}=input;
  const lines=[];
  let bytes=0;
  for(const row of rows.slice(offset,offset+limit)){
    bytes+=Buffer.byteLength(JSON.stringify(row))+1;
    if(bytes>4800&&lines.length)break;
    lines.push(row);truncated||=row.truncated;
  }
  const hasNext=screen!=='messages'&&offset+lines.length<rows.length;
  return {screen,status,windowRef:windowRef??null,offset,lines,hasNext,truncated:hasNext||truncated};
}

/** 仅保留显示需要的字段。服务器重配或离开时清空玩家名单、计分项、队伍和窗口来源。
 * @param {Pick<import('../../contracts/kernel.js').ClockPort,'nowMonoMs'>} clock
 * @param {ReturnType<typeof import('./messageHistory.js').createMessageHistory>['read']} readMessages */
export function createScreenText(clock,readMessages){
  /** @type {Map<string,Player>} */const roster=new Map();
  /** @type {Map<string,Objective>} */const goals=new Map();
  /** @type {Map<number,string|null>} */const slots=new Map();
  /** @type {Map<string,Team>} */const teams=new Map();
  /** @type {Map<string,string>} */const membership=new Map();
  /** @type {Label|null} */let header=null;
  /** @type {Label|null} */let footer=null;
  /** @type {{ref:string,received:number}|null} */let caption=null;
  /** @type {Set<string|null>} */const omittedPlayers=new Set();
  /** @type {Set<string|null>} */const incompleteTeams=new Set();
  let scores=0,sequence=0,boardUnavailable=false;

  function clear(){
    roster.clear();goals.clear();slots.clear();teams.clear();membership.clear();
    omittedPlayers.clear();incompleteTeams.clear();
    header=null;footer=null;caption=null;scores=0;boardUnavailable=false;
  }
  /** @param {Window} menu */
  function opened(menu){
    caption=menu?{ref:menu.windowRef,received:clock.nowMonoMs()}:null;
  }
  /** @param {string} owner */
  function teamOf(owner){return teams.get(membership.get(owner)??'');}
  /** @param {number} slot */
  function goalAt(slot){
    const id=slots.get(slot);
    return id===null?null:id===undefined?undefined:goals.get(id);
  }
  /** @param {string} id */
  function removeGoal(id){
    const goal=goals.get(id);
    if(goal){scores-=goal.scores.size;goals.delete(id);}
    for(const [index,value] of slots)if(value===id)slots.delete(index);
  }
  /** @param {string} name */
  function removeTeam(name){
    teams.delete(name);incompleteTeams.delete(name);
    for(const [owner,value] of membership)if(value===name)membership.delete(owner);
  }
  /** 未能保留的档案和队伍仅跟踪有限的来源名。收到相应删除或完整替换后才能恢复；
   * 连来源也无法确认时，要等下次完整配置。
   * @param {Set<string|null>} missing @param {string} id @param {number} limit */
  function omit(missing,id,limit){
    if(!missing.has(id))missing.add(missing.size<limit?id:null);
  }
  /** @param {string} name @param {any} data @param {number} received */
  function update(name,data,received){
    switch(name){
      case 'player_info': {
        const flags=data.action;
        for(const change of data.data){
          const id=change.uuid.toLowerCase();
          if(flags.add_player){
            const profile=change.player.name;
            if(!profile.length||profile.length>16||!roster.has(id)&&roster.size>=4096){
              roster.delete(id);omit(omittedPlayers,id,4096);continue;
            }
            omittedPlayers.delete(id);
            roster.set(id,{name:profile,listed:false,display:undefined,mode:null,received});
          }
          const player=roster.get(id);
          if(!player)continue;
          if(flags.update_game_mode)player.mode=change.gamemode;
          if(flags.update_listed)player.listed=change.listed===1;
          if(flags.update_display_name)player.display=change.displayName==null?undefined:
            {value:nbtGameText(change.displayName,512),received};
        }
        return;
      }
      case 'player_remove':
        for(const uuid of data.players){
          const id=uuid.toLowerCase();roster.delete(id);omittedPlayers.delete(id);
        }
        return;
      case 'playerlist_header':
        header={value:nbtGameText(data.header,512),received};
        footer={value:nbtGameText(data.footer,512),received};
        return;
      case 'teams':{
        const id=data.team,mode=data.mode;
        if(!id.length||id.length>128){incompleteTeams.add(null);return;}
        if(mode===1){removeTeam(id);return;}
        if(mode===0)removeTeam(id);
        else if(!teams.has(id)&&!incompleteTeams.has(id))return;
        if(mode===0||mode===2){
          if(!teams.has(id)&&teams.size>=512)omit(incompleteTeams,id,512);
          else teams.set(id,{color:data.formatting,prefix:nbtGameText(data.prefix,128),suffix:nbtGameText(data.suffix,128),received});
        }
        if(mode===0||mode===3||mode===4){
          for(const owner of data.players){
            if(!owner.length||owner.length>128)continue;
            if(mode===4){if(membership.get(owner)===id)membership.delete(owner);}
            else if(!teams.has(id))membership.delete(owner);
            else if(!membership.has(owner)&&membership.size>=4096)omit(incompleteTeams,id,512);
            else membership.set(owner,id);
          }
        }
        return;
      }
      case 'scoreboard_objective':{
        const id=data.name;
        if(!id.length||id.length>128)return;
        if(data.action===1){removeGoal(id);return;}
        if(data.action!==0&&data.action!==2)return;
        const prior=goals.get(id);
        if(data.action===2&&!prior)return;
        if(!prior&&goals.size>=128)return;
        if(data.action===0&&prior)removeGoal(id);
        goals.set(id,{title:nbtGameText(data.displayText,512),hearts:data.type===1,
          format:format(data.number_format,data.styling),scores:data.action===2&&prior?prior.scores:new Map(),
          received,incomplete:data.action===2&&!!prior?.incomplete});
        return;
      }
      case 'scoreboard_display_objective':
        if(data.position<0||data.position>18)return;
        if(data.name==='')slots.delete(data.position);
        else if(goals.has(data.name))slots.set(data.position,data.name);
        else slots.set(data.position,null);
        return;
      case 'scoreboard_score':{
        const goal=goals.get(data.scoreName);
        const id=data.itemName;
        if(!goal||goal.incomplete||id.startsWith('#'))return;
        if(!id.length||id.length>128||!goal.scores.has(id)&&scores>=4096){
          // 丢失可见分数会改变整个榜的名次。只使这个目标失效，不清空其他界面。
          scores-=goal.scores.size;goal.scores.clear();goal.incomplete=true;return;
        }
        if(!goal.scores.has(id))scores++;
        goal.scores.set(id,{value:data.value,display:data.display_name==null?undefined:nbtGameText(data.display_name,512),
          format:format(data.number_format,data.styling),received});
        return;
      }
      case 'reset_score':
        for(const [id,goal] of goals)
          if((data.objective_name==null||id===data.objective_name)&&goal.scores.delete(data.entity_name))scores--;
    }
  }

  /** @param {import('./protocolLifecycle.js').IncomingPacket} packet
   * @param {import('./protocolLifecycle.js').PacketStamp} stamp @param {number} receivedSequence */
  function receive(packet,stamp,receivedSequence){
    const receipt=requireProtocolPacketReceipt(packet,stamp);
    if(packet.state!=='play'||packet.direction!=='toClient'||receipt.sequence!==receivedSequence||
      receivedSequence<=sequence||consumed.has(stamp)||!screenPackets.has(packet.data.name))
      throw new TypeError('界面文字必须来自本连接尚未处理的游戏包。');
    consumed.add(stamp);sequence=receivedSequence;
    try{update(packet.data.name,packet.data.params,clock.nowMonoMs());}
    catch{
      if(players.includes(packet.data.name))omittedPlayers.add(null);
      else if(packet.data.name==='teams')incompleteTeams.add(null);
      else boardUnavailable=true;
    }
  }
  /** @param {Request} input @param {string} username @param {number} now */
  function board(input,username,now){
    if(boardUnavailable||incompleteTeams.size)return result(input,'unavailable');
    const color=teamOf(username)?.color;
    const side=color!==undefined&&color>=0&&color<=15?goalAt(3+color):undefined;
    const goal=side===undefined?goalAt(1):side;
    if(goal===null||goal?.incomplete)return result(input,'unavailable');
    if(!goal)return result(input,'not_displayed');
    const rows=[line(now,'heading',{value:goal.title,received:goal.received})];
    const entries=[...goal.scores.entries()].filter(([owner])=>!owner.startsWith('#'));
    entries.sort(([a,x],[b,y])=>y.value-x.value||a.toLowerCase().localeCompare(b.toLowerCase(),'en'));
    for(const [owner,score] of entries.slice(0,15)){
      const team=teamOf(owner);
      const label=score.display===undefined?plainGameText(owner,128):score.display;
      rows.push(line(now,'entry',decorate(team,{value:label,received:score.received}),points(score,goal)));
    }
    return result(input,'observed',rows,entries.length>15);
  }
  /** @param {Request} input @param {number} now */
  function playerList(input,now){
    const objective=goalAt(0);
    if(omittedPlayers.size||incompleteTeams.size||objective===null||objective?.incomplete||boardUnavailable&&objective)
      return result(input,'unavailable');
    /** @type {Line[]} */const rows=[];
    if(header&&header.value?.text!=='')rows.push(line(now,'heading',header));
    const shown=[...roster.values()].filter(row=>row.listed);
    shown.sort((a,b)=>Number(a.mode===3)-Number(b.mode===3)||
      (membership.get(a.name)??'').localeCompare(membership.get(b.name)??'','en')||
      a.name.toLowerCase().localeCompare(b.name.toLowerCase(),'en'));
    for(const player of shown.slice(0,80)){
      const team=teamOf(player.name),score=objective?.scores.get(player.name);
      const name=player.display??decorate(team,{value:plainGameText(player.name,16),received:player.received});
      const detail=player.mode===3||objective?.hearts?undefined:points(score,objective);
      rows.push(line(now,'entry',name,detail));
    }
    if(footer&&footer.value?.text!=='')rows.push(line(now,'footer',footer));
    return result(input,'observed',rows,shown.length>80);
  }
  /** @param {Request} input @param {string} username @param {Window} menu @returns {Result} */
  function read(input,username,menu){
    const now=clock.nowMonoMs();
    if(input.screen==='messages'){
      const page=readMessages(input);
      return result(input,'observed',page.messages.map(({sender,...entry})=>({...entry,detail:sender})),page.truncated);
    }
    if(input.screen==='window'){
      if(!menu||menu.windowRef!==input.windowRef)return result(input,'window_changed');
      if(!caption||caption.ref!==menu.windowRef||!menu.title)return result(input,'unavailable');
      return result(input,'observed',[line(now,'caption',{value:literalGameText(menu.title,512),received:caption.received})]);
    }
    return input.screen==='players'?playerList(input,now):board(input,username,now);
  }
  return Object.freeze({receive,read,clear,opened});
}
