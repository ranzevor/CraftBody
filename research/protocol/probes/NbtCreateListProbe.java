package craftbody.research;
import com.google.gson.*;import com.mojang.serialization.*;import com.mojang.brigadier.StringReader;
import java.io.*;import java.nio.charset.StandardCharsets;import java.lang.reflect.*;import java.util.*;import java.util.function.*;
public final class NbtCreateListProbe {
  private static final Gson G=new GsonBuilder().serializeNulls().disableHtmlEscaping().create();
  private static final PrintStream OUT=new PrintStream(new FileOutputStream(FileDescriptor.out),true,StandardCharsets.UTF_8);
  private static Object read(String text)throws Exception {
    if(text.equals("$null"))return null;
    if(text.equals("$marker")){Object compound=Class.forName("ub").getConstructor().newInstance();Class.forName("ub").getMethod("a",String.class,Class.forName("uy")).invoke(compound,"",read("1"));return compound;}
    if(text.equals("$end")){
      Class<?> type=Class.forName("ud");
      for(Field field:type.getFields())if(field.getType()==type)return field.get(null);
      throw new IllegalStateException("Missing EndTag singleton");
    }
    Object parser=Class.forName("uz").getConstructor(StringReader.class).newInstance(new StringReader(text));
    return Class.forName("uz").getMethod("d").invoke(parser);
  }

