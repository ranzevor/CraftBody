package craftbody.research;
import com.google.gson.*;
import com.mojang.serialization.*;
import java.io.*;
import java.lang.reflect.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
public final class ItemDefaultsProbe {
  private static final PrintStream OUT=new PrintStream(new FileOutputStream(FileDescriptor.out),true,StandardCharsets.UTF_8);
  @SuppressWarnings("unchecked")
  public static void main(String[] args)throws Exception{
    if(args.length!=0)throw new IllegalArgumentException("Fixed registered prototypes only");
    Class.forName("ab").getMethod("a").invoke(null);Class.forName("akt").getMethod("a").invoke(null);
    Object registry=Class.forName("lt").getField("g").get(null);
    Class<?> itemClass=Class.forName("cul"),registryClass=Class.forName("jz");
    Method components=itemClass.getMethod("p"),maxStack=itemClass.getMethod("q"),remainder=itemClass.getMethod("u"),description=itemClass.getMethod("a");
    Method getId=registryClass.getMethod("a",Object.class),getKey=registryClass.getMethod("b",Object.class);
    Codec<Object> codec=(Codec<Object>)Class.forName("km").getField("b").get(null);
    Object access=Class.forName("ka").getMethod("a",Class.forName("jz")).invoke(null,Class.forName("lt").getField("aA").get(null));
    DynamicOps<JsonElement> ops=(DynamicOps<JsonElement>)Class.forName("akp").getMethod("a",DynamicOps.class,Class.forName("jo$a")).invoke(null,JsonOps.INSTANCE,access);
    ArrayList<JsonObject> rows=new ArrayList<>();JsonArray errors=new JsonArray();
    for(Object item:(Iterable<?>)registry){
      JsonObject row=new JsonObject();row.addProperty("networkId",(Integer)getId.invoke(registry,item));row.addProperty("id",String.valueOf(getKey.invoke(registry,item)));
      try{
        row.addProperty("maxStackSize",(Integer)maxStack.invoke(item));row.addProperty("descriptionId",(String)description.invoke(item));
        Object remaining=remainder.invoke(item);row.add("craftingRemainder",remaining==null?JsonNull.INSTANCE:new JsonPrimitive(String.valueOf(getKey.invoke(registry,remaining))));
        row.add("components",codec.encodeStart(ops,components.invoke(item)).getOrThrow());
      }catch(Throwable error){
        while(error instanceof InvocationTargetException&&error.getCause()!=null)error=error.getCause();
        JsonObject failure=new JsonObject();failure.addProperty("id",row.get("id").getAsString());failure.addProperty("error",error.getClass().getName());failure.addProperty("message",error.getMessage());errors.add(failure);
      }rows.add(row);
    }
    rows.sort(Comparator.comparingInt(row->row.get("networkId").getAsInt()));JsonArray items=new JsonArray();for(JsonObject row:rows)items.add(row);
    JsonObject result=new JsonObject();result.addProperty("gameVersion","1.21.1");result.addProperty("protocolVersion",767);result.addProperty("dataVersion",3955);result.add("items",items);result.add("errors",errors);
    OUT.println(new GsonBuilder().serializeNulls().disableHtmlEscaping().create().toJson(result));if(!errors.isEmpty())System.exit(1);
  }
}
