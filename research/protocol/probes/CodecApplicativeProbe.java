package craftbody.research;

import com.google.gson.*;
import com.mojang.serialization.*;
import com.mojang.serialization.codecs.RecordCodecBuilder;
import com.mojang.datafixers.util.Function3;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.lang.reflect.*;
import java.util.*;
import java.util.function.*;
import java.util.stream.Stream;

public final class CodecApplicativeProbe {
  private static final Gson G=new GsonBuilder().serializeNulls().disableHtmlEscaping().create();
  private static final PrintStream OUT=new PrintStream(new FileOutputStream(FileDescriptor.out),true,StandardCharsets.UTF_8);
  private static final List<String> TRACE=new ArrayList<>();
  private static Codec<Object> COMPONENT;
  private record Triple(int a,int b,int c) {}
  private static DataResult<Integer> state(int index,int mode) {
    if(mode==4)return DataResult.success(null);
    if(mode==3)throw new IllegalStateException("hard-"+index);
    if(mode==2)return DataResult.error(()->"bad-"+index);
    if(mode==1)return DataResult.error(()->"bad-"+index,(index+1)*10);
    return DataResult.success((index+1)*10);
  }
  private static MapCodec<Integer> field(int index,int mode) {
    return new MapCodec<>() {
      public <T> DataResult<Integer> decode(DynamicOps<T> ops,MapLike<T> input) {
        TRACE.add("field-"+index);return state(index,mode);
      }
      public <T> RecordBuilder<T> encode(Integer input,DynamicOps<T> ops,RecordBuilder<T> prefix){return prefix;}
      public <T> Stream<T> keys(DynamicOps<T> ops){return Stream.empty();}
    };
  }
  private static DataResult<Triple> record(int a,int b,int c,int constructor) {
    MapCodec<Triple> codec=RecordCodecBuilder.mapCodec(i->i.group(
      field(0,a).forGetter(Triple::a),field(1,b).forGetter(Triple::b),field(2,c).forGetter(Triple::c)
    ).apply(i,(x,y,z)->{
      TRACE.add("construct");if(constructor==1)throw new IllegalArgumentException("constructor");
      return constructor==2?null:new Triple(x,y,z);
    }));
    return codec.codec().parse(JavaOps.INSTANCE,new LinkedHashMap<String,Object>());
  }
  private static DataResult<Integer> traceState(int index,int mode){TRACE.add("field-"+index);return state(index,mode);}
  private static DataResult<Triple> ap3(int a,int b,int c){
    return DataResult.unbox(DataResult.instance().ap3(
      DataResult.success((Function3<Integer,Integer,Integer,Triple>)(x,y,z)->{TRACE.add("construct");return new Triple(x,y,z);}),
      traceState(0,a),traceState(1,b),traceState(2,c)));
  }
  private static Throwable unwrap(Throwable error){
    while(error instanceof InvocationTargetException&&error.getCause()!=null)error=error.getCause();return error;
  }
  private static JsonObject run(String name,Supplier<DataResult<?>> task) {
    TRACE.clear();JsonObject out=new JsonObject();out.addProperty("name",name);String phase="operation";
    try {
      DataResult<?> result=task.get();out.addProperty("operation","returned");
      out.addProperty("resultClass",result==null?null:result.getClass().getName());
      phase="result";Optional<?> value=result.result();out.addProperty("status",value.isPresent()?"success":"dataError");
      value.ifPresent(v->out.addProperty("value",v.toString()));
      result.error().ifPresent(e->{
        out.addProperty("error",e.message());out.addProperty("hasPartial",e.partialValue().isPresent());
        e.partialValue().ifPresent(p->out.addProperty("partial",p.toString()));
      });
    }catch(Throwable error){
      error=unwrap(error);out.addProperty("status","hardException");out.addProperty("phase",phase);
      out.addProperty("exception",error.getClass().getName());out.addProperty("message",error.getMessage());
    }
    out.add("trace",G.toJsonTree(TRACE));return out;
  }
  private static DataResult<?> evaluate(JsonObject row) {
    String kind=row.get("kind").getAsString();
    if(kind.equals("errorPartialNull"))return DataResult.error(()->"bad",(Integer)null);
    if(kind.equals("map")){
      String source=row.get("source").getAsString(),mapper=row.get("mapper").getAsString();
      DataResult<Integer> input=switch(source){
        case "success" -> DataResult.success(3);
        case "partial" -> DataResult.error(()->"bad",3);
        case "noPartial" -> DataResult.error(()->"bad");
        default -> throw new IllegalArgumentException("source: "+source);
      };
      return input.map(v->{
        TRACE.add("map");
        if(mapper.equals("hard"))throw new IllegalStateException("mapper");
        if(mapper.equals("null"))return null;
        if(mapper.equals("multiply"))return v*2;
        throw new IllegalArgumentException("mapper: "+mapper);
      });
    }
    if(kind.equals("flatMap")){
      String next=row.get("next").getAsString();
      return DataResult.error(()->"first",3).flatMap(v->{
        TRACE.add("next");
        return switch(next){
          case "success" -> DataResult.success(v*2);
          case "partial" -> DataResult.error(()->"second",v*2);
          case "noPartial" -> DataResult.<Integer>error(()->"second");
          case "null" -> null;
          default -> throw new IllegalArgumentException("next: "+next);
        };
      });
    }
    if(kind.equals("record")||kind.equals("ap3")){
      JsonArray fields=row.getAsJsonArray("fields");
      int a=fields.get(0).getAsInt(),b=fields.get(1).getAsInt(),c=fields.get(2).getAsInt();
      return kind.equals("record")?record(a,b,c,row.get("constructor").getAsInt()):ap3(a,b,c);
    }
    if(kind.equals("component"))return COMPONENT.parse(JsonOps.INSTANCE,row.get("input"));
    throw new IllegalArgumentException("kind: "+kind);
  }
  private static JsonArray coreClassIdentities() throws Exception {
    JsonArray identities=new JsonArray();
    for(String resource:new String[]{
      "java/lang/Integer.class","java/lang/String.class","java/lang/StringBuilder.class",
      "java/lang/NullPointerException.class","java/lang/IllegalArgumentException.class",
      "java/lang/IllegalStateException.class","java/lang/StringIndexOutOfBoundsException.class",
      "java/util/Optional.class","java/util/Objects.class","java/util/ArrayList.class",
      "java/util/LinkedHashMap.class","java/util/function/Function.class",
      "java/util/function/Supplier.class","java/lang/reflect/InvocationTargetException.class"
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
  @SuppressWarnings("unchecked")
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
    COMPONENT=(Codec<Object>)Class.forName("xb").getField("a").get(null);
    try(BufferedReader input=new BufferedReader(new InputStreamReader(System.in,StandardCharsets.UTF_8))){
      String line;
      while((line=input.readLine())!=null){
        if(line.isEmpty())continue;
        JsonObject row=JsonParser.parseString(line).getAsJsonObject();
        OUT.println(G.toJson(run(row.get("name").getAsString(),()->evaluate(row))));
      }
    }
  }
}
