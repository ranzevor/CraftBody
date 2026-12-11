package craftbody.research;

import com.google.gson.*;
import com.mojang.brigadier.StringReader;
import com.mojang.brigadier.exceptions.CommandSyntaxException;
import it.unimi.dsi.fastutil.objects.Object2IntMap;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.lang.reflect.*;
import java.util.*;

public final class NbtPathProbe {
  private static final Gson G=new GsonBuilder().serializeNulls().disableHtmlEscaping().create();
  private static final PrintStream OUT=new PrintStream(new FileOutputStream(FileDescriptor.out),true,StandardCharsets.UTF_8);
  private static Object PARSER;
  private static Method PARSE,TAG_ID,TAG_STRING,NUMBER;
  private static final String[] TAG_NAMES={"end","byte","short","int","long","float","double","byteArray","string","list","compound","intArray","longArray"};
  private static Object field(Object object,String name) throws ReflectiveOperationException {
    Field field=object.getClass().getDeclaredField(name);field.setAccessible(true);return field.get(object);
  }
  private static String json(JsonElement value) {
    String text=G.toJson(value);StringBuilder output=new StringBuilder();
    for(int i=0;i<text.length();i++) {
      char unit=text.charAt(i);
      if(Character.isSurrogate(unit))output.append(String.format("\\u%04x",(int)unit));else output.append(unit);
    }
    return output.toString();
  }
  private static JsonArray units(String text){
    JsonArray out=new JsonArray();for(int i=0;i<text.length();i++)out.add((int)text.charAt(i));return out;
  }
  private static boolean container(int id){return id==7||id==9||id==10||id==11||id==12;}
  private static Object primitiveArray(Object tag) throws ReflectiveOperationException {
    for(Field field:tag.getClass().getDeclaredFields()){
      if(!Modifier.isStatic(field.getModifiers())&&field.getType().isArray()&&field.getType().getComponentType().isPrimitive()){
        field.setAccessible(true);return field.get(tag);
      }
    }
    throw new IllegalStateException("Missing primitive array: "+tag.getClass().getName());
  }
  @SuppressWarnings("unchecked")
  private static JsonObject pattern(Object root) throws ReflectiveOperationException {
    List<Object> pending=new ArrayList<>();List<Integer> depths=new ArrayList<>();
    pending.add(root);depths.add(1);JsonArray records=new JsonArray();int maxDepth=1;
    for(int index=0;index<pending.size();index++){
      Object tag=pending.get(index);int id=((Byte)TAG_ID.invoke(tag)).intValue(),depth=depths.get(index);
      JsonObject row=new JsonObject();row.addProperty("index",index);row.addProperty("id",id);
      row.addProperty("type",TAG_NAMES[id]);row.addProperty("class",tag.getClass().getName());
      if(container(id))maxDepth=Math.max(maxDepth,depth);
      if(id>=1&&id<=6){
        java.lang.Number number=(java.lang.Number)NUMBER.invoke(tag);
        if(id==4)row.addProperty("value",number.longValue()+"");
        else if(id==5){row.addProperty("value",Float.toString(number.floatValue()));row.addProperty("bits",HexFormat.of().toHexDigits(Float.floatToRawIntBits(number.floatValue())));}
        else if(id==6){row.addProperty("value",Double.toString(number.doubleValue()));row.addProperty("bits",HexFormat.of().toHexDigits(Double.doubleToRawLongBits(number.doubleValue())));}
        else row.addProperty("value",number.intValue());
      }else if(id==8){
        String value=(String)TAG_STRING.invoke(tag);row.addProperty("value",value);row.add("units",units(value));
      }else if(id==10){
        Map<String,Object> values=(Map<String,Object>)field(tag,"x");JsonArray entries=new JsonArray();
        for(var entry:new TreeMap<>(values).entrySet()){
          Object child=entry.getValue();int childId=((Byte)TAG_ID.invoke(child)).intValue();
          JsonObject pair=new JsonObject();pair.addProperty("name",entry.getKey());pair.add("nameUnits",units(entry.getKey()));
          pair.addProperty("tag",pending.size());entries.add(pair);pending.add(child);depths.add(depth+(container(childId)?1:0));
        }
        row.add("entries",entries);
      }else if(id==9){
        List<Object> values=(List<Object>)field(tag,"c");row.addProperty("elementType",((Byte)field(tag,"w")).intValue());
        JsonArray children=new JsonArray();
        for(Object child:values){
          int childId=((Byte)TAG_ID.invoke(child)).intValue();children.add(pending.size());
          pending.add(child);depths.add(depth+(container(childId)?1:0));
        }
        row.add("elements",children);
      }else if(id==7||id==11||id==12){
        Object values=primitiveArray(tag);JsonArray array=new JsonArray();
        for(int i=0;i<Array.getLength(values);i++){
          if(id==12)array.add(Array.getLong(values,i)+"");else array.add(((java.lang.Number)Array.get(values,i)).intValue());
        }
        row.add("values",array);
      }else if(id!=0)throw new IllegalStateException("Unsupported tag id: "+id);
      records.add(row);
    }
    JsonObject out=new JsonObject();out.addProperty("root",0);out.addProperty("tagCount",records.size());
    out.addProperty("maxContainerDepth",maxDepth);out.add("tags",records);return out;
  }
  private static Object capturedPattern(Object predicate) throws ReflectiveOperationException {
    Object captured=null;int count=0;
    for(Field field:predicate.getClass().getDeclaredFields()){
      if(!Modifier.isStatic(field.getModifiers())&&field.getType().getName().equals("ub")){
        field.setAccessible(true);captured=field.get(predicate);count++;
      }
    }
    if(count!=1)throw new IllegalStateException("Expected one CompoundTag predicate capture");
    return captured;
  }
  @SuppressWarnings("unchecked")
  private static JsonObject observe(Object path) throws ReflectiveOperationException {
    JsonObject out=new JsonObject();out.addProperty("class",path.getClass().getName());out.addProperty("original",(String)field(path,"b"));
    Object[] nodes=(Object[])field(path,"d");Object2IntMap<Object> positions=(Object2IntMap<Object>)field(path,"c");
    out.addProperty("nodeCount",nodes.length);out.addProperty("positionMapSize",positions.size());
    Method estimate=path.getClass().getDeclaredMethod("b");estimate.setAccessible(true);out.addProperty("estimatedPathDepth",(Integer)estimate.invoke(path));
    IdentityHashMap<Object,Integer> identities=new IdentityHashMap<>();JsonArray result=new JsonArray();
    for(int index=0;index<nodes.length;index++){
      Object node=nodes[index];String type=node.getClass().getName();JsonObject row=new JsonObject();
      row.addProperty("class",type);row.addProperty("originalPosition",positions.getInt(node));
      identities.putIfAbsent(node,index);row.addProperty("firstIdentityIndex",identities.get(node));
      switch(type){
        case "fl$a" -> row.addProperty("kind","allElements");
        case "fl$b" -> {row.addProperty("kind","compoundChild");String name=(String)field(node,"a");row.addProperty("name",name);row.add("nameUnits",units(name));}
        case "fl$c" -> {row.addProperty("kind","indexedElement");row.addProperty("index",(Integer)field(node,"a"));}
        case "fl$d" -> {row.addProperty("kind","matchElement");row.addProperty("patternSource","field");row.add("pattern",pattern(field(node,"a")));}
        case "fl$e" -> {
          row.addProperty("kind","matchObject");String name=(String)field(node,"a");row.addProperty("name",name);row.add("nameUnits",units(name));
          row.addProperty("patternSource","field");row.add("pattern",pattern(field(node,"b")));
        }
        case "fl$f" -> {row.addProperty("kind","matchRootObject");row.addProperty("patternSource","predicateCapture");row.add("pattern",pattern(capturedPattern(field(node,"a"))));}
        default -> throw new IllegalStateException("Unexpected NbtPath Node: "+type);
      }
      result.add(row);
    }
    out.add("nodes",result);return out;
  }
  private static Throwable unwrap(Throwable error){
    while(error instanceof InvocationTargetException&&error.getCause()!=null)error=error.getCause();return error;
  }
  private static JsonObject run(JsonObject input){
    String raw=input.get("raw").getAsString();int initial=input.get("cursor").getAsInt();
    StringReader reader=new StringReader(raw);reader.setCursor(initial);String phase="parse";
    JsonObject out=new JsonObject();out.addProperty("name",input.get("name").getAsString());
    out.addProperty("raw",raw);out.add("rawUnits",units(raw));out.addProperty("initialCursor",initial);
    try{
      Object path=PARSE.invoke(PARSER,reader);out.addProperty("parse","returned");phase="observe";
      out.add("compiled",observe(path));out.addProperty("status","success");
    }catch(Throwable error){
      error=unwrap(error);
      if(error instanceof CommandSyntaxException syntax){
        out.addProperty("status","syntaxError");out.addProperty("exception",error.getClass().getName());
        out.addProperty("message",syntax.getMessage());out.addProperty("rawMessage",syntax.getRawMessage().getString());
        out.addProperty("exceptionCursor",syntax.getCursor());out.addProperty("context",syntax.getContext());
      }else{
        out.addProperty("status","hardException");out.addProperty("phase",phase);
        out.addProperty("exception",error.getClass().getName());out.addProperty("message",error.getMessage());
      }
    }
    out.addProperty("cursor",reader.getCursor());out.addProperty("remaining",reader.getRemaining());
    out.add("remainingUnits",units(reader.getRemaining()));return out;
  }
  private static JsonArray coreClassIdentities() throws Exception{
    JsonArray out=new JsonArray();
    for(String resource:new String[]{
      "java/lang/Number.class","java/lang/Byte.class","java/lang/Short.class","java/lang/Integer.class","java/lang/Long.class",
      "java/lang/Float.class","java/lang/Double.class","java/lang/String.class","java/lang/StringBuilder.class","java/lang/Character.class",
      "java/lang/NumberFormatException.class","java/lang/IllegalArgumentException.class","java/lang/StringIndexOutOfBoundsException.class",
      "java/lang/StackOverflowError.class","java/lang/reflect/InvocationTargetException.class","java/lang/reflect/Field.class","java/lang/reflect/Method.class",
      "java/util/ArrayList.class","java/util/TreeMap.class","java/util/IdentityHashMap.class","java/util/HexFormat.class",
      "jdk/internal/math/FloatingDecimal.class","jdk/internal/math/FloatToDecimal.class","jdk/internal/math/DoubleToDecimal.class","jdk/internal/math/MathUtils.class",
      "java/util/Formatter.class","java/util/Formatter$FormatSpecifier.class","java/util/Locale.class",
      "java/lang/reflect/Array.class","java/util/regex/Pattern.class","java/util/regex/Matcher.class","java/util/HashMap.class"
    }){
      byte[] bytes;try(InputStream input=ClassLoader.getSystemResourceAsStream(resource)){
        if(input==null)throw new IOException("Missing core class: "+resource);bytes=input.readAllBytes();
      }
      if(bytes.length<8||bytes[0]!=(byte)0xca||bytes[1]!=(byte)0xfe||bytes[2]!=(byte)0xba||bytes[3]!=(byte)0xbe)
        throw new IOException("Invalid core class: "+resource);
      JsonObject row=new JsonObject();row.addProperty("resource",resource);row.addProperty("major",((bytes[6]&255)<<8)|(bytes[7]&255));
      row.addProperty("bytes",bytes.length);row.addProperty("sha256",HexFormat.of().formatHex(java.security.MessageDigest.getInstance("SHA-256").digest(bytes)));out.add(row);
    }
    return out;
  }
  public static void main(String[] args) throws Exception{
    if(args.length>1||(args.length==1&&!args[0].equals("--identity")))throw new IllegalArgumentException("Use stdin JSONL or --identity");
    System.setOut(System.err);
    if(args.length==1){
      JsonObject identity=new JsonObject();identity.addProperty("javaVersion",System.getProperty("java.version"));
      identity.addProperty("javaRuntimeVersion",System.getProperty("java.runtime.version"));identity.addProperty("javaVmName",System.getProperty("java.vm.name"));
      identity.addProperty("javaVendor",System.getProperty("java.vendor"));identity.add("coreClasses",coreClassIdentities());OUT.println(json(identity));return;
    }
    Class.forName("ab").getMethod("a").invoke(null);Class.forName("akt").getMethod("a").invoke(null);
    Class<?> type=Class.forName("fl");PARSER=type.getConstructor().newInstance();PARSE=type.getMethod("a",StringReader.class);
    TAG_ID=Class.forName("uy").getMethod("b");TAG_STRING=Class.forName("uy").getMethod("s_");NUMBER=Class.forName("ur").getMethod("l");
    try(BufferedReader input=new BufferedReader(new InputStreamReader(System.in,StandardCharsets.UTF_8))){
      String line;while((line=input.readLine())!=null){if(!line.isEmpty())OUT.println(json(run(JsonParser.parseString(line).getAsJsonObject())));}
    }
  }
}
