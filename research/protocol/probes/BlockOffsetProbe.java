package craftbody.research;
import java.lang.reflect.*;
import java.nio.file.*;
import java.util.*;
import com.google.gson.Gson;
public final class BlockOffsetProbe {
  public static void main(String[] arguments) throws Exception {
    Class.forName("ab").getMethod("a").invoke(null);Class.forName("akt").getMethod("a").invoke(null);
    List<Object> states=new ArrayList<>();for(Object state:(Iterable<?>)Class.forName("dfy").getField("q").get(null))states.add(state);
    Class<?> getter=Class.forName("dcc"),position=Class.forName("jd"),ctx=Class.forName("exh");
    Object empty=ctx.getMethod("a").invoke(null),air=states.get(0);
    Object world=Proxy.newProxyInstance(getter.getClassLoader(),new Class<?>[]{getter},(proxy,method,params)->{
      if(method.getName().equals("a_"))return air;
      if(method.getName().equals("b_"))return air.getClass().getMethod("u").invoke(air);
      if(method.getName().equals("c_"))return null;
      throw new UnsupportedOperationException(method.toString());
    });
    int[][] positions={{0,0,0},{1,64,1},{-1,-16,-1},{33554431,2031,-33554432},{-33554432,-2032,33554431},{1234567,320,654321},{-10923,100,4095},{99999,-64,0}};
    List<Object> output=new ArrayList<>();
    for(int id:new int[]{12945,12956,24748,24753,24767})for(int[] p:positions){
      Object state=states.get(id),pos=position.getConstructor(int.class,int.class,int.class).newInstance(p[0],p[1],p[2]);
      Object shape=state.getClass().getMethod("b",getter,position,ctx).invoke(state,world,pos,empty);
      List<Object> boxes=new ArrayList<>();
      for(Object box:(List<?>)shape.getClass().getMethod("e").invoke(shape)){List<Double> values=new ArrayList<>();for(String field:List.of("a","b","c","d","e","f"))values.add(box.getClass().getField(field).getDouble(box));boxes.add(values);}
      output.add(Map.of("stateId",id,"position",Map.of("x",p[0],"y",p[1],"z",p[2]),"boxes",boxes));
    }
    Files.writeString(Path.of(arguments[0]),new Gson().toJson(output)+"\n");
  }
}
