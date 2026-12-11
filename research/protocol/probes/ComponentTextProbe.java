package craftbody.research;

import com.google.gson.*;
import com.mojang.serialization.*;
import com.mojang.brigadier.StringReader;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.lang.reflect.*;
import java.util.*;
import java.util.function.*;

public final class ComponentTextProbe {
  private static final Gson GSON=new GsonBuilder().disableHtmlEscaping().serializeNulls().create();
  private static final PrintStream OUT=new PrintStream(new FileOutputStream(FileDescriptor.out),true,StandardCharsets.UTF_8);
  private static Class<?> COMPONENT,LANGUAGE;
  private static Object defaultLanguage,defaultResolver;
  private static Field resolverField;
  private static int factoryCalls,supplierCalls;
  private static LinkedHashMap<String,String> languageValues,keybindValues;
  private static Object language;
  private static Object invoke(Method method,Object owner,Object... args) throws Exception {return method.invoke(owner,args);}
  private static Throwable unwrap(Throwable error) {while(error instanceof InvocationTargetException&&error.getCause()!=null)error=error.getCause();return error;}
  private static JsonArray units(String text) {JsonArray out=new JsonArray();for(int i=0;i<text.length();i++)out.add((int)text.charAt(i));return out;}
  private static String ascii(String text) {
    StringBuilder out=new StringBuilder();
    for(int i=0;i<text.length();i++){char c=text.charAt(i);if(c>127)out.append(String.format(Locale.ROOT,"\\u%04x",(int)c));else out.append(c);}
    return out.toString();
  }
  private static void error(JsonObject result,String phase,Throwable thrown) {
    Throwable cause=unwrap(thrown);JsonObject detail=new JsonObject();detail.addProperty("class",cause.getClass().getName());detail.addProperty("message",cause.getMessage());
    boolean syntax=phase.equals("input")&&(cause instanceof JsonParseException||cause.getClass().getName().equals("com.mojang.brigadier.exceptions.CommandSyntaxException"));
    result.addProperty(phase+"Status",syntax?"syntaxError":"hardException");result.add(phase+"Exception",detail);
  }
  private static Object literal(String text) throws Exception {return invoke(COMPONENT.getMethod("b",String.class),null,text);}
  private static Object translation(String key,String fallback,Object[] args) throws Exception {
    return invoke(COMPONENT.getMethod("a",String.class,String.class,Object[].class),null,key,fallback,args);
  }
  private static Object makeLanguage(Map<String,String> values) throws Exception {
    Constructor<?> constructor=Class.forName("tw$1").getDeclaredConstructor(Map.class);constructor.setAccessible(true);return constructor.newInstance(values);
  }
  private static void installLanguage(Object next) throws Exception {invoke(LANGUAGE.getMethod("a",LANGUAGE),null,next);language=next;}
  private static void installResolver(LinkedHashMap<String,String> values,boolean throwFactory,boolean throwSupplier) throws Exception {
    keybindValues=values;
    Function<String,Supplier<Object>> resolver=name->{
      factoryCalls++;if(throwFactory)throw new IllegalStateException("参考按键解析器失败");
      return ()->{supplierCalls++;if(throwSupplier)throw new IllegalStateException("参考按键文本提供者失败");
        try{return literal(values.getOrDefault(name,name));}catch(Exception failure){throw new RuntimeException(failure);}
      };
    };
    Class.forName("ye").getMethod("a",Function.class).invoke(null,resolver);
  }
  private static boolean flag(JsonObject row,String key){return row.has(key)&&row.get(key).getAsBoolean();}
  private static void context(JsonObject row) throws Exception {
    factoryCalls=0;supplierCalls=0;languageValues=new LinkedHashMap<>();keybindValues=new LinkedHashMap<>();
    installLanguage(defaultLanguage);resolverField.set(null,defaultResolver);
    if(row.has("language")) {
      String json=ascii(GSON.toJson(row.get("language")));
      BiConsumer<String,String> consumer=languageValues::put;
      invoke(LANGUAGE.getMethod("a",InputStream.class,BiConsumer.class),null,new ByteArrayInputStream(json.getBytes(StandardCharsets.UTF_8)),consumer);
      installLanguage(makeLanguage(languageValues));
    }
    if(row.has("keybinds")||flag(row,"throwKeybindFactory")||flag(row,"throwKeybindSupplier")) {
      if(row.has("keybinds"))for(var entry:row.getAsJsonObject("keybinds").entrySet())keybindValues.put(entry.getKey(),entry.getValue().getAsString());
      installResolver(keybindValues,flag(row,"throwKeybindFactory"),flag(row,"throwKeybindSupplier"));
    }
  }
  @SuppressWarnings({"rawtypes","unchecked"})
  private static Codec<Object> codec(boolean flat) throws Exception {
    return (Codec<Object>)(flat?Class.forName("xb").getMethod("a",int.class).invoke(null,32767):Class.forName("xb").getField("a").get(null));
  }
  private static Object nbt(String text) throws Exception {
    StringReader reader=new StringReader(text);Object parser=Class.forName("uz").getConstructor(StringReader.class).newInstance(reader);
    Object tag=Class.forName("uz").getMethod("d").invoke(parser);reader.skipWhitespace();
    if(reader.canRead())throw new IllegalArgumentException("参考 SNBT 输入含未消费尾部");return tag;
  }
  private static Object wire(String text) throws Exception {
    byte[] bytes=HexFormat.of().parseHex(text);ByteArrayInputStream buffer=new ByteArrayInputStream(bytes);DataInputStream input=new DataInputStream(buffer);
    Class<?> accounter=Class.forName("uk");Object unlimited=invoke(accounter.getMethod("a"),null);
    Object tag=invoke(Class.forName("uo").getMethod("b",DataInput.class,accounter),null,input,unlimited);
    if(buffer.available()!=0)throw new IllegalArgumentException("参考匿名 NBT 输入含未消费尾部");return tag;
  }
  private static Object javaValue(JsonObject value) throws Exception {
    String type=value.get("type").getAsString();
    return switch(type) {
      case "null" -> null;
      case "string" -> value.get("value").getAsString();
      case "boolean" -> value.get("value").getAsBoolean();
      case "byte" -> Byte.valueOf(value.get("value").getAsString());
      case "short" -> Short.valueOf(value.get("value").getAsString());
      case "int" -> Integer.valueOf(value.get("value").getAsString());
      case "long" -> Long.valueOf(value.get("value").getAsString());
      case "float" -> Float.intBitsToFloat(Integer.parseUnsignedInt(value.get("bits").getAsString(),16));
      case "double" -> Double.longBitsToDouble(Long.parseUnsignedLong(value.get("bits").getAsString(),16));
      case "component" -> codec(false).parse(JsonOps.INSTANCE,value.get("value")).getOrThrow();
      case "list" -> {List<Object> list=new ArrayList<>();for(JsonElement entry:value.getAsJsonArray("values"))list.add(javaValue(entry.getAsJsonObject()));yield list;}
      case "map" -> {Map<Object,Object> map=new LinkedHashMap<>();for(JsonElement entry:value.getAsJsonArray("entries")){JsonObject pair=entry.getAsJsonObject();map.put(javaValue(pair.getAsJsonObject("key")),javaValue(pair.getAsJsonObject("value")));}yield map;}
      default -> throw new IllegalArgumentException("未知参考 Java 值类型："+type);
    };
  }
  private static JsonObject argument(Object value) throws Exception {
    JsonObject result=new JsonObject();
    if(value==null){result.addProperty("kind","null");return result;}
    if(COMPONENT.isInstance(value)) {
      result.addProperty("kind","component");Object collapsed=invoke(COMPONENT.getMethod("d"),value);
      result.addProperty("collapsed",collapsed!=null);if(collapsed!=null)result.add("collapsedUnits",units((String)collapsed));
      result.addProperty("siblings",((List<?>)invoke(COMPONENT.getMethod("c"),value)).size());
    } else {
      result.addProperty("kind",value.getClass().getName());result.add("valueUnits",units(value.toString()));
      if(value instanceof Float f)result.addProperty("bits",String.format(Locale.ROOT,"%08x",Float.floatToRawIntBits(f)));
      if(value instanceof Double d)result.addProperty("bits",String.format(Locale.ROOT,"%016x",Double.doubleToRawLongBits(d)));
    }
    return result;
  }
  private static void inspect(JsonObject result,Object value) throws Exception {
    Object contents=invoke(COMPONENT.getMethod("b"),value);result.addProperty("contentsClass",contents.getClass().getName());
    Object collapsed=invoke(COMPONENT.getMethod("d"),value);result.addProperty("collapsed",collapsed!=null);if(collapsed!=null)result.add("collapsedUnits",units((String)collapsed));
    result.addProperty("siblings",((List<?>)invoke(COMPONENT.getMethod("c"),value)).size());
    if(contents.getClass().getName().equals("yk")) {
      Object[] args=(Object[])invoke(Class.forName("yk").getMethod("d"),contents);JsonArray items=new JsonArray();for(Object item:args)items.add(argument(item));result.add("arguments",items);
    }
  }
  private static JsonObject render(Object value) {
    JsonObject step=new JsonObject();
    try {String text=(String)invoke(COMPONENT.getMethod("getString"),value);step.addProperty("expandStatus","success");step.addProperty("text",text);step.add("textUnits",units(text));}
    catch(Throwable failure){error(step,"expand",failure);}
    step.addProperty("factoryCalls",factoryCalls);step.addProperty("supplierCalls",supplierCalls);return step;
  }
  private static JsonObject execute(JsonObject row) {
    JsonObject result=new JsonObject();result.addProperty("name",row.get("name").getAsString());String mode=row.has("mode")?row.get("mode").getAsString():"json";result.addProperty("mode",mode);
    if(row.has("input")){result.addProperty("input",row.get("input").getAsString());result.add("inputUnits",units(row.get("input").getAsString()));}
    try {context(row);result.addProperty("contextStatus","success");}catch(Throwable failure){error(result,"context",failure);return result;}
    Object value;
    if(mode.equals("direct")) {
      try {List<Object> args=new ArrayList<>();for(JsonElement entry:row.getAsJsonArray("arguments"))args.add(javaValue(entry.getAsJsonObject()));
        value=translation(row.get("key").getAsString(),row.has("fallback")?row.get("fallback").getAsString():null,args.toArray());result.addProperty("constructionStatus","success");
      }catch(Throwable failure){error(result,"construction",failure);return result;}
    } else {
      Codec<Object> selected;DynamicOps<Object> ops;Object input;
      try {selected=codec(mode.equals("flat"));
        if(mode.equals("nbt")||mode.equals("wire")) {input=mode.equals("wire")?wire(row.get("input").getAsString()):nbt(row.get("input").getAsString());ops=(DynamicOps<Object>)Class.forName("up").getField("a").get(null);}
        else {input=mode.equals("flat")?new JsonPrimitive(row.get("input").getAsString()):JsonParser.parseString(row.get("input").getAsString());ops=(DynamicOps<Object>)(DynamicOps<?>)JsonOps.INSTANCE;}
        result.addProperty("inputStatus","success");
      }catch(Throwable failure){error(result,"input",failure);return result;}
      try {DataResult<Object> parsed=selected.parse(ops,input);Optional<Object> decoded=parsed.result();
        parsed.error().ifPresent(detail->{result.addProperty("decodeError",detail.message());result.addProperty("hasPartial",detail.partialValue().isPresent());});
        if(decoded.isEmpty()){result.addProperty("decodeStatus","dataError");return result;}
        value=decoded.get();result.addProperty("decodeStatus","success");
      }catch(Throwable failure){error(result,"decode",failure);return result;}
    }
    try {DataResult<JsonElement> encoded=codec(false).encodeStart(JsonOps.INSTANCE,value);
        encoded.error().ifPresent(detail->result.addProperty("encodeError",detail.message()));
        Optional<JsonElement> output=encoded.result();result.addProperty("encodeStatus",output.isPresent()?"success":"dataError");
        output.ifPresent(element->{String text=element.toString();result.addProperty("encodedText",text);result.add("encodedUnits",units(text));});
    }catch(Throwable failure){error(result,"encode",failure);}
    try {inspect(result,value);}catch(Throwable failure){error(result,"inspect",failure);}
    if(row.has("scenario")&&row.get("scenario").getAsString().equals("languageCache")) {
      JsonArray steps=new JsonArray();steps.add(render(value));
      String key=row.get("cacheKey").getAsString();languageValues.put(key,row.get("changedTemplate").getAsString());steps.add(render(value));
      try{installLanguage(makeLanguage(languageValues));steps.add(render(value));}catch(Throwable failure){JsonObject failed=new JsonObject();error(failed,"context",failure);steps.add(failed);}
      result.add("steps",steps);
    } else if(row.has("scenario")&&row.get("scenario").getAsString().equals("keybindCache")) {
      JsonArray steps=new JsonArray();steps.add(render(value));String key=row.get("cacheKey").getAsString();
      keybindValues.put(key,"second");steps.add(render(value));
      try {LinkedHashMap<String,String> next=new LinkedHashMap<>();next.put(key,"third");installResolver(next,false,false);steps.add(render(value));Object fresh=invoke(COMPONENT.getMethod("d",String.class),null,key);steps.add(render(fresh));}
      catch(Throwable failure){JsonObject failed=new JsonObject();error(failed,"context",failure);steps.add(failed);}
      result.add("steps",steps);
    } else for(var entry:render(value).entrySet())result.add(entry.getKey(),entry.getValue());
    return result;
  }
  private static JsonArray coreClassIdentities() throws Exception {
    JsonArray identities=new JsonArray();
    for(String resource:List.of(
      "java/lang/Byte.class","java/lang/Short.class","java/lang/Integer.class","java/lang/Long.class",
      "java/lang/Float.class","java/lang/Double.class","jdk/internal/math/FloatToDecimal.class",
      "jdk/internal/math/DoubleToDecimal.class","jdk/internal/math/MathUtils.class","jdk/internal/math/FloatingDecimal.class",
      "java/lang/String.class","java/lang/StringBuilder.class","java/lang/AbstractStringBuilder.class",
      "java/lang/StringLatin1.class","java/lang/StringUTF16.class","java/lang/Boolean.class","java/util/UUID.class",
      "java/util/regex/Pattern.class","java/util/regex/Matcher.class","java/math/BigDecimal.class","java/math/BigInteger.class",
      "java/util/ArrayList.class","java/util/LinkedHashMap.class","java/util/AbstractCollection.class","java/util/AbstractMap.class")) {
      byte[] bytes;try(InputStream stream=String.class.getResourceAsStream("/"+resource)){if(stream==null)throw new IOException("缺少核心类资源："+resource);bytes=stream.readAllBytes();}
      if(bytes.length<8||bytes[0]!=(byte)0xca||bytes[1]!=(byte)0xfe||bytes[2]!=(byte)0xba||bytes[3]!=(byte)0xbe)throw new IOException("核心类资源不是 class："+resource);
      JsonObject entry=new JsonObject();entry.addProperty("resource",resource);entry.addProperty("major",((bytes[6]&255)<<8)|(bytes[7]&255));
      entry.addProperty("bytes",bytes.length);entry.addProperty("sha256",HexFormat.of().formatHex(java.security.MessageDigest.getInstance("SHA-256").digest(bytes)));identities.add(entry);
    }
    return identities;
  }
  public static void main(String[] args) throws Exception {
    if(args.length>1||(args.length==1&&!args[0].equals("--identity")))throw new IllegalArgumentException("参考输入由 stdin 传入；--identity 输出运行身份");
    System.setOut(System.err);
    Class.forName("ab").getMethod("a").invoke(null);Class.forName("akt").getMethod("a").invoke(null);
    COMPONENT=Class.forName("wz");LANGUAGE=Class.forName("tw");defaultLanguage=invoke(LANGUAGE.getMethod("a"),null);
    resolverField=Class.forName("ye").getDeclaredField("a");resolverField.setAccessible(true);defaultResolver=resolverField.get(null);
    if(args.length==1) {
      JsonObject identity=new JsonObject();identity.addProperty("javaVersion",System.getProperty("java.version"));identity.addProperty("javaRuntimeVersion",System.getProperty("java.runtime.version"));
      identity.addProperty("javaVmName",System.getProperty("java.vm.name"));identity.addProperty("javaVendor",System.getProperty("java.vendor"));identity.addProperty("componentClass",COMPONENT.getName());identity.addProperty("languageClass",LANGUAGE.getName());
      byte[] resource;try(InputStream stream=COMPONENT.getClassLoader().getResourceAsStream("assets/minecraft/lang/en_us.json")){resource=stream.readAllBytes();}
      identity.addProperty("defaultLanguageResourceBytes",resource.length);identity.addProperty("defaultLanguageResourceSha256",HexFormat.of().formatHex(java.security.MessageDigest.getInstance("SHA-256").digest(resource)));
      identity.add("coreClasses",coreClassIdentities());
      identity.addProperty("defaultLanguageEntries",JsonParser.parseString(new String(resource,StandardCharsets.UTF_8)).getAsJsonObject().size());OUT.println(ascii(GSON.toJson(identity)));return;
    }
    try(BufferedReader input=new BufferedReader(new InputStreamReader(System.in,StandardCharsets.UTF_8))){String line;while((line=input.readLine())!=null){if(!line.isEmpty())OUT.println(ascii(GSON.toJson(execute(JsonParser.parseString(line).getAsJsonObject()))));}}
  }
}
