import java.io.OutputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.DigestInputStream;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import it.unimi.dsi.fastutil.objects.Object2ObjectOpenHashMap;

public final class AttributeValueProbe {
  private static final String librarySha256 =
      "b5543ee08d062d551cf0a5c9bc0fb70588b0382079029ba48941fa9c9be8a5d4";
  private static final Range luck = new Range("generic.luck", -1024, 1024);
  private static final Range armor = new Range("generic.armor", 0, 30);
  private static final Range maxHealth = new Range("generic.max_health", 1, 1024);
  private static final Range scale = new Range("generic.scale", 0.0625, 16);
  private static int goldenCount;

  // ResourceLocation 分别比较命名空间和路径，哈希也分别计算。
  private record Key(String namespace, String path) {
    @Override
    public int hashCode() {
      return 31 * namespace.hashCode() + path.hashCode();
    }

    @Override
    public String toString() {
      return namespace + ":" + path;
    }
  }

  private record Modifier(Key id, double amount, int operation) {}
  private record Range(String name, double minimum, double maximum) {}
  private record Result(
      double afterOperation0, double afterOperation1, double rawValue, double sanitizedValue) {}

  private static final class Table extends Object2ObjectOpenHashMap<Key, Double> {
    private int capacity() {
      return n;
    }
  }

  private static final class State {
    private final Map<Integer, Table> groups = new TreeMap<>();

    private State(List<Modifier> modifiers) {
      for (Modifier modifier : modifiers) {
        if (modifier.operation() < 0 || modifier.operation() > 2) {
          throw new IllegalArgumentException("属性操作必须为 0、1 或 2");
        }
        groups.computeIfAbsent(modifier.operation(), ignored -> new Table())
            .put(modifier.id(), modifier.amount());
      }
    }

    private State copy() {
      State copy = new State(List.of());
      for (Map.Entry<Integer, Table> entry : groups.entrySet()) {
        Table group = new Table();
        group.putAll(entry.getValue());
        copy.groups.put(entry.getKey(), group);
      }
      return copy;
    }

    private Collection<Double> amounts(int operation) {
      Table group = groups.get(operation);
      return group == null ? List.of() : group.values();
    }
  }

  private static Result evaluate(double base, State state, Range range) {
    double afterOperation0 = base;
    for (double amount : state.amounts(0)) {
      afterOperation0 += amount;
    }
    double value = afterOperation0;
    for (double amount : state.amounts(1)) {
      value += afterOperation0 * amount;
    }
    double afterOperation1 = value;
    for (double amount : state.amounts(2)) {
      value *= 1 + amount;
    }
    double sanitized = Double.isNaN(value) ? range.minimum()
        : value < range.minimum() ? range.minimum() : Math.min(value, range.maximum());
    return new Result(afterOperation0, afterOperation1, value, sanitized);
  }

  private static String quote(String value) {
    return "\"" + value.replace("\\", "\\\\").replace("\"", "\\\"") + "\"";
  }

  private static String number(double value) {
    return "{\"decimal\":" + quote(Double.toString(value)) + ",\"rawBits\":"
        + quote(HexFormat.of().toHexDigits(Double.doubleToRawLongBits(value))) + "}";
  }

  private static String insertion(List<Modifier> modifiers) {
    List<String> rows = new ArrayList<>();
    for (Modifier modifier : modifiers) {
      rows.add("{\"id\":" + quote(modifier.id().toString()) + ",\"operation\":"
          + modifier.operation() + ",\"amount\":" + number(modifier.amount()) + "}");
    }
    return "[" + String.join(",", rows) + "]";
  }

  private static String groups(State state) {
    List<String> rows = new ArrayList<>();
    for (int operation = 0; operation <= 2; operation++) {
      Table group = state.groups.get(operation);
      List<String> order = new ArrayList<>();
      if (group != null) {
        for (Key key : group.keySet()) {
          order.add(quote(key.toString()));
        }
      }
      rows.add("{\"operation\":" + operation + ",\"capacity\":"
          + (group == null ? "null" : Integer.toString(group.capacity())) + ",\"order\":["
          + String.join(",", order) + "]}");
    }
    return "[" + String.join(",", rows) + "]";
  }

  private static void emit(
      String name, String construction, double base, Range range,
      List<Modifier> modifiers, State state) {
    Result result = evaluate(base, state, range);
    System.out.println(
        "{\"case\":" + quote(name) + ",\"construction\":" + quote(construction)
        + ",\"base\":" + number(base) + ",\"range\":{\"attribute\":" + quote(range.name())
        + ",\"minimum\":" + number(range.minimum()) + ",\"maximum\":" + number(range.maximum())
        + "},\"modifierInsertion\":" + insertion(modifiers) + ",\"groups\":" + groups(state)
        + ",\"afterOperation0\":" + number(result.afterOperation0())
        + ",\"afterOperation1\":" + number(result.afterOperation1())
        + ",\"rawValue\":" + number(result.rawValue())
        + ",\"sanitizedValue\":" + number(result.sanitizedValue()) + "}");
    goldenCount++;
  }

  private static void emitPair(
      String name, double base, Range range, List<Modifier> modifiers) {
    State original = new State(modifiers);
    emit(name + "-original", "逐项插入", base, range, modifiers, original);
    emit(name + "-copy", "putAll 重建", base, range, modifiers, original.copy());
  }

  private static void emitSpecial(
      String name, double base, Range range, Modifier... modifiers) {
    List<Modifier> insertion = List.of(modifiers);
    emit(name, "逐项插入", base, range, insertion, new State(insertion));
  }

