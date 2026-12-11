package craftbody.research;

import java.lang.reflect.*;
import java.nio.file.*;
import java.util.*;
import com.google.gson.*;

public final class MovementCollisionProbe {
  private static Class<?> vector,box,shape,axis;
  private static Method collide,heights;
  private static Object call(Object value,String name,Class<?>[] types,Object... arguments) throws Exception {
    Class<?> owner=value.getClass();Method method=null;
    while(owner!=null){try{method=owner.getDeclaredMethod(name,types);break;}catch(NoSuchMethodException missing){owner=owner.getSuperclass();}}
    if(method==null)throw new NoSuchMethodException(name);method.setAccessible(true);return method.invoke(value,arguments);
  }
  private static double[] numbers(JsonArray values) {
    double[] result=new double[values.size()];for(int i=0;i<result.length;i++)result[i]=values.get(i).getAsDouble();return result;
  }
  private static Object makeBox(double[] b) throws Exception {return box.getConstructor(double.class,double.class,double.class,double.class,double.class,double.class).newInstance(b[0],b[1],b[2],b[3],b[4],b[5]);}
  private static Object makeVector(double[] v) throws Exception {return vector.getConstructor(double.class,double.class,double.class).newInstance(v[0],v[1],v[2]);}
  private static double[] vectorValue(Object value) throws Exception {return new double[]{vector.getField("c").getDouble(value),vector.getField("d").getDouble(value),vector.getField("e").getDouble(value)};}
  private static List<Object> shapes(JsonArray groups) throws Exception {
    Class<?> factory=Class.forName("exs");List<Object> result=new ArrayList<>();
    for(JsonElement group:groups) {
      if(group.isJsonObject()){
        JsonObject data=group.getAsJsonObject();Object border=Class.forName("dut").getConstructor().newInstance();
        call(border,"c",new Class<?>[]{double.class,double.class},data.get("centerX").getAsDouble(),data.get("centerZ").getAsDouble());
        call(border,"a",new Class<?>[]{double.class},data.get("diameter").getAsDouble());
        result.add(call(border,"c",new Class<?>[0]));continue;
      }
      Object value=factory.getMethod("a").invoke(null);
      for(JsonElement raw:group.getAsJsonArray()){
        double[] b=numbers(raw.getAsJsonArray());
        Object part=factory.getMethod("a",double.class,double.class,double.class,double.class,double.class,double.class).invoke(null,b[0],b[1],b[2],b[3],b[4],b[5]);
        value=factory.getMethod("a",shape,shape).invoke(null,value,part);
      }
      result.add(value);
    }
    return result;
  }
  private static Object number(double value) {return Double.isFinite(value)?value:value>0?"Infinity":"-Infinity";}
  private static Map<String,Object> exportedShape(Object value) throws Exception {
    Map<String,Object> result=new LinkedHashMap<>(),coordinates=new LinkedHashMap<>();
    for(int index=0;index<3;index++){
      Object direction=axis.getEnumConstants()[index];
      List<?> raw=(List<?>)call(value,"a",new Class<?>[]{axis},direction);
      List<Object> safe=new ArrayList<>();for(Object item:raw)safe.add(number(((Number)item).doubleValue()));
      coordinates.put(new String[]{"x","y","z"}[index],safe);
    }
    List<Map<String,Object>> boxes=new ArrayList<>();
    for(Object bounds:(List<?>)call(value,"e",new Class<?>[0])){
      Map<String,Object> b=new LinkedHashMap<>();String[] names={"minX","minY","minZ","maxX","maxY","maxZ"};
      for(int i=0;i<6;i++)b.put(names[i],number(box.getField(new String[]{"a","b","c","d","e","f"}[i]).getDouble(bounds)));
      boxes.add(b);
    }
    result.put("coordinates",coordinates);result.put("boxes",boxes);return result;
  }
  private static List<Map<String,Object>> exportedShapes(List<Object> raw) throws Exception {
    List<Map<String,Object>> values=new ArrayList<>();for(Object value:raw)values.add(exportedShape(value));return values;
  }
  private static Map<String,Double> exportedVector(double[] v) {Map<String,Double> value=new LinkedHashMap<>();value.put("x",v[0]);value.put("y",v[1]);value.put("z",v[2]);return value;}
  private static Map<String,Double> exportedBox(double[] b) {Map<String,Double> value=new LinkedHashMap<>();String[] names={"minX","minY","minZ","maxX","maxY","maxZ"};for(int i=0;i<6;i++)value.put(names[i],b[i]);return value;}
  public static void main(String[] arguments) throws Exception {
    Class.forName("ab").getMethod("a").invoke(null);Class.forName("akt").getMethod("a").invoke(null);
    vector=Class.forName("exc");box=Class.forName("ewx");shape=Class.forName("exv");axis=Class.forName("ji$a");
    Class<?> entity=Class.forName("bsr");
    collide=entity.getDeclaredMethod("a",vector,box,List.class);collide.setAccessible(true);
    heights=entity.getDeclaredMethod("a",box,List.class,float.class,float.class);heights.setAccessible(true);
    JsonArray inputs=JsonParser.parseString(Files.readString(Path.of(arguments[0]))).getAsJsonArray();
    List<Map<String,Object>> results=new ArrayList<>();
    for(JsonElement element:inputs) {
      JsonObject row=element.getAsJsonObject();double[] b=numbers(row.getAsJsonArray("bounds")),wanted=numbers(row.getAsJsonArray("movement"));
      List<Object> normalShapes=shapes(row.getAsJsonArray("groups")),stepShapes=shapes(row.getAsJsonArray("stepGroups"));
      double[] normal=vectorValue(collide.invoke(null,makeVector(wanted),makeBox(b),normalShapes)),result=normal;
      float stepHeight=row.get("stepHeight").getAsFloat();boolean onGround=row.get("onGround").getAsBoolean(),landed=normal[1]!=wanted[1]&&wanted[1]<0,stepped=false;
      float[] candidates=new float[0];
      if(stepHeight>0&&(onGround||landed)&&(normal[0]!=wanted[0]||normal[2]!=wanted[2])) {
        double[] base=b.clone();if(landed){base[1]+=normal[1];base[4]+=normal[1];}
        candidates=(float[])heights.invoke(null,makeBox(base),stepShapes,stepHeight,(float)normal[1]);
        for(float height:candidates){
          double[] trial=vectorValue(collide.invoke(null,makeVector(new double[]{wanted[0],height,wanted[2]}),makeBox(base),stepShapes));
          if(trial[0]*trial[0]+trial[2]*trial[2]>normal[0]*normal[0]+normal[2]*normal[2]){
            trial[1]-=b[1]-base[1];result=trial;stepped=true;break;
          }
        }
      }
      Map<String,Object> input=new LinkedHashMap<>();input.put("bounds",exportedBox(b));input.put("movement",exportedVector(wanted));
      input.put("shapes",exportedShapes(normalShapes));input.put("stepShapes",exportedShapes(stepShapes));input.put("stepHeight",row.get("stepHeight").getAsDouble());input.put("onGround",onGround);
      Map<String,Object> output=new LinkedHashMap<>();output.put("id",row.get("id").getAsString());output.put("input",input);
      output.put("normal",exportedVector(normal));output.put("movement",exportedVector(result));output.put("stepped",stepped);output.put("candidates",candidates);results.add(output);
    }
    Files.writeString(Path.of(arguments[1]),new Gson().toJson(results));
  }
}
