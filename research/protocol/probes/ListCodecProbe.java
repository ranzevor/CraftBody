package craftbody.research;

import com.google.gson.*;
import com.mojang.serialization.*;
import com.mojang.datafixers.util.Pair;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.lang.reflect.*;
import java.util.*;
import java.util.function.*;
import java.util.stream.Stream;

public final class ListCodecProbe {
  private static final Gson G=new GsonBuilder().serializeNulls().disableHtmlEscaping().create();
  private static final PrintStream OUT=new PrintStream(new FileOutputStream(FileDescriptor.out),true,StandardCharsets.UTF_8);
  private static final List<String> TRACE=new ArrayList<>();
  private record Group(List<Integer> values,int sum) {}
  private static final class ProbeOps extends JsonOps {
    private final String mode;
    private ProbeOps(String mode){super(false);this.mode=mode;}
    @Override public DataResult<Consumer<Consumer<JsonElement>>> getList(JsonElement input){
      TRACE.add("getList");
      if(mode.equals("hard"))throw new IllegalStateException("source-getList");
      if(mode.equals("error"))return DataResult.error(()->"source-error");
      DataResult<Consumer<Consumer<JsonElement>>> base=super.getList(input);
      Function<Consumer<Consumer<JsonElement>>,Consumer<Consumer<JsonElement>>> wrap=producer->consumer->{
        int[] index={0};
        producer.accept(value->{
          TRACE.add("offer-"+index[0]);
          if(mode.equals("iterationHard")&&index[0]==1)throw new IllegalStateException("source-iteration-1");
          consumer.accept(value);index[0]++;
        });
      };
      if(mode.equals("partial"))return DataResult.error(()->"source-error",wrap.apply(base.result().orElseThrow()));
      return base.map(wrap);
    }
    @Override public JsonElement createList(Stream<JsonElement> values){
      TRACE.add("createList");
      if(mode.equals("createListHard"))throw new IllegalStateException("source-createList");
      return super.createList(values);
    }
  }
  private static Codec<Integer> elementCodec(){
    return new Codec<>(){
      public <T> DataResult<Pair<Integer,T>> decode(DynamicOps<T> ops,T input){
        if(input==null){TRACE.add("element-null");return DataResult.error(()->"null-element");}
        JsonObject row=ops.convertTo(JsonOps.INSTANCE,input).getAsJsonObject();
        int index=row.get("index").getAsInt();String mode=row.get("mode").getAsString();
        TRACE.add("element-"+index);
        if(mode.equals("hard"))throw new IllegalStateException("element-"+index);
        if(mode.equals("error"))return DataResult.error(()->"bad-"+index);
        if(mode.equals("successNullPair"))return DataResult.success(null);
        Integer value=mode.endsWith("Null")?null:row.get("value").getAsInt();
        Pair<Integer,T> pair=Pair.of(value,ops.createString("tail-"+index));
        return mode.startsWith("partial")?DataResult.error(()->"bad-"+index,pair):DataResult.success(pair);
      }
      public <T> DataResult<T> encode(Integer value,DynamicOps<T> ops,T prefix){
        return DataResult.success(ops.createInt(value));
      }
    };
  }
  @SuppressWarnings("unchecked")
  private static DataResult<?> evaluate(JsonObject row) throws Exception {
    int min=row.get("min").getAsInt(),max=row.get("max").getAsInt();
    Codec<List<Integer>> codec=elementCodec().listOf(min,max);
    if(row.get("nonEmpty").getAsBoolean())codec=(Codec<List<Integer>>)Class.forName("axw").getMethod("a",Codec.class).invoke(null,codec);
    ProbeOps ops=new ProbeOps(row.get("source").getAsString());
    DataResult<Pair<List<Integer>,JsonElement>> decoded=codec.decode(ops,row.get("input"));
    String mapper=row.get("map").getAsString();
    if(mapper.equals("none"))return decoded;
    return decoded.map(pair->{
      TRACE.add("map");
      if(mapper.equals("hard"))throw new IllegalArgumentException("list-constructor");
      return Pair.of(new Group(pair.getFirst(),pair.getFirst().stream().mapToInt(Integer::intValue).sum()),pair.getSecond());
    });
  }
  private static Throwable unwrap(Throwable error){
    while(error instanceof InvocationTargetException&&error.getCause()!=null)error=error.getCause();return error;
  }
  private static JsonObject pair(Object value){
    if(!(value instanceof Pair<?,?> pair))throw new IllegalArgumentException("Expected decoded Pair");
    JsonObject out=new JsonObject();out.add("decoded",G.toJsonTree(pair.getFirst()));out.add("remainder",G.toJsonTree(pair.getSecond()));return out;
  }
  private static JsonObject run(JsonObject row){
    TRACE.clear();JsonObject out=new JsonObject();out.addProperty("name",row.get("name").getAsString());String phase="operation";
    try{
      DataResult<?> result=evaluate(row);out.addProperty("operation","returned");out.addProperty("resultClass",result.getClass().getName());
      phase="result";Optional<?> value=result.result();out.addProperty("status",value.isPresent()?"success":"dataError");
      value.ifPresent(v->out.add("value",pair(v)));
      result.error().ifPresent(error->{
        out.addProperty("error",error.message());out.addProperty("hasPartial",error.partialValue().isPresent());
        error.partialValue().ifPresent(v->out.add("partial",pair(v)));
      });
    }catch(Throwable error){
      error=unwrap(error);out.addProperty("status","hardException");out.addProperty("phase",phase);
      out.addProperty("exception",error.getClass().getName());out.addProperty("message",error.getMessage());
    }
    out.add("trace",G.toJsonTree(TRACE));return out;
  }
  private static JsonArray coreClassIdentities() throws Exception {
    JsonArray identities=new JsonArray();
    for(String resource:new String[]{
      "java/lang/Integer.class","java/lang/String.class","java/lang/NullPointerException.class",
      "java/lang/IllegalArgumentException.class","java/lang/IllegalStateException.class",
      "java/util/List.class","java/util/ArrayList.class","java/util/ImmutableCollections.class",
      "java/util/ImmutableCollections$List12.class","java/util/ImmutableCollections$ListN.class",
      "java/util/Optional.class","java/util/Objects.class","java/util/stream/Stream.class",
      "java/util/stream/Stream$Builder.class","java/util/function/Function.class",
      "java/util/function/Consumer.class","java/lang/reflect/InvocationTargetException.class"
    }){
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
  public static void main(String[] args) throws Exception {
    if(args.length>1||(args.length==1&&!args[0].equals("--identity")))
      throw new IllegalArgumentException("Use stdin JSONL or --identity");
    System.setOut(System.err);
    if(args.length==1){
      JsonObject identity=new JsonObject();identity.addProperty("javaVersion",System.getProperty("java.version"));
      identity.addProperty("javaRuntimeVersion",System.getProperty("java.runtime.version"));
      identity.addProperty("javaVmName",System.getProperty("java.vm.name"));identity.addProperty("javaVendor",System.getProperty("java.vendor"));
      identity.add("coreClasses",coreClassIdentities());OUT.println(G.toJson(identity));return;
    }
    Class.forName("ab").getMethod("a").invoke(null);Class.forName("akt").getMethod("a").invoke(null);
    try(BufferedReader input=new BufferedReader(new InputStreamReader(System.in,StandardCharsets.UTF_8))){
      String line;while((line=input.readLine())!=null){
        if(line.isEmpty())continue;OUT.println(G.toJson(run(JsonParser.parseString(line).getAsJsonObject())));
      }
    }
  }
}
