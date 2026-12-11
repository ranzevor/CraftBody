package craftbody.research;

import java.lang.reflect.*;
import java.nio.file.*;
import java.util.*;
import com.google.gson.Gson;

public final class CollisionCoordinatesProbe {
  private static Class<?> axis= null;
  private static Object call(Object value,String name,Class<?>[] types,Object... arguments) throws Exception {
    Class<?> owner=value.getClass();Method method=null;
    while(owner!=null){try{method=owner.getDeclaredMethod(name,types);break;}catch(NoSuchMethodException missing){owner=owner.getSuperclass();}}
    if(method==null)throw new NoSuchMethodException(name);method.setAccessible(true);return method.invoke(value,arguments);
  }
  private static Map<String,Object> coordinates(Object shape) throws Exception {
    Map<String,Object> result=new LinkedHashMap<>();
    for(int i=0;i<3;i++)result.put(new String[]{"x","y","z"}[i],call(shape,"a",new Class<?>[]{axis},axis.getEnumConstants()[i]));
    return result;
  }
  private static Object explicitBox(double height) throws Exception {
    return Class.forName("exs").getMethod("a",double.class,double.class,double.class,double.class,double.class,double.class).invoke(null,0d,0d,0d,1d,height,1d);
  }
  public static void main(String[] arguments) throws Exception {
    Class.forName("ab").getMethod("a").invoke(null);Class.forName("akt").getMethod("a").invoke(null);axis=Class.forName("ji$a");
    Object states=Class.forName("dfy").getField("q").get(null),air=((Iterable<?>)states).iterator().next();
    Class<?> getter=Class.forName("dcc"),position=Class.forName("jd"),context=Class.forName("exh");
    Object empty=context.getMethod("a").invoke(null),origin=position.getConstructor(int.class,int.class,int.class).newInstance(0,0,0);
    Object world=Proxy.newProxyInstance(getter.getClassLoader(),new Class<?>[]{getter},(proxy,method,values)->{
      if(method.getName().equals("a_"))return air;
      if(method.getName().equals("b_"))return call(air,"u",new Class<?>[0]);
      if(method.getName().equals("c_"))return null;
      if(method.getName().equals("J_"))return 384;
      if(method.getName().equals("I_"))return -64;
      throw new UnsupportedOperationException(method.toString());
    });
    Gson gson=new Gson();Map<String,Integer> indexes=new LinkedHashMap<>();List<Map<String,Object>> sets=new ArrayList<>();List<Integer> references=new ArrayList<>();
    int stateId=0;
    for(Object state:(Iterable<?>)states){
      int actual=(Integer)Class.forName("dfy").getMethod("i",Class.forName("dtc")).invoke(null,state);
      if(actual!=stateId++)throw new AssertionError("state order mismatch");
      Map<String,Object> grid=coordinates(call(state,"b",new Class<?>[]{getter,position,context},world,origin,empty));
      String key=gson.toJson(grid);Integer index=indexes.get(key);
      if(index==null){index=sets.size();indexes.put(key,index);sets.add(grid);}
      references.add(index);
    }
    Map<String,Object> special=new LinkedHashMap<>();Class<?> factory=Class.forName("exs");
    special.put("empty",coordinates(factory.getMethod("a").invoke(null)));special.put("cube",coordinates(factory.getMethod("b").invoke(null)));
    special.put("powderFall",coordinates(explicitBox((double)0.9f)));special.put("scaffoldingBottom",coordinates(explicitBox(0.125)));
    special.put("liquidSurface",coordinates(explicitBox(8d/9d)));
    Map<String,Object> result=new LinkedHashMap<>();result.put("gameVersion","1.21.1");result.put("protocolVersion",767);result.put("dataVersion",3955);
    result.put("stateCount",references.size());result.put("coordinateSets",sets);result.put("stateCoordinates",references);result.put("special",special);
    Files.writeString(Path.of(arguments[0]),gson.toJson(result)+"\n");
  }
}
