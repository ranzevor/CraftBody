package craftbody.research;
import com.google.gson.*;
import com.mojang.serialization.*;
import com.mojang.serialization.codecs.RecordCodecBuilder;
import com.mojang.datafixers.util.Pair;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.stream.Stream;

public final class StrictOptionalProbe {
  private static final Gson G=new GsonBuilder().disableHtmlEscaping().serializeNulls().create();
  private static final PrintStream OUT=new PrintStream(new FileOutputStream(FileDescriptor.out),true,StandardCharsets.UTF_8);
  private static final List<String> TRACE=new ArrayList<>();
  private static int constructed;
  private record Event(Optional<Integer> optional,int next) {}
  private record DefaultEvent(int optional,int next) {}
  private record TripleEvent(Optional<Integer> optional,int next,int last) {}
  private static DataResult<Integer> state(String mode,String label,int value) {
    return switch(mode) {
      case "success" -> DataResult.success(value);
      case "noPartial" -> DataResult.error(()->label+"-bad");
      case "partial" -> DataResult.error(()->label+"-bad",value);
      case "hard" -> throw new IllegalStateException(label+"-hard");
      case "null" -> DataResult.success((Integer)null);
      case "partialNull" -> DataResult.error(()->label+"-bad",(Integer)null);
      default -> throw new IllegalArgumentException(mode);
    };
  }
  private static Codec<Integer> child(String mode) {
    return new Codec<>() {
      public <T> DataResult<Pair<Integer,T>> decode(DynamicOps<T> ops,T input) {
        TRACE.add("inner:"+mode);return state(mode,"inner",7).map(value->Pair.of(value,input));
      }
      public <T> DataResult<T> encode(Integer input,DynamicOps<T> ops,T prefix){return DataResult.success(prefix);}
    };
  }
  private static MapCodec<Integer> next(String mode) {
    return new MapCodec<>() {
      public <T> DataResult<Integer> decode(DynamicOps<T> ops,MapLike<T> input) {
        TRACE.add("next:"+mode);return state(mode,"next",9);
      }
      public <T> RecordBuilder<T> encode(Integer input,DynamicOps<T> ops,RecordBuilder<T> prefix){return prefix;}
      public <T> Stream<T> keys(DynamicOps<T> ops){return Stream.empty();}
    };
  }
  private static JsonElement value(Object value) {
    JsonObject out=new JsonObject();
    if(value instanceof Optional<?> optional) {
      out.addProperty("kind","optional");out.addProperty("present",optional.isPresent());optional.ifPresent(v->out.add("value",G.toJsonTree(v)));
    } else if(value instanceof Event event) {
      out.addProperty("kind","event");out.add("optional",value(event.optional));out.addProperty("next",event.next);
    } else if(value instanceof DefaultEvent event) {
      out.addProperty("kind","defaultEvent");out.addProperty("optionalValue",event.optional);out.addProperty("next",event.next);
    } else if(value instanceof TripleEvent event) {
      out.addProperty("kind","tripleEvent");out.add("optional",value(event.optional));out.addProperty("next",event.next);out.addProperty("last",event.last);
    } else return G.toJsonTree(value);
    return out;
  }
  private static MapCodec<Optional<Integer>> optional(String inner,String variant){
    return variant.startsWith("lenient")?child(inner).lenientOptionalFieldOf("x"):child(inner).optionalFieldOf("x");
  }
  private static MapCodec<Integer> defaultOptional(String inner,String variant,Integer fallback){
    return variant.startsWith("lenient")?child(inner).lenientOptionalFieldOf("x",fallback):child(inner).optionalFieldOf("x",fallback);
  }
  private static Codec<Integer> requiredChild(String mode,String label,int number){
    return new Codec<>() {
      public <T> DataResult<Pair<Integer,T>> decode(DynamicOps<T> ops,T input){
        TRACE.add(label+":"+mode);return state(mode,label,number).map(value->Pair.of(value,input));
      }
      public <T> DataResult<T> encode(Integer input,DynamicOps<T> ops,T prefix){return DataResult.success(prefix);}
    };
  }
  private static boolean flag(JsonObject row,String key){return row.has(key)&&row.get(key).getAsBoolean();}
  private static JsonObject run(JsonObject row) {
    TRACE.clear();constructed=0;JsonObject out=new JsonObject();out.addProperty("name",row.get("name").getAsString());
    String inner=row.get("inner").getAsString(),mode=row.get("mode").getAsString(),variant=row.has("variant")?row.get("variant").getAsString():"strict",phase="operation";
    Integer fallback=flag(row,"defaultNull")?null:row.has("default")?row.get("default").getAsInt():17;
    Map<String,Object> input=new LinkedHashMap<>();
    if(!flag(row,"missing"))input.put("x",flag(row,"explicitNull")?null:1);
    if(!flag(row,"missingNext"))input.put("y",1);
    if(!flag(row,"missingLast"))input.put("z",1);
    try {
      DataResult<?> result;String nextMode=row.has("next")?row.get("next").getAsString():"success";
      boolean hard=flag(row,"constructorHard"),returnsNull=flag(row,"constructorNull");
      if(mode.equals("field")){
        result=variant.endsWith("Default")?defaultOptional(inner,variant,fallback).codec().parse(JavaOps.INSTANCE,input):optional(inner,variant).codec().parse(JavaOps.INSTANCE,input);
      }else if(mode.equals("tripleRecord")){
        String last=row.has("last")?row.get("last").getAsString():"success";
        Codec<TripleEvent> codec=RecordCodecBuilder.create(i->i.group(
          optional(inner,variant).forGetter(TripleEvent::optional),
          requiredChild(nextMode,"next",9).fieldOf("y").forGetter(TripleEvent::next),
          requiredChild(last,"last",11).fieldOf("z").forGetter(TripleEvent::last)
        ).apply(i,(optional,n,l)->{
          TRACE.add("construct");constructed++;if(hard)throw new IllegalStateException("constructor-hard");
          return returnsNull?null:new TripleEvent(optional,n,l);
        }));result=codec.parse(JavaOps.INSTANCE,input);
      }else {
        MapCodec<Integer> second=mode.equals("requiredRecord")?requiredChild(nextMode,"next",9).fieldOf("y"):next(nextMode);
        if(variant.endsWith("Default")){
          Codec<DefaultEvent> codec=RecordCodecBuilder.create(i->i.group(
            defaultOptional(inner,variant,fallback).forGetter(DefaultEvent::optional),
            second.forGetter(DefaultEvent::next)
          ).apply(i,(optional,n)->{
            TRACE.add("construct");constructed++;if(hard)throw new IllegalStateException("constructor-hard");
            return returnsNull?null:new DefaultEvent(optional,n);
          }));result=codec.parse(JavaOps.INSTANCE,input);
        }else {
          Codec<Event> codec=RecordCodecBuilder.create(i->i.group(
            optional(inner,variant).forGetter(Event::optional),second.forGetter(Event::next)
          ).apply(i,(optional,n)->{
            TRACE.add("construct");constructed++;if(hard)throw new IllegalStateException("constructor-hard");
            return returnsNull?null:new Event(optional,n);
          }));result=codec.parse(JavaOps.INSTANCE,input);
        }
      }
      phase="result";out.addProperty("status",result.result().isPresent()?"success":"dataError");
      result.result().ifPresent(v->out.add("value",value(v)));
      result.error().ifPresent(error->{
        out.addProperty("message",error.message());out.addProperty("hasPartial",error.partialValue().isPresent());
        error.partialValue().ifPresent(v->out.add("partial",value(v)));
      });
    }catch(Throwable error){
      out.addProperty("status","hardException");out.addProperty("phase",phase);
      out.addProperty("exception",error.getClass().getName());out.addProperty("message",error.getMessage());
    }
    out.add("trace",G.toJsonTree(TRACE));out.addProperty("constructorCalls",constructed);return out;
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
      "java/lang/AbstractStringBuilder.class","java/lang/StringLatin1.class","java/lang/StringUTF16.class","java/util/LinkedHashMap.class","java/util/Objects.class","java/lang/NullPointerException.class","java/lang/IllegalStateException.class","java/util/function/Function.class"
    }){
      byte[] bytes;try(InputStream stream=ClassLoader.getSystemResourceAsStream(resource)){if(stream==null)throw new IOException("Missing core resource: "+resource);bytes=stream.readAllBytes();}
      if(bytes.length<8||bytes[0]!=(byte)0xca||bytes[1]!=(byte)0xfe||bytes[2]!=(byte)0xba||bytes[3]!=(byte)0xbe)throw new IOException("Invalid core resource");
      JsonObject row=new JsonObject();row.addProperty("resource",resource);row.addProperty("major",((bytes[6]&255)<<8)|(bytes[7]&255));row.addProperty("bytes",bytes.length);
      row.addProperty("sha256",HexFormat.of().formatHex(java.security.MessageDigest.getInstance("SHA-256").digest(bytes)));out.add(row);
    }return out;
  }
  private static JsonArray dfuClasses() throws Exception {
    JsonArray out=new JsonArray();
    for(String resource:new String[]{"com/mojang/serialization/Codec.class","com/mojang/serialization/MapCodec.class","com/mojang/serialization/JavaOps.class","com/mojang/serialization/DataResult.class","com/mojang/serialization/DataResult$Success.class","com/mojang/serialization/DataResult$Error.class","com/mojang/serialization/codecs/OptionalFieldCodec.class","com/mojang/serialization/codecs/RecordCodecBuilder.class","com/mojang/serialization/codecs/RecordCodecBuilder$Instance.class","com/mojang/datafixers/Products$P2.class","com/mojang/datafixers/Products$P3.class","com/mojang/datafixers/Products$P4.class","com/mojang/datafixers/kinds/Applicative.class"}) {
      byte[] bytes;try(InputStream input=ClassLoader.getSystemResourceAsStream(resource)){if(input==null)throw new IOException("Missing DFU class: "+resource);bytes=input.readAllBytes();}
      JsonObject row=new JsonObject();row.addProperty("resource",resource);row.addProperty("major",((bytes[6]&255)<<8)|(bytes[7]&255));row.addProperty("bytes",bytes.length);row.addProperty("sha256",HexFormat.of().formatHex(java.security.MessageDigest.getInstance("SHA-256").digest(bytes)));out.add(row);
    }return out;
  }
  private static JsonObject identity() throws Exception {
    JsonObject out=new JsonObject();out.addProperty("javaVersion",System.getProperty("java.version"));out.addProperty("javaRuntimeVersion",System.getProperty("java.runtime.version"));out.addProperty("javaVmName",System.getProperty("java.vm.name"));out.addProperty("javaVendor",System.getProperty("java.vendor"));out.addProperty("opsClass",JavaOps.INSTANCE.getClass().getName());out.add("coreClasses",coreClasses());out.add("dfuClasses",dfuClasses());return out;
  }
  public static void main(String[] args)throws Exception {
    if(args.length>1||(args.length==1&&!args[0].equals("--identity")))throw new IllegalArgumentException("Use stdin JSONL or --identity");
    System.setOut(System.err);if(args.length==1){OUT.println(G.toJson(identity()));return;}
    try(BufferedReader input=new BufferedReader(new InputStreamReader(System.in,StandardCharsets.UTF_8))){
      String line;while((line=input.readLine())!=null)if(!line.isEmpty())OUT.println(G.toJson(run(JsonParser.parseString(line).getAsJsonObject())));
    }
  }
}
