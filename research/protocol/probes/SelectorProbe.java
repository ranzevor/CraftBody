package craftbody.research;

import com.google.gson.*;
import com.mojang.brigadier.StringReader;
import com.mojang.brigadier.exceptions.CommandSyntaxException;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.lang.reflect.*;
import java.util.*;

public final class SelectorProbe {
  private static final Gson G=new GsonBuilder().serializeNulls().disableHtmlEscaping().create();
  private static final PrintStream OUT=new PrintStream(new FileOutputStream(FileDescriptor.out),true,StandardCharsets.UTF_8);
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

  private static final String[] OPTIONS={"name","distance","level","x","y","z","dx","dy","dz","x_rotation","y_rotation","limit","sort","gamemode","team","type","tag","nbt","scores","advancements","predicate"};
  private static Class<?> PARSER_CLASS;
  private static final Map<Class<?>,String> ROLES=new HashMap<>();
  private static Object staticField(String type,String name) throws Exception{
    Field item=Class.forName(type).getDeclaredField(name);item.setAccessible(true);return item.get(null);
  }
  private static Object call(Object value,String name) throws Exception{return value.getClass().getMethod(name).invoke(value);}
  private static void role(Object value,String name){
    String previous=ROLES.putIfAbsent(value.getClass(),name);
    if(previous!=null&&!previous.equals(name))throw new IllegalStateException("Conflicting closure roles: "+previous+" / "+name);
  }
  @SuppressWarnings("unchecked")
  private static List<Object> predicates(Object parser) throws Exception{return (List<Object>)field(parser,"M");}
  private static List<Object> captures(Object value) throws Exception{
    List<Field> fields=new ArrayList<>();
    for(Field item:value.getClass().getDeclaredFields())if(!Modifier.isStatic(item.getModifiers()))fields.add(item);
    fields.sort(Comparator.comparing(Field::getName));List<Object> result=new ArrayList<>();
    for(Field item:fields){item.setAccessible(true);result.add(item.get(value));}return result;
  }
  private static Object calibration(String raw) throws Exception{
    Object parser=PARSER_CLASS.getConstructor(StringReader.class,boolean.class).newInstance(new StringReader(raw),true);
    PARSE.invoke(parser);return parser;
  }
  private static void calibrate() throws Exception{
    Object base=calibration("@e");for(Object predicate:predicates(base))role(predicate,"alive");
    Object near=calibration("@n");for(Object predicate:predicates(near))role(predicate,"alive");
    String[][] samples={
      {"name","@e[name=probe]"},{"gamemode","@e[gamemode=survival]"},{"team","@e[team=probe]"},
      {"type","@e[type=pig]"},{"typeTag","@e[type=#probe]"},{"tag","@e[tag=probe]"},
      {"nbt","@e[nbt={probe:1}]"},{"scores","@e[scores={probe=1}]"},
      {"advancements","@e[advancements={probe:done=true}]"},{"predicate","@e[predicate=probe:yes]"},
      {"level","@e[level=1]"},{"rotation","@e[x_rotation=1]"}
    };
    for(String[] sample:samples){
      List<Object> values=predicates(calibration(sample[1]));role(values.get(values.size()-1),sample[0]);
    }
    for(String axis:new String[]{"x","y"}){
      List<Object> values=predicates(calibration("@e["+axis+"_rotation=1]"));
      Object predicate=values.get(values.size()-1);role(predicate,"rotation");
      for(Object value:captures(predicate))if(value instanceof java.util.function.ToDoubleFunction<?>)role(value,axis+"RotationAccessor");
    }
    for(boolean criteria:new boolean[]{false,true}){
      Object parser=calibration(criteria?"@e[advancements={probe:done={probe=true}}]":"@e[advancements={probe:done=true}]");
      List<Object> values=predicates(parser);Object last=values.get(values.size()-1);role(last,"advancements");
      for(Object capture:captures(last))if(capture instanceof Map<?,?> map)for(Object predicate:map.values()){
        role(predicate,criteria?"advancementCriteria":"advancementDone");
        if(criteria)for(Object nested:captures(predicate))if(nested instanceof Map<?,?> inside)for(Object leaf:inside.values())role(leaf,"advancementCriterion");
      }
    }
    Object original=PARSE.invoke(PARSER_CLASS.getConstructor(StringReader.class,boolean.class).newInstance(new StringReader("@e"),true));
    Object override=PARSE.invoke(PARSER_CLASS.getConstructor(StringReader.class,boolean.class).newInstance(new StringReader("@e[x=1]"),true));
    role(field(original,"i"),"originalPosition");role(field(override,"i"),"coordinateOverrides");
  }
  private static JsonElement render(Object value) throws Exception{
    if(value==null)return JsonNull.INSTANCE;
    if(value instanceof Boolean item)return new JsonPrimitive(item);
    if(value instanceof String item){JsonObject row=new JsonObject();row.addProperty("type","string");row.addProperty("value",item);row.add("units",units(item));return row;}
    if(value instanceof UUID item){JsonObject row=new JsonObject();row.addProperty("type","uuid");row.addProperty("value",item.toString());row.addProperty("mostSignificantBits",item.getMostSignificantBits()+"");row.addProperty("leastSignificantBits",item.getLeastSignificantBits()+"");return row;}
    if(value instanceof java.lang.Number number){
      JsonObject row=new JsonObject();row.addProperty("type",value.getClass().getSimpleName().toLowerCase(Locale.ROOT));
      row.addProperty("value",number.toString());
      if(number instanceof Float)row.addProperty("bits",HexFormat.of().toHexDigits(Float.floatToRawIntBits(number.floatValue())));
      if(number instanceof Double)row.addProperty("bits",HexFormat.of().toHexDigits(Double.doubleToRawLongBits(number.doubleValue())));
      return row;
    }
    if(value instanceof Enum<?> item){JsonObject row=new JsonObject();row.addProperty("type","enum");row.addProperty("class",item.getDeclaringClass().getName());row.addProperty("name",item.name());return row;}
    String type=value.getClass().getName();
    if(type.equals("ub"))return pattern(value);
    if(type.equals("akr")){JsonObject row=new JsonObject();row.addProperty("type","resourceLocation");row.addProperty("value",value.toString());return row;}
    if(type.equals("bsx")){JsonObject row=new JsonObject();row.addProperty("type","entityType");row.addProperty("value",Class.forName("bsx").getMethod("a",Class.forName("bsx")).invoke(null,value).toString());return row;}
    if(type.equals("akq")||type.equals("awu")){
      JsonObject row=new JsonObject();row.addProperty("type",type.equals("akq")?"resourceKey":"tagKey");
      row.add("registry",render(call(value,type.equals("akq")?"b":"a")));row.add("location",render(call(value,type.equals("akq")?"a":"b")));return row;
    }
    if(type.equals("dh$c")||type.equals("dh$d")){
      JsonObject row=new JsonObject();row.addProperty("type",type.equals("dh$c")?"doubleBounds":"intBounds");
      row.add("min",render(((Optional<?>)call(value,"a")).orElse(null)));row.add("max",render(((Optional<?>)call(value,"b")).orElse(null)));
      row.add("minSq",render(((Optional<?>)call(value,"e")).orElse(null)));row.add("maxSq",render(((Optional<?>)call(value,"f")).orElse(null)));
      row.addProperty("isAny",(Boolean)Class.forName("dh").getMethod("c").invoke(value));
      row.addProperty("anyIdentity",value==staticField(type,"c"));return row;
    }
    if(type.equals("ek")){
      JsonObject row=new JsonObject();row.addProperty("type","wrappedFloatBounds");
      row.add("min",render(call(value,"b")));row.add("max",render(call(value,"c")));row.addProperty("anyIdentity",value==staticField("ek","a"));return row;
    }
    if(type.equals("ewx")){
      JsonObject row=new JsonObject();row.addProperty("type","aabb");
      String[] fields={"a","b","c","d","e","f"},names={"minX","minY","minZ","maxX","maxY","maxZ"};
      for(int i=0;i<fields.length;i++)row.add(names[i],render(field(value,fields[i])));return row;
    }
    if(value instanceof Map<?,?> map){
      List<Map.Entry<?,?>> entries=new ArrayList<>(map.entrySet());entries.sort(Comparator.comparing(entry->entry.getKey().toString()));
      JsonObject row=new JsonObject();row.addProperty("type","map");JsonArray out=new JsonArray();
      for(var entry:entries){JsonObject pair=new JsonObject();pair.add("key",render(entry.getKey()));pair.add("value",render(entry.getValue()));out.add(pair);}
      row.add("entries",out);return row;
    }
    if(value instanceof Collection<?> items){JsonArray row=new JsonArray();for(Object item:items)row.add(render(item));return row;}
    String alias=ROLES.get(value.getClass());
    if(alias!=null){
      JsonObject row=new JsonObject();row.addProperty("type","closure");row.addProperty("role",alias);
      JsonArray out=new JsonArray();
      if(alias.equals("level")){
        List<Object> captured=captures(value);if(captured.size()!=1||captured.get(0).getClass()!=PARSER_CLASS)throw new IllegalStateException("Unexpected level capture");
        JsonObject context=new JsonObject();context.addProperty("type","levelContext");context.add("level",render(field(captured.get(0),"D")));out.add(context);
      }else if(alias.equals("coordinateOverrides")){
        List<Object> captured=captures(value);if(captured.size()!=1||captured.get(0).getClass()!=PARSER_CLASS)throw new IllegalStateException("Unexpected position capture");
        JsonObject coordinates=new JsonObject();coordinates.addProperty("type","coordinateContext");coordinates.add("x",render(field(captured.get(0),"E")));coordinates.add("y",render(field(captured.get(0),"F")));coordinates.add("z",render(field(captured.get(0),"G")));out.add(coordinates);
      }else for(Object item:captures(value))out.add(render(item));
      row.add("captures",out);return row;
    }
    if(value==staticField("hi","c")){JsonObject row=new JsonObject();row.addProperty("type","anyEntityType");return row;}
    throw new IllegalStateException("Unrecognized observation type: "+type);
  }
  private static String order(Object value) throws Exception{
    if(value==staticField("hi","b"))return "arbitrary";
    if(value==staticField("hj","k"))return "nearest";if(value==staticField("hj","l"))return "furthest";if(value==staticField("hj","m"))return "random";
    throw new IllegalStateException("Unrecognized selector order");
  }
  @SuppressWarnings("unchecked")
  private static JsonArray canUse(Object parser) throws Exception{
    Map<String,Object> options=(Map<String,Object>)staticField("hk","i");JsonArray rows=new JsonArray();
    for(String name:OPTIONS){Object option=options.get(name);if(option==null)throw new IllegalStateException("Missing selector option: "+name);
      java.util.function.Predicate<Object> check=(java.util.function.Predicate<Object>)field(option,"b");
      JsonObject row=new JsonObject();row.addProperty("name",name);row.addProperty("canUse",check.test(parser));rows.add(row);
    }
    return rows;
  }
  private static JsonObject parserState(Object parser) throws Exception{
    JsonObject row=new JsonObject();
    String[] fields={"y","z","A","B","C","D","E","F","G","H","I","J","K","L","O","P","Q","R","T","U","V","W","X","Y","Z","aa","ab","ac","ad","ae","af"};
    String[] names={"allowSelectors","maxResults","includesEntities","worldLimited","distance","level","x","y","z","deltaX","deltaY","deltaZ","rotX","rotY","currentEntity","playerName","startPosition","entityUUID","hasNameEquals","hasNameNotEquals","isLimited","isSorted","hasGamemodeEquals","hasGamemodeNotEquals","hasTeamEquals","hasTeamNotEquals","type","typeInverse","hasScores","hasAdvancements","usesSelectors"};
    for(int i=0;i<fields.length;i++)row.add(names[i],render(field(parser,fields[i])));
    row.addProperty("order",order(field(parser,"N")));row.add("predicates",render(predicates(parser)));row.add("canUse",canUse(parser));return row;
  }
  private static JsonObject selectorState(Object selector) throws Exception{
    JsonObject row=new JsonObject();String[] fields={"d","e","f","g","h","i","j","l","m","n","o","p"};
    String[] names={"maxResults","includesEntities","worldLimited","predicates","distance","position","aabb","currentEntity","playerName","entityUUID","type","usesSelector"};
    for(int i=0;i<fields.length;i++)row.add(names[i],render(field(selector,fields[i])));
    row.addProperty("order",order(field(selector,"k")));return row;
  }
  private static Throwable unwrap(Throwable error){while(error instanceof InvocationTargetException&&error.getCause()!=null)error=error.getCause();return error;}
  private static JsonObject run(JsonObject input) throws Exception{
    String raw=input.get("raw").getAsString();int start=input.has("cursor")?input.get("cursor").getAsInt():0;
    boolean allow=!input.has("allowSelectors")||input.get("allowSelectors").getAsBoolean();
    StringReader reader=new StringReader(raw);reader.setCursor(start);Object parser=PARSER_CLASS.getConstructor(StringReader.class,boolean.class).newInstance(reader,allow);
    JsonObject row=new JsonObject();row.addProperty("name",input.get("name").getAsString());row.addProperty("raw",raw);row.add("rawUnits",units(raw));row.addProperty("initialCursor",start);row.addProperty("allowSelectors",allow);row.add("before",parserState(parser));
    Object selector=null;Throwable failure=null;
    try{selector=PARSE.invoke(parser);}catch(Throwable error){failure=unwrap(error);}
    int cursor=reader.getCursor();row.addProperty("cursor",cursor);row.addProperty("consumed",cursor>=start&&cursor<=raw.length()?raw.substring(start,cursor):null);row.addProperty("remaining",cursor>=0&&cursor<=raw.length()?raw.substring(cursor):null);
    if(cursor>=0&&cursor<=raw.length())row.add("remainingUnits",units(raw.substring(cursor)));else row.add("remainingUnits",JsonNull.INSTANCE);
    row.add("after",parserState(parser));
    if(failure==null){row.addProperty("status","success");row.add("compiled",selectorState(selector));}
    else{
      row.addProperty("status",failure instanceof CommandSyntaxException?"syntaxError":"hardException");row.addProperty("phase","parse");
      row.addProperty("exception",failure.getClass().getName());row.addProperty("message",failure.getMessage());
      if(failure instanceof CommandSyntaxException syntax){row.addProperty("exceptionCursor",syntax.getCursor());row.addProperty("context",syntax.getContext());row.addProperty("rawMessage",syntax.getRawMessage().getString());}
    }
    return row;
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
      "java/lang/reflect/Array.class","java/util/regex/Pattern.class","java/util/regex/Matcher.class","java/util/HashMap.class",
      "java/lang/Boolean.class","java/lang/Enum.class","java/lang/Class.class","java/lang/CharacterData.class","java/lang/CharacterData00.class","java/lang/CharacterDataLatin1.class","java/lang/invoke/InnerClassLambdaMetafactory.class","java/lang/invoke/LambdaMetafactory.class","java/util/UUID.class","java/util/Optional.class","java/util/ImmutableCollections.class","java/util/ImmutableCollections$List12.class","java/util/ImmutableCollections$ListN.class","java/util/function/Predicate.class","java/util/function/ToDoubleFunction.class"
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

  private static JsonObject entityRegistry() throws Exception{
    Object registry=staticField("lt","f");Class<?> contract=Class.forName("jz");
    Method getKey=contract.getMethod("b",Object.class),getId=contract.getMethod("a",Object.class);
    JsonObject output=new JsonObject();output.addProperty("registryClass",registry.getClass().getName());
    output.add("registryKey",render(contract.getMethod("d").invoke(registry)));
    output.addProperty("defaultKey",Class.forName("jh").getMethod("b").invoke(registry).toString());
    JsonArray entries=new JsonArray();
    for(Object value:(Iterable<?>)registry){
      JsonObject row=new JsonObject();row.addProperty("id",(Integer)getId.invoke(registry,value));
      row.addProperty("key",getKey.invoke(registry,value).toString());entries.add(row);
    }
    JsonArray keys=new JsonArray();for(Object key:(Set<?>)contract.getMethod("f").invoke(registry))keys.add(key.toString());
    output.addProperty("count",entries.size());output.add("entries",entries);output.add("keySetOrder",keys);
    return output;
  }

  public static void main(String[] args) throws Exception{
    if(args.length>1||(args.length==1&&!args[0].equals("--identity")&&!args[0].equals("--registry")&&!args[0].equals("--entity-registry")))throw new IllegalArgumentException("Use stdin JSONL, --identity, --registry or --entity-registry");
    System.setOut(System.err);
    if(args.length==1&&args[0].equals("--identity")){
      JsonObject identity=new JsonObject();identity.addProperty("javaVersion",System.getProperty("java.version"));identity.addProperty("javaRuntimeVersion",System.getProperty("java.runtime.version"));identity.addProperty("javaVmName",System.getProperty("java.vm.name"));identity.addProperty("javaVendor",System.getProperty("java.vendor"));identity.add("coreClasses",coreClassIdentities());OUT.println(json(identity));return;
    }
    Class.forName("ab").getMethod("a").invoke(null);Class.forName("akt").getMethod("a").invoke(null);Class.forName("hk").getMethod("a").invoke(null);
    if(args.length==1&&args[0].equals("--entity-registry")){OUT.println(json(entityRegistry()));return;}
    PARSER_CLASS=Class.forName("hj");PARSE=PARSER_CLASS.getMethod("t");
    TAG_ID=Class.forName("uy").getMethod("b");TAG_STRING=Class.forName("uy").getMethod("s_");NUMBER=Class.forName("ur").getMethod("l");
    calibrate();
    if(args.length==1){
      JsonObject registry=new JsonObject();registry.addProperty("mapClass",staticField("hk","i").getClass().getName());
      registry.add("registrationOrder",G.toJsonTree(OPTIONS));
      registry.add("iterationOrder",G.toJsonTree(((Map<?,?>)staticField("hk","i")).keySet()));
      Object initial=PARSER_CLASS.getConstructor(StringReader.class,boolean.class).newInstance(new StringReader(""),true);
      registry.add("initialCanUse",canUse(initial));registry.add("closureRoles",G.toJsonTree(new TreeSet<>(ROLES.values())));OUT.println(json(registry));return;
    }
    try(BufferedReader input=new BufferedReader(new InputStreamReader(System.in,StandardCharsets.UTF_8))){
      String line;while((line=input.readLine())!=null){if(!line.isEmpty())OUT.println(json(run(JsonParser.parseString(line).getAsJsonObject())));}
    }
  }
}
