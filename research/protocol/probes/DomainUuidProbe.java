package craftbody.research;
import com.google.gson.*;
import com.google.gson.internal.LazilyParsedNumber;
import com.mojang.serialization.*;
import com.mojang.brigadier.StringReader;
import com.mojang.datafixers.util.Pair;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.lang.reflect.*;
import java.util.*;

public final class DomainUuidProbe {
  static final Gson G=new GsonBuilder().disableHtmlEscaping().serializeNulls().create();
  static final PrintStream OUT=new PrintStream(new FileOutputStream(FileDescriptor.out),true,StandardCharsets.UTF_8);
  static final List<String> TRACE=new ArrayList<>();
  static Codec<UUID> UUID_CODEC;
  static DynamicOps<Object> NBT;
  static Class<?> COUNTER;
  static Throwable unwrap(Throwable t){while(t instanceof InvocationTargetException&&t.getCause()!=null)t=t.getCause();return t;}
  static final class Tracked extends Number {
    final Number delegate;final int index;final boolean hard;
    Tracked(String lexeme,int index,boolean hard){delegate=new LazilyParsedNumber(lexeme);this.index=index;this.hard=hard;}
    public int intValue(){TRACE.add("intValue:"+index);if(hard)throw new IllegalStateException("intValue-hard:"+index);return delegate.intValue();}
    public long longValue(){return delegate.longValue();}
    public float floatValue(){return delegate.floatValue();}
    public double doubleValue(){return delegate.doubleValue();}
    public String toString(){return delegate.toString();}
  }
  static JsonElement render(Object v) {
    if(v instanceof UUID u){JsonObject out=new JsonObject();out.addProperty("kind","uuid");out.addProperty("value",u.toString());out.addProperty("mostSignificantBits",u.getMostSignificantBits()+"");out.addProperty("leastSignificantBits",u.getLeastSignificantBits()+"");return out;}
    if(v instanceof Pair<?,?> p)return render(p.getFirst());
    return G.toJsonTree(v);
  }
  static JsonObject result(DataResult<?> data) {
    JsonObject out=new JsonObject();out.addProperty("status",data.isSuccess()?"success":"dataError");
    data.result().ifPresent(v->out.add("value",render(v)));
    data.error().ifPresent(e->{out.addProperty("message",e.message());out.addProperty("hasPartial",e.partialValue().isPresent());e.partialValue().ifPresent(v->out.add("partial",render(v)));});
    return out;
  }
  static Codec<Integer> child(String mode,String label,int v) {
    return new Codec<>() {
      public <T> DataResult<Pair<Integer,T>> decode(DynamicOps<T> ops,T input) {
        TRACE.add(label+":"+mode);
        return switch(mode) {
          case "success" -> DataResult.success(Pair.of(v,input));
          case "partial" -> DataResult.error(()->label+"-bad",Pair.of(v,input));
          case "error" -> DataResult.error(()->label+"-bad");
          case "hard" -> throw new IllegalStateException(label+"-hard");
          default -> throw new IllegalArgumentException(mode);
        };
      }
      public <T> DataResult<T> encode(Integer value,DynamicOps<T> ops,T prefix){return DataResult.success(prefix);}
    };
  }
  static JsonObject run(JsonObject row) {
    TRACE.clear();JsonObject out=new JsonObject();out.addProperty("name",row.get("name").getAsString());
    String phase="input";
    try {
      DataResult<?> data;String mode=row.get("mode").getAsString();
      if(mode.equals("alternative")) {
        phase="decode";data=Codec.withAlternative(child(row.get("first").getAsString(),"first",7),child(row.get("second").getAsString(),"second",9)).parse(JavaOps.INSTANCE,1);
      }else if(mode.equals("json")||mode.equals("tracked")) {
        JsonElement input;
        if(mode.equals("tracked")){
          JsonArray items=new JsonArray();int i=0;
          for(JsonElement e:row.getAsJsonArray("items")){
            ++i;if(e.isJsonObject())items.add(new JsonPrimitive(new Tracked(e.getAsJsonObject().get("number").getAsString(),i,e.getAsJsonObject().has("hard"))));else items.add(e);
          }input=items;
        }else input=JsonParser.parseString(row.get("raw").getAsString());
        out.addProperty("input",input.toString());phase="decode";data=UUID_CODEC.parse(JsonOps.INSTANCE,input);
      }else {
        Object input;
        if(mode.equals("snbt")) {
          StringReader reader=new StringReader(row.get("raw").getAsString());
          Object parser=Class.forName("uz").getConstructor(StringReader.class).newInstance(reader);
          input=Class.forName("uz").getMethod("d").invoke(parser);
          if(reader.canRead())throw new IllegalArgumentException("Trailing SNBT");
        }else if(mode.equals("converted")) {
          input=JsonOps.INSTANCE.convertTo(NBT,JsonParser.parseString(row.get("raw").getAsString()));
        }else if(mode.equals("wire")) {
          byte[] bytes=HexFormat.of().parseHex(row.get("hex").getAsString());
          DataInputStream in=new DataInputStream(new ByteArrayInputStream(bytes));
          Object counter=COUNTER.getMethod("a").invoke(null);
          input=Class.forName("uo").getMethod("b",DataInput.class,COUNTER).invoke(null,in,counter);
          out.addProperty("remainingBytes",in.available());
        }else throw new IllegalArgumentException(mode);
        out.addProperty("input",String.valueOf(input));out.addProperty("inputClass",input.getClass().getName());
        if(mode.equals("converted")){ByteArrayOutputStream bytes=new ByteArrayOutputStream();DataOutputStream wire=new DataOutputStream(bytes);Class.forName("uo").getMethod("a",Class.forName("uy"),DataOutput.class).invoke(null,input,wire);out.addProperty("sourceHex",HexFormat.of().formatHex(bytes.toByteArray()));}
        phase="decode";data=UUID_CODEC.parse(NBT,input);
      }
      phase="result";JsonObject body=result(data);for(Map.Entry<String,JsonElement> e:body.entrySet())out.add(e.getKey(),e.getValue());
    }catch(Throwable thrown){
      Throwable error=unwrap(thrown);out.addProperty("status","hardException");out.addProperty("phase",phase);out.addProperty("exception",error.getClass().getName());out.addProperty("message",error.getMessage());
    }
    out.add("trace",G.toJsonTree(TRACE));return out;
  }
  static JsonObject identity()throws Exception {
    JsonObject out=new JsonObject();out.addProperty("javaVersion",System.getProperty("java.version"));out.addProperty("javaRuntimeVersion",System.getProperty("java.runtime.version"));out.addProperty("javaVendor",System.getProperty("java.vendor"));out.addProperty("javaVmName",System.getProperty("java.vm.name"));out.addProperty("uuidCodec",UUID_CODEC.getClass().getName());out.addProperty("nbtOps",NBT.getClass().getName());
    JsonArray coreClasses=new JsonArray(),dfuClasses=new JsonArray(),minecraftClasses=new JsonArray(),gsonClasses=new JsonArray();
    for(String resource:new String[]{"kg.class","ad.class","up.class","uh.class","uo.class","uk.class","uz.class","ty.class","tz.class","ub.class","uc.class","ue.class","uf.class","ug.class","ui.class","uj.class","ut.class","uw.class","uy.class","com/mojang/serialization/Codec.class","com/mojang/serialization/Codec$2.class","com/mojang/serialization/JavaOps.class","com/mojang/serialization/codecs/PrimitiveCodec.class","com/mojang/datafixers/util/Pair.class","com/mojang/datafixers/util/Either.class","com/mojang/serialization/DynamicOps.class","com/mojang/serialization/JsonOps.class","com/mojang/serialization/codecs/EitherCodec.class","com/mojang/serialization/DataResult.class","com/mojang/serialization/DataResult$Error.class","com/mojang/serialization/DataResult$Success.class","com/google/gson/JsonPrimitive.class","com/google/gson/internal/LazilyParsedNumber.class","java/util/UUID.class","java/lang/Number.class","java/lang/Byte.class","java/lang/Short.class","java/lang/String.class","java/lang/Character.class","java/lang/IllegalStateException.class","java/lang/NullPointerException.class","java/lang/reflect/InvocationTargetException.class","java/lang/reflect/Method.class","java/lang/reflect/Field.class","java/lang/Integer.class","java/lang/Long.class","java/lang/Float.class","java/lang/Double.class","java/math/BigDecimal.class","java/math/BigInteger.class","java/lang/NumberFormatException.class","java/util/stream/IntPipeline.class","java/util/stream/SliceOps.class","java/util/stream/MatchOps.class"}) {
      byte[] bytes;try(InputStream stream=ClassLoader.getSystemResourceAsStream(resource)){if(stream==null)throw new IOException(resource);bytes=stream.readAllBytes();}
      JsonObject entry=new JsonObject();entry.addProperty("resource",resource);entry.addProperty("major",((bytes[6]&255)<<8)|(bytes[7]&255));entry.addProperty("bytes",bytes.length);entry.addProperty("sha256",HexFormat.of().formatHex(java.security.MessageDigest.getInstance("SHA-256").digest(bytes)));if(resource.startsWith("java/"))coreClasses.add(entry);else if(resource.startsWith("com/mojang/"))dfuClasses.add(entry);else if(resource.startsWith("com/google/"))gsonClasses.add(entry);else minecraftClasses.add(entry);
    }
    out.add("coreClasses",coreClasses);out.add("dfuClasses",dfuClasses);out.add("minecraftClasses",minecraftClasses);out.add("gsonClasses",gsonClasses);return out;
  }
  @SuppressWarnings("unchecked")
  public static void main(String[] args)throws Exception {
    System.setOut(System.err);
    UUID_CODEC=(Codec<UUID>)Class.forName("kg").getField("f").get(null);
    NBT=(DynamicOps<Object>)Class.forName("up").getField("a").get(null);
    COUNTER=Class.forName("uk");
    if(args.length==1&&args[0].equals("--identity")){OUT.println(G.toJson(identity()));return;}
    try(BufferedReader in=new BufferedReader(new InputStreamReader(System.in,StandardCharsets.UTF_8))){String line;while((line=in.readLine())!=null)if(!line.isEmpty())OUT.println(G.toJson(run(JsonParser.parseString(line).getAsJsonObject())));}
  }
}
