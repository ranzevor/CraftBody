/** @typedef {Readonly<{slot:number,page?:number,windowRef?:string}>} DocumentRequest */
/** @typedef {Readonly<{slot:number,page:number,windowRef:string|null,book:string|null,
 * title:string|null,author:string|null,pageCount:number|null,hasNext:boolean|null,
 * operationRef?:string,text:string|null,truncated:boolean,status:'observed'|'unavailable'|'empty_slot'|'empty'|'not_book'|'out_of_range'|'window_changed'}>} DocumentResult */
const slot={type:'integer',minimum:0,maximum:32766};
const page={type:'integer',minimum:1,maximum:2147483647};
const reference={type:'string',minLength:1,maxLength:200};
export const bookSelection={slot:{...slot,maximum:53},page};
export const documentParameters={properties:{slot,page,windowRef:reference,operationRef:reference}};
const captured={properties:{operationRef:true},required:['operationRef']};
export const documentSlotRule={if:captured,then:{properties:{slot:false,page:false,windowRef:false}},
  else:{required:['slot'],properties:{slot:true},if:{properties:{windowRef:true},required:['windowRef']},
    else:{properties:{slot:{type:'integer',maximum:45}}}}};

const flag={type:'boolean'};
const books=['minecraft:writable_book','minecraft:written_book'];
/** @param {number} maxLength */
const text=maxLength=>({type:['string','null'],maxLength});
const absent={const:null};
export const documentResultSchema={type:'object',additionalProperties:false,
  properties:{slot,page,operationRef:reference,windowRef:{...text(200),minLength:1},book:{enum:[...books,null]},title:text(32),author:text(128),
    pageCount:{type:['integer','null'],minimum:0,maximum:2147483647},hasNext:{type:['boolean','null']},
    text:text(1024),truncated:flag,status:{enum:['observed','unavailable','empty_slot','empty','not_book','out_of_range','window_changed']}},
  required:['slot','page','windowRef','book','title','author','pageCount','hasNext','text','truncated','status'],
  allOf:[
    {if:captured,then:{properties:{windowRef:absent,slot:bookSelection.slot,status:{const:'observed'}}},
      else:{if:{properties:{windowRef:absent}},then:{properties:{slot:{type:'integer',maximum:45}}}}},
    {if:{properties:{status:{const:'observed'}}},then:{properties:{book:{enum:books},pageCount:page,hasNext:flag,text:{type:'string'}}},
      else:{properties:{text:absent}}},
    {if:{properties:{status:{const:'empty'}}},then:{properties:{book:{enum:books},pageCount:{const:0},hasNext:{const:false}}}},
    {if:{properties:{book:{const:'minecraft:writable_book'}}},then:{properties:{pageCount:{type:['integer','null'],maximum:100}}}},
    {if:{properties:{book:{const:'minecraft:written_book'}}},else:{properties:{title:absent,author:absent}}},
    {if:{properties:{book:absent}},then:{properties:{pageCount:absent,hasNext:absent,truncated:{const:false}}}},
    {if:{properties:{status:{enum:['empty_slot','not_book','window_changed']}}},then:{properties:{book:absent}}}
  ]};

/** @param {DocumentRequest} request @param {DocumentResult} result */
export function matchesDocument(request,result){
  return result.operationRef===undefined&&result.slot===request.slot&&result.page===(request.page??1)&&
    result.windowRef===(request.windowRef??null)&&consistentDocument(result);
}

/** @param {DocumentResult} result */
export function consistentDocument(result){
  if(result.book==='minecraft:writable_book'&&((result.pageCount??0)>100||(result.text?.length??0)>1024))return false;
  return (result.pageCount===null?result.hasNext===null:result.hasNext===(result.page<result.pageCount))&&
    (result.status!=='observed'||result.pageCount!==null&&result.page<=result.pageCount)&&
    (result.status!=='out_of_range'||result.pageCount===null||result.page>result.pageCount);
}

