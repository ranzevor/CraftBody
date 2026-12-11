# Java 21 modified UTF-8 读取契约

## 验证对象

本次直接调用 Java 21 标准库 `DataInputStream.readUTF()`，独立核验 NBT 名称及字符串的 UTF-16 读取语义。制品为 Eclipse Adoptium Temurin `21.0.12.1+1-LTS` Windows x64 JRE；运行时 `java -version` 报告 `openjdk version "21.0.12.1" 2026-08-18 LTS`。

- 固定归档：`var/test-environment/downloads/OpenJDK21U-jre_x64_windows_hotspot_21.0.12.1_1.zip`。
- 归档 SHA-256：`d35f31e712f0fcf6ac5a093edc90204fbff22f720ba3950bd09d331d5e621636`。
- 运行时：`var/test-environment/runtime/temurin-21.0.12.1+1/jdk-21.0.12.1+1-jre/bin/java.exe`。
- `release` 的源仓库：<https://github.com/adoptium/jdk21u.git>；源码标识：`1c417fbfc2f7`。
- 公共方法契约：[DataInputStream.readUTF](https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/io/DataInputStream.html#readUTF(java.io.DataInput))。

## 直接探针与结果

探针只使用 Java 公共 API，输入包含二字节无符号大端长度及原始字符片段，输出逐个 UTF-16 单元的四位十六进制值。先用 `javac` 编译该类，再以指定 Java 21 运行时执行；行为来自运行时 `java.base`，不来自编译器版本或 JavaScript 实现。

```java
import java.io.ByteArrayInputStream;
import java.io.DataInputStream;
import java.util.HexFormat;

public final class Mutf8ReadUtfProbe {
  public static void main(String[] args) {
    for (String hex : args) {
      ByteArrayInputStream input = new ByteArrayInputStream(HexFormat.of().parseHex(hex));
      try {
        String value = new DataInputStream(input).readUTF();
        StringBuilder units = new StringBuilder();
        for (int index = 0; index < value.length(); index++) {
          units.append(String.format("%04x", (int) value.charAt(index)));
        }
        System.out.println(hex + "\tok\t" + units + "\tremaining=" + input.available());
      } catch (Exception error) {
        System.out.println(hex + "\t" + error.getClass().getSimpleName()
          + "\tremaining=" + input.available());
      }
    }
  }
}
```

将源码保存为 `Mutf8ReadUtfProbe.java`，编译后用 Java 21 运行以下输入：

```powershell
javac -encoding UTF-8 Mutf8ReadUtfProbe.java
$readUtfJava21 = 'var/test-environment/runtime/temurin-21.0.12.1+1/jdk-21.0.12.1+1-jre/bin/java.exe'
& $readUtfJava21 -cp . Mutf8ReadUtfProbe 0000 000100 0002c080 0002c081 0002c1bf 0003e08080 0003e08081 0003e09fbf 0002c280 0003e0a080 0003eda080 0003edbfbf 0006eda0bdedb880 0003efbfbf 0004f09f9880 000180 0001bf 0001c0 0002e080 0002c000 0003e08000 0003e00080 0001ff 000241 000080
```

| 输入 | Java 21 结果 | 剩余字节 |
| --- | --- | ---: |
| `0000` | 空字符串 | 0 |
| `000100` | `0000` | 0 |
| `0002c080` | `0000` | 0 |
| `0002c081` | `0001` | 0 |
| `0002c1bf` | `007f` | 0 |
| `0003e08080` | `0000` | 0 |
| `0003e08081` | `0001` | 0 |
| `0003e09fbf` | `07ff` | 0 |
| `0002c280` | `0080` | 0 |
| `0003e0a080` | `0800` | 0 |
| `0003eda080` | `d800` | 0 |
| `0003edbfbf` | `dfff` | 0 |
| `0006eda0bdedb880` | `d83dde00` | 0 |
| `0003efbfbf` | `ffff` | 0 |
| `0004f09f9880` | `UTFDataFormatException` | 0 |
| `000180` | `UTFDataFormatException` | 0 |
| `0001bf` | `UTFDataFormatException` | 0 |
| `0001c0` | `UTFDataFormatException` | 0 |
| `0002e080` | `UTFDataFormatException` | 0 |
| `0002c000` | `UTFDataFormatException` | 0 |
| `0003e08000` | `UTFDataFormatException` | 0 |
| `0003e00080` | `UTFDataFormatException` | 0 |
| `0001ff` | `UTFDataFormatException` | 0 |
| `000241` | `EOFException` | 0 |
| `000080` | 空字符串 | 1 |

## 实现与预算

`readWireMutf8(cursor)` 先调用 `readUInt16()` 和 `readBytes(length)`，然后解析该完整片段。声明片段不足沿用 `truncated`；片段完整但字符不完整或编码形状无效时抛出 `WireReadError`，错误码为 `invalidMutf8`。字符错误发生后，游标已消费该字符串的全部声明字节，仍保留后续字段。

读取接受 `00`、`c080` 及合法形状的二、三字节非最短形式。每个三字节载荷直接生成一个 UTF-16 单元，孤立代理项保持原值；补充字符使用两个代理项载荷。起始字节 `80` 至 `bf`、`f0` 至 `ff`，以及缺少或错误的后续字节均拒绝。

计费包括长度读取一步、完整片段读取一步、每个被解析的字节一步及每个输出 UTF-16 单元一步；不占用节点预算。成功读取的步骤为 `2 + 字节数 + UTF-16 单元数`。最大声明长度为 65535 字节，最多产生 65535 个 UTF-16 单元；字符串按 1024 单元分块拼接，避免向函数传递整个字符串的字符数组。

固定字节回归位于 `tests/wire-mutf8.test.js`，覆盖非最短形式、NUL、孤立与成对代理项、坏编码、片段截断、后续字段、最大 u16 长度及共享步骤预算。
