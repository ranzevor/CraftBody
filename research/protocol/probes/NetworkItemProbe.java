package craftbody.research;
import com.google.gson.*;
import com.mojang.serialization.*;
import io.netty.buffer.*;
import java.io.*;
import java.lang.reflect.*;
import java.nio.charset.StandardCharsets;
import java.util.*;

public final class NetworkItemProbe {
 private static final Gson GSON=new GsonBuilder().disableHtmlEscaping().create();
 private static final PrintStream OUT=new PrintStream(new FileOutputStream(FileDescriptor.out),true,StandardCharsets.UTF_8);
 private static Object registries;
 private static final Class<?>[] NONE=new Class<?>[0];
 private static final Method DECODE,ENCODE;
 static {try {
  DECODE=Class.forName("yx").getMethod("decode",Object.class);
  ENCODE=Class.forName("yx").getMethod("encode",Object.class,Object.class);
 }catch(Exception e){throw new ExceptionInInitializerError(e);}}
 private static Object field(String owner,String name)throws Exception{return Class.forName(owner).getField(name).get(null);}
 private static Object buffer(ByteBuf bytes)throws Exception{return Class.forName("wk").getConstructor(ByteBuf.class,Class.forName("ka")).newInstance(bytes,registries);}
 private static byte[] encode(Object codec,Object value)throws Exception {
  ByteBuf bytes=Unpooled.buffer();
  try {ENCODE.invoke(codec,buffer(bytes),value);byte[] result=new byte[bytes.readableBytes()];bytes.getBytes(0,result);return result;}finally{bytes.release();}
 }
 @SuppressWarnings("unchecked")
 private static Codec<Object> persistent(String variant)throws Exception{return (Codec<Object>)field("cuq",variant.equals("single")?"c":"b");}
 private static JsonElement persisted(Object value)throws Exception{return persistent("full").encodeStart(JsonOps.INSTANCE,value).getOrThrow();}
 private static void error(JsonObject out,Throwable e){
  while(e instanceof InvocationTargetException && e.getCause()!=null)e=e.getCause();
  out.addProperty("success",false);out.addProperty("thrown",e.getClass().getName());out.addProperty("message",e.getMessage());
 }
 private static JsonObject run(JsonObject row)throws Exception {
  JsonObject out=new JsonObject();out.addProperty("name",row.get("name").getAsString());
  String kind=row.get("kind").getAsString();out.addProperty("kind",kind);
  try {
   if(kind.equals("persistent")){
    Codec<Object> codec=persistent(row.has("variant")?row.get("variant").getAsString():"full");
    DataResult<Object> result=codec.parse(JsonOps.INSTANCE,row.get("item"));
    out.addProperty("success",result.result().isPresent());
    result.error().ifPresent(e->out.addProperty("error",e.message()));
    if(result.result().isPresent())out.add("encoded",codec.encodeStart(JsonOps.INSTANCE,result.result().get()).getOrThrow());
    return out;
   }
   Object slotCodec=field("cuq","h");
   if(kind.equals("decode")){
    byte[] raw=HexFormat.of().parseHex(row.get("hex").getAsString());ByteBuf bytes=Unpooled.wrappedBuffer(raw);
    try {Object value=DECODE.invoke(slotCodec,buffer(bytes));out.addProperty("success",true);out.addProperty("consumed",bytes.readerIndex());out.addProperty("remaining",bytes.readableBytes());out.add("encodedItem",persisted(value));out.addProperty("encodedHex",HexFormat.of().formatHex(encode(slotCodec,value)));}finally{bytes.release();}
    return out;
   }
   Object item=persistent("full").parse(JsonOps.INSTANCE,row.get("item")).getOrThrow();
   byte[] slot=encode(slotCodec,item);out.addProperty("slotHex",HexFormat.of().formatHex(slot));
   ByteBuf bytes=Unpooled.wrappedBuffer(slot);
   try{Object value=DECODE.invoke(slotCodec,buffer(bytes));out.addProperty("slotConsumed",bytes.readerIndex());out.addProperty("slotRemaining",bytes.readableBytes());out.add("decodedItem",persisted(value));out.addProperty("slotReencodedHex",HexFormat.of().formatHex(encode(slotCodec,value)));}finally{bytes.release();}
   boolean window=kind.equals("window");
   Object packet;String owner=window?"acp":"acr";
   if(window){
    Object list=Class.forName("jv").getMethod("a",int.class,Object.class).invoke(null,46,field("cuq","l"));
    ((List<Object>)list).set(0,item);((List<Object>)list).set(1,item);
    packet=Class.forName(owner).getConstructor(int.class,int.class,Class.forName("jv"),Class.forName("cuq")).newInstance(0,42,list,field("cuq","l"));
   }else packet=Class.forName(owner).getConstructor(int.class,int.class,int.class,Class.forName("cuq")).newInstance(0,42,36,item);
   Object packetCodec=field(owner,"a");byte[] body=encode(packetCodec,packet);
   out.addProperty("packetBodyHex",HexFormat.of().formatHex(body));
   bytes=Unpooled.wrappedBuffer(body);
   try{
    Object decoded=DECODE.invoke(packetCodec,buffer(bytes));
    out.addProperty("packetConsumed",bytes.readerIndex());out.addProperty("packetRemaining",bytes.readableBytes());
    out.addProperty("windowId",(Integer)Class.forName(owner).getMethod("b").invoke(decoded));
    out.addProperty("stateId",(Integer)Class.forName(owner).getMethod("g").invoke(decoded));
    if(window){
     List<?> items=(List<?>)Class.forName(owner).getMethod("e").invoke(decoded);
     out.addProperty("slotCount",items.size());out.add("firstItem",persisted(items.get(0)));out.add("secondItem",persisted(items.get(1)));
     out.addProperty("carriedIsOfficialEmpty",Class.forName(owner).getMethod("f").invoke(decoded)==field("cuq","l"));
    }else{out.addProperty("slot",(Integer)Class.forName(owner).getMethod("e").invoke(decoded));out.add("packetItem",persisted(Class.forName(owner).getMethod("f").invoke(decoded)));}
    out.addProperty("packetReencodedHex",HexFormat.of().formatHex(encode(packetCodec,decoded)));
   }finally{bytes.release();}
   out.addProperty("success",true);
  }catch(Throwable e){error(out,e);}
  return out;
 }
 public static void main(String[] args)throws Exception{
  if(args.length!=0)throw new IllegalArgumentException("Use JSONL stdin");
  Class.forName("ab").getMethod("a").invoke(null);
  Class.forName("akt").getMethod("a").invoke(null);
  registries=Class.forName("ka").getMethod("a",Class.forName("jz")).invoke(null,field("lt","aA"));
  try(BufferedReader input=new BufferedReader(new InputStreamReader(System.in,StandardCharsets.UTF_8))){
   String line;while((line=input.readLine())!=null){if(!line.isEmpty())OUT.println(GSON.toJson(run(JsonParser.parseString(line).getAsJsonObject())));}
  }
 }
}