export const messageSources=Object.freeze(/** @type {const} */(['player','profileless','system','action_bar','title','subtitle']));
/** @typedef {typeof messageSources[number]} MessageSource */
/** @typedef {Readonly<{source?:MessageSource,limit?:number,lookbackMs?:number}>} ChatRequest */
/** @typedef {Readonly<{source:MessageSource,sender:string|null,ageMs:number,status:'observed'|'filtered'|'unavailable',text:string|null,truncated:boolean}>} PlayerMessage */
/** @typedef {Readonly<{messages:readonly PlayerMessage[],truncated:boolean}>} ChatResult */
export const historyAgeMs=900000;
export const historyCapacity=100;
export const chatParameters={properties:{
  source:{type:'string',enum:messageSources,minLength:5,maxLength:11},
  limit:{type:'integer',minimum:1,maximum:32},lookbackMs:{type:'integer',minimum:1,maximum:historyAgeMs}
}};
/** @param {'sender'|'detail'} name */
function messageAttribution(name){
  return [
    {if:{properties:{source:{enum:['player','profileless']}}},else:{properties:{[name]:absent}}},
    {if:{properties:{status:{const:'filtered'}}},then:{properties:{source:{const:'player'}}}}
  ];
}
export const chatResultSchema={type:'object',additionalProperties:false,required:['messages','truncated'],properties:{
  messages:{type:'array',maxItems:32,items:{type:'object',additionalProperties:false,
    properties:{source:{enum:messageSources},sender:text(64),ageMs:{type:'integer',minimum:0,maximum:historyAgeMs},
      status:{enum:['observed','filtered','unavailable']},text:text(512),truncated:flag},
    required:['source','sender','ageMs','status','text','truncated'],
    allOf:[
      {if:{properties:{status:{const:'observed'}}},then:{properties:{text:{type:'string'}}},else:{properties:{text:absent}}},
      ...messageAttribution('sender')
    ]}},truncated:flag
}};

/** @param {ChatRequest} input @param {ChatResult} result */
export function matchesHistory(input,result){
  return result.messages.length<=(input.limit??16)&&result.messages.every((row,i)=>
    (!input.source||row.source===input.source)&&row.ageMs<=(input.lookbackMs??historyAgeMs)&&
    (!i||row.ageMs<=result.messages[i-1].ageMs)&&(!row.truncated||result.truncated));
}

/** @typedef {'front'|'back'} SignSide */
/** @typedef {Readonly<import('./kernel.js').Position & {side?:SignSide}>} TextRequest */
/** @typedef {Readonly<{position:Readonly<import('./kernel.js').Position>,dimension:string|null,
 * status:'observed'|'not_sign'|'unavailable'|import('./block-observation.js').BlockObservationReason,
 * block:string|null,side:SignSide|null,lines:readonly string[]|null,truncated:boolean}>} TextResult */
export const signSide={type:'string',enum:['front','back'],minLength:4,maxLength:5};
const horizontal={type:'integer',minimum:-30000000,maximum:29999999};
export const visibleTextSchema={
  type:'object',additionalProperties:false,required:['position','dimension','status','block','side','lines','truncated'],
  properties:{
    position:{type:'object',additionalProperties:false,properties:{x:horizontal,y:{type:'integer',minimum:-2048,maximum:2047},z:horizontal},
      required:['x','y','z']},
    dimension:{...text(200),minLength:1},
    status:{enum:['observed','not_sign','unavailable','not_loaded','not_visible','not_synced','out_of_bounds','out_of_range','unsupported','expired']},
    block:{...text(80),pattern:'^minecraft:(?:oak|spruce|birch|jungle|acacia|dark_oak|cherry|mangrove|bamboo|crimson|warped)_(?:wall_)?(?:hanging_)?sign$'},
    side:{enum:['front','back',null]},lines:{type:['array','null'],minItems:4,maxItems:4,
      items:{type:'string',maxLength:90,pattern:'^[^\\u0000-\\u0008\\u000a-\\u001f\\u007f-\\u009f\\u00a7\\ud800-\\udfff\\u2028\\u2029]*$'}},
    truncated:flag
  },
  if:{properties:{status:{const:'observed'}}},
  then:{
    properties:{dimension:{type:'string'},block:{type:'string'},side:{type:'string'},lines:{type:'array'}},
    allOf:[
      {if:{properties:{block:{type:'string',pattern:'_wall_sign$'}}},then:{properties:{side:{const:'front'}}}},
      {if:{properties:{block:{type:'string',pattern:'_hanging_sign$'}}},then:{properties:{lines:{
        type:'array',items:{type:'string',maxLength:60}}}}}
    ]
  },
  else:{properties:{block:absent,side:absent,lines:absent,truncated:{const:false}}}
};

