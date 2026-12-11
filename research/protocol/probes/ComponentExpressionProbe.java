package craftbody.research;
import com.google.gson.*;
import com.mojang.brigadier.StringReader;
import com.mojang.brigadier.exceptions.CommandSyntaxException;
import java.io.*;
import java.lang.reflect.*;
import java.nio.charset.StandardCharsets;
import java.util.*;

public final class ComponentExpressionProbe {
  private static final Gson GSON = new GsonBuilder().serializeNulls().disableHtmlEscaping().create();
  private static final PrintStream OUT = new PrintStream(new FileOutputStream(FileDescriptor.out),true,StandardCharsets.UTF_8);
  private static final Class<?> TAG;
  private static final Class<?> PARSER;
  static {
    try { TAG=Class.forName("uy");PARSER=Class.forName("uz"); }
    catch(Exception ex) {throw new RuntimeException(ex);}
  }
  private static Object invoke(Object object, String name, Class<?>[] types, Object... args) throws Exception {
    Method method = object.getClass().getMethod(name, types);
    method.setAccessible(true);
    return method.invoke(object, args);
  }
  private static JsonObject tag(Object value) throws Exception {
    JsonObject out = new JsonObject();
    int id = ((Number) TAG.getMethod("b").invoke(value)).intValue();
    out.addProperty("type", id);
    if (id >= 1 && id <= 6) {
      Number number = (Number) invoke(value, "l", new Class<?>[]{});
      if (id == 4) out.addProperty("value", number.toString());
      else if (id == 5 || id == 6) {
        double d = number.doubleValue();
        if (Double.isFinite(d)) out.addProperty("value", d);
        else out.addProperty("value", Double.toString(d));
        if (id == 5) out.addProperty("bits", String.format("%08x", Float.floatToRawIntBits(number.floatValue())));
        else out.addProperty("bits", String.format("%016x", Double.doubleToRawLongBits(d)));
      } else out.addProperty("value", number);
    } else if (id == 8) {
      out.addProperty("value", (String) TAG.getMethod("s_").invoke(value));
    } else if (id == 10) {
      JsonObject fields = new JsonObject();
      Set<?> keys = (Set<?>) invoke(value, "e", new Class<?>[]{});
      List<String> sorted = keys.stream().map(Object::toString).sorted().toList();
      for (String key: sorted) fields.add(key, tag(invoke(value, "c", new Class<?>[]{String.class}, key)));
      out.add("value", fields);
    } else if (id == 9) {
      JsonArray values = new JsonArray();
      int size = (Integer) invoke(value, "size", new Class<?>[]{});
      out.addProperty("elementType", ((Number) invoke(value, "f", new Class<?>[]{})).intValue());
      for (int i=0;i<size;i++) values.add(tag(invoke(value, "k", new Class<?>[]{int.class}, i)));
      out.add("value", values);
    } else if (id == 7 || id == 11 || id == 12) {
      Object array = invoke(value, id == 7 ? "e" : "g", new Class<?>[]{});
      JsonArray values = new JsonArray();
      for(int i=0;i<Array.getLength(array);i++) {
        Object n=Array.get(array,i);
        if(id==12) values.add(n.toString()); else values.add((Number)n);
      }
      out.add("value", values);
    }
    return out;
  }
  private static JsonArray coreClassIdentities() throws Exception {
    JsonArray identities=new JsonArray();
    for(String resource:new String[]{
      "java/lang/Integer.class","java/lang/Long.class","java/lang/Double.class","java/lang/Float.class",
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
  private static String json(JsonElement value) {
    String text=GSON.toJson(value);StringBuilder output=new StringBuilder();
    for(int i=0;i<text.length();i++) {char unit=text.charAt(i);
      if(Character.isSurrogate(unit))output.append(String.format("\\u%04x",(int)unit));else output.append(unit);
    }
    return output.toString();
  }
  private static JsonObject run(JsonObject input) {
    String mode=input.get("mode").getAsString(),source=input.get("input").getAsString();
    StringReader reader=new StringReader(source);reader.setCursor(input.get("start").getAsInt());
    JsonObject result=new JsonObject();result.addProperty("id",input.get("id").getAsString());
    result.addProperty("mode",mode);result.addProperty("initialCursor",reader.getCursor());
    try {
      switch(mode) {
        case "readInt": result.addProperty("value",reader.readInt());break;
        case "readDouble": {
          double value=reader.readDouble();result.addProperty("value",Double.toString(value));
          result.addProperty("bits",String.format("%016x",Double.doubleToRawLongBits(value)));break;
        }
        case "readFloat": {
          float value=reader.readFloat();result.addProperty("value",Float.toString(value));
          result.addProperty("bits",String.format("%08x",Float.floatToRawIntBits(value)));break;
        }
        case "readString": result.addProperty("value",reader.readString());break;
        case "readValue":case "readCompound": {
          Object parser=PARSER.getConstructor(StringReader.class).newInstance(reader);
          result.add("tag",tag(PARSER.getMethod(mode.equals("readValue")?"d":"f").invoke(parser)));break;
        }
        case "peek": result.addProperty("unit",(int)reader.peek(input.has("offset")?input.get("offset").getAsInt():0));break;
        case "read": result.addProperty("unit",(int)reader.read());break;
        case "skip": reader.skip();break;
        case "skipWhitespace": reader.skipWhitespace();break;
        case "expect": reader.expect(input.get("symbol").getAsString().charAt(0));break;
        case "canRead": result.addProperty("value",reader.canRead(input.get("count").getAsInt()));break;
        default: throw new IllegalArgumentException(mode);
      }
      result.addProperty("status","success");
    } catch(Throwable error) {
      while(error instanceof InvocationTargetException)error=((InvocationTargetException)error).getCause();
      result.addProperty("status",error instanceof CommandSyntaxException?"syntaxError":"hardException");
      result.addProperty("exception",error.getClass().getName());result.addProperty("message",error.getMessage());
      if(error instanceof CommandSyntaxException syntax) {
        result.addProperty("exceptionCursor",syntax.getCursor());
        result.addProperty("rawMessage",syntax.getRawMessage().getString());
        result.addProperty("errorType",syntax.getType().getClass().getName());
      }
    }
    result.addProperty("cursor",reader.getCursor());
    try {result.addProperty("remaining",reader.getRemaining());}
    catch(Throwable error) {result.addProperty("remainingException",error.getClass().getName());}
    return result;
  }
  public static void main(String[] args) throws Exception {
    System.setOut(System.err);
    if(args.length==1&&args[0].equals("--identity")) {
      JsonObject identity=new JsonObject();identity.addProperty("javaVersion",System.getProperty("java.version"));
      identity.addProperty("javaRuntimeVersion",System.getProperty("java.runtime.version"));
      identity.addProperty("javaVmName",System.getProperty("java.vm.name"));identity.addProperty("javaVendor",System.getProperty("java.vendor"));
      identity.add("coreClasses",coreClassIdentities());OUT.println(json(identity));return;
    }
    if(args.length!=0)throw new IllegalArgumentException("Use stdin JSONL or --identity");
    try(BufferedReader lines=new BufferedReader(new InputStreamReader(System.in,StandardCharsets.UTF_8))) {
      String line;while((line=lines.readLine())!=null) {
        if(!line.isEmpty())OUT.println(json(run(JsonParser.parseString(line).getAsJsonObject())));
      }
    }
  }
}
