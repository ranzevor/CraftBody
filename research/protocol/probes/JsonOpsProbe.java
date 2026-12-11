package craftbody.research;

import com.google.gson.*;
import com.mojang.serialization.*;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.math.BigDecimal;
import java.util.*;

public final class JsonOpsProbe {
  private static final Gson GSON=new GsonBuilder().disableHtmlEscaping().serializeNulls().create();
  private static final PrintStream OUT=new PrintStream(new FileOutputStream(FileDescriptor.out),true,StandardCharsets.UTF_8);
  private static JsonArray units(String value) {
    JsonArray out=new JsonArray();for(int i=0;i<value.length();i++)out.add((int)value.charAt(i));return out;
  }
  private static JsonObject error(Throwable error) {
    JsonObject out=new JsonObject();out.addProperty("class",error.getClass().getName());
    out.addProperty("message",error.getMessage());return out;
  }
  private static JsonObject boxed(Object value) {
    JsonObject out=new JsonObject();
    if(value==null){out.addProperty("type","null");out.add("value",JsonNull.INSTANCE);}
    else if(value instanceof String s){out.addProperty("type","string");out.add("units",units(s));}
    else if(value instanceof Boolean b){out.addProperty("type","boolean");out.addProperty("value",b);}
    else if(value instanceof Byte b){out.addProperty("type","byte");out.addProperty("value",b);}
    else if(value instanceof Short s){out.addProperty("type","short");out.addProperty("value",s);}
    else if(value instanceof Integer i){out.addProperty("type","int");out.addProperty("value",i);}
    else if(value instanceof Long l){out.addProperty("type","long");out.addProperty("value",l.toString());}
    else if(value instanceof Float f){out.addProperty("type","float");out.addProperty("bits",Integer.toHexString(Float.floatToRawIntBits(f)));}
    else if(value instanceof Double d){out.addProperty("type","double");out.addProperty("bits",Long.toHexString(Double.doubleToRawLongBits(d)));}
    else if(value instanceof List<?> list){out.addProperty("type","list");JsonArray values=new JsonArray();for(Object item:list)values.add(boxed(item));out.add("values",values);}
    else if(value instanceof Map<?,?> map){out.addProperty("type","map");JsonArray entries=new JsonArray();for(var entry:map.entrySet()){JsonObject pair=new JsonObject();pair.add("key",boxed(entry.getKey()));pair.add("value",boxed(entry.getValue()));entries.add(pair);}out.add("entries",entries);}
    else throw new IllegalArgumentException("Unsupported JavaOps reference class: "+value.getClass().getName());
    return out;
  }
  private static void numeric(JsonElement tree,JsonObject row,String input) {
    Number number=JsonOps.INSTANCE.getNumberValue(tree).getOrThrow();
    try {row.addProperty("intValue",number.intValue());}catch(Throwable e){row.add("intException",error(e));}
    try {row.addProperty("longValue",Long.toString(number.longValue()));}catch(Throwable e){row.add("longException",error(e));}
    try {row.addProperty("floatBits",Integer.toHexString(Float.floatToRawIntBits(number.floatValue())));}catch(Throwable e){row.add("floatException",error(e));}
    try {row.addProperty("doubleBits",Long.toHexString(Double.doubleToRawLongBits(number.doubleValue())));}catch(Throwable e){row.add("doubleException",error(e));}
    try {
      BigDecimal decimal=new BigDecimal(input);
      JsonObject data=new JsonObject();data.addProperty("scale",decimal.scale());data.addProperty("precision",decimal.precision());
      data.addProperty("coefficient",decimal.unscaledValue().toString());row.add("decimal",data);
      try {row.addProperty("longValueExact",Long.toString(decimal.longValueExact()));}catch(Throwable e){row.add("exactException",error(e));}
    }catch(Throwable e){row.add("decimalException",error(e));}
  }
  private static JsonObject runtimeIdentity() throws Exception {
    JsonObject result=new JsonObject();result.addProperty("version",System.getProperty("java.runtime.version"));JsonArray classes=new JsonArray();
    for(String resource:List.of("java/math/BigDecimal.class","java/math/BigDecimal$LongOverflow.class","java/math/BigInteger.class")) {
      try(InputStream input=ClassLoader.getSystemResourceAsStream(resource)) {
        if(input==null)throw new FileNotFoundException(resource);byte[] bytes=input.readAllBytes();JsonObject row=new JsonObject();row.addProperty("resource",resource);row.addProperty("major",((bytes[6]&255)<<8)|(bytes[7]&255));row.addProperty("bytes",bytes.length);row.addProperty("sha256",HexFormat.of().formatHex(java.security.MessageDigest.getInstance("SHA-256").digest(bytes)));classes.add(row);
      }
    }
    result.add("javaClasses",classes);return result;
  }
  public static void main(String[] args) throws Exception {
    if(args.length==1&&args[0].equals("--runtime-identity")) {OUT.println(GSON.toJson(runtimeIdentity()));return;}
    if(args.length!=0)throw new IllegalArgumentException("Inputs use stdin.");
    try(BufferedReader reader=new BufferedReader(new InputStreamReader(System.in,StandardCharsets.UTF_8))){
      String line;
      while((line=reader.readLine())!=null){
        if(line.isEmpty())continue;
        JsonObject input=JsonParser.parseString(line).getAsJsonObject(),row=new JsonObject();
        String text=input.get("input").getAsString();row.addProperty("name",input.get("name").getAsString());row.add("inputUnits",units(text));
        try{
          JsonElement tree=JsonParser.parseString(text);
          row.addProperty("accepted",true);
          if(tree.isJsonPrimitive()&&tree.getAsJsonPrimitive().isNumber())numeric(tree,row,text);
          try {Object value=JsonOps.INSTANCE.convertTo(JavaOps.INSTANCE,tree);row.add("converted",boxed(value));}
          catch(Throwable e){row.add("convertedException",error(e));}
        }catch(Throwable e){row.addProperty("accepted",false);row.add("parseException",error(e));}
        OUT.println(GSON.toJson(row));
      }
    }
  }
}
