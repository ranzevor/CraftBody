package craftbody.research;
import com.google.gson.*;
import com.mojang.brigadier.StringReader;
import com.mojang.brigadier.exceptions.CommandSyntaxException;
import java.io.*;
import java.lang.reflect.*;
import java.util.*;

public final class SnbtProbe {
  private static final Gson GSON = new GsonBuilder().disableHtmlEscaping().create();
  private static final Class<?> TAG;
  private static final Class<?> PARSER;
  static {
    try {
      TAG = Class.forName("uy");
      PARSER = Class.forName("uz");
    } catch (Exception ex) { throw new RuntimeException(ex); }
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
  public static void main(String[] args) throws Exception {
    BufferedReader lines = new BufferedReader(new InputStreamReader(System.in, java.nio.charset.StandardCharsets.UTF_8));
    PrintWriter output = new PrintWriter(new OutputStreamWriter(System.out, java.nio.charset.StandardCharsets.UTF_8), true);
    String line;
    while((line=lines.readLine())!=null) {
      JsonObject input = JsonParser.parseString(line).getAsJsonObject();
      String mode = input.get("mode").getAsString();
      String source = input.get("input").getAsString();
      JsonObject result = new JsonObject();
      result.addProperty("id", input.get("id").getAsString());
      result.addProperty("mode", mode);
      StringReader reader = new StringReader(source);
      try {
        if(mode.equals("compound")) {
          Object value = PARSER.getMethod("a",String.class).invoke(null,source);
          result.add("tag", input.has("summary") ? new JsonPrimitive(((Number)TAG.getMethod("b").invoke(value)).intValue()) : tag(value));
          result.addProperty("ok",true);
        } else if(mode.equals("value")) {
          Object parser = PARSER.getConstructor(StringReader.class).newInstance(reader);
          Object value = PARSER.getMethod("d").invoke(parser);
          result.add("tag", input.has("summary") ? new JsonPrimitive(((Number)TAG.getMethod("b").invoke(value)).intValue()) : tag(value));
          result.addProperty("ok",true);
          result.addProperty("cursor",reader.getCursor());
          result.addProperty("remaining",reader.getRemaining());
        } else if(mode.equals("readerString")) {
          result.addProperty("value",reader.readString());
          result.addProperty("ok",true);
          result.addProperty("cursor",reader.getCursor());
          result.addProperty("remaining",reader.getRemaining());
        } else throw new IllegalArgumentException(mode);
      } catch(Throwable ex) {
        while(ex instanceof InvocationTargetException) ex=((InvocationTargetException)ex).getCause();
        result.addProperty("ok",false);
        result.addProperty("errorClass",ex.getClass().getName());
        result.addProperty("message",ex.getMessage());
        if(ex instanceof CommandSyntaxException syntax) {
          result.addProperty("cursor",syntax.getCursor());
          result.addProperty("rawMessage",syntax.getRawMessage().getString());
          result.addProperty("errorType",syntax.getType().getClass().getName());
        }
      }
      output.println(GSON.toJson(result));
    }
  }
}
