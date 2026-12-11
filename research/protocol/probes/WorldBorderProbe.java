package craftbody.research;

import java.lang.reflect.*;
import java.nio.file.*;
import java.util.*;
import com.google.gson.Gson;

public final class WorldBorderProbe {
  private static Object call(Object value,String name,Class<?>[] types,Object... arguments) throws Exception {
    Method method=value.getClass().getMethod(name,types);return method.invoke(value,arguments);
  }
  private static Map<String,Object> snapshot(Object border) throws Exception {
    Map<String,Object> value=new LinkedHashMap<>();
    for(String[] field:new String[][]{{"centerX","a"},{"centerZ","b"},{"diameter","i"},{"minX","e"},{"minZ","f"},{"maxX","g"},{"maxZ","h"}})
      value.put(field[0],call(border,field[1],new Class<?>[0]));
    value.put("remainingMs",String.valueOf(call(border,"j",new Class<?>[0])));
    value.put("maxCoordinate",call(border,"m",new Class<?>[0]));
    value.put("warningTime",call(border,"q",new Class<?>[0]));
    value.put("warningBlocks",call(border,"r",new Class<?>[0]));
    value.put("status",((Enum<?>)call(border,"d",new Class<?>[0])).name().toLowerCase(Locale.ROOT));
    return value;
  }
  private static String packet(Object border,String type) throws Exception {
    Class<?> bytes=Class.forName("io.netty.buffer.ByteBuf");
    Object buffer=Class.forName("io.netty.buffer.Unpooled").getMethod("buffer").invoke(null);
    Object friendly=Class.forName("vw").getConstructor(bytes).newInstance(buffer);
    Object packet=Class.forName(type).getConstructor(Class.forName("dut")).newInstance(border);
    Method write=packet.getClass().getDeclaredMethod("a",Class.forName("vw"));write.setAccessible(true);write.invoke(packet,friendly);
    int count=(int)bytes.getMethod("readableBytes").invoke(buffer);byte[] raw=new byte[count];
    bytes.getMethod("readBytes",byte[].class).invoke(buffer,(Object)raw);
    bytes.getMethod("release").invoke(buffer);
    return HexFormat.of().formatHex(raw);
  }
  public static void main(String[] arguments) throws Exception {
    Class.forName("ab").getMethod("a").invoke(null);
    Class.forName("akt").getMethod("a").invoke(null);
    Field clock=Class.forName("ad").getDeclaredField("c");clock.setAccessible(true);
    Object previous=clock.get(null);long[] nanos={0};
    Object controlled=Proxy.newProxyInstance(clock.getType().getClassLoader(),new Class<?>[]{clock.getType()},
      (proxy,method,args)->method.getReturnType()==long.class?nanos[0]:null);
    clock.set(null,controlled);
    List<Map<String,Object>> result=new ArrayList<>();
    try {
      double[][] cases={{0,0,10,8,29999984},{1.25,-3.75,9.5,17.25,29999984},{29999990,-29999990,100,20,29999984},{0,0,0,0,0}};
      long[] durations={1000,2147483648L,9007199254740993L,0,-1,Long.MAX_VALUE};
      for(double[] c:cases)for(long duration:durations) {
        nanos[0]=0;Object border=Class.forName("dut").getConstructor().newInstance();
        call(border,"c",new Class<?>[]{double.class,double.class},c[0],c[1]);
        call(border,"a",new Class<?>[]{int.class},(int)c[4]);
        call(border,"b",new Class<?>[]{int.class},7);call(border,"c",new Class<?>[]{int.class},3);
        call(border,"a",new Class<?>[]{double.class,double.class,long.class},c[2],c[3],duration);
        Map<String,Object> row=new LinkedHashMap<>();row.put("centerX",c[0]);row.put("centerZ",c[1]);row.put("fromDiameter",c[2]);row.put("toDiameter",c[3]);row.put("maxCoordinate",(int)c[4]);row.put("durationMs",String.valueOf(duration));
        row.put("initializeHex",packet(border,"ade"));row.put("lerpHex",packet(border,"aep"));
        List<Map<String,Object>> samples=new ArrayList<>();
        for(long time:new long[]{0,1,500,1000,1500}) {
          nanos[0]=time*1000000L;Map<String,Object> sample=new LinkedHashMap<>();sample.put("time",time);
          sample.put("beforeTick",snapshot(border));call(border,"s",new Class<?>[0]);sample.put("afterTick",snapshot(border));samples.add(sample);
        }
        row.put("samples",samples);result.add(row);
      }
    } finally {clock.set(null,previous);}
    Files.writeString(Path.of(arguments[0]),new Gson().toJson(result));
  }
}
