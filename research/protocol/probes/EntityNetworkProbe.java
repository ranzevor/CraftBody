package craftbody.research;

import java.lang.reflect.*;
import java.nio.file.*;
import java.util.*;
import com.google.gson.*;

public final class EntityNetworkProbe {
  private static Object call(Object value,String name,Class<?>[] types,Object... arguments) throws Exception {
    Method method=value.getClass().getMethod(name,types);method.setAccessible(true);return method.invoke(value,arguments);
  }
  private static double[] vectorValue(Object value) throws Exception {
    Class<?> vector=Class.forName("exc");return new double[]{vector.getField("c").getDouble(value),vector.getField("d").getDouble(value),vector.getField("e").getDouble(value)};
  }
  public static void main(String[] arguments) throws Exception {
    Class.forName("ab").getMethod("a").invoke(null);Class.forName("akt").getMethod("a").invoke(null);
    Class<?> type=Class.forName("bsx");Object registry=Class.forName("lt").getField("f").get(null);
    List<Map<String,Object>> catalog=new ArrayList<>();int id=0;
    for(Object value:(Iterable<?>)registry) {
      int actual=(Integer)call(registry,"a",new Class<?>[]{Object.class},value);if(actual!=id)throw new AssertionError("type order mismatch");
      Object dimensions=call(value,"n",new Class<?>[0]);Map<String,Object> row=new LinkedHashMap<>();
      row.put("typeId",id++);row.put("name",type.getMethod("a",type).invoke(null,value).toString());
      row.put("width",((Float)call(dimensions,"a",new Class<?>[0])).doubleValue());
      row.put("height",((Float)call(dimensions,"b",new Class<?>[0])).doubleValue());
      row.put("fixed",call(dimensions,"e",new Class<?>[0]));catalog.add(row);
    }
    Class<?> vector=Class.forName("exc"),delta=Class.forName("aig");Method encode=delta.getDeclaredMethod("a",double.class);encode.setAccessible(true);
    JsonArray inputs=JsonParser.parseString(Files.readString(Path.of(arguments[0]))).getAsJsonArray();
    List<Map<String,Object>> results=new ArrayList<>();
    for(JsonElement raw:inputs) {
      JsonObject input=raw.getAsJsonObject();JsonArray base=input.getAsJsonArray("base"),difference=input.getAsJsonArray("delta");
      Object codec=delta.getConstructor().newInstance();
      Object position=vector.getConstructor(double.class,double.class,double.class).newInstance(base.get(0).getAsDouble(),base.get(1).getAsDouble(),base.get(2).getAsDouble());
      call(codec,"e",new Class<?>[]{vector},position);
      Object value=call(codec,"a",new Class<?>[]{long.class,long.class,long.class},difference.get(0).getAsLong(),difference.get(1).getAsLong(),difference.get(2).getAsLong());
      List<String> encoded=new ArrayList<>();for(JsonElement coordinate:base)encoded.add(encode.invoke(null,coordinate.getAsDouble()).toString());
      Map<String,Object> row=new LinkedHashMap<>();row.put("id",input.get("id").getAsString());row.put("input",input);row.put("encodedBase",encoded);row.put("target",vectorValue(value));results.add(row);
    }
    Map<String,String> unknownTypes=new LinkedHashMap<>();int defaultTypeId=-1;
    for(int wire:new int[]{-1,130,Integer.MAX_VALUE}){Object value=call(registry,"b",new Class<?>[]{int.class},wire);unknownTypes.put(Integer.toString(wire),type.getMethod("a",type).invoke(null,value).toString());int actual=(Integer)call(registry,"a",new Class<?>[]{Object.class},value);if(defaultTypeId!=-1&&defaultTypeId!=actual)throw new AssertionError("default mismatch");defaultTypeId=actual;}
    Gson gson=new Gson();Map<String,Object> out=new LinkedHashMap<>();out.put("gameVersion","1.21.1");out.put("protocolVersion",767);out.put("dataVersion",3955);
    out.put("types",catalog);out.put("defaultTypeId",defaultTypeId);out.put("unknownWireTypes",unknownTypes);Files.writeString(Path.of(arguments[1]),gson.toJson(out)+"\n");Files.writeString(Path.of(arguments[2]),gson.toJson(results)+"\n");
  }
}
