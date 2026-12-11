package craftbody.research;

import com.google.gson.*;
import com.mojang.brigadier.StringReader;
import com.mojang.brigadier.exceptions.CommandSyntaxException;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.lang.reflect.*;
import java.util.*;
import java.util.function.Function;

public final class ExpressionRangesProbe {
  private static final Gson G=new GsonBuilder().serializeNulls().disableHtmlEscaping().create();
  private static final PrintStream OUT=new PrintStream(new FileOutputStream(FileDescriptor.out),true,StandardCharsets.UTF_8);
  private static String json(JsonElement value) {
    String text=G.toJson(value);StringBuilder out=new StringBuilder();
    for(int i=0;i<text.length();i++){char unit=text.charAt(i);
      if(Character.isSurrogate(unit))out.append(String.format("\\u%04x",(int)unit));else out.append(unit);
    }
    return out.toString();
  }
  private static JsonArray units(String text) {
    JsonArray out=new JsonArray();for(int i=0;i<text.length();i++)out.add((int)text.charAt(i));return out;
  }
  private static void verifyJsonUnits() {
    String raw="\ud83d\ude00\ud800x\udc00",encoded=json(new JsonPrimitive(raw));
    if(!encoded.equals("\"\\ud83d\\ude00\\ud800x\\udc00\"")||!JsonParser.parseString(encoded).getAsString().equals(raw))
      throw new IllegalStateException("UTF16 round-trip mismatch");
  }
  private static JsonElement number(Object source) {
    if(source instanceof Optional<?> optional)source=optional.orElse(null);
    if(source==null)return JsonNull.INSTANCE;
    Number value=(Number)source;JsonObject out=new JsonObject();
    String kind=value instanceof Integer?"int":value instanceof Long?"long":value instanceof Float?"float":"double";
    out.addProperty("type",kind);out.addProperty("text",value.toString());
    if(value instanceof Float)out.addProperty("bits",HexFormat.of().toHexDigits(Float.floatToRawIntBits(value.floatValue())));
    if(value instanceof Double)out.addProperty("bits",HexFormat.of().toHexDigits(Double.doubleToRawLongBits(value.doubleValue())));
    return out;
  }
  private static Throwable unwrap(Throwable error) {
    while(error instanceof InvocationTargetException&&error.getCause()!=null)error=error.getCause();return error;
  }
  private static String reason(CommandSyntaxException error)throws Exception {
    if(error.getType()==Class.forName("dh").getField("a").get(null))return "rangeEmpty";
    if(error.getType()==Class.forName("dh").getField("b").get(null))return "rangeSwapped";
    if(error.getType()==Class.forName("ek").getField("b").get(null))return "rangeIntsOnly";
    if(error.getType()==CommandSyntaxException.BUILT_IN_EXCEPTIONS.readerInvalidInt())return "rangeInvalidInt";
    if(error.getType()==CommandSyntaxException.BUILT_IN_EXCEPTIONS.readerInvalidDouble())return "rangeInvalidDouble";
    throw new IllegalStateException("Unknown range exception type");
  }
  private static JsonObject run(JsonObject input)throws Exception {
    String raw=input.get("raw").getAsString(),mode=input.get("mode").getAsString();
    int start=input.get("start").getAsInt();StringReader reader=new StringReader(raw);reader.setCursor(start);
    boolean wrap=input.get("wrap").getAsBoolean();JsonObject out=new JsonObject();
    out.addProperty("name",input.get("name").getAsString());out.addProperty("mode",mode);
    out.addProperty("raw",raw);out.add("rawUnits",units(raw));out.addProperty("start",start);out.addProperty("wrap",wrap);
    try {
      Object result;Class<?> type;boolean wrapped=mode.startsWith("wrapped");
      if(wrapped) {
        type=Class.forName("ek");Method method=type.getMethod("a",StringReader.class,boolean.class,Function.class);
        Method degrees=Class.forName("ayo").getMethod("g",float.class);
        Function<Float,Float> formatter=value->{
          if(!wrap)return value;
          try{return(Float)degrees.invoke(null,value);}catch(Exception error){throw new IllegalStateException(error);}
        };
        result=method.invoke(null,reader,mode.equals("wrappedFloat"),formatter);
      } else {
        type=Class.forName(mode.equals("int")?"dh$d":"dh$c");
        result=type.getMethod("a",StringReader.class).invoke(null,reader);
      }
      JsonObject value=new JsonObject();
      value.add("min",number(type.getMethod(wrapped?"b":"a").invoke(result)));
      value.add("max",number(type.getMethod(wrapped?"c":"b").invoke(result)));
      if(!wrapped) {
        value.add("minSquared",number(type.getMethod("e").invoke(result)));
        value.add("maxSquared",number(type.getMethod("f").invoke(result)));
      }
      out.addProperty("status","success");out.add("value",value);
    } catch(Throwable error) {
      error=unwrap(error);out.addProperty("exception",error.getClass().getName());
      if(error instanceof CommandSyntaxException syntax) {
        out.addProperty("status","syntaxError");out.addProperty("reason",reason(syntax));
        out.addProperty("exceptionCursor",syntax.getCursor());out.addProperty("rawMessage",syntax.getRawMessage().getString());
      } else {out.addProperty("status","hardException");out.addProperty("message",error.getMessage());}
    }
    out.addProperty("cursor",reader.getCursor());out.addProperty("remaining",reader.getRemaining());
    out.addProperty("consumed",raw.substring(start,reader.getCursor()));return out;
  }
  private static JsonObject identity()throws Exception {
    JsonObject out=new JsonObject();out.addProperty("javaVersion",System.getProperty("java.version"));
    out.addProperty("javaRuntimeVersion",System.getProperty("java.runtime.version"));
    out.addProperty("javaVmName",System.getProperty("java.vm.name"));out.addProperty("javaVendor",System.getProperty("java.vendor"));
    JsonArray classes=new JsonArray();
    for(String resource:new String[]{
      "java/lang/Number.class","java/lang/Integer.class","java/lang/Long.class","java/lang/Float.class","java/lang/Double.class",
      "java/lang/String.class","java/lang/StringBuilder.class","java/lang/AbstractStringBuilder.class","java/lang/Character.class",
      "java/lang/NumberFormatException.class","java/lang/reflect/Method.class","java/lang/reflect/InvocationTargetException.class",
      "java/util/Optional.class","java/util/HexFormat.class","java/util/function/Function.class",
      "jdk/internal/math/FloatingDecimal.class","jdk/internal/math/FloatingDecimal$ASCIIToBinaryBuffer.class",
      "jdk/internal/math/FloatToDecimal.class","jdk/internal/math/DoubleToDecimal.class","jdk/internal/math/MathUtils.class",
      "java/util/Formatter.class","java/util/Formatter$FormatSpecifier.class","java/util/Locale.class"
    }) {
      byte[] bytes;try(InputStream input=ClassLoader.getSystemResourceAsStream(resource)) {
        if(input==null)throw new IOException("Missing core class: "+resource);bytes=input.readAllBytes();
      }
      if(bytes.length<8||bytes[0]!=(byte)0xca||bytes[1]!=(byte)0xfe||bytes[2]!=(byte)0xba||bytes[3]!=(byte)0xbe)
        throw new IOException("Invalid core class: "+resource);
      JsonObject item=new JsonObject();item.addProperty("resource",resource);
      item.addProperty("major",((bytes[6]&255)<<8)|(bytes[7]&255));item.addProperty("bytes",bytes.length);
      item.addProperty("sha256",HexFormat.of().formatHex(java.security.MessageDigest.getInstance("SHA-256").digest(bytes)));
      classes.add(item);
    }
    out.add("coreClasses",classes);return out;
  }
  public static void main(String[] args)throws Exception {
    System.setOut(System.err);verifyJsonUnits();
    if(args.length==1&&args[0].equals("--identity")){OUT.print(json(identity()));OUT.print('\n');return;}
    if(args.length!=0)throw new IllegalArgumentException("Use stdin JSONL or --identity");
    Class.forName("ab").getMethod("a").invoke(null);Class.forName("akt").getMethod("a").invoke(null);
    try(BufferedReader input=new BufferedReader(new InputStreamReader(System.in,StandardCharsets.UTF_8))) {
      String line;while((line=input.readLine())!=null){OUT.print(json(run(JsonParser.parseString(line).getAsJsonObject())));OUT.print('\n');}
    }
  }
}
