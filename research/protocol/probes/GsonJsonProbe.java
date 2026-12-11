import java.nio.file.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import com.google.gson.*;
import com.mojang.serialization.*;
public final class GsonJsonProbe {
 static final Gson OUT=new GsonBuilder().disableHtmlEscaping().serializeNulls().create();
 static JsonArray units(String s){JsonArray r=new JsonArray();for(int i=0;i<s.length();i++)r.add((int)s.charAt(i));return r;}
 static JsonObject summary(JsonElement x){
  JsonObject o=new JsonObject();
  o.addProperty("stringAccepted",JsonOps.INSTANCE.getStringValue(x).result().isPresent());
  o.addProperty("booleanAccepted",JsonOps.INSTANCE.getBooleanValue(x).result().isPresent());
  if(x.isJsonNull()){o.addProperty("kind","null");return o;}
  if(x.isJsonArray()){o.addProperty("kind","array");JsonArray a=new JsonArray();for(JsonElement v:x.getAsJsonArray())a.add(summary(v));o.add("values",a);return o;}
  if(x.isJsonObject()){o.addProperty("kind","object");JsonArray a=new JsonArray();MapLike<JsonElement> m=JsonOps.INSTANCE.getMap(x).getOrThrow();for(var e:x.getAsJsonObject().entrySet()){JsonObject p=new JsonObject();p.add("keyUnits",units(e.getKey()));p.addProperty("mapLookupIsJavaNull",m.get(e.getKey())==null);p.add("value",summary(e.getValue()));a.add(p);}o.add("entries",a);return o;}
  JsonPrimitive p=x.getAsJsonPrimitive();
  if(p.isString()){o.addProperty("kind","string");o.add("units",units(p.getAsString()));}
  else if(p.isBoolean()){o.addProperty("kind","boolean");o.addProperty("value",p.getAsBoolean());}
  else {o.addProperty("kind","number");Number n=JsonOps.INSTANCE.getNumberValue(x).getOrThrow();o.addProperty("numberClass",n.getClass().getName());o.addProperty("lexeme",n.toString());try{o.addProperty("intValue",n.intValue());}catch(Exception e){o.addProperty("intError",e.getClass().getName());}try{o.addProperty("longValue",Long.toString(n.longValue()));}catch(Exception e){o.addProperty("longError",e.getClass().getName());}try{o.addProperty("floatBits",Integer.toHexString(Float.floatToRawIntBits(n.floatValue())));}catch(Exception e){o.addProperty("floatError",e.getClass().getName());}try{o.addProperty("doubleBits",Long.toHexString(Double.doubleToRawLongBits(n.doubleValue())));}catch(Exception e){o.addProperty("doubleError",e.getClass().getName());}try{Object j=JsonOps.INSTANCE.convertTo(JavaOps.INSTANCE,x);o.addProperty("convertedClass",j.getClass().getName());o.addProperty("convertedValue",j.toString());if(j instanceof Float)o.addProperty("convertedBits",Integer.toHexString(Float.floatToRawIntBits((Float)j)));if(j instanceof Double)o.addProperty("convertedBits",Long.toHexString(Double.doubleToRawLongBits((Double)j)));}catch(Exception e){o.addProperty("convertedError",e.getClass().getName());}}
  return o;
 }
 public static void main(String[]args)throws Exception{JsonArray rows=JsonParser.parseString(Files.readString(Path.of(args[0]),StandardCharsets.UTF_8)).getAsJsonArray();for(JsonElement row:rows){JsonObject r=row.getAsJsonObject(),o=new JsonObject();String input=r.get("input").getAsString();o.addProperty("name",r.get("name").getAsString());o.add("inputUnits",units(input));try{JsonElement tree=JsonParser.parseString(input);o.addProperty("accepted",true);o.add("canonicalUnits",units(tree.toString()));o.add("tree",summary(tree));}catch(Exception e){o.addProperty("accepted",false);o.addProperty("errorClass",e.getClass().getName());o.add("errorUnits",units(String.valueOf(e.getMessage())));}System.out.println(OUT.toJson(o));}}
}