/** @param {TextRequest} request @param {TextResult} result @param {string|null} dimension */
export function matchesVisibleText(request,result,dimension){
  const p=result.position;
  return p.x===request.x&&p.y===request.y&&p.z===request.z&&
    (result.dimension===null||result.dimension===dimension)&&
    (result.status!=='observed'||(!request.side||result.side===request.side)&&
      !(result.side==='back'&&result.block?.endsWith('_wall_sign'))&&
      (!result.block?.endsWith('_hanging_sign')||result.lines?.every(line=>[...line].length<=60)));
}

/** @typedef {Readonly<{screen:'messages'|'players'|'scoreboard'|'window',windowRef?:string,
 * limit?:number,offset?:number,lookbackMs?:number,source?:MessageSource}>} ScreenRequest */
/** @typedef {Readonly<{source:MessageSource|'heading'|'entry'|'footer'|'caption',text:string|null,
 * detail:string|null,ageMs:number|null,status:PlayerMessage['status'],truncated:boolean}>} ScreenLine */
/** @typedef {Readonly<{screen:ScreenRequest['screen'],status:'observed'|'unavailable'|'not_displayed'|'window_changed',
 * windowRef:string|null,offset:number,lines:readonly ScreenLine[],hasNext:boolean,truncated:boolean}>} ScreenResult */

const screens=['messages','players','scoreboard','window'];
const offset={type:'integer',minimum:0,maximum:81};
export const screenParameters={screen:{type:'string',enum:screens,minLength:6,maxLength:10},
  ...chatParameters.properties,windowRef:documentParameters.properties.windowRef,offset};
