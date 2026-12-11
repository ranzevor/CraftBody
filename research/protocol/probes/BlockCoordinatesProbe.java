package craftbody.research;

import com.google.gson.*;
import com.mojang.brigadier.StringReader;
import com.mojang.brigadier.exceptions.CommandSyntaxException;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.lang.reflect.*;
import java.util.*;

public final class BlockCoordinatesProbe {
  private static final Gson G=new GsonBuilder().serializeNulls().disableHtmlEscaping().create();
  private static final PrintStream OUT=new PrintStream(new FileOutputStream(FileDescriptor.out),true,StandardCharsets.UTF_8);
  private static Object PARSER;
  private static Method PARSE;
  private static Object field(Object object,String name) throws ReflectiveOperationException {
    Field field=object.getClass().getDeclaredField(name);field.setAccessible(true);return field.get(object);
  }
  private static JsonObject axis(boolean relative,double value) {
    JsonObject out=new JsonObject();out.addProperty("relative",relative);
    out.addProperty("value",Double.toString(value));
    out.addProperty("bits",HexFormat.of().toHexDigits(Double.doubleToRawLongBits(value)));return out;
  }
  private static JsonObject observe(Object coordinates) throws ReflectiveOperationException {
    JsonObject out=new JsonObject();String type=coordinates.getClass().getName();out.addProperty("class",type);
    if(type.equals("gy")) {
      out.addProperty("kind","world");
      for(int index=0;index<3;index++){
        Object coordinate=field(coordinates,new String[]{"a","b","c"}[index]);
        out.add(new String[]{"x","y","z"}[index],axis((Boolean)field(coordinate,"d"),(Double)field(coordinate,"e")));
      }
    }else if(type.equals("gs")) {
      out.addProperty("kind","local");
      for(int index=0;index<3;index++){
        boolean relative=(Boolean)coordinates.getClass().getMethod(new String[]{"a","b","c"}[index]).invoke(coordinates);
        out.add(new String[]{"left","up","forwards"}[index],axis(relative,(Double)field(coordinates,new String[]{"b","c","d"}[index])));
      }
    }else throw new IllegalStateException("Unexpected Coordinates class: "+type);
    return out;
  }
  private static Throwable unwrap(Throwable error){
    while(error instanceof InvocationTargetException&&error.getCause()!=null)error=error.getCause();return error;
  }
  private static JsonObject run(JsonObject row) {
    String raw=row.get("raw").getAsString();int initial=row.get("cursor").getAsInt();
    StringReader reader=new StringReader(raw);reader.setCursor(initial);
    JsonObject out=new JsonObject();out.addProperty("name",row.get("name").getAsString());
    out.addProperty("raw",raw);out.addProperty("initialCursor",initial);String phase="parse";
    try {
      Object coordinates=PARSE.invoke(PARSER,reader);phase="observe";
      out.addProperty("status","success");out.add("compiled",observe(coordinates));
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
    out.addProperty("cursor",reader.getCursor());out.addProperty("remaining",reader.getRemaining());return out;
  }
  private static JsonArray coreClassIdentities() throws Exception {
    JsonArray identities=new JsonArray();
    for(String resource:new String[]{
      "java/lang/Integer.class","java/lang/Long.class","java/lang/Double.class",
      "java/lang/String.class","java/lang/StringBuilder.class","java/lang/Character.class",
      "java/lang/NumberFormatException.class","java/lang/IllegalArgumentException.class",
      "java/lang/StringIndexOutOfBoundsException.class","java/lang/reflect/InvocationTargetException.class",
      "java/lang/reflect/Field.class","java/lang/reflect/Method.class","java/util/HexFormat.class",
      "jdk/internal/math/FloatingDecimal.class","jdk/internal/math/FloatingDecimal$ASCIIToBinaryBuffer.class",
      "jdk/internal/math/FloatingDecimal$PreparedASCIIToBinaryBuffer.class",
      "jdk/internal/math/DoubleToDecimal.class","jdk/internal/math/MathUtils.class"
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
    Class<?> parserType=Class.forName("gp");PARSER=parserType.getConstructor().newInstance();
    PARSE=parserType.getMethod("a",StringReader.class);
    try(BufferedReader input=new BufferedReader(new InputStreamReader(System.in,StandardCharsets.UTF_8))){
      String line;while((line=input.readLine())!=null){
        if(line.isEmpty())continue;OUT.println(G.toJson(run(JsonParser.parseString(line).getAsJsonObject())));
      }
    }
  }
}
