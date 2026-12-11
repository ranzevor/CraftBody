import java.io.OutputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.DigestInputStream;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.List;
import it.unimi.dsi.fastutil.HashCommon;
import it.unimi.dsi.fastutil.objects.Object2ObjectOpenHashMap;

public final class AttributeMapProbe {
  private static int assertions;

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

  private record Resize(int size, int oldCapacity, int newCapacity) {}

  private static final class Table extends Object2ObjectOpenHashMap<Key, Double> {
    private final List<Resize> resizes = new ArrayList<>();

    @Override
    protected void rehash(int newCapacity) {
      resizes.add(new Resize(size, n, newCapacity));
      super.rehash(newCapacity);
    }

    private int capacity() {
      return n;
    }

    private int minimumCapacity() {
      return minN;
    }

    private int fillLimit() {
      return maxFill;
    }

    private float loadFactor() {
      return f;
    }
  }

  private static void check(boolean condition, String message) {
    assertions++;
    if (!condition) {
      throw new AssertionError("属性集合回归失败：" + message);
    }
  }

  private static void expect(long actual, long expected, String label) {
    check(actual == expected, label + "；预期 " + expected + "，实际 " + actual);
  }

  private static void expectShape(
      Table table, int expectedSize, int expectedCapacity, int expectedFill, String label) {
    expect(table.size(), expectedSize, label + "条目数");
    expect(table.capacity(), expectedCapacity, label + "容量");
    expect(table.fillLimit(), expectedFill, label + "填充阈值");
  }

  private static double sum(Table table) {
    double result = 0;
    for (double amount : table.values()) {
      result += amount;
    }
    return result;
  }

  private static void verifyLibrary() throws Exception {
    Path archive = Path.of(
        Object2ObjectOpenHashMap.class.getProtectionDomain().getCodeSource().getLocation().toURI());
    expect(Files.size(archive), 23326598, "固定官方 fastutil 制品大小");
    MessageDigest digest = MessageDigest.getInstance("SHA-256");
    try (DigestInputStream input = new DigestInputStream(Files.newInputStream(archive), digest)) {
      input.transferTo(OutputStream.nullOutputStream());
    }
    check(
        HexFormat.of().formatHex(digest.digest()).equals(
            "b5543ee08d062d551cf0a5c9bc0fb70588b0382079029ba48941fa9c9be8a5d4"),
        "固定官方 fastutil 8.5.12 制品摘要不匹配");
  }

  private static void verifyCollisionAndCopy() {
    List<Key> keys = List.of(
        new Key("minecraft", "m2"),
        new Key("minecraft", "m38"),
        new Key("minecraft", "m80"));
    for (Key key : keys) {
      expect(HashCommon.mix(key.hashCode()) & 31, 8, key + "的初始碰撞槽位");
    }

    Table original = new Table();
    double[] amounts = {1e16, -1e16, 1};
    for (int index = 0; index < keys.size(); index++) {
      original.put(keys.get(index), amounts[index]);
    }
    expectShape(original, 3, 32, 24, "原始碰撞表");
    check(
        new ArrayList<>(original.keySet()).equals(
            List.of(keys.get(2), keys.get(1), keys.get(0))),
        "原始碰撞表须按 m80、m38、m2 遍历");
    expect(Double.doubleToRawLongBits(sum(original)), 0L, "原始碰撞表的加法结果位模式");

    Table copy = new Table();
    copy.putAll(original);
    expectShape(copy, 3, 32, 24, "复制碰撞表");
    check(copy.resizes.isEmpty(), "三个碰撞项复制时无需扩容");
    check(
        new ArrayList<>(copy.keySet()).equals(keys),
        "复制碰撞表须按 m2、m38、m80 遍历");
    expect(
        Double.doubleToRawLongBits(sum(copy)), 0x3ff0000000000000L,
        "复制碰撞表的加法结果位模式");
    check(copy.equals(original), "复制前后键值相同");
  }

  private static void verifyCapacityAndRemoval() {
    Table table = new Table();
    expectShape(table, 0, 32, 24, "初始表");
    expect(table.minimumCapacity(), 32, "默认最小容量");
    expect(
        Float.floatToRawIntBits(table.loadFactor()), Float.floatToRawIntBits(0.75f),
        "默认装载因子");

    for (int index = 0; index < 49; index++) {
      table.put(new Key("minecraft", "x" + index), 0d);
      int count = index + 1;
      if (count == 24) {
        expectShape(table, 24, 32, 24, "插入第 24 项后");
        Table copy = new Table();
        copy.putAll(table);
        expectShape(copy, 24, 32, 24, "批量复制 24 项后");
        check(copy.resizes.isEmpty(), "批量复制 24 项不得扩容");
      } else if (count == 25) {
        expectShape(table, 25, 64, 48, "插入第 25 项后");
        Table copy = new Table();
        copy.putAll(table);
        expectShape(copy, 25, 64, 48, "批量复制 25 项后");
        check(
            copy.resizes.equals(List.of(new Resize(0, 32, 64))),
            "批量复制 25 项须在插入前预分配容量 64");
      } else if (count == 48) {
        expectShape(table, 48, 64, 48, "插入第 48 项后");
      } else if (count == 49) {
        expectShape(table, 49, 128, 96, "插入第 49 项后");
      }
    }
    check(
        table.resizes.equals(List.of(new Resize(25, 32, 64), new Resize(49, 64, 128))),
        "逐项插入须在第 25、49 项完成后扩容");

    Table bulk = new Table();
    bulk.putAll(table);
    expectShape(bulk, 49, 128, 96, "批量复制 49 项后");
    check(
        bulk.resizes.equals(List.of(new Resize(0, 32, 128))),
        "批量复制 49 项须在插入前直接预分配容量 128");
    check(bulk.equals(table), "批量复制须保留全部键值");

    // removeModifiers 逐项删除；直接 clear 不触发同一缩容规则。
    for (int index = 0; index < 49; index++) {
      table.remove(new Key("minecraft", "x" + index));
      int remaining = 48 - index;
      if (remaining == 24) {
        expectShape(table, 24, 128, 96, "删除至四分之一阈值 24 项");
      } else if (remaining == 23) {
        expectShape(table, 23, 64, 48, "删除至 23 项");
      } else if (remaining == 12) {
        expectShape(table, 12, 64, 48, "删除至四分之一阈值 12 项");
      } else if (remaining == 11) {
        expectShape(table, 11, 32, 24, "删除至 11 项");
      }
    }
    expectShape(table, 0, 32, 24, "逐项删除全部条目后");
    expect(table.minimumCapacity(), 32, "逐项删除后的最小容量");
    check(
        table.resizes.equals(List.of(
            new Resize(25, 32, 64), new Resize(49, 64, 128),
            new Resize(23, 128, 64), new Resize(11, 64, 32))),
        "删除缩容须严格小于四分之一填充阈值");

    bulk.clear();
    expectShape(bulk, 0, 128, 96, "直接清空表后");
    check(
        bulk.resizes.equals(List.of(new Resize(0, 32, 128))),
        "直接 clear 不得产生缩容");
  }

  public static void main(String[] ignored) throws Exception {
    verifyLibrary();
    verifyCollisionAndCopy();
    verifyCapacityAndRemoval();
    System.out.println("属性集合回归通过：fastutil 8.5.12，" + assertions + " 项断言。");
  }
}