  private static List<Modifier> collision(int operation, int count, double[] amounts) {
    if (count < 3 || amounts.length != 3) {
      throw new IllegalArgumentException("碰撞案例至少三项，并且需要三个数值");
    }
    List<Modifier> modifiers = new ArrayList<>();
    List<String> paths = List.of("m2", "m38", "m80");
    for (int index = 0; index < paths.size(); index++) {
      modifiers.add(new Modifier(new Key("minecraft", paths.get(index)), amounts[index], operation));
    }
    for (int index = 0; index < count - 3; index++) {
      modifiers.add(new Modifier(new Key("minecraft", "x" + index), 0, operation));
    }
    return List.copyOf(modifiers);
  }

  private static Modifier modifier(int operation, double amount) {
    return new Modifier(new Key("minecraft", "m2"), amount, operation);
  }

  private static void verifyLibrary() throws Exception {
    Path archive = Path.of(
        Object2ObjectOpenHashMap.class.getProtectionDomain().getCodeSource().getLocation().toURI());
    if (Files.size(archive) != 23326598) {
      throw new IllegalStateException("固定官方 fastutil 制品大小不匹配");
    }
    MessageDigest digest = MessageDigest.getInstance("SHA-256");
    try (DigestInputStream input = new DigestInputStream(Files.newInputStream(archive), digest)) {
      input.transferTo(OutputStream.nullOutputStream());
    }
    if (!HexFormat.of().formatHex(digest.digest()).equals(librarySha256)) {
      throw new IllegalStateException("固定官方 fastutil 8.5.12 制品摘要不匹配");
    }
    System.out.println(
        "{\"type\":\"metadata\",\"javaVersion\":" + quote(System.getProperty("java.version"))
        + ",\"library\":\"fastutil 8.5.12\",\"librarySha256\":" + quote(librarySha256) + "}");
  }

  public static void main(String[] ignored) throws Exception {
    verifyLibrary();
    double[] largeAmounts = {1e16, -1e16, 1};
    for (int operation = 0; operation <= 2; operation++) {
      for (int count : new int[] {3, 25, 49}) {
        emitPair(
            "large-op" + operation + "-size" + count, operation == 0 ? 0 : 1,
            luck, collision(operation, count, largeAmounts));
      }
    }
    for (int count : new int[] {3, 25, 49}) {
      emitPair(
          "rounding-op2-size" + count, 1, scale,
          collision(2, count, new double[] {-0.3, -0.2, 0.5}));
    }
    emitPair(
        "mixed-group-order", 4, scale,
        List.of(
            new Modifier(new Key("minecraft", "m80"), 0.25, 2),
            new Modifier(new Key("minecraft", "m2"), 2, 0),
            new Modifier(new Key("minecraft", "m38"), 0.5, 1)));

    emitSpecial("base-nan-luck", Double.NaN, luck);
    emitSpecial("base-nan-max-health", Double.NaN, maxHealth);
    emitSpecial("base-positive-infinity-luck", Double.POSITIVE_INFINITY, luck);
    emitSpecial("base-negative-infinity-luck", Double.NEGATIVE_INFINITY, luck);
    emitSpecial("base-positive-infinity-max-health", Double.POSITIVE_INFINITY, maxHealth);
    emitSpecial("base-negative-infinity-max-health", Double.NEGATIVE_INFINITY, maxHealth);
    emitSpecial("base-negative-zero-luck", -0d, luck);
    emitSpecial("base-negative-zero-armor", -0d, armor);
    emitSpecial("base-negative-zero-scale", -0d, scale);
    emitSpecial("base-negative-zero-max-health", -0d, maxHealth);
    emitSpecial("base-positive-zero-armor", 0d, armor);
    emitSpecial("base-below-armor-minimum", -100, armor);
    emitSpecial("base-above-armor-maximum", 100, armor);
    emitSpecial("base-at-luck-minimum", -1024, luck);
    emitSpecial("base-at-luck-maximum", 1024, luck);
    for (int operation = 0; operation <= 2; operation++) {
      emitSpecial("modifier-nan-op" + operation, 2, luck, modifier(operation, Double.NaN));
      emitSpecial(
          "modifier-positive-infinity-op" + operation, 2, luck,
          modifier(operation, Double.POSITIVE_INFINITY));
    }
    emitSpecial(
        "modifier-negative-infinity-op2", 2, luck, modifier(2, Double.NEGATIVE_INFINITY));
    emitSpecial(
        "infinity-times-zero-op1", Double.POSITIVE_INFINITY, luck, modifier(1, 0));
    emitSpecial(
        "zero-times-infinity-op1", 0, luck, modifier(1, Double.POSITIVE_INFINITY));
    emitSpecial(
        "zero-times-infinity-op2", 0, luck, modifier(2, Double.POSITIVE_INFINITY));
    emitSpecial(
        "infinity-minus-infinity-op0", Double.POSITIVE_INFINITY, luck,
        modifier(0, Double.NEGATIVE_INFINITY));
    emitSpecial("negative-zero-add-positive-zero", -0d, armor, modifier(0, 0d));
    emitSpecial("negative-zero-add-negative-zero", -0d, armor, modifier(0, -0d));
    emitSpecial("negative-zero-op1-negative-one", -0d, armor, modifier(1, -1));
    emitSpecial("negative-zero-op2-positive-factor", -0d, armor, modifier(2, 1));
    emitSpecial("negative-zero-op2-negative-factor", -0d, armor, modifier(2, -2));
    System.err.println("属性计算参考值生成完成：fastutil 8.5.12，" + goldenCount + " 组案例。");
  }
}
