package craftbody.research;

import com.google.gson.*;
import com.mojang.serialization.*;
import com.mojang.brigadier.StringReader;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.lang.reflect.*;
import java.util.*;

public final class StyleEventsProbe {
  private static final Gson G=new GsonBuilder().serializeNulls().disableHtmlEscaping().create();
  private static final PrintStream OUT=new PrintStream(new FileOutputStream(FileDescriptor.out),true,StandardCharsets.UTF_8);
  private static Method TAG_ID,TAG_STRING,NUMBER;
  private static Object field(Object owner,String name) throws Exception {
    Field item=owner.getClass().getDeclaredField(name);item.setAccessible(true);return item.get(owner);
  }
  private static Object staticField(String type,String name) throws Exception {
    Field item=Class.forName(type).getDeclaredField(name);item.setAccessible(true);return item.get(null);
  }
  private static Object call(Object owner,String name) throws Exception{Method method=owner.getClass().getDeclaredMethod(name);method.setAccessible(true);return method.invoke(owner);}
  private static Throwable unwrap(Throwable value){while(value instanceof InvocationTargetException&&value.getCause()!=null)value=value.getCause();return value;}
  private static JsonArray units(String text){JsonArray out=new JsonArray();for(int i=0;i<text.length();i++)out.add((int)text.charAt(i));return out;}
  private static JsonElement string(String value){if(value==null)return JsonNull.INSTANCE;JsonObject out=new JsonObject();out.addProperty("value",value);out.add("units",units(value));return out;}
  private static String json(JsonElement value){
    String text=G.toJson(value);StringBuilder out=new StringBuilder();
    for(int i=0;i<text.length();i++){char unit=text.charAt(i);if(Character.isSurrogate(unit))out.append(String.format(Locale.ROOT,"\\u%04x",(int)unit));else out.append(unit);}
    return out.toString();
  }
  private static JsonObject color(Object value) throws Exception {
    JsonObject out=new JsonObject();int rgb=(Integer)call(value,"a");out.addProperty("rgb",rgb);
    out.addProperty("bits",HexFormat.of().toHexDigits(rgb));out.add("name",string((String)field(value,"f")));
    out.add("serialized",string((String)call(value,"b")));out.add("formatted",string((String)call(value,"c")));return out;
  }
  private static JsonObject action(Object value) throws Exception {
    JsonObject out=new JsonObject();out.addProperty("enumName",((Enum<?>)value).name());
    out.add("name",string((String)call(value,"c")));out.addProperty("allowedFromServer",(Boolean)call(value,"a"));return out;
  }
  private static JsonObject click(Object value) throws Exception {
    JsonObject out=new JsonObject();out.add("action",action(call(value,"a")));out.add("value",string((String)call(value,"b")));return out;
  }
  private static JsonObject style(Object value) throws Exception {
    JsonObject out=new JsonObject();Object c=field(value,"c"),click=field(value,"i"),hover=field(value,"j");
    out.add("color",c==null?JsonNull.INSTANCE:color(c));
    String[] fields={"d","e","f","g","h"},names={"bold","italic","underlined","strikethrough","obfuscated"};
    for(int i=0;i<fields.length;i++){Boolean flag=(Boolean)field(value,fields[i]);if(flag==null)out.add(names[i],JsonNull.INSTANCE);else out.addProperty(names[i],flag);}
    out.add("clickEvent",click==null?JsonNull.INSTANCE:click(click));
    if(hover!=null)throw new IllegalStateException("Unexpected hover payload outside leaf integration scope");
    out.add("hoverEvent",JsonNull.INSTANCE);out.add("insertion",string((String)field(value,"k")));
    Object font=field(value,"l");out.add("font",font==null?JsonNull.INSTANCE:string(font.toString()));
    out.addProperty("emptyIdentity",value==staticField("xw","a"));out.addProperty("isEmpty",(Boolean)call(value,"g"));
    out.add("effectiveFont",string(call(value,"k").toString()));
    JsonObject flags=new JsonObject();String[] getters={"b","c","e","d","f"};
    for(int i=0;i<getters.length;i++)flags.addProperty(names[i],(Boolean)call(value,getters[i]));out.add("effectiveFlags",flags);return out;
  }
  private static JsonObject domain(String kind,Object value) throws Exception {
    return switch(kind){case "color"->color(value);case "click"->click(value);case "style"->style(value);default->throw new IllegalArgumentException("Unknown kind: "+kind);};
  }
  @SuppressWarnings("unchecked")
  private static Codec<Object> codec(String kind) throws Exception {
    return (Codec<Object>)switch(kind){case "color"->staticField("xy","a");case "click"->staticField("wx","a");case "style"->staticField("xw$b","b");default->throw new IllegalArgumentException("Unknown kind: "+kind);};
  }
  private static boolean container(int id){return id==7||id==9||id==10||id==11||id==12;}
  private static Object primitiveArray(Object tag) throws Exception {
    for(Field item:tag.getClass().getDeclaredFields())if(!Modifier.isStatic(item.getModifiers())&&item.getType().isArray()&&item.getType().getComponentType().isPrimitive()){item.setAccessible(true);return item.get(tag);}
    throw new IllegalStateException("Missing primitive array");
  }
  @SuppressWarnings("unchecked")
  private static JsonObject tags(Object root) throws Exception {
    List<Object> pending=new ArrayList<>();List<Integer> depths=new ArrayList<>();pending.add(root);depths.add(1);
    JsonArray records=new JsonArray();int maxDepth=1;
    String[] names={"end","byte","short","int","long","float","double","byteArray","string","list","compound","intArray","longArray"};
    for(int index=0;index<pending.size();index++){
      Object tag=pending.get(index);int id=((Byte)TAG_ID.invoke(tag)).intValue(),depth=depths.get(index);JsonObject row=new JsonObject();
      row.addProperty("index",index);row.addProperty("id",id);row.addProperty("type",names[id]);row.addProperty("class",tag.getClass().getName());
      if(container(id))maxDepth=Math.max(maxDepth,depth);
      if(id>=1&&id<=6){java.lang.Number n=(java.lang.Number)NUMBER.invoke(tag);
        if(id==4)row.addProperty("value",n.longValue()+"");
        else if(id==5){row.addProperty("value",Float.toString(n.floatValue()));row.addProperty("bits",HexFormat.of().toHexDigits(Float.floatToRawIntBits(n.floatValue())));}
        else if(id==6){row.addProperty("value",Double.toString(n.doubleValue()));row.addProperty("bits",HexFormat.of().toHexDigits(Double.doubleToRawLongBits(n.doubleValue())));}
        else row.addProperty("value",n.intValue());
      }else if(id==8){String text=(String)TAG_STRING.invoke(tag);row.add("string",string(text));}
      else if(id==10){Map<String,Object> values=(Map<String,Object>)field(tag,"x");JsonArray entries=new JsonArray();
        for(var pair:new TreeMap<>(values).entrySet()){Object child=pair.getValue();int childId=((Byte)TAG_ID.invoke(child)).intValue();JsonObject entry=new JsonObject();
          entry.add("name",string(pair.getKey()));entry.addProperty("tag",pending.size());entries.add(entry);pending.add(child);depths.add(depth+(container(childId)?1:0));}
        row.add("entries",entries);
      }else if(id==9){List<Object> values=(List<Object>)field(tag,"c");row.addProperty("elementType",((Byte)field(tag,"w")).intValue());JsonArray children=new JsonArray();
        for(Object child:values){int childId=((Byte)TAG_ID.invoke(child)).intValue();children.add(pending.size());pending.add(child);depths.add(depth+(container(childId)?1:0));}
        row.add("elements",children);
      }else if(id==7||id==11||id==12){Object values=primitiveArray(tag);JsonArray list=new JsonArray();
        for(int i=0;i<Array.getLength(values);i++)if(id==12)list.add(Array.getLong(values,i)+"");else list.add(((java.lang.Number)Array.get(values,i)).intValue());row.add("values",list);
      }else if(id!=0)throw new IllegalStateException("Unknown tag id: "+id);records.add(row);
    }
    JsonObject out=new JsonObject();out.addProperty("root",0);out.addProperty("tagCount",records.size());out.addProperty("maxContainerDepth",maxDepth);out.add("tags",records);return out;
  }
  private static Object nbt(String text) throws Exception {
    StringReader reader=new StringReader(text);Object parser=Class.forName("uz").getConstructor(StringReader.class).newInstance(reader);
    Object tag=Class.forName("uz").getMethod("d").invoke(parser);reader.skipWhitespace();
    if(reader.canRead())throw new IllegalArgumentException("Reference SNBT contains unconsumed suffix");return tag;
  }
  private static Object wire(String text) throws Exception {
    ByteArrayInputStream buffer=new ByteArrayInputStream(HexFormat.of().parseHex(text));DataInputStream input=new DataInputStream(buffer);
    Class<?> accounter=Class.forName("uk");Object unlimited=accounter.getMethod("a").invoke(null);
    Object tag=Class.forName("uo").getMethod("b",DataInput.class,accounter).invoke(null,input,unlimited);
    if(buffer.available()!=0)throw new IllegalArgumentException("Reference unnamed NBT contains unconsumed suffix");return tag;
  }
  private static void failure(JsonObject row,String phase,Throwable thrown){
    Throwable cause=unwrap(thrown);row.addProperty(phase+"Status",phase.equals("input")&&(cause instanceof JsonParseException||cause.getClass().getName().equals("com.mojang.brigadier.exceptions.CommandSyntaxException"))?"syntaxError":"hardException");row.addProperty(phase+"Exception",cause.getClass().getName());row.add("message",string(cause.getMessage()));
  }
  @SuppressWarnings("unchecked")
  private static JsonObject encoded(Codec<Object> codec,DynamicOps<Object> ops,Object value,boolean nbt) throws Exception {
    JsonObject out=new JsonObject();DataResult<Object> data=codec.encodeStart(ops,value);Optional<Object> result=data.result();
    out.addProperty("status",result.isPresent()?"success":"dataError");
    if(data.error().isPresent()){var error=data.error().get();out.add("error",string(error.message()));out.addProperty("hasPartial",error.partialValue().isPresent());}
    if(result.isPresent()){Object output=result.get();String text=output.toString();out.add("text",string(text));if(nbt)out.add("nbt",tags(output));else out.add("json",((JsonElement)output).deepCopy());}
    return out;
  }
  @SuppressWarnings("unchecked")
  private static JsonObject execute(JsonObject input){
    JsonObject row=new JsonObject();String name=input.get("name").getAsString(),kind=input.get("kind").getAsString(),mode=input.get("mode").getAsString(),raw=input.get("input").getAsString();
    row.addProperty("name",name);row.addProperty("kind",kind);row.addProperty("mode",mode);row.add("input",string(raw));
    Object value;DynamicOps<Object> ops;Codec<Object> selected;
    try{selected=codec(kind);if(mode.equals("json")||mode.equals("direct")){value=JsonParser.parseString(raw);ops=(DynamicOps<Object>)(DynamicOps<?>)JsonOps.INSTANCE;}
      else if(mode.equals("nbt")||mode.equals("wire")){value=mode.equals("wire")?wire(raw):nbt(raw);ops=(DynamicOps<Object>)staticField("up","a");row.add("inputNbt",tags(value));}
      else throw new IllegalArgumentException("Unknown mode: "+mode);row.addProperty("inputStatus","success");
    }catch(Throwable error){failure(row,"input",error);return row;}
    Object decoded;
    try{
      if(mode.equals("direct")){
        JsonElement direct=(JsonElement)value;
        if(kind.equals("color"))decoded=Class.forName("xy").getMethod("a",int.class).invoke(null,direct.getAsInt());
        else if(kind.equals("click")){
          JsonObject object=direct.getAsJsonObject();Class<?> type=Class.forName("wx$a");Object action=type.getMethod("valueOf",String.class).invoke(null,object.get("action").getAsString());
          decoded=Class.forName("wx").getConstructor(type,String.class).newInstance(action,object.get("value").getAsString());
        }else throw new IllegalArgumentException("Unsupported direct kind: "+kind);
        row.addProperty("constructionStatus","success");row.add("domain",domain(kind,decoded));
      }else{
      DataResult<Object> data=selected.parse(ops,value);Optional<Object> result=data.result();
      if(data.error().isPresent()){var error=data.error().get();row.add("decodeError",string(error.message()));row.addProperty("hasPartial",error.partialValue().isPresent());if(error.partialValue().isPresent())row.add("partialDomain",domain(kind,error.partialValue().get()));}
      if(result.isEmpty()){row.addProperty("decodeStatus","dataError");return row;}
      decoded=result.get();row.addProperty("decodeStatus","success");row.add("domain",domain(kind,decoded));
      }
    }catch(Throwable error){failure(row,"decode",error);return row;}
    try{row.add("encodeJson",encoded(selected,(DynamicOps<Object>)(DynamicOps<?>)JsonOps.INSTANCE,decoded,false));row.add("encodeNbt",encoded(selected,(DynamicOps<Object>)staticField("up","a"),decoded,true));}
    catch(Throwable error){failure(row,"encode",error);}
    return row;
  }
  private static JsonArray coreClasses() throws Exception {
    JsonArray out=new JsonArray();
    for(String resource:new String[]{
      "java/lang/Number.class","java/lang/Byte.class","java/lang/Short.class","java/lang/Integer.class","java/lang/Long.class",
      "java/lang/Float.class","java/lang/Double.class","java/lang/String.class","java/lang/StringBuilder.class","java/lang/Character.class",
      "java/lang/NumberFormatException.class","java/lang/IllegalArgumentException.class","java/lang/StringIndexOutOfBoundsException.class",
      "java/lang/StackOverflowError.class","java/lang/reflect/InvocationTargetException.class","java/lang/reflect/Field.class","java/lang/reflect/Method.class",
      "java/util/ArrayList.class","java/util/TreeMap.class","java/util/IdentityHashMap.class","java/util/HexFormat.class",
      "jdk/internal/math/FloatingDecimal.class","jdk/internal/math/FloatToDecimal.class","jdk/internal/math/DoubleToDecimal.class","jdk/internal/math/MathUtils.class",
      "java/util/Formatter.class","java/util/Formatter$FormatSpecifier.class","java/util/Locale.class",
      "java/lang/reflect/Array.class","java/util/regex/Pattern.class","java/util/regex/Matcher.class","java/util/HashMap.class",
      "java/lang/Boolean.class","java/lang/Enum.class","java/lang/Class.class","java/lang/CharacterData.class","java/lang/CharacterData00.class",
      "java/lang/CharacterDataLatin1.class","java/lang/invoke/InnerClassLambdaMetafactory.class","java/lang/invoke/LambdaMetafactory.class",
      "java/util/UUID.class","java/util/Optional.class","java/util/ImmutableCollections.class","java/util/ImmutableCollections$List12.class",
      "java/util/ImmutableCollections$ListN.class","java/util/function/Predicate.class","java/util/function/ToDoubleFunction.class",
      "java/lang/AbstractStringBuilder.class","java/lang/StringLatin1.class","java/lang/StringUTF16.class"
    }){
      byte[] bytes;try(InputStream stream=ClassLoader.getSystemResourceAsStream(resource)){if(stream==null)throw new IOException("Missing core resource: "+resource);bytes=stream.readAllBytes();}
      if(bytes.length<8||bytes[0]!=(byte)0xca||bytes[1]!=(byte)0xfe||bytes[2]!=(byte)0xba||bytes[3]!=(byte)0xbe)throw new IOException("Invalid core resource");
      JsonObject row=new JsonObject();row.addProperty("resource",resource);row.addProperty("major",((bytes[6]&255)<<8)|(bytes[7]&255));row.addProperty("bytes",bytes.length);
      row.addProperty("sha256",HexFormat.of().formatHex(java.security.MessageDigest.getInstance("SHA-256").digest(bytes)));out.add(row);
    }return out;
  }
  private static JsonObject catalog() throws Exception {
    JsonObject out=new JsonObject();JsonArray actions=new JsonArray();for(Object value:Class.forName("wx$a").getEnumConstants())actions.add(action(value));out.add("clickActions",actions);
    Map<?,?> named=(Map<?,?>)staticField("xy","d");JsonArray colors=new JsonArray();
    List<Object> keys=new ArrayList<>(named.keySet());keys.sort(Comparator.comparing(Object::toString));
    for(Object key:keys){JsonObject pair=new JsonObject();pair.add("key",string(key.toString()));pair.add("color",color(named.get(key)));colors.add(pair);}out.add("namedColors",colors);return out;
  }
  public static void main(String[] args) throws Exception {
    if(args.length>1||(args.length==1&&!args[0].equals("--identity")&&!args[0].equals("--catalog")))throw new IllegalArgumentException("Use stdin JSONL, --identity or --catalog");
    System.setOut(System.err);
    if(args.length==1&&args[0].equals("--identity")){
      JsonObject out=new JsonObject();out.addProperty("javaVersion",System.getProperty("java.version"));out.addProperty("javaRuntimeVersion",System.getProperty("java.runtime.version"));
      out.addProperty("javaVmName",System.getProperty("java.vm.name"));out.addProperty("javaVendor",System.getProperty("java.vendor"));out.add("coreClasses",coreClasses());OUT.println(json(out));return;
    }
    Class.forName("ab").getMethod("a").invoke(null);Class.forName("akt").getMethod("a").invoke(null);
    TAG_ID=Class.forName("uy").getMethod("b");TAG_STRING=Class.forName("uy").getMethod("s_");NUMBER=Class.forName("ur").getMethod("l");
    if(args.length==1){OUT.println(json(catalog()));return;}
    try(BufferedReader input=new BufferedReader(new InputStreamReader(System.in,StandardCharsets.UTF_8))){String line;while((line=input.readLine())!=null)if(!line.isEmpty())OUT.println(json(execute(JsonParser.parseString(line).getAsJsonObject())));}
  }
}
