package craftbody.research;

import java.lang.reflect.*;
import java.nio.file.*;
import java.util.*;
import com.google.gson.Gson;

public final class BlockRulesProbe {
  private static Object call(Object value,String name,Class<?>[] types,Object... arguments) throws Exception {
    Class<?> owner=value.getClass();Method method=null;
    while(owner!=null){try{method=owner.getDeclaredMethod(name,types);break;}catch(NoSuchMethodException missing){owner=owner.getSuperclass();}}
    if(method==null)throw new NoSuchMethodException(name);method.setAccessible(true);
    return method.invoke(value,arguments);
  }
  private static List<List<Double>> boxes(Object shape) throws Exception {
    List<?> values=(List<?>)call(shape,"e",new Class<?>[0]);
    List<List<Double>> result=new ArrayList<>();
    for(Object value:values){
      List<Double> box=new ArrayList<>();
      for(String field:List.of("a","b","c","d","e","f"))box.add(value.getClass().getField(field).getDouble(value));
      result.add(box);
    }
    result.sort(Comparator.comparing(Object::toString));return result;
  }
  public static void main(String[] arguments) throws Exception {
    Class.forName("ab").getMethod("a").invoke(null);
    Class.forName("akt").getMethod("a").invoke(null);
    Object states=Class.forName("dfy").getField("q").get(null);
    Object air=((Iterable<?>)states).iterator().next();
    Class<?> getter=Class.forName("dcc"),positionClass=Class.forName("jd"),contextClass=Class.forName("exh");
    Object emptyContext=contextClass.getMethod("a").invoke(null);
    Object world=Proxy.newProxyInstance(getter.getClassLoader(),new Class<?>[]{getter},(proxy,method,params)->{
      if(method.getName().equals("a_"))return air;
      if(method.getName().equals("b_"))return call(air,"u",new Class<?>[0]);
      if(method.getName().equals("c_"))return null;
      if(method.getName().equals("J_"))return 384;
      if(method.getName().equals("I_"))return -64;
      throw new UnsupportedOperationException(method.toString());
    });
    Constructor<?> position=positionClass.getConstructor(int.class,int.class,int.class);
    List<Map<String,Object>> output=new ArrayList<>();
    int id=0;
    for(Object state:(Iterable<?>)states){
      Object block=call(state,"b",new Class<?>[0]),origin=position.newInstance(0,0,0);
      Map<String,Object> row=new LinkedHashMap<>();
      int registryId=(Integer)Class.forName("dfy").getMethod("i",Class.forName("dtc")).invoke(null,state);
      if(registryId!=id)throw new AssertionError("registry order mismatch");
      row.put("id",id++);row.put("state",state.toString());row.put("blockClass",block.getClass().getName());
      row.put("hasOffset",call(state,"q",new Class<?>[0]));
      row.put("horizontalOffsetLimit",call(block,"av_",new Class<?>[0]));
      row.put("verticalOffsetLimit",call(block,"ax_",new Class<?>[0]));
      row.put("isAir",call(state,"i",new Class<?>[0]));
      Object fluid=call(state,"u",new Class<?>[0]),fluidRegistry=Class.forName("lt").getField("c").get(null);
      Map<String,Object> fluidData=new LinkedHashMap<>();
      fluidData.put("name",call(fluidRegistry,"b",new Class<?>[]{Object.class},call(fluid,"a",new Class<?>[0])).toString());
      fluidData.put("amount",call(fluid,"e",new Class<?>[0]));fluidData.put("source",call(fluid,"b",new Class<?>[0]));
      fluidData.put("falling",fluid.toString().contains("falling=true"));
      row.put("fluid",fluidData);
      row.put("hasBlockEntity",call(state,"t",new Class<?>[0]));
      Object offset=call(state,"n",new Class<?>[]{getter,positionClass},world,origin);
      row.put("offset",List.of(offset.getClass().getField("c").getDouble(offset),offset.getClass().getField("d").getDouble(offset),offset.getClass().getField("e").getDouble(offset)));
      try{
        Object shape=call(state,"b",new Class<?>[]{getter,positionClass,contextClass},world,origin,emptyContext);
        row.put("collision",boxes(shape));
      }catch(InvocationTargetException error){row.put("failure",error.getCause().toString());}
      try{
        Object shape=call(state,"a",new Class<?>[]{getter,positionClass,contextClass},world,origin,emptyContext);
        row.put("outline",boxes(shape));
      }catch(InvocationTargetException error){row.put("outlineFailure",error.getCause().toString());}
      output.add(row);
    }
    Files.writeString(Path.of(arguments[0]),new Gson().toJson(output)+"\n");
    System.err.println("Block rule inputs: "+output.size());
  }
}
