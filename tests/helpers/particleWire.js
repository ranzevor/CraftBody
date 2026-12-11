const names=["angry_villager","block","block_marker","bubble","cloud","crit","damage_indicator","dragon_breath","dripping_lava","falling_lava","landing_lava","dripping_water","falling_water","dust","dust_color_transition","effect","elder_guardian","enchanted_hit","enchant","end_rod","entity_effect","explosion_emitter","explosion","gust","small_gust","gust_emitter_large","gust_emitter_small","sonic_boom","falling_dust","firework","fishing","flame","infested","cherry_leaves","sculk_soul","sculk_charge","sculk_charge_pop","soul_fire_flame","soul","flash","happy_villager","composter","heart","instant_effect","item","vibration","item_slime","item_cobweb","item_snowball","large_smoke","lava","mycelium","note","poof","portal","rain","smoke","white_smoke","sneeze","spit","squid_ink","sweep_attack","totem_of_undying","underwater","splash","witch","bubble_pop","current_down","bubble_column_up","nautilus","dolphin","campfire_cosy_smoke","campfire_signal_smoke","dripping_honey","falling_honey","landing_honey","falling_nectar","falling_spore_blossom","ash","crimson_spore","warped_spore","spore_blossom_air","dripping_obsidian_tear","falling_obsidian_tear","landing_obsidian_tear","reverse_portal","white_ash","small_flame","snowflake","dripping_dripstone_lava","falling_dripstone_lava","dripping_dripstone_water","falling_dripstone_water","glow_squid_ink","glow","wax_on","wax_off","electric_spark","scrape","shriek","egg_crack","dust_plume","trial_spawner_detected_player","trial_spawner_detected_player_ominous","vault_connection","dust_pillar","ominous_spawning","raid_omen","trial_omen"];
export function particleTypes() {
  /** @param {string[]} names */
  const floats=names=>['container',names.map(name=>({name,type:'f32'}))];
  return {
    position:['bitfield',[{name:'x',size:26,signed:true},{name:'z',size:26,signed:true},{name:'y',size:12,signed:true}]],
    Slot:['container',[{name:'itemCount',type:'varint'},{anon:true,type:['switch',{compareTo:'itemCount',fields:{0:'void'},default:['container',[
      {name:'itemId',type:'varint'},{name:'addedComponentCount',type:'varint'},{name:'removedComponentCount',type:'varint'},
      {name:'components',type:['array',{count:'addedComponentCount',type:'SlotComponent'}]},
      {name:'removeComponents',type:['array',{count:'removedComponentCount',type:['container',[{name:'type',type:'SlotComponentType'}]]}]}
    ]]}]}]],SlotComponent:'void',SlotComponentType:'varint',
    Particle:['container',[
      {name:'type',type:['mapper',{type:'varint',mappings:Object.fromEntries(names.map((name,id)=>[id,name]))}]},
      {name:'data',type:['switch',{compareTo:'type',fields:{
        block:'varint',block_marker:'varint',falling_dust:'varint',dust_pillar:'varint',
        dust:floats(['red','green','blue','scale']),
        dust_color_transition:floats(['fromRed','fromGreen','fromBlue','scale','toRed','toGreen','toBlue']),
        entity_effect:'i32',item:'Slot',sculk_charge:'f32',shriek:'varint',vibration:['container',[
          {name:'positionType',type:['mapper',{type:'varint',mappings:{0:'block',1:'entity'}}]},
          {name:'position',type:['switch',{compareTo:'positionType',fields:{block:'position',entity:['container',[
            {name:'entityId',type:'varint'},{name:'entityEyeHeight',type:'f32'}
          ]]}}]},
          {name:'ticks',type:'varint'}
        ]]
      }}]}
    ]]
  };
}
