package craftbody.research;

import com.google.gson.*;
import com.mojang.serialization.*;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.lang.reflect.*;
import java.util.*;

public final class ComponentHoverProbe {
  static final Gson G=new GsonBuilder().serializeNulls().disableHtmlEscaping().create();
  static final PrintStream OUT=new PrintStream(new FileOutputStream(FileDescriptor.out),true,StandardCharsets.UTF_8);
  static Codec<Object> CODEC;
  static Class<?> COMPONENT;
  static Method STYLE,NBT,WIRE,ASCII;
  static Throwable unwrap(Throwable error){while(error instanceof InvocationTargetException&&error.getCause()!=null)error=error.getCause();return error;}
  static Object get(Object value,String name)throws Exception {Method method=value.getClass().getMethod(name);method.setAccessible(true);return method.invoke(value);}
  static Object field(Object value,String name)throws Exception {Field field=value.getClass().getDeclaredField(name);field.setAccessible(true);return field.get(value);}
  static JsonElement nullableComponent(Object value)throws Exception {return value==null?JsonNull.INSTANCE:component(value);}
  static JsonElement separator(Object value)throws Exception {return nullableComponent(((Optional<?>)value).orElse(null));}
  static JsonObject primitive(Object value)throws Exception {
    JsonObject result=new JsonObject();
    if(COMPONENT.isInstance(value))return component(value);
    if(value instanceof String text){result.addProperty("type","string");result.addProperty("value",text);}
    else if(value instanceof Boolean booleanValue){result.addProperty("type","boolean");result.addProperty("value",booleanValue);}
    else {
      String type=value instanceof Byte?"byte":value instanceof Short?"short":value instanceof Integer?"int":value instanceof Long?"long":value instanceof Float?"float":value instanceof Double?"double":null;
      if(type==null)throw new IllegalArgumentException("Unexpected argument class: "+value.getClass().getName());
      result.addProperty("type",type);result.addProperty("value",value.toString());
      if(value instanceof Float number)result.addProperty("bits",String.format(Locale.ROOT,"%08x",Float.floatToRawIntBits(number)));
      if(value instanceof Double number)result.addProperty("bits",String.format(Locale.ROOT,"%016x",Double.doubleToRawLongBits(number)));
    }
    return result;
  }
  static JsonObject source(Object value)throws Exception {
    JsonObject result=new JsonObject();String name=value.getClass().getName();
    if(name.equals("yc")) {result.addProperty("type","entity");result.addProperty("entity",(String)get(value,"b"));result.addProperty("compiledSelector",get(value,"c")!=null);}
    else if(name.equals("ya")) {result.addProperty("type","block");result.addProperty("block",(String)get(value,"b"));result.addProperty("compiledCoordinates",get(value,"c")!=null);}
    else if(name.equals("yj")) {result.addProperty("type","storage");result.addProperty("storage",get(value,"b").toString());}
    else throw new IllegalArgumentException(name);
    return result;
  }
  static JsonObject contents(Object value)throws Exception {
    JsonObject result=new JsonObject();String name=value.getClass().getName();
    if(name.equals("yg$1")||name.equals("yg$a")){result.addProperty("type","text");result.addProperty("text",(String)get(value,"b"));}
    else if(name.equals("yd")){result.addProperty("type","keybind");result.addProperty("keybind",(String)get(value,"b"));}
    else if(name.equals("yk")){
      result.addProperty("type","translatable");result.addProperty("translate",(String)get(value,"b"));result.addProperty("fallback",(String)get(value,"c"));
      JsonArray arguments=new JsonArray();for(Object argument:(Object[])get(value,"d"))arguments.add(primitive(argument));result.add("with",arguments);
    } else if(name.equals("yh")) {
      result.addProperty("type","score");result.addProperty("name",(String)get(value,"b"));result.addProperty("objective",(String)get(value,"d"));result.addProperty("compiledSelector",get(value,"c")!=null);
    } else if(name.equals("yi")) {
      result.addProperty("type","selector");result.addProperty("selector",(String)get(value,"b"));result.add("separator",separator(get(value,"d")));result.addProperty("compiledSelector",get(value,"c")!=null);
    } else if(name.equals("yf")) {
      result.addProperty("type","nbt");result.addProperty("nbt",(String)get(value,"b"));result.addProperty("interpret",(Boolean)get(value,"c"));
      result.add("separator",separator(get(value,"d")));result.add("source",source(get(value,"e")));result.addProperty("compiledPath",field(value,"c")!=null);
    } else throw new IllegalArgumentException(name);
    return result;
  }
  static JsonObject component(Object value)throws Exception {
    JsonObject result=new JsonObject();result.add("contents",contents(COMPONENT.getMethod("b").invoke(value)));
    result.add("style",(JsonObject)STYLE.invoke(null,COMPONENT.getMethod("a").invoke(value)));
    JsonArray siblings=new JsonArray();for(Object sibling:(List<?>)COMPONENT.getMethod("c").invoke(value))siblings.add(component(sibling));result.add("siblings",siblings);
    Object collapsed=COMPONENT.getMethod("d").invoke(value);result.addProperty("collapsedText",(String)collapsed);return result;
  }

