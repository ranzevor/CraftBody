package craftbody.research;

import java.lang.reflect.*;
import java.nio.file.*;
import java.util.*;
import java.util.stream.*;
import com.google.gson.*;

public final class TagRegistryProbe {
  private static Class<?> registry=type("jz"),payload=type("awx$a"),tagKey=type("awu"),location=type("akr"),key=type("akq");
  private static Object fluid;
  private static Class<?> type(String name){try{return Class.forName(name);}catch(Exception error){throw new RuntimeException(error);}}
  private static Object call(Object object,String name,Class<?>[] types,Object... args) throws Exception {
    Method method=null;Class<?> owner=object.getClass();
    while(owner!=null){try{method=owner.getDeclaredMethod(name,types);break;}catch(NoSuchMethodException missing){owner=owner.getSuperclass();}}
    if(method==null)method=object.getClass().getMethod(name,types);method.setAccessible(true);return method.invoke(object,args);
  }
  private static Object id(String name) throws Exception{return location.getMethod("a",String.class).invoke(null,name);}
  private static Object network(Map<String,int[]> rows) throws Exception {
    Map<Object,Object> tags=new LinkedHashMap<>();
    for(var row:rows.entrySet())tags.put(id(row.getKey()),type("it.unimi.dsi.fastutil.ints.IntArrayList").getConstructor(int[].class).newInstance((Object)row.getValue()));
    Constructor<?> constructor=payload.getDeclaredConstructor(Map.class);constructor.setAccessible(true);return constructor.newInstance(tags);
  }
  private static Map<String,int[]> rows(Object... pairs){
    Map<String,int[]> result=new LinkedHashMap<>();for(int i=0;i<pairs.length;i+=2)result.put((String)pairs[i],(int[])pairs[i+1]);return result;
  }
  private static Object access() throws Exception {
    Object entry=type("ka$d").getConstructor(key,registry).newInstance(call(fluid,"d",new Class<?>[0]),fluid);
    return Proxy.newProxyInstance(type("ka").getClassLoader(),new Class<?>[]{type("ka")},(proxy,method,args)->{
      if(method.getName().equals("c")&&method.getParameterCount()==0)return Stream.of(entry);
      if(method.getName().equals("c")&&method.getParameterCount()==1)return args[0].equals(call(fluid,"d",new Class<?>[0]))?Optional.of(fluid):Optional.empty();
      if(method.isDefault())return InvocationHandler.invokeDefault(proxy,method,args);
      throw new UnsupportedOperationException(method.toString());
    });
  }
  private static void collect(List<Map<String,int[]>> packets) throws Exception {
    Object collector=type("fzx").getConstructor().newInstance(),fluidKey=call(fluid,"d",new Class<?>[0]);
    for(var packet:packets)call(collector,"a",new Class<?>[]{key,payload},fluidKey,network(packet));
    call(collector,"a",new Class<?>[]{type("ka"),boolean.class},access(),false);
  }
  private static Map<String,Object> snapshot(String name,String operation,Map<String,int[]> input) throws Exception {
    Map<String,Object> result=new LinkedHashMap<>();result.put("id",name);result.put("operation",operation);result.put("input",input);
    Map<String,Object> membership=new LinkedHashMap<>(),named=new LinkedHashMap<>();Object registryKey=call(fluid,"d",new Class<?>[0]);
    for(String ref:List.of("minecraft:water","minecraft:lava","craftbody:invalid")){
      Object tag=tagKey.getMethod("a",key,location).invoke(null,registryKey,id(ref));List<Integer> members=new ArrayList<>(),contents=new ArrayList<>();
      for(int index=0;index<5;index++){Object holder=((Optional<?>)call(fluid,"c",new Class<?>[]{int.class},index)).orElseThrow();if((Boolean)call(holder,"a",new Class<?>[]{tagKey},tag))members.add(index);}
      Optional<?> selection=(Optional<?>)call(fluid,"b",new Class<?>[]{tagKey},tag);
      if(selection.isPresent())for(Object holder:(Iterable<?>)selection.get())contents.add((Integer)call(fluid,"a",new Class<?>[]{Object.class},call(holder,"a",new Class<?>[0])));
      membership.put(ref,members);named.put(ref,contents);
    }
    result.put("membership",membership);result.put("namedContents",named);return result;
  }
  public static void main(String[] args) throws Exception {
    type("ab").getMethod("a").invoke(null);type("akt").getMethod("a").invoke(null);
    Object root=type("lt").getField("aA").get(null);fluid=type("lt").getField("c").get(null);
    List<Map<String,Object>> registries=new ArrayList<>();
    for(Object table:(Iterable<?>)root){
      String ref=call(root,"b",new Class<?>[]{Object.class},table).toString();List<String> entries=new ArrayList<>();
      for(Object entry:(Iterable<?>)table){int index=(Integer)call(table,"a",new Class<?>[]{Object.class},entry);if(index!=entries.size())throw new AssertionError("registry order");entries.add(call(table,"b",new Class<?>[]{Object.class},entry).toString());}
      Map<String,Object> row=new LinkedHashMap<>();row.put("registryRef",ref);row.put("entryRefs",entries);registries.add(row);
    }
    Map<String,Object> catalog=new LinkedHashMap<>();catalog.put("gameVersion","1.21.1");catalog.put("protocolVersion",767);catalog.put("dataVersion",3955);catalog.put("registries",registries);
    List<Map<String,Object>> cases=new ArrayList<>();
    var first=rows("minecraft:water",new int[]{1,2},"minecraft:lava",new int[]{3,4},"craftbody:invalid",new int[]{-1,5,Integer.MAX_VALUE,1,1});
    call(network(first),"a",new Class<?>[]{registry},fluid);cases.add(snapshot("bind-invalid-and-duplicates","payload",first));
    var empty=rows();call(network(empty),"a",new Class<?>[]{registry},fluid);cases.add(snapshot("empty-payload-noop","payload",empty));
    var partial=rows("minecraft:lava",new int[]{3});call(network(partial),"a",new Class<?>[]{registry},fluid);cases.add(snapshot("nonempty-replaces-holder-membership","payload",partial));
    call(fluid,"n",new Class<?>[0]);cases.add(snapshot("reset-clears-membership-and-named","reset",empty));
    var water=rows("minecraft:water",new int[]{0,2});collect(List.of(water));cases.add(snapshot("remote-static-reset-and-apply","collector",water));
    collect(List.of(empty));cases.add(snapshot("remote-empty-payload-still-resets-static","collector",empty));
    collect(List.of(water));collect(List.of());cases.add(snapshot("remote-empty-collector-resets-static","emptyCollector",empty));
    collect(List.of(partial,water));cases.add(snapshot("configuration-last-registry-payload-wins","collectorReplace",water));
    Gson gson=new GsonBuilder().serializeNulls().create();Files.writeString(Path.of(args[0]),gson.toJson(catalog)+"\n");Files.writeString(Path.of(args[1]),gson.toJson(cases)+"\n");
  }
}
