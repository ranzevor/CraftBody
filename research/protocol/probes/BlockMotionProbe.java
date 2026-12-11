package craftbody.research;

import java.lang.reflect.*;
import java.nio.file.*;
import java.util.*;
import com.google.gson.*;

public final class BlockMotionProbe {
  private static Class<?> blockState,blockGetter,position,direction;
  private static Object air,water,lava,emptyGetter;
  private static Object call(Object object,String name,Class<?>[] types,Object... args) throws Exception {
    Class<?> owner=object.getClass();Method method=null;
    while(owner!=null){try{method=owner.getDeclaredMethod(name,types);break;}catch(NoSuchMethodException missing){owner=owner.getSuperclass();}}
    if(method==null)method=object.getClass().getMethod(name,types);method.setAccessible(true);return method.invoke(object,args);
  }
  private static Object field(Class<?> owner,String name,Object object) throws Exception {Field f=owner.getDeclaredField(name);f.setAccessible(true);return f.get(object);}
  private static int[] xyz(Object p) throws Exception {return new int[]{(Integer)call(p,"u",new Class<?>[0]),(Integer)call(p,"v",new Class<?>[0]),(Integer)call(p,"w",new Class<?>[0])};}
  private static String key(int[] p){return p[0]+","+p[1]+","+p[2];}
  private static Object at(int x,int y,int z) throws Exception {return position.getConstructor(int.class,int.class,int.class).newInstance(x,y,z);}
  private static double[] vector(Object value) throws Exception {Class<?> v=Class.forName("exc");return new double[]{v.getField("c").getDouble(value),v.getField("d").getDouble(value),v.getField("e").getDouble(value)};}
  private static Map<String,Object> fluid(Object state) throws Exception {
    Object fluid=call(state,"u",new Class<?>[0]);if((Boolean)call(fluid,"c",new Class<?>[0]))return null;
    Object type=call(fluid,"a",new Class<?>[0]);String kind=(Boolean)call(water,"a",new Class<?>[]{Class.forName("epd")},type)?"water":(Boolean)call(lava,"a",new Class<?>[]{Class.forName("epd")},type)?"lava":null;
    if(kind==null)throw new AssertionError("foreign vanilla fluid");
    Map<String,Object> result=new LinkedHashMap<>();result.put("kind",kind);result.put("amount",call(fluid,"e",new Class<?>[0]));result.put("source",call(fluid,"b",new Class<?>[0]));
    result.put("falling",call(fluid,"c",new Class<?>[]{Class.forName("duf")},field(Class.forName("epc"),"a",null)));
    result.put("ownHeight",((Float)call(fluid,"d",new Class<?>[0])).doubleValue());Object fluids=Class.forName("lt").getField("c").get(null);int typeId=(Integer)call(fluids,"a",new Class<?>[]{Object.class},type);if(typeId<1||typeId>4)throw new AssertionError("fluid registry mismatch");result.put("typeId",typeId);return result;
  }
  private static Map<String,Object> contact(JsonObject input,Object getter) throws Exception {
    JsonArray raw=input.getAsJsonArray("bounds");double[] b=new double[6];for(int i=0;i<6;i++)b[i]=raw.get(i).getAsDouble();
    Object bounds=Class.forName("ewx").getConstructor(double.class,double.class,double.class,double.class,double.class,double.class).newInstance(b[0],b[1],b[2],b[3],b[4],b[5]);
    bounds=call(bounds,"h",new Class<?>[]{double.class},0.001);String[] names={"a","b","c","d","e","f"};
    for(int i=0;i<6;i++)b[i]=Class.forName("ewx").getField(names[i]).getDouble(bounds);
    Class<?> math=Class.forName("ayo"),vector=Class.forName("exc");int[] min=new int[3],max=new int[3];
    for(int i=0;i<3;i++){min[i]=(Integer)math.getMethod("a",double.class).invoke(null,b[i]);max[i]=(Integer)math.getMethod("c",double.class).invoke(null,b[i+3]);}
    Set<Integer> ids=new HashSet<>();for(JsonElement id:input.getAsJsonArray("fluidTypeIds"))ids.add(id.getAsInt());
    JsonArray speeds=input.getAsJsonArray("velocity");Object velocity=vector.getConstructor(double.class,double.class,double.class).newInstance(speeds.get(0).getAsDouble(),speeds.get(1).getAsDouble(),speeds.get(2).getAsDouble());
    Object sum=vector.getField("b").get(null),push=sum;double depth=0;int count=0;boolean touched=false;
    for(int x=min[0];x<max[0];x++)for(int y=min[1];y<max[1];y++)for(int z=min[2];z<max[2];z++){
      Object p=at(x,y,z),fluid=call(getter,"b_",new Class<?>[]{position},p),type=call(fluid,"a",new Class<?>[0]);
      int id=(Integer)call(Class.forName("lt").getField("c").get(null),"a",new Class<?>[]{Object.class},type);if(!ids.contains(id))continue;
      double top=(float)y+(Float)call(fluid,"a",new Class<?>[]{blockGetter,position},getter,p);if(top<b[1])continue;
      touched=true;depth=Math.max(top-b[1],depth);
      if(input.get("pushAllowed").getAsBoolean()){
        Object flow=call(fluid,"c",new Class<?>[]{blockGetter,position},getter,p);if(depth<0.4)flow=call(flow,"a",new Class<?>[]{double.class},depth);
        sum=call(sum,"e",new Class<?>[]{vector},flow);count++;
      }
    }
    if((Double)call(sum,"f",new Class<?>[0])>0){
      if(count>0)sum=call(sum,"a",new Class<?>[]{double.class},1.0/count);if(!input.get("player").getAsBoolean())sum=call(sum,"d",new Class<?>[0]);
      push=call(sum,"a",new Class<?>[]{double.class},input.get("flowFactor").getAsDouble());
      if(Math.abs(speeds.get(0).getAsDouble())<0.003&&Math.abs(speeds.get(2).getAsDouble())<0.003&&(Double)call(push,"f",new Class<?>[0])<0.0045000000000000005)
        push=call(call(push,"d",new Class<?>[0]),"a",new Class<?>[]{double.class},0.0045000000000000005);
      velocity=call(velocity,"e",new Class<?>[]{vector},push);
    }
    Map<String,Object> output=new LinkedHashMap<>();output.put("touching",touched);output.put("depth",depth);output.put("flowCount",count);output.put("push",vector(push));output.put("velocity",vector(velocity));return output;
  }
  public static void main(String[] args) throws Exception {
    Class.forName("ab").getMethod("a").invoke(null);Class.forName("akt").getMethod("a").invoke(null);
    blockState=Class.forName("dtc");blockGetter=Class.forName("dcc");position=Class.forName("jd");direction=Class.forName("ji");
    Object states=Class.forName("dfy").getField("q").get(null);emptyGetter=Class.forName("dcl").getField("a").get(null);
    water=Class.forName("epf").getField("c").get(null);lava=Class.forName("epf").getField("e").get(null);
    Map<String,Object> named=new HashMap<>();List<Object> catalog=new ArrayList<>();
    Object registry=Class.forName("lt").getField("e").get(null);
    for(Object state:(Iterable<?>)states){
      catalog.add(state);Object block=call(state,"b",new Class<?>[0]);
      String name=call(registry,"b",new Class<?>[]{Object.class},block).toString();
      if(call(block,"o",new Class<?>[0])==state)named.put(name,state);
    }
    air=named.get("minecraft:air");if(air==null)throw new AssertionError("missing air");
    List<Map<String,Object>> rules=new ArrayList<>();List<Integer> ids=new ArrayList<>();Map<String,Integer> unique=new LinkedHashMap<>();Gson gson=new GsonBuilder().serializeNulls().create();Object zero=at(0,0,0);
    for(int id=0;id<catalog.size();id++){
      Object state=catalog.get(id),block=call(state,"b",new Class<?>[0]),cache=field(Class.forName("dtb$a"),"a",state);
      int registered=(Integer)call(states,"a",new Class<?>[]{Object.class},state);if(id!=registered)throw new AssertionError("state order mismatch");
      Map<String,Object> row=new LinkedHashMap<>();row.put("friction",((Float)call(block,"h",new Class<?>[0])).doubleValue());row.put("speedFactor",((Float)call(block,"j",new Class<?>[0])).doubleValue());row.put("jumpFactor",((Float)call(block,"k",new Class<?>[0])).doubleValue());
      row.put("blocksMotion",call(state,"d",new Class<?>[0]));row.put("ice",Class.forName("djw").isInstance(block));row.put("fluid",fluid(state));
      List<Boolean> faces=null;
      if(cache!=null){faces=new ArrayList<>();for(Object face:direction.getEnumConstants())faces.add((Boolean)call(state,"d",new Class<?>[]{blockGetter,position,direction},emptyGetter,zero,face));}
      row.put("sturdyFaces",faces);String encoded=gson.toJson(row);Integer index=unique.get(encoded);
      if(index==null){index=rules.size();unique.put(encoded,index);rules.add(row);}ids.add(index);
    }
    List<Integer> horizontal=new ArrayList<>();for(Object face:(Iterable<?>)Class.forName("ji$c").getField("a").get(null))horizontal.add(((Enum<?>)face).ordinal());
    Map<String,Object> data=new LinkedHashMap<>();data.put("gameVersion","1.21.1");data.put("protocolVersion",767);data.put("dataVersion",3955);data.put("stateCount",catalog.size());data.put("horizontalDirections",horizontal);data.put("rules",rules);data.put("states",ids);
    Files.writeString(Path.of(args[1]),gson.toJson(data)+"\n");
    JsonArray inputs=JsonParser.parseString(Files.readString(Path.of(args[0]))).getAsJsonArray();List<Map<String,Object>> outputs=new ArrayList<>();
    for(JsonElement raw:inputs){
      JsonObject row=raw.getAsJsonObject();Map<String,Object> cells=new HashMap<>();
      for(JsonElement element:row.getAsJsonArray("cells")){JsonObject cell=element.getAsJsonObject();JsonArray p=cell.getAsJsonArray("position");Object state=catalog.get(cell.get("stateId").getAsInt());cells.put(key(new int[]{p.get(0).getAsInt(),p.get(1).getAsInt(),p.get(2).getAsInt()}),state);}
      Object getter=Proxy.newProxyInstance(blockGetter.getClassLoader(),new Class<?>[]{blockGetter},(proxy,method,arguments)->{
        String name=method.getName();
        if(name.equals("a_")||name.equals("b_")){Object state=cells.getOrDefault(key(xyz(arguments[0])),air);return name.equals("a_")?state:call(state,"u",new Class<?>[0]);}
        if(name.equals("c_"))return null;if(name.equals("I_"))return -64;if(name.equals("J_"))return 384;
        if(method.isDefault())return InvocationHandler.invokeDefault(proxy,method,arguments);
        if(name.equals("toString"))return "BlockMotionProbe";
        throw new UnsupportedOperationException(method.toString());
      });
      JsonArray p=row.getAsJsonArray("position");Object selected=at(p.get(0).getAsInt(),p.get(1).getAsInt(),p.get(2).getAsInt());
      Object state=cells.getOrDefault(key(xyz(selected)),air),fluid=call(state,"u",new Class<?>[0]);
      Map<String,Object> output=new LinkedHashMap<>();output.put("id",row.get("id").getAsString());output.put("input",row);
      output.put("height",((Float)call(fluid,"a",new Class<?>[]{blockGetter,position},getter,selected)).doubleValue());output.put("flow",vector(call(fluid,"c",new Class<?>[]{blockGetter,position},getter,selected)));List<Map<String,Object>> support=new ArrayList<>();
      for(JsonElement element:row.getAsJsonArray("cells")){JsonObject cell=element.getAsJsonObject();Object cellState=catalog.get(cell.get("stateId").getAsInt());if(field(Class.forName("dtb$a"),"a",cellState)!=null)continue;JsonArray coordinates=cell.getAsJsonArray("position");Object location=at(coordinates.get(0).getAsInt(),coordinates.get(1).getAsInt(),coordinates.get(2).getAsInt());List<Boolean> faces=new ArrayList<>();for(Object face:direction.getEnumConstants())faces.add((Boolean)call(cellState,"d",new Class<?>[]{blockGetter,position,direction},getter,location,face));Map<String,Object> item=new LinkedHashMap<>();item.put("position",coordinates);item.put("faces",faces);support.add(item);}output.put("support",support);if(row.has("contact"))output.put("contact",contact(row.getAsJsonObject("contact"),getter));outputs.add(output);
    }
    Files.writeString(Path.of(args[2]),gson.toJson(outputs)+"\n");
  }
}