  static Method COLOR,CLICK;
  static Object defaultLanguage,defaultResolver;
  static Field resolverField;
  static int factoryCalls,supplierCalls;
  static JsonArray units(String text){JsonArray out=new JsonArray();for(int i=0;i<text.length();i++)out.add((int)text.charAt(i));return out;}
  static JsonElement string(String text){if(text==null)return JsonNull.INSTANCE;JsonObject out=new JsonObject();out.addProperty("value",text);out.add("units",units(text));return out;}
  static JsonObject style(Object value)throws Exception {
    JsonObject out=new JsonObject();Object color=field(value,"c"),click=field(value,"i"),hover=field(value,"j");
    out.add("color",color==null?JsonNull.INSTANCE:(JsonObject)COLOR.invoke(null,color));
    String[] fields={"d","e","f","g","h"},names={"bold","italic","underlined","strikethrough","obfuscated"};
    for(int i=0;i<fields.length;i++){Boolean flag=(Boolean)field(value,fields[i]);if(flag==null)out.add(names[i],JsonNull.INSTANCE);else out.addProperty(names[i],flag);}
    out.add("clickEvent",click==null?JsonNull.INSTANCE:(JsonObject)CLICK.invoke(null,click));
    out.add("hoverEvent",hover==null?JsonNull.INSTANCE:hover(hover));out.add("insertion",string((String)field(value,"k")));
    Object font=field(value,"l");out.add("font",font==null?JsonNull.INSTANCE:string(font.toString()));
    out.addProperty("emptyIdentity",value==Class.forName("xw").getField("a").get(null));out.addProperty("isEmpty",(Boolean)get(value,"g"));
    out.add("effectiveFont",string(get(value,"k").toString()));JsonObject flags=new JsonObject();String[] getters={"b","c","e","d","f"};
    for(int i=0;i<getters.length;i++)flags.addProperty(names[i],(Boolean)get(value,getters[i]));out.add("effectiveFlags",flags);return out;
  }
  static JsonObject hover(Object value)throws Exception {
    Object typed=field(value,"b"),action=field(typed,"c"),payload=field(typed,"d");String name=(String)get(action,"c");
    JsonObject out=new JsonObject();out.addProperty("action",name);out.addProperty("allowedFromServer",(Boolean)get(action,"a"));
    if(name.equals("show_text"))out.add("value",component(payload));
    else if(name.equals("show_entity")){
      JsonObject entity=new JsonObject();Object type=field(payload,"b");
      entity.addProperty("type",Class.forName("bsx").getMethod("a",Class.forName("bsx")).invoke(null,type).toString());
      entity.addProperty("id",field(payload,"c").toString());entity.add("name",separator(field(payload,"d")));out.add("value",entity);
    }else throw new IllegalArgumentException("Unsupported reference Hover action: "+name);
    return out;
  }
  static void context(JsonObject row)throws Exception {
    factoryCalls=0;supplierCalls=0;
    Class<?> languageClass=Class.forName("tw");languageClass.getMethod("a",languageClass).invoke(null,defaultLanguage);resolverField.set(null,defaultResolver);
    if(row.has("language")){
      Map<String,String> values=new LinkedHashMap<>();
      String json=(String)ASCII.invoke(null,G.toJson(row.get("language")));
      java.util.function.BiConsumer<String,String> consumer=values::put;
      languageClass.getMethod("a",InputStream.class,java.util.function.BiConsumer.class).invoke(null,new ByteArrayInputStream(json.getBytes(StandardCharsets.UTF_8)),consumer);
      Constructor<?> constructor=Class.forName("tw$1").getDeclaredConstructor(Map.class);constructor.setAccessible(true);
      languageClass.getMethod("a",languageClass).invoke(null,constructor.newInstance(values));
    }
    if(row.has("keybinds")){
      Map<String,String> values=new LinkedHashMap<>();for(var entry:row.getAsJsonObject("keybinds").entrySet())values.put(entry.getKey(),entry.getValue().getAsString());
      java.util.function.Function<String,java.util.function.Supplier<Object>> resolver=name->{factoryCalls++;return ()->{supplierCalls++;try{return COMPONENT.getMethod("b",String.class).invoke(null,values.getOrDefault(name,name));}catch(Exception e){throw new RuntimeException(e);}};};
      Class.forName("ye").getMethod("a",java.util.function.Function.class).invoke(null,resolver);
    }
  }
  @SuppressWarnings("unchecked")
  static Codec<Object> selected(String kind)throws Exception {
    return switch(kind){
      case "hover" -> (Codec<Object>)Class.forName("xf").getField("a").get(null);
      case "style" -> (Codec<Object>)Class.forName("xw$b").getField("b").get(null);
      case "component" -> CODEC;
      case "flat" -> (Codec<Object>)Class.forName("xb").getMethod("a",int.class).invoke(null,32767);
      default -> throw new IllegalArgumentException(kind);
    };
  }
  static JsonObject snapshot(String kind,Object value)throws Exception {
    return kind.equals("hover")?hover(value):kind.equals("style")?style(value):component(value);
  }

