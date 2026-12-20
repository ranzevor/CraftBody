/** @typedef {import('./blockInteractionTransport.js').Domain} Domain */

/** 每种物品独立等待服务端清零。重生或重新配置后更换玩家绑定，旧冷却不转给新角色。 */
export function createItemCooldown(){
  /** @type {WeakSet<object>} */const blocked=new WeakSet();
  /** @param {Domain|null} domain @param {number} ticks */
  function update(domain,ticks){
    if(!domain)return;
    let scope;
    try{scope=domain.inventoryPort.scope();}catch{return;}
    if(ticks>0)blocked.add(scope);
    else blocked.delete(scope);
  }
  /** @param {Domain} domain */
  function has(domain){return blocked.has(domain.inventoryPort.scope());}
  return Object.freeze({update,has});
}
