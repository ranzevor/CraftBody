package craftbody.research;

import com.google.gson.*;
import com.mojang.serialization.*;
import it.unimi.dsi.fastutil.bytes.ByteList;
import it.unimi.dsi.fastutil.ints.IntList;
import it.unimi.dsi.fastutil.longs.LongList;
import java.io.*;
import java.lang.reflect.*;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.util.*;

public final class NbtJavaProbe {
  private static final Gson GSON=new GsonBuilder().disableHtmlEscaping().serializeNulls().create();
  private static final PrintStream OUT=new PrintStream(new FileOutputStream(FileDescriptor.out),true,StandardCharsets.UTF_8);
  private static final DynamicOps<Object> NBT;
  private static final Class<?> TAG,COMPOUND;
  private static final Constructor<?> LIST;
  static {
    try {
      NBT=(DynamicOps<Object>)Class.forName("up").getField("a").get(null);
      TAG=Class.forName("uy");COMPOUND=Class.forName("ub");
      LIST=Class.forName("uh").getDeclaredConstructor(List.class,byte.class);LIST.setAccessible(true);
    } catch(Exception error) {throw new ExceptionInInitializerError(error);}
  }
  private static JsonArray units(String value) {
    JsonArray out=new JsonArray();for(int i=0;i<value.length();i++)out.add((int)value.charAt(i));return out;
  }
  private static int id(JsonElement type) {
    if(type.isJsonPrimitive()&&type.getAsJsonPrimitive().isNumber())return type.getAsInt();
    return List.of("end","byte","short","int","long","float","double","byteArray","string","list","compound","intArray","longArray").indexOf(type.getAsString());
  }
  private static Object tag(JsonObject input) throws Exception {
    int type=id(input.get("type"));JsonElement value=input.get("value");
    return switch(type) {
      case 0 -> NBT.empty();
      case 1 -> NBT.createByte(value.getAsByte());
      case 2 -> NBT.createShort(value.getAsShort());
      case 3 -> NBT.createInt(value.getAsInt());
      case 4 -> NBT.createLong(value.getAsLong());
      case 5 -> NBT.createFloat(input.has("bits")?Float.intBitsToFloat(Integer.parseUnsignedInt(input.get("bits").getAsString(),16)):value.getAsFloat());
      case 6 -> NBT.createDouble(input.has("bits")?Double.longBitsToDouble(Long.parseUnsignedLong(input.get("bits").getAsString(),16)):value.getAsDouble());
      case 7 -> {
        byte[] data=new byte[value.getAsJsonArray().size()];for(int i=0;i<data.length;i++)data[i]=value.getAsJsonArray().get(i).getAsByte();
        yield NBT.createByteList(ByteBuffer.wrap(data));
      }
      case 8 -> NBT.createString(value.getAsString());
      case 9 -> {
        JsonObject description=value.getAsJsonObject();JsonArray children=description.getAsJsonArray("value");List<Object> data=new ArrayList<>();
        for(JsonElement child:children) {
          JsonObject descriptionChild=new JsonObject();descriptionChild.add("type",description.get("type"));descriptionChild.add("value",child);data.add(tag(descriptionChild));
        }
        yield LIST.newInstance(data,(byte)id(description.get("type")));
      }
      case 10 -> {
        Object compound=COMPOUND.getConstructor().newInstance();
        for(var entry:value.getAsJsonObject().entrySet())COMPOUND.getMethod("a",String.class,TAG).invoke(compound,entry.getKey(),tag(entry.getValue().getAsJsonObject()));
        yield compound;
      }
      case 11 -> NBT.createIntList(value.getAsJsonArray().asList().stream().mapToInt(JsonElement::getAsInt));
      case 12 -> NBT.createLongList(value.getAsJsonArray().asList().stream().mapToLong(JsonElement::getAsLong));
      default -> throw new IllegalArgumentException("Unsupported tag type: "+type);
    };
  }
  private static JsonObject boxed(Object value) {
    JsonObject out=new JsonObject();
    if(value==null){out.addProperty("type","null");out.add("value",JsonNull.INSTANCE);}
    else if(value instanceof String s){out.addProperty("type","string");out.add("units",units(s));}
    else if(value instanceof Byte b){out.addProperty("type","byte");out.addProperty("value",b);}
    else if(value instanceof Short s){out.addProperty("type","short");out.addProperty("value",s);}
    else if(value instanceof Integer i){out.addProperty("type","int");out.addProperty("value",i);}
    else if(value instanceof Long l){out.addProperty("type","long");out.addProperty("value",l.toString());}
    else if(value instanceof Float f){out.addProperty("type","float");out.addProperty("bits",String.format("%08x",Float.floatToIntBits(f)));}
    else if(value instanceof Double d){out.addProperty("type","double");out.addProperty("bits",String.format("%016x",Double.doubleToLongBits(d)));}
    else if(value instanceof List<?> list) {
      out.addProperty("type",value instanceof ByteList?"byteList":value instanceof IntList?"intList":value instanceof LongList?"longList":"list");
      JsonArray values=new JsonArray();for(Object child:list)values.add(boxed(child));out.add("values",values);
    } else if(value instanceof Map<?,?> map) {
      out.addProperty("type","map");JsonArray entries=new JsonArray();
      for(var entry:map.entrySet()){JsonObject pair=new JsonObject();pair.add("key",boxed(entry.getKey()));pair.add("value",boxed(entry.getValue()));entries.add(pair);}
      out.add("entries",entries);
    } else throw new IllegalArgumentException("Unsupported JavaOps class: "+value.getClass().getName());
    return out;
  }
  private static JsonObject identity() throws Exception {
    JsonObject out=new JsonObject();out.addProperty("version",System.getProperty("java.runtime.version"));JsonArray classes=new JsonArray();
    for(String resource:List.of("java/lang/Number.class","java/lang/Byte.class","java/lang/Short.class","java/lang/Integer.class","java/lang/Long.class","java/lang/Float.class","java/lang/Double.class","java/util/ArrayList.class")) {
      try(InputStream input=ClassLoader.getSystemResourceAsStream(resource)) {
        if(input==null)throw new FileNotFoundException(resource);byte[] bytes=input.readAllBytes();JsonObject row=new JsonObject();
        row.addProperty("resource",resource);row.addProperty("major",((bytes[6]&255)<<8)|(bytes[7]&255));row.addProperty("bytes",bytes.length);
        row.addProperty("sha256",HexFormat.of().formatHex(java.security.MessageDigest.getInstance("SHA-256").digest(bytes)));classes.add(row);
      }
    }
    out.add("javaClasses",classes);return out;
  }
  public static void main(String[] args) throws Exception {
    if(args.length==1&&args[0].equals("--runtime-identity")){OUT.println(GSON.toJson(identity()));return;}
    if(args.length!=0)throw new IllegalArgumentException("Inputs use stdin.");
    try(BufferedReader reader=new BufferedReader(new InputStreamReader(System.in,StandardCharsets.UTF_8))) {
      String line;while((line=reader.readLine())!=null) {
        if(line.isEmpty())continue;JsonObject input=JsonParser.parseString(line).getAsJsonObject(),row=new JsonObject();row.addProperty("name",input.get("name").getAsString());
        try {Object value=tag(input.getAsJsonObject("tag"));row.add("converted",boxed(NBT.convertTo(JavaOps.INSTANCE,value)));}
        catch(Throwable error) {
          while(error instanceof InvocationTargetException)error=((InvocationTargetException)error).getCause();
          JsonObject failure=new JsonObject();failure.addProperty("class",error.getClass().getName());failure.addProperty("message",error.getMessage());row.add("exception",failure);
        }
        OUT.println(GSON.toJson(row));
      }
    }
  }
}
