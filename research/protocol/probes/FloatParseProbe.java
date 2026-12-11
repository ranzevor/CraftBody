package craftbody.research;
import com.google.gson.*;
import java.io.*;
import java.nio.charset.StandardCharsets;
public final class FloatParseProbe {
  public static void main(String[] args) throws Exception {
    Gson gson = new GsonBuilder().disableHtmlEscaping().create();
    BufferedReader input = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
    PrintWriter output = new PrintWriter(new OutputStreamWriter(System.out, StandardCharsets.UTF_8), true);
    String line;
    while((line=input.readLine())!=null) {
      JsonObject row=JsonParser.parseString(line).getAsJsonObject();
      JsonObject result=new JsonObject();
      result.addProperty("id",row.get("id").getAsString());
      float value=Float.parseFloat(row.get("token").getAsString());
      result.addProperty("bits",String.format("%08x",Float.floatToRawIntBits(value)));
      if(Float.isFinite(value))result.addProperty("value",(double)value);
      else result.addProperty("value",Float.toString(value));
      output.println(gson.toJson(result));
    }
  }
}
