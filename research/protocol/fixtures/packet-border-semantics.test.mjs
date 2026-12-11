import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import protocol from 'minecraft-protocol';
import minecraftData from 'minecraft-data';
import { createPacketBoundary } from '../../../src/adapters/minecraft/packetBoundary.js';

const data=minecraftData('1.21.1');
const reference=JSON.parse(readFileSync(new URL('../../../tests/fixtures/world-border-java-1.21.1.json',import.meta.url),'utf8'));

test('固定公开目录的边界VarInt缺陷与48个官方VarLong包体，项目边界读写保真',()=>{
  const before=JSON.stringify(data.protocol),types=data.protocol.play.toClient.types,mappings=types.packet[1][0].type[1].mappings;
  assert.equal(types.packet_initialize_world_border[1][4].type,'varint');
  assert.equal(types.packet_world_border_lerp_size[1][2].type,'varint');
  const parser=protocol.createDeserializer({state:'play',version:'1.21.1',isServer:false,noErrorLogging:true});
  const serializer=protocol.createSerializer({state:'play',version:'1.21.1',isServer:true});
  const own=createPacketBoundary({data,state:'play',direction:'toClient',createDeserializer:protocol.createDeserializer});
  let packets=0,large=0;
  try {
    for(const row of reference)for(const name of ['initialize_world_border','world_border_lerp_size']) {
      const id=Number(Object.entries(mappings).find(([,value])=>value===name)[0]);assert.ok(id<128);
      const hex=name==='initialize_world_border'?row.initializeHex:row.lerpHex;
      const body=Buffer.concat([Buffer.from([id]),Buffer.from(hex,'hex')]),packet=own.decode(body);
      assert.equal(packet.data.params.speed,BigInt(row.samples[0].beforeTick.remainingMs));
      assert.deepEqual(own.encode(packet.data),body);
      assert.throws(()=>serializer.createPacketBuffer(structuredClone(packet.data)),TypeError);
      if(packet.data.params.speed>2147483647n) {
        let parsed=null;
        try{parsed=parser.parsePacketBuffer(body);}catch(error){assert.ok(error instanceof Error);}
        if(parsed)assert.ok(parsed.metadata.size!==body.length||BigInt(parsed.data.params.speed)!==packet.data.params.speed);
        large++;
      }
      packets++;
    }
    assert.equal(packets,48);assert.ok(large>0);assert.equal(JSON.stringify(data.protocol),before);
  } finally {own.dispose();parser.destroy();serializer.destroy();}
});
