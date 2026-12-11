import {createWirePreflight} from '../../src/adapters/minecraft/wirePreflight.js';
/** 1.21.1仅本测试零差量/两removal/max addition Slot包描述符；不用于未知组件的协议等价声明。 */
/** @param {{customName?:boolean}} [options] */
export function inventoryWireFixture(options={}){
 const types={
  Slot:['container',[{name:'itemCount',type:'varint'},{anon:true,type:['switch',{compareTo:'itemCount',fields:{0:'void'},default:['container',[
   {name:'itemId',type:'varint'},{name:'addedComponentCount',type:'varint'},{name:'removedComponentCount',type:'varint'},
   {name:'components',type:['array',{count:'addedComponentCount',type:'SlotComponent'}]},
   {name:'removeComponents',type:['array',{count:'removedComponentCount',type:['container',[{name:'type',type:'SlotComponentType'}]]}]}]]}]}]],SlotComponent:['container',[{name:'type',type:['mapper',{type:'varint',mappings:{1:'max_stack_size',...(options.customName?{5:'custom_name'}:{})},rejectUnknown:true,unknownErrorCode:'unsupportedFixtureAddition'}]},{name:'data',type:['switch',{compareTo:'type',fields:{max_stack_size:'varint',...(options.customName?{custom_name:'anonymousNbt'}:{})}}]}]],SlotComponentType:['mapper',{type:'varint',mappings:{1:'max_stack_size',5:'custom_name'}}],
  packet_window_items:['container',[{name:'windowId',type:'u8'},{name:'stateId',type:'varint'},{name:'items',type:['array',{countType:'varint',type:'Slot'}]},{name:'carriedItem',type:'Slot'}]],
  packet_set_slot:['container',[{name:'windowId',type:'u8'},{name:'stateId',type:'varint'},{name:'slot',type:'i16'},{name:'item',type:'Slot'}]],
  packet:['container',[{name:'name',type:['mapper',{type:'varint',mappings:{'0x13':'window_items','0x15':'set_slot'}}]},{name:'params',type:['switch',{compareTo:'name',fields:{window_items:'packet_window_items',set_slot:'packet_set_slot'}}]}]]
 };
 const parser=createWirePreflight({types,root:'packet',materialize:true});
 return {data:{version:{minecraftVersion:'1.21.1',version:767,dataVersion:3955},protocol:{types:{},play:{toClient:{types}}}},
  createDeserializer:()=>({parsePacketBuffer:(/** @type {Buffer} */body)=>{const value=parser.validate(body);return {data:value.value,metadata:{size:value.size}};},destroy:()=>{}})};
}
