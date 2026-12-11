package craftbody.research;

import java.lang.reflect.*;
import java.nio.*;
import java.nio.file.*;
import java.util.*;
import com.google.gson.*;

public final class EntityCollisionProbe {
  private static Class<?> entity,vector,box,axis,direction,shulker;
  private static Object unsafe;
  private static Object call(Object object,String name,Class<?>[] types,Object... args) throws Exception {
    Class<?> owner=object.getClass();Method method=null;
    while(owner!=null){try{method=owner.getDeclaredMethod(name,types);break;}catch(NoSuchMethodException missing){owner=owner.getSuperclass();}}
    if(method==null)method=object.getClass().getMethod(name,types);method.setAccessible(true);return method.invoke(object,args);
  }
  private static void field(Object object,Class<?> owner,String name,Object value) throws Exception {
    Field field=owner.getDeclaredField(name);field.setAccessible(true);field.set(object,value);
  }
  private static Object field(Class<?> owner,String name) throws Exception {
    Field field=owner.getDeclaredField(name);field.setAccessible(true);return field.get(null);
  }
  private static Object allocate(Class<?> owner) throws Exception {return unsafe.getClass().getMethod("allocateInstance",Class.class).invoke(unsafe,owner);}
  private static Object vector(double[] p) throws Exception {return vector.getConstructor(double.class,double.class,double.class).newInstance(p[0],p[1],p[2]);}
  private static double[] position(Object object) throws Exception {
    Object p=call(object,"dm",new Class<?>[0]);return new double[]{vector.getField("c").getDouble(p),vector.getField("d").getDouble(p),vector.getField("e").getDouble(p)};
  }
  private static double[] bounds(Object b) throws Exception {
    double[] values=new double[6];String[] names={"a","b","c","d","e","f"};
    for(int i=0;i<6;i++)values[i]=box.getField(names[i]).getDouble(b);return values;
  }
  private static Map<String,Object> shape(Object b) throws Exception {
    Object value=Class.forName("exs").getMethod("a",box).invoke(null,b);Map<String,Object> out=new LinkedHashMap<>(),coordinates=new LinkedHashMap<>();
    for(int i=0;i<3;i++)coordinates.put(new String[]{"x","y","z"}[i],call(value,"a",new Class<?>[]{axis},axis.getEnumConstants()[i]));
    List<double[]> boxes=new ArrayList<>();for(Object row:(List<?>)call(value,"e",new Class<?>[0]))boxes.add(bounds(row));
    out.put("coordinates",coordinates);out.put("boxes",boxes);return out;
  }
  private static double[] numbers(JsonArray raw) {double[] values=new double[raw.size()];for(int i=0;i<values.length;i++)values[i]=raw.get(i).getAsDouble();return values;}
  public static void main(String[] args) throws Exception {
    Class.forName("ab").getMethod("a").invoke(null);Class.forName("akt").getMethod("a").invoke(null);
    Class<?> unsafeType=Class.forName("sun.misc.Unsafe");unsafe=field(unsafeType,"theUnsafe");
    entity=Class.forName("bsr");vector=Class.forName("exc");box=Class.forName("ewx");axis=Class.forName("ji$a");direction=Class.forName("ji");shulker=Class.forName("ckj");
    float[] table=(float[])field(Class.forName("ayo"),"p");ByteBuffer bytes=ByteBuffer.allocate(table.length*4).order(ByteOrder.LITTLE_ENDIAN);
    for(float value:table)bytes.putFloat(value);Files.write(Path.of(args[2]),bytes.array());
    Object supplier=call(shulker.getMethod("s").invoke(null),"a",new Class<?>[0]);Field entries=supplier.getClass().getDeclaredField("a");entries.setAccessible(true);
    Map<String,Double> defaults=new TreeMap<>();
    for(Map.Entry<?,?> entry:((Map<?,?>)entries.get(supplier)).entrySet()){
      Object holder=entry.getKey();
      defaults.put(Class.forName("jm").getMethod("g").invoke(holder).toString(),(Double)call(entry.getValue(),"b",new Class<?>[0]));
    }
    List<Map<String,Object>> interpolations=new ArrayList<>(),peeks=new ArrayList<>(),boxes=new ArrayList<>(),snaps=new ArrayList<>();
    JsonObject input=JsonParser.parseString(Files.readString(Path.of(args[0]))).getAsJsonObject();
    Object boatType=call(Class.forName("lt").getField("f").get(null),"b",new Class<?>[]{int.class},10),dimensions=call(boatType,"n",new Class<?>[0]);
    for(JsonElement raw:input.getAsJsonArray("interpolations")){
      JsonObject row=raw.getAsJsonObject();Object boat=allocate(Class.forName("cov"));double[] start=numbers(row.getAsJsonArray("start")),target=numbers(row.getAsJsonArray("target"));
      Object block=Class.forName("jd").getConstructor(int.class,int.class,int.class).newInstance(0,0,0);
      field(boat,entity,"s",vector(start));field(boat,entity,"t",block);field(boat,entity,"u",Class.forName("dcd").getConstructor(Class.forName("jd")).newInstance(block));
      field(boat,entity,"aV",Class.forName("dxh").getField("a").get(null));field(boat,entity,"bd",dimensions);
      field(boat,entity,"aD",row.get("yaw").getAsFloat());field(boat,entity,"aE",row.get("pitch").getAsFloat());
      List<Map<String,Object>> ticks=new ArrayList<>();int count=row.get("steps").getAsInt();
      for(int remaining=count;remaining>0;remaining--){
        call(boat,"a",new Class<?>[]{int.class,double.class,double.class,double.class,double.class,double.class},remaining,target[0],target[1],target[2],row.get("targetYaw").getAsDouble(),row.get("targetPitch").getAsDouble());
        Map<String,Object> state=new LinkedHashMap<>();state.put("position",position(boat));state.put("yaw",((Float)call(boat,"dE",new Class<?>[0])).doubleValue());state.put("pitch",((Float)call(boat,"dG",new Class<?>[0])).doubleValue());ticks.add(state);
      }
      Map<String,Object> result=new LinkedHashMap<>();result.put("input",row);result.put("ticks",ticks);interpolations.add(result);
    }
    Object accessor=field(shulker,"c");Class<?> itemType=Class.forName("aka$b");
    Constructor<?> itemCtor=itemType.getDeclaredConstructor(Class.forName("ajw"),Object.class);itemCtor.setAccessible(true);
    Constructor<?> dataCtor=Arrays.stream(Class.forName("aka").getDeclaredConstructors()).filter(c->c.getParameterCount()==2).findFirst().orElseThrow();dataCtor.setAccessible(true);
    for(JsonElement raw:input.getAsJsonArray("peeks")){
      JsonObject row=raw.getAsJsonObject();Object value=allocate(shulker),items=Array.newInstance(itemType,19);
      Array.set(items,17,itemCtor.newInstance(accessor,(byte)row.get("raw").getAsInt()));
      field(value,entity,"ao",dataCtor.newInstance(value,items));field(value,shulker,"cn",row.get("start").getAsFloat());
      Field current=shulker.getDeclaredField("cn");current.setAccessible(true);Method physical=shulker.getDeclaredMethod("J",float.class);physical.setAccessible(true);
      List<Map<String,Object>> ticks=new ArrayList<>();
      for(int i=0;i<row.get("ticks").getAsInt();i++){
        boolean changed=(Boolean)call(value,"gn",new Class<?>[0]);float peek=current.getFloat(value);
        Map<String,Object> tick=new LinkedHashMap<>();tick.put("current",(double)peek);tick.put("physical",((Float)physical.invoke(null,peek)).doubleValue());tick.put("changed",changed);ticks.add(tick);
      }
      Map<String,Object> result=new LinkedHashMap<>();result.put("input",row);result.put("ticks",ticks);peeks.add(result);
    }
    Method physical=shulker.getDeclaredMethod("J",float.class);physical.setAccessible(true);
    for(JsonElement raw:input.getAsJsonArray("boxes")){
      JsonObject row=raw.getAsJsonObject();float scale=(Float)call(allocate(shulker),"b",new Class<?>[]{float.class},row.get("scale").getAsFloat());
      Object opening=call(direction.getEnumConstants()[row.get("attachFace").getAsInt()],"g",new Class<?>[0]);
      float peek=(Float)physical.invoke(null,row.get("peek").getAsFloat());
      Object b=shulker.getMethod("a",float.class,direction,float.class).invoke(null,scale,opening,peek);
      double[] p=numbers(row.getAsJsonArray("position"));float width=row.has("sleeping")?(Float)call(field(Class.forName("btn"),"aF"),"a",new Class<?>[0]):scale;float half=width/2;
      b=call(b,"d",new Class<?>[]{double.class,double.class,double.class},p[0]-half,p[1],p[2]-half);
      Map<String,Object> result=new LinkedHashMap<>();result.put("input",row);result.put("scale",(double)scale);result.put("physicalPeek",(double)peek);result.put("bounds",bounds(b));result.put("shape",shape(b));boxes.add(result);
    }
    for(JsonElement raw:input.getAsJsonArray("snaps")){
      double[] p=numbers(raw.getAsJsonArray()),next=new double[3];next[0]=(Integer)Class.forName("ayo").getMethod("a",double.class).invoke(null,p[0])+0.5;
      next[1]=(Integer)Class.forName("ayo").getMethod("a",double.class).invoke(null,p[1]+0.5);
      next[2]=(Integer)Class.forName("ayo").getMethod("a",double.class).invoke(null,p[2])+0.5;
      Map<String,Object> result=new LinkedHashMap<>();result.put("input",p);result.put("position",next);snaps.add(result);
    }
    Map<String,Object> out=new LinkedHashMap<>();out.put("gameVersion","1.21.1");out.put("supplier",defaults);out.put("interpolations",interpolations);out.put("peeks",peeks);out.put("boxes",boxes);out.put("snaps",snaps);
    List<Map<String,Object>> rawShapes=new ArrayList<>();
    for(JsonElement raw:input.getAsJsonArray("rawBoxes")){double[] b=numbers(raw.getAsJsonArray());Object value=box.getConstructor(double.class,double.class,double.class,double.class,double.class,double.class).newInstance(b[0],b[1],b[2],b[3],b[4],b[5]);Map<String,Object> row=new LinkedHashMap<>();row.put("input",b);row.put("shape",shape(value));rawShapes.add(row);}
    out.put("rawShapes",rawShapes);
    Map<String,Integer> directionIds=new LinkedHashMap<>();java.util.function.IntFunction<?> byId=(java.util.function.IntFunction<?>)field(direction,"i");
    for(int id:new int[]{Integer.MIN_VALUE,-7,-6,-1,0,1,5,6,7,Integer.MAX_VALUE})directionIds.put(Integer.toString(id),((Enum<?>)byId.apply(id)).ordinal());out.put("directionIds",directionIds);
    List<Map<String,Object>> mathValues=new ArrayList<>();
    for(JsonElement value:input.getAsJsonArray("mathInputs")){float x=value.getAsFloat();Map<String,Object> row=new LinkedHashMap<>();row.put("input",value);row.put("sin",((Float)Class.forName("ayo").getMethod("a",float.class).invoke(null,x)).doubleValue());row.put("cos",((Float)Class.forName("ayo").getMethod("b",float.class).invoke(null,x)).doubleValue());mathValues.add(row);}out.put("mathValues",mathValues);
    Files.writeString(Path.of(args[1]),new Gson().toJson(out)+"\n");
  }
}
