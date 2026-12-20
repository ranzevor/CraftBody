import { torch } from '../contracts/illumination.js';
import { countMatchingInventory,inventoryStackState,sameInventoryItem } from '../inventory/inventoryItem.js';
import { chooseTreatmentItem } from '../inventory/treatmentItem.js';
import { defaultPlayerStack } from './defaultItemStack.js';
import { readBook } from './workstationAccess.js';

/** @typedef {import('./blockInteractionTransport.js').Domain} Domain */
/** @typedef {import('../contracts/illumination.js').IlluminationRequest} Request */
/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {Pick<import('./foodSupply.js').Ports,'snapshot'|'workbench'>} Supply */
/** @typedef {import('./foodSupply.js').Craft} Craft */
const coals=['minecraft:coal','minecraft:charcoal'],stick='minecraft:stick';

/** @param {ReturnType<Supply['snapshot']>} inventory */
export function hasTorches(inventory){
  const stacks=inventory.slots.slice(9,46).map(slot=>inventoryStackState(slot).stack);
  return chooseTreatmentItem('place',stacks,torch)!==null;
}

/** 限定实际服务器配方与普通火把的有效组件，一批只准消耗一根木棍和一份煤或木炭。
 * @param {NonNullable<ReturnType<typeof readBook>>} book @param {import('../contracts/inventory-transaction.js').InventoryStack} result */
export function torchRecipe(book,result){
  if(!book.complete||result.id!==torch)return null;
  return book.recipes.find(r=>{
    if((r.kind!=='shaped'&&r.kind!=='shapeless')||r.id!==torch||r.result?.count!==4||
      !sameInventoryItem(r.result,result)||r.ingredients?.length!==2)return false;
    const [coal,rod]=r.ingredients;
    return coal.itemIds.length>0&&coal.itemIds.every(id=>coals.includes(id))&&
      rod.itemIds.length===1&&rod.itemIds[0]===stick;
  })??null;
}

/** @param {Craft} facts */
export function madeTorches(facts){
  return facts.item===torch&&facts.windowClosed===true&&!facts.windowRef&&facts.completedBatches===1&&
    facts.craftedCount===4&&facts.storedCount===4&&facts.consumed.length===2&&
    facts.consumed.every(row=>row.count===1)&&facts.consumed.some(row=>row.item===stick)&&
    facts.consumed.some(row=>coals.includes(row.item))&&!facts.remainders.length;
}

/** 按实际照明缺口一次只补一批。开台或投料前一旦已有普通火把、地形变化或暗点消失，不能沿用原缺口。
 * @param {Request} input @param {Context} context @param {Domain} domain
 * @param {Supply} ports @param {()=>boolean} required @param {()=>void} sent */
export async function craftTorches(input,context,domain,ports,required,sent){
  const book=readBook(domain),expected=defaultPlayerStack(torch);
  if(!book||!expected||!torchRecipe(book,expected))return null;
  const recipeRef=ports.workbench.referenceFor(book,torch);
  const initial=ports.snapshot(),scope=initial.scope;
  if(!recipeRef||!required()||hasTorches(initial))return null;
  return ports.workbench.craft({item:torch,recipeId:torch,recipeRef,craftBatches:1,
    fixedPosition:input.fixedPosition,...input.station},context,undefined,undefined,{
    beforeOpen:()=>required()&&!hasTorches(ports.snapshot()),
    sent,
    canProduce(state,stored){
      if(stored!==0||state.scope!==scope||state.layout.type!=='minecraft:crafting'||state.layout.playerSlotOffset!==10||
        !required())return false;
      const bag=domain.inventoryPort.snapshot();
      if(bag.scope!==scope)return false;
      const slots=[...bag.slots.slice(0,9),...state.slots.slice(10,46),bag.slots[45]];
      return slots.length===46&&countMatchingInventory({slots},expected)===0&&
        chooseTreatmentItem('place',slots.slice(9).map(slot=>inventoryStackState(slot).stack),torch)===null;
    }
  });
}