  static JsonObject run(JsonObject row) {
    JsonObject out=new JsonObject();out.addProperty("name",row.get("name").getAsString());String phase="context";
    try {
      context(row);out.addProperty("contextStatus","success");phase="input";String kind=row.get("kind").getAsString();
      String mode=row.get("mode").getAsString(),text=row.get("input").getAsString();Object input;DynamicOps<Object> ops;
      if(mode.equals("nbt")||mode.equals("wire")){input=(mode.equals("nbt")?NBT:WIRE).invoke(null,text);ops=(DynamicOps<Object>)Class.forName("up").getField("a").get(null);}
      else {if(!mode.equals("json"))throw new IllegalArgumentException(mode);input=JsonParser.parseString(text);ops=(DynamicOps<Object>)(DynamicOps<?>)JsonOps.INSTANCE;}
      out.addProperty("inputStatus","success");phase="decode";DataResult<Object> parsed=selected(kind).parse(ops,input);
      out.addProperty("decodeStatus",parsed.isSuccess()?"success":"dataError");phase="snapshot";
      if(parsed.isSuccess())out.add("domain",snapshot(kind,parsed.result().orElseThrow()));
      else {
        DataResult.Error<Object> error=parsed.error().orElseThrow();out.addProperty("message",error.message());out.addProperty("hasPartial",error.partialValue().isPresent());
        if(error.partialValue().isPresent())out.add("partialDomain",snapshot(kind,error.partialValue().get()));
      }
    }catch(Throwable thrown) {Throwable error=unwrap(thrown);out.addProperty(phase+"Status","hardException");out.addProperty("exception",error.getClass().getName());out.addProperty("message",error.getMessage());}
    out.addProperty("factoryCalls",factoryCalls);out.addProperty("supplierCalls",supplierCalls);return out;
  }
  static JsonObject identity()throws Exception {
    JsonObject out=new JsonObject();out.addProperty("javaVersion",System.getProperty("java.version"));out.addProperty("javaRuntimeVersion",System.getProperty("java.runtime.version"));
    out.addProperty("javaVendor",System.getProperty("java.vendor"));out.addProperty("javaVmName",System.getProperty("java.vm.name"));JsonArray classes=new JsonArray();
    String[] resources={"xb.class","xb$a.class","xb$b.class","wz.class","xn.class","xa.class","yg.class","yg$1.class","yg$a.class","yk.class","yd.class","yh.class","yi.class","yf.class","yb.class","ya.class","yc.class","yj.class",
      "xf.class","xf$a.class","xf$a$1.class","xf$b.class","xf$e.class","kg.class","bsx.class","lt.class","tw.class","tw$1.class","ye.class","ub.class","java/util/UUID.class","xw.class","xw$b.class","xy.class","wx.class","wx$a.class","up.class","uz.class","uo.class",
      "com/mojang/serialization/Codec.class","com/mojang/serialization/JsonOps.class","com/mojang/serialization/DataResult.class","com/mojang/serialization/codecs/EitherCodec.class","com/mojang/serialization/codecs/ListCodec.class","com/mojang/serialization/codecs/OptionalFieldCodec.class","com/mojang/serialization/codecs/RecordCodecBuilder.class",
      "com/google/gson/JsonParser.class","com/google/gson/JsonPrimitive.class","com/google/gson/JsonObject.class",
      "com/mojang/brigadier/StringReader.class","java/lang/String.class","java/lang/Byte.class","java/lang/Short.class","java/lang/Integer.class","java/lang/Long.class","java/lang/Float.class","java/lang/Double.class","java/lang/Boolean.class","java/util/Optional.class"};
    for(String resource:resources) {
      byte[] bytes;try(InputStream stream=ClassLoader.getSystemResourceAsStream(resource)){if(stream==null)throw new IOException(resource);bytes=stream.readAllBytes();}
      JsonObject item=new JsonObject();item.addProperty("resource",resource);item.addProperty("major",((bytes[6]&255)<<8)|(bytes[7]&255));item.addProperty("bytes",bytes.length);item.addProperty("sha256",HexFormat.of().formatHex(java.security.MessageDigest.getInstance("SHA-256").digest(bytes)));classes.add(item);
    }
    out.add("classes",classes);return out;
  }
  @SuppressWarnings("unchecked")
  public static void main(String[] args)throws Exception {
    System.setOut(System.err);if(args.length>1||(args.length==1&&!args[0].equals("--identity")))throw new IllegalArgumentException("Use stdin JSONL or --identity");
    Class.forName("ab").getMethod("a").invoke(null);Class.forName("akt").getMethod("a").invoke(null);
    COMPONENT=Class.forName("wz");CODEC=(Codec<Object>)Class.forName("xb").getField("a").get(null);
    STYLE=ComponentHoverProbe.class.getDeclaredMethod("style",Object.class);STYLE.setAccessible(true);
    COLOR=StyleEventsProbe.class.getDeclaredMethod("color",Object.class);COLOR.setAccessible(true);
    CLICK=StyleEventsProbe.class.getDeclaredMethod("click",Object.class);CLICK.setAccessible(true);
    NBT=ComponentTextProbe.class.getDeclaredMethod("nbt",String.class);NBT.setAccessible(true);
    WIRE=ComponentTextProbe.class.getDeclaredMethod("wire",String.class);WIRE.setAccessible(true);
    ASCII=ComponentTextProbe.class.getDeclaredMethod("ascii",String.class);ASCII.setAccessible(true);
    defaultLanguage=Class.forName("tw").getMethod("a").invoke(null);resolverField=Class.forName("ye").getDeclaredField("a");resolverField.setAccessible(true);defaultResolver=resolverField.get(null);
    if(args.length==1){OUT.println((String)ASCII.invoke(null,G.toJson(identity())));return;}
    try(BufferedReader input=new BufferedReader(new InputStreamReader(System.in,StandardCharsets.UTF_8))){String line;while((line=input.readLine())!=null)if(!line.isEmpty())OUT.println((String)ASCII.invoke(null,G.toJson(run(JsonParser.parseString(line).getAsJsonObject()))));}
  }
}
