package craftbody.research;

import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.security.MessageDigest;
import java.util.*;

public final class JavaNumberTextProbe {
  private static final PrintStream OUT=new PrintStream(new FileOutputStream(FileDescriptor.out),true,StandardCharsets.UTF_8);
  private static final List<String> CLASSES=List.of(
    "java/lang/Byte.class","java/lang/Short.class","java/lang/Integer.class","java/lang/Long.class",
    "java/lang/Float.class","java/lang/Double.class","jdk/internal/math/FloatToDecimal.class",
    "jdk/internal/math/DoubleToDecimal.class","jdk/internal/math/MathUtils.class","jdk/internal/math/FloatingDecimal.class");
  private static String quote(String text) {
    StringBuilder result=new StringBuilder("\"");
    for(int i=0;i<text.length();i++) {
      char c=text.charAt(i);
      if(c=='"'||c=='\\')result.append('\\').append(c);
      else if(c<32)result.append(String.format(Locale.ROOT,"\\u%04x",(int)c));
      else result.append(c);
    }
    return result.append('"').toString();
  }
  private static String units(String text) {
    StringJoiner result=new StringJoiner(",","[","]");
    for(int i=0;i<text.length();i++)result.add(Integer.toString(text.charAt(i)));
    return result.toString();
  }
  private static String bits(float value) {
    return String.format(Locale.ROOT,"%08x",Float.floatToRawIntBits(value));
  }
  private static String bits(double value) {
    return String.format(Locale.ROOT,"%016x",Double.doubleToRawLongBits(value));
  }
  private static String runtimeIdentity(Path output) throws Exception {
    StringJoiner classes=new StringJoiner(",","[","]");
    for(String resource:CLASSES) {
      try(InputStream input=ClassLoader.getSystemResourceAsStream(resource)) {
        if(input==null)throw new FileNotFoundException(resource);
        byte[] data=input.readAllBytes();
        if(output!=null)Files.write(output.resolve(resource.replace('/','_')),data);
        classes.add("{\"resource\":"+quote(resource)+",\"major\":"+(((data[6]&255)<<8)|(data[7]&255))
          +",\"bytes\":"+data.length+",\"sha256\":"+quote(HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(data)))+"}");
      }
    }
    return "{\"version\":"+quote(System.getProperty("java.runtime.version"))+",\"javaClasses\":"+classes+"}";
  }
  private static String record(String line) {
    String[] fields=line.split("\t",-1);
    if(fields.length!=3||!fields[0].matches("[a-z0-9_.-]+"))throw new IllegalArgumentException("Expected name, exact boxed type and value, separated by tabs.");
    String name=fields[0],type=fields[1],source=fields[2];
    Number value=switch(type) {
      case "byte" -> Byte.valueOf(source);
      case "short" -> Short.valueOf(source);
      case "int" -> Integer.valueOf(source);
      case "long" -> Long.valueOf(source);
      case "float" -> Float.intBitsToFloat(Integer.parseUnsignedInt(source,16));
      case "double" -> Double.longBitsToDouble(Long.parseUnsignedLong(source,16));
      default -> throw new IllegalArgumentException("Unsupported boxed number type: "+type);
    };
    String expected=switch(type){case "byte" -> "Byte";case "short" -> "Short";case "int" -> "Integer";case "long" -> "Long";case "float" -> "Float";case "double" -> "Double";default -> throw new AssertionError(type);};
    if(!value.getClass().getSimpleName().equals(expected))throw new AssertionError("Boxed number width changed.");
    String text=value.toString();
    StringBuilder out=new StringBuilder("{\"name\":").append(quote(name)).append(",\"type\":").append(quote(type))
      .append(",\"input\":").append(quote(source)).append(",\"text\":").append(quote(text)).append(",\"units\":").append(units(text));
    if(value instanceof Float f) {
      String original=bits(f),parsed=bits(Float.parseFloat(text));
      out.append(",\"bits\":").append(quote(original)).append(",\"parsedBits\":").append(quote(parsed))
        .append(",\"roundTripBitsEqual\":").append(original.equals(parsed))
        .append(",\"promotedDoubleBits\":").append(quote(bits((double)f)))
        .append(",\"promotedDoubleText\":").append(quote(Double.toString((double)f)));
    } else if(value instanceof Double d) {
      String original=bits(d),parsed=bits(Double.parseDouble(text));
      out.append(",\"bits\":").append(quote(original)).append(",\"parsedBits\":").append(quote(parsed))
        .append(",\"roundTripBitsEqual\":").append(original.equals(parsed));
    } else {
      Number parsed=switch(type) {
        case "byte" -> Byte.valueOf(text);
        case "short" -> Short.valueOf(text);
        case "int" -> Integer.valueOf(text);
        case "long" -> Long.valueOf(text);
        default -> throw new AssertionError(type);
      };
      out.append(",\"roundTripValueEqual\":").append(value.equals(parsed));
    }
    return out.append('}').toString();
  }
  public static void main(String[] args) throws Exception {
    if(args.length==1&&args[0].equals("--runtime-identity")){OUT.println(runtimeIdentity(null));return;}
    if(args.length==2&&args[0].equals("--extract-runtime")){
      Path output=Paths.get(args[1]);Files.createDirectories(output);OUT.println(runtimeIdentity(output));return;
    }
    if(args.length!=0)throw new IllegalArgumentException("Inputs use stdin.");
    try(BufferedReader input=new BufferedReader(new InputStreamReader(System.in,StandardCharsets.UTF_8))){
      String line;while((line=input.readLine())!=null){if(!line.isEmpty())OUT.println(record(line));}
    }
  }
}
