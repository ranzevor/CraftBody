package craftbody.research;

import com.google.gson.*;
import com.mojang.serialization.*;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.lang.reflect.InvocationTargetException;

public final class ItemRecursiveProbe {
  private static final Gson GSON = new GsonBuilder().disableHtmlEscaping().create();
  private static final PrintStream OUT = new PrintStream(new FileOutputStream(FileDescriptor.out), true, StandardCharsets.UTF_8);

  private static Codec<?> codec(String owner, String field) throws Exception {
    return (Codec<?>) Class.forName(owner).getField(field).get(null);
  }

  private static Codec<?> selected(String kind) throws Exception {
    return switch (kind) {
      case "filterString32" -> (Codec<?>) Class.forName("arl").getMethod("a", Codec.class)
          .invoke(null, Codec.string(0, 32));
      case "filterComponent" -> (Codec<?>) Class.forName("arl").getMethod("a", Codec.class)
          .invoke(null, codec("xb", "a"));
      case "flat32767" -> (Codec<?>) Class.forName("xb").getMethod("a", int.class)
          .invoke(null, 32767);
      case "fullItem" -> codec("cuq", "b");
      case "singleItem" -> codec("cuq", "c");
      case "strictItem" -> codec("cuq", "d");
      case "writable" -> codec("cya", "e");
      case "written" -> codec("cyb", "i");
      case "charged" -> codec("cxg", "b");
      case "bundle" -> codec("cxf", "b");
      case "container" -> codec("cxo", "b");
      case "component" -> codec("xb", "a");
      default -> throw new IllegalArgumentException("Unknown reference codec: " + kind);
    };
  }

  private static <T> JsonObject execute(JsonObject row, Codec<T> codec) {
    String kind = row.get("codec").getAsString();
    String input = row.get("input").getAsString();
    JsonObject result = new JsonObject();
    result.addProperty("name", row.get("name").getAsString());
    result.addProperty("input", input);
    try {
      DataResult<T> parsed = codec.parse(JsonOps.INSTANCE, JsonParser.parseString(input));
      Optional<T> value = parsed.result();
      result.addProperty("success", value.isPresent());
      parsed.error().ifPresent(error -> result.addProperty("error", error.message()));
      if (value.isPresent()) {
        T decoded = value.get();
        DataResult<JsonElement> encoded = codec.encodeStart(JsonOps.INSTANCE, decoded);
        encoded.result().ifPresent(json -> result.add("encoded", json));
        if (kind.equals("bundle")) {
          result.addProperty("weight", decoded.getClass().getMethod("e").invoke(decoded).toString());
        }
        if (kind.equals("written")) {
          result.addProperty("pages", ((List<?>) decoded.getClass().getMethod("a").invoke(decoded)).size());
        }
      }
    } catch (Throwable error) {
      while (error instanceof InvocationTargetException && error.getCause() != null) {
        error = error.getCause();
      }
      result.addProperty("success", false);
      result.addProperty("thrown", error.getClass().getName());
      result.addProperty("message", error.getMessage());
    }
    return result;
  }

  public static void main(String[] args) throws Exception {
    if (args.length != 0) throw new IllegalArgumentException("Reference inputs use stdin.");
    Class.forName("ab").getMethod("a").invoke(null);
    Class.forName("akt").getMethod("a").invoke(null);
    try (BufferedReader input = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8))) {
      String line;
      while ((line = input.readLine()) != null) {
        if (line.isEmpty()) continue;
        JsonObject row = JsonParser.parseString(line).getAsJsonObject();
        JsonObject result = execute(row, selected(row.get("codec").getAsString()));
        OUT.println(GSON.toJson(result));
      }
    }
  }
}
