package craftbody.research;

import com.google.gson.*;
import com.mojang.serialization.*;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.lang.reflect.*;
import java.util.*;

public final class StyleInheritanceProbe {
  static final Gson G=new GsonBuilder().serializeNulls().disableHtmlEscaping().create();
  static final PrintStream OUT=new PrintStream(new FileOutputStream(FileDescriptor.out),true,StandardCharsets.UTF_8);
  static Codec<Object> CODEC;
  static Method SNAPSHOT,JSON,APPLY;
  static Object EMPTY;
  static Throwable unwrap(Throwable t){while(t instanceof InvocationTargetException&&t.getCause()!=null)t=t.getCause();return t;}
  static JsonObject snapshot(Object value)throws Exception{return (JsonObject)SNAPSHOT.invoke(null,value);}
  static JsonObject decode(DataResult<Object> data)throws Exception {
    JsonObject out=new JsonObject();out.addProperty("status",data.isSuccess()?"success":"dataError");
    if(data.isSuccess())out.add("domain",snapshot(data.result().orElseThrow()));
    else {DataResult.Error<Object> error=data.error().orElseThrow();out.addProperty("message",error.message());out.addProperty("hasPartial",error.partialValue().isPresent());if(error.partialValue().isPresent())out.add("partialDomain",snapshot(error.partialValue().get()));}
    return out;
  }
  static JsonObject run(JsonObject row) {
    JsonObject out=new JsonObject();out.addProperty("name",row.get("name").getAsString());String phase="child";
    try {
      DataResult<Object> child=CODEC.parse(JsonOps.INSTANCE,JsonParser.parseString(row.get("child").getAsString()));
      out.add("child",decode(child));phase="parent";
      boolean same=row.has("sameParent")&&row.get("sameParent").getAsBoolean();
      DataResult<Object> parent=same?child:CODEC.parse(JsonOps.INSTANCE,JsonParser.parseString(row.get("parent").getAsString()));
      out.add("parent",decode(parent));
      Object c=child.resultOrPartial().orElse(null),p=parent.resultOrPartial().orElse(null);
      if(c==null||p==null){out.addProperty("mergeStatus","unavailable");return out;}
      phase="applyTo";Object merged=APPLY.invoke(c,p);
      out.addProperty("mergeStatus","success");out.add("merged",snapshot(merged));
      out.addProperty("childIsParent",c==p);out.addProperty("resultIsChild",merged==c);out.addProperty("resultIsParent",merged==p);
      out.addProperty("childIsEmpty",c==EMPTY);out.addProperty("parentIsEmpty",p==EMPTY);
    }catch(Throwable thrown) {
      Throwable error=unwrap(thrown);out.addProperty("mergeStatus","hardException");out.addProperty("phase",phase);
      out.addProperty("exception",error.getClass().getName());out.addProperty("message",error.getMessage());
    }
    return out;
  }
  static JsonObject identity()throws Exception {
    JsonObject out=new JsonObject();out.addProperty("javaVersion",System.getProperty("java.version"));
    out.addProperty("javaRuntimeVersion",System.getProperty("java.runtime.version"));
    out.addProperty("javaVendor",System.getProperty("java.vendor"));out.addProperty("javaVmName",System.getProperty("java.vm.name"));
    JsonArray classes=new JsonArray();
    String[] resources={"xw.class","xw$b.class","xy.class","wx.class","wx$a.class","akr.class",
      "com/mojang/serialization/Codec.class","com/mojang/serialization/DataResult.class","com/mojang/serialization/DataResult$Error.class",
      "com/mojang/serialization/JsonOps.class","com/mojang/serialization/codecs/OptionalFieldCodec.class",
      "com/mojang/serialization/codecs/RecordCodecBuilder.class","com/mojang/serialization/codecs/RecordCodecBuilder$Instance.class",
      "com/google/gson/JsonParser.class","com/google/gson/JsonPrimitive.class","com/google/gson/JsonObject.class",
      "java/lang/String.class","java/lang/Boolean.class","java/util/Optional.class","java/lang/reflect/Method.class","java/lang/reflect/Field.class"};
    for(String resource:resources) {
      byte[] bytes;try(InputStream stream=ClassLoader.getSystemResourceAsStream(resource)){if(stream==null)throw new IOException(resource);bytes=stream.readAllBytes();}
      JsonObject item=new JsonObject();item.addProperty("resource",resource);item.addProperty("major",((bytes[6]&255)<<8)|(bytes[7]&255));
      item.addProperty("bytes",bytes.length);item.addProperty("sha256",HexFormat.of().formatHex(java.security.MessageDigest.getInstance("SHA-256").digest(bytes)));classes.add(item);
    }
    out.add("classes",classes);return out;
  }
  @SuppressWarnings("unchecked")
  public static void main(String[] args)throws Exception {
    System.setOut(System.err);
    if(args.length>1||(args.length==1&&!args[0].equals("--identity")))throw new IllegalArgumentException("Use stdin JSONL or --identity");
    Class.forName("ab").getMethod("a").invoke(null);Class.forName("akt").getMethod("a").invoke(null);
    Class<?> style=Class.forName("xw");Field codec=Class.forName("xw$b").getDeclaredField("b");codec.setAccessible(true);CODEC=(Codec<Object>)codec.get(null);
    Field empty=style.getDeclaredField("a");empty.setAccessible(true);EMPTY=empty.get(null);
    APPLY=style.getMethod("a",style);
    SNAPSHOT=StyleEventsProbe.class.getDeclaredMethod("style",Object.class);SNAPSHOT.setAccessible(true);
    JSON=StyleEventsProbe.class.getDeclaredMethod("json",JsonElement.class);JSON.setAccessible(true);
    if(args.length==1){OUT.println((String)JSON.invoke(null,identity()));return;}
    try(BufferedReader in=new BufferedReader(new InputStreamReader(System.in,StandardCharsets.UTF_8))) {
      String line;while((line=in.readLine())!=null)if(!line.isEmpty())OUT.println((String)JSON.invoke(null,run(JsonParser.parseString(line).getAsJsonObject())));
    }
  }
}