const noPosition={x:false,y:false,z:false,side:false};
export const textInputs={
  oneOf:[
    {properties:{x:true,y:true,z:true,screen:false,windowRef:false,source:false,lookbackMs:false,offset:false,limit:false},required:['x','y','z']},
    {properties:{...noPosition,screen:{const:'messages'},windowRef:false,offset:false},required:['screen']},
    {properties:{...noPosition,screen:{enum:['players','scoreboard']},windowRef:false,source:false,lookbackMs:false},required:['screen']},
    {properties:{...noPosition,screen:{const:'window'},windowRef:true,source:false,lookbackMs:false,offset:false,limit:false},
      required:['screen','windowRef']}
  ]
};
const firstPage={offset:{const:0},hasNext:{const:false}};
/** @param {string[]} sources @param {number} maxItems */
function screenLabels(sources,maxItems){
  return {type:'array',maxItems,items:{type:'object',
    properties:{source:{enum:sources},status:{enum:['observed','unavailable']}},
    if:{properties:{source:{const:'entry'},status:{const:'observed'}}},else:{properties:{detail:absent}}
  }};
}
export const screenResultSchema={
  type:'object',additionalProperties:false,required:['screen','windowRef','offset','status','lines','hasNext','truncated'],
  properties:{
    screen:{enum:screens},windowRef:{...text(200),minLength:1},offset,
    status:{enum:['observed','unavailable','not_displayed','window_changed']},
    lines:{type:'array',maxItems:32,items:{
      type:'object',additionalProperties:false,required:['source','text','detail','ageMs','status','truncated'],
      properties:{source:{enum:[...messageSources,'heading','entry','footer','caption']},text:text(512),detail:text(128),
        ageMs:{type:'integer',minimum:0,maximum:Number.MAX_SAFE_INTEGER},
        status:{enum:['observed','filtered','unavailable']},truncated:flag},
      if:{properties:{status:{const:'observed'}}},then:{properties:{text:{type:'string'}}},else:{properties:{text:absent}}
    }},hasNext:flag,truncated:flag
  },
  allOf:[
    {if:{properties:{screen:{const:'window'}}},then:{
      properties:{...firstPage,windowRef:{type:'string'},lines:screenLabels(['caption'],1)},
      if:{properties:{status:{const:'observed'}}},then:{properties:{lines:{type:'array',minItems:1}}}
    },else:{properties:{windowRef:absent,status:{not:{const:'window_changed'}}}}},
    {if:{properties:{screen:{const:'messages'}}},then:{properties:{...firstPage,lines:{type:'array',items:{
      type:'object',properties:{source:{enum:messageSources},ageMs:{type:'integer',maximum:historyAgeMs},detail:text(64)},
      allOf:messageAttribution('detail')
    }}}}},
    {if:{properties:{screen:{const:'players'}}},then:{properties:{lines:screenLabels(['heading','entry','footer'],32)}}},
    {if:{properties:{screen:{const:'scoreboard'}}},then:{properties:{lines:screenLabels(['heading','entry'],16)}},
      else:{properties:{status:{not:{const:'not_displayed'}}}}},
    {if:{properties:{status:{const:'observed'}}},else:{properties:{lines:{type:'array',maxItems:0},hasNext:{const:false}}}}
  ]
};

/** @param {ScreenRequest} input @param {ScreenResult} value */
export function matchesScreen(input,value){
  if(value.screen!==input.screen||value.windowRef!==(input.windowRef??null)||value.offset!==(input.offset??0)||
    value.lines.length>(input.limit??16)||value.lines.some(row=>row.truncated&&!value.truncated)||
    value.status==='not_displayed'&&value.screen!=='scoreboard'||
    value.hasNext&&(!value.lines.length||!value.truncated||value.offset+value.lines.length>81))return false;
  if(input.screen==='messages'){
    const messages=[];
    for(const row of value.lines){
      if(!messageSources.some(name=>name===row.source)||row.ageMs===null||
        row.status==='filtered'&&row.source!=='player'||
        row.detail!==null&&(!['player','profileless'].includes(row.source)||[...row.detail].length>64))return false;
      messages.push({source:/** @type {MessageSource} */(row.source),sender:row.detail,text:row.text,
        ageMs:row.ageMs,status:row.status,truncated:row.truncated});
    }
    return !value.hasNext&&matchesHistory(input,{messages,truncated:value.truncated});
  }
  if(value.lines.some(row=>row.ageMs===null||row.status==='filtered'||
    row.detail!==null&&(row.source!=='entry'||row.status!=='observed')))return false;
  if(input.screen==='window')return !value.hasNext&&value.lines.length===(value.status==='observed'?1:0)&&
    value.lines.every(row=>row.source==='caption');
  const end=value.offset+value.lines.length;
  if(input.screen==='scoreboard'&&value.status==='observed'){
    if(value.offset===0&&value.lines[0]?.source!=='heading')return false;
    if(value.lines.length&&(end>16||value.hasNext&&end===16))return false;
  }
  return value.lines.every((row,i)=>row.source==='entry'&&value.offset+i<81||row.source==='heading'&&value.offset+i===0||
    input.screen==='players'&&row.source==='footer'&&i===value.lines.length-1&&!value.hasNext);
}