  private static String json(JsonElement value) {
    String text=G.toJson(value);StringBuilder output=new StringBuilder();
    for(int i=0;i<text.length();i++) {char unit=text.charAt(i);
      if(Character.isSurrogate(unit))output.append(String.format("\\u%04x",(int)unit));else output.append(unit);
    }
    return output.toString();
  }
  private static void verifyJsonUnits() {
    String input="\ud83d\ude00\ud800x\udc00";
    String output=json(new JsonPrimitive(input));
    if(!output.equals("\"\\ud83d\\ude00\\ud800x\\udc00\"")
      ||!JsonParser.parseString(output).getAsString().equals(input))
      throw new IllegalStateException("JSON UTF-16 output mismatch");
  }
  private static JsonArray coreClassIdentities() throws Exception {
    JsonArray identities=new JsonArray();
    for(String resource:new String[]{
      "java/lang/Iterable.class",
      "java/util/Collection.class",
      "java/util/List.class",
      "java/util/Iterator.class",
      "java/util/Spliterator.class",
      "java/util/ArrayList.class",
      "java/util/ArrayList$Itr.class",
      "java/util/ArrayList$ArrayListSpliterator.class",
      "java/util/AbstractList.class",
      "java/util/AbstractList$Itr.class",
      "java/util/Spliterators.class",
      "java/util/Spliterators$1Adapter.class",
      "java/util/Optional.class",
      "java/util/Objects.class",
      "java/util/function/Consumer.class",
      "java/util/stream/Stream.class",
      "java/util/stream/StreamSupport.class",
      "java/util/stream/ReferencePipeline.class",
      "java/util/stream/ReferencePipeline$Head.class",
      "java/util/stream/AbstractPipeline.class",
      "java/lang/String.class",
      "java/lang/StringBuilder.class",
      "java/lang/AbstractStringBuilder.class",
      "java/lang/Character.class",
      "java/lang/Byte.class",
      "java/lang/Short.class",
      "java/lang/Integer.class",
      "java/lang/Long.class",
      "java/lang/Float.class",
      "jdk/internal/math/FloatingDecimal.class",
      "jdk/internal/math/FloatingDecimal$ASCIIToBinaryBuffer.class",
      "jdk/internal/math/FloatToDecimal.class",
      "jdk/internal/math/MathUtils.class",
      "java/util/HashMap.class",
      "java/util/HashMap$KeySet.class",
      "java/util/Collections.class",
      "java/util/Arrays.class",
      "java/util/regex/Pattern.class",
      "java/util/regex/Matcher.class",
      "java/lang/UnsupportedOperationException.class",
      "java/lang/NullPointerException.class",
      "java/lang/Throwable.class",
      "java/util/Locale.class",
      "java/util/Formatter.class",
      "java/util/Formatter$FormatSpecifier.class",
      "java/lang/reflect/Field.class",
      "java/lang/reflect/Method.class",
      "java/lang/reflect/InvocationTargetException.class",
      "java/util/HexFormat.class"
    }) {
      byte[] bytes;
      try(InputStream stream=ClassLoader.getSystemResourceAsStream(resource)){
        if(stream==null)throw new IOException("Missing core class: "+resource);bytes=stream.readAllBytes();
      }
      if(bytes.length<8||bytes[0]!=(byte)0xca||bytes[1]!=(byte)0xfe||bytes[2]!=(byte)0xba||bytes[3]!=(byte)0xbe)
        throw new IOException("Invalid core class: "+resource);
      JsonObject entry=new JsonObject();entry.addProperty("resource",resource);
      entry.addProperty("major",((bytes[6]&255)<<8)|(bytes[7]&255));entry.addProperty("bytes",bytes.length);
      entry.addProperty("sha256",HexFormat.of().formatHex(java.security.MessageDigest.getInstance("SHA-256").digest(bytes)));
      identities.add(entry);
    }
    return identities;
  }
  private static JsonObject runtimeIdentity() throws Exception {
    JsonObject identity=new JsonObject();identity.addProperty("javaVersion",System.getProperty("java.version"));
    identity.addProperty("javaRuntimeVersion",System.getProperty("java.runtime.version"));
    identity.addProperty("javaVmName",System.getProperty("java.vm.name"));identity.addProperty("javaVendor",System.getProperty("java.vendor"));
    identity.add("coreClasses",coreClassIdentities());return identity;
  }
  private static Throwable unwrap(Throwable error){while(error instanceof InvocationTargetException&&error.getCause()!=null)error=error.getCause();return error;}
  @SuppressWarnings("unchecked")
  public static void main(String[] args)throws Exception {
    System.setOut(System.err);verifyJsonUnits();
    if(args.length==1&&args[0].equals("--identity")){OUT.print(json(runtimeIdentity()));OUT.print('\n');return;}
    if(args.length!=0)throw new IllegalArgumentException("Use stdin JSONL or --identity");
    Class.forName("ab").getMethod("a").invoke(null);Class.forName("akt").getMethod("a").invoke(null);
    DynamicOps<Object> ops=(DynamicOps<Object>)Class.forName("up").getField("a").get(null);
    try(BufferedReader input=new BufferedReader(new InputStreamReader(System.in,StandardCharsets.UTF_8))){
      String line;while((line=input.readLine())!=null){
        JsonObject row=JsonParser.parseString(line).getAsJsonObject(),out=new JsonObject();out.addProperty("name",row.get("name").getAsString());String phase="input";
        try{
          List<Object> tags=new ArrayList<>();for(JsonElement item:row.getAsJsonArray("input"))tags.add(read(item.getAsString()));
          phase="operation";Object result=ops.createList(tags.stream());out.addProperty("operation","returned");out.addProperty("class",result.getClass().getName());
          phase="string";out.addProperty("text",result.toString());phase="view";
          DataResult<Consumer<Consumer<Object>>> view=ops.getList(result);out.addProperty("viewSuccess",view.result().isPresent());
          JsonArray values=new JsonArray();view.result().ifPresent(producer->producer.accept(item->{JsonObject detail=new JsonObject();detail.addProperty("class",item==null?null:item.getClass().getName());detail.addProperty("text",item==null?null:item.toString());values.add(detail);}));out.add("view",values);
        }catch(Throwable error){error=unwrap(error);out.addProperty("phase",phase);out.addProperty("exception",error.getClass().getName());out.addProperty("message",error.getMessage());}
        OUT.print(json(out));OUT.print('\n');
      }
    }
  }
}
