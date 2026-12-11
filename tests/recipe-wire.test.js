import test from 'node:test';
import assert from 'node:assert/strict';
import { createPacketBoundary, PacketBoundaryError } from '../src/adapters/minecraft/packetBoundary.js';
import { minecraftProtocolData } from '../src/adapters/minecraft/protocolData.js';

const serializers = [
  'crafting_shaped', 'crafting_shapeless', 'crafting_special_armordye',
  'crafting_special_bookcloning', 'crafting_special_mapcloning', 'crafting_special_mapextending',
  'crafting_special_firework_rocket', 'crafting_special_firework_star', 'crafting_special_firework_star_fade',
  'crafting_special_tippedarrow', 'crafting_special_bannerduplicate', 'crafting_special_shielddecoration',
  'crafting_special_shulkerboxcoloring', 'crafting_special_suspiciousstew', 'crafting_special_repairitem',
  'smelting', 'blasting', 'smoking', 'campfire_cooking', 'stonecutting',
  'smithing_transform', 'smithing_trim', 'crafting_decorated_pot'
];
const item = Buffer.from([1, 1, 0, 0]);
const ingredient = Buffer.concat([Buffer.from([1]), item]);

/** @param {number} id */
function recipeData(id) {
  if (id === 0) return Buffer.concat([Buffer.from([0, 0, 1, 1]), ingredient, item, Buffer.from([1])]);
  if (id === 1) return Buffer.concat([Buffer.from([0, 0, 1]), ingredient, item]);
  if (id >= 15 && id <= 18) return Buffer.concat([Buffer.from([0, 0]), ingredient, item, Buffer.alloc(4), Buffer.from([200, 1])]);
  if (id === 19) return Buffer.concat([Buffer.from([0]), ingredient, item]);
  if (id === 20) return Buffer.concat([ingredient, ingredient, ingredient, item]);
  if (id === 21) return Buffer.concat([ingredient, ingredient, ingredient]);
  return Buffer.from([0]);
}

/** @param {number} id */
function recipePacket(id) {
  const name = Buffer.from('minecraft:recipe_' + id);
  return Buffer.concat([Buffer.from([119, 1, name.length]), name, Buffer.from([id]), recipeData(id)]);
}

test('正常包体入口按原生23项配方序号读写，覆盖特殊配方与各类结果布局', t => {
  const boundary = createPacketBoundary({ state: 'play', direction: 'toClient', data: minecraftProtocolData });
  t.after(() => boundary.dispose());
  for (const [id, name] of serializers.entries()) {
    const wire = recipePacket(id);
    const decoded = boundary.decode(wire);
    assert.equal(decoded.data.name, 'declare_recipes');
    assert.equal(decoded.data.params.recipes[0].type, 'minecraft:' + name, 'serializer ' + id);
    assert.deepEqual(boundary.encode(decoded.data), wire, 'wire ' + id);
  }
});

test('未知配方序号与截断结果拒绝，合法空配方列表仍可读取', t => {
  const boundary = createPacketBoundary({ state: 'play', direction: 'toClient', data: minecraftProtocolData });
  t.after(() => boundary.dispose());
  for (const wire of [recipePacket(23), recipePacket(15).subarray(0, -1)]) {
    assert.throws(() => boundary.decode(wire), error => error instanceof PacketBoundaryError && error.code === 'fieldPreflight');
  }
  assert.deepEqual(boundary.decode(Buffer.from([119, 0])).data.params.recipes, []);
  assert.throws(() => boundary.encode({ name: 'declare_recipes', params: { recipes: [{
    name: 'minecraft:removed_recipe', type: 'minecraft:crafting_special_banneraddpattern', data: { category: 0 }
  }] } }), error => error instanceof PacketBoundaryError);
});

test('配方列举的原料与静态结果都需要非空物品，网格空位和容器组件内部的空槽仍然合法',t=>{
  const boundary=createPacketBoundary({state:'play',direction:'toClient',data:minecraftProtocolData});
  t.after(()=>boundary.dispose());
  const name=Buffer.from('minecraft:test'),head=Buffer.concat([Buffer.from([119,1,name.length]),name,Buffer.from([0,0,0,1,1])]);
  const raw=(/** @type {Buffer} */ ingredients,/** @type {Buffer} */ result)=>Buffer.concat([head,ingredients,result,Buffer.from([1])]);
  const empty=Buffer.from([0]),positiveAir=Buffer.from([1,0,0,0]),nonPositive=Buffer.from([0xff,0xff,0xff,0xff,0x0f]);
  for(const absent of [empty,positiveAir,nonPositive]){
    for(const bytes of [raw(Buffer.concat([Buffer.from([1]),absent]),item),raw(ingredient,absent)]){
      assert.throws(()=>boundary.decode(bytes),error=>error instanceof PacketBoundaryError&&error.code==='fieldPreflight'&&
        /** @type {any} */(error.cause)?.code==='invalidRecipeItem');
    }
  }
  const containerItem=Buffer.from([1,1,1,0,52,1,0]);
  const legal=raw(empty,containerItem),decoded=boundary.decode(legal);
  const data=decoded.data.params.recipes[0].data;
  assert.deepEqual(data.ingredients,[[[]]]);
  assert.deepEqual(data.result.components[0].data.contents,[{itemCount:0}]);
  assert.deepEqual(boundary.encode(decoded.data),legal);
  for(const field of ['ingredient','result']){
    const packet=structuredClone(decoded.data),recipe=packet.params.recipes[0].data;
    if(field==='ingredient')recipe.ingredients=[[[{itemCount:0}]]];else recipe.result={itemCount:0};
    assert.throws(()=>boundary.encode(packet),error=>error instanceof PacketBoundaryError&&
      /** @type {any} */(error.cause)?.code==='invalidRecipeItem');
  }
});

test('完整配方预检绕过入站候选并拒绝出站候选改写产量',t=>{
  const original=createPacketBoundary({state:'play',direction:'toClient',data:minecraftProtocolData});
  let attempted=0;
  const inbound=createPacketBoundary({state:'play',direction:'toClient',data:minecraftProtocolData,
    createDeserializer:()=>({destroy(){},parsePacketBuffer(){attempted++;throw new Error('候选不应消费配方。');}})});
  const outbound=createPacketBoundary({state:'play',direction:'toClient',data:minecraftProtocolData,
    createSerializer:()=>({destroy(){},createPacketBuffer(packet){
      const altered=structuredClone(packet);altered.params.recipes[0].data.result.itemCount=2;
      return original.encode(altered);
    }})});
  t.after(()=>{outbound.dispose();inbound.dispose();original.dispose();});
  const wire=recipePacket(15),decoded=inbound.decode(wire);
  assert.equal(attempted,0);assert.equal(decoded.data.params.recipes[0].data.result.itemCount,1);
  assert.throws(()=>outbound.encode(decoded.data),error=>error instanceof PacketBoundaryError&&error.code==='packetParameterMismatch');
  assert.deepEqual(original.encode(decoded.data),wire);
});
