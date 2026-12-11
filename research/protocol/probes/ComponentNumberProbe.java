import java.util.LinkedHashSet;
import java.util.Set;
import java.util.SplittableRandom;

public final class ComponentNumberProbe {
    private static boolean first = true;
    private static final Set<String> emitted = new LinkedHashSet<>();

    private static String floatBits(float value) {
        return String.format("%08x", Float.floatToIntBits(value));
    }

    private static String doubleBits(double value) {
        return String.format("%016x", Double.doubleToLongBits(value));
    }

    private static void emit(String type, String input, Number value) {
        if (!emitted.add(type + ":" + input)) return;
        if (!first) System.out.print(",\n");
        first = false;
        System.out.print("{\"type\":\"" + type + "\",\"input\":\"" + input
            + "\",\"byte\":\"" + value.byteValue() + "\",\"short\":\"" + value.shortValue()
            + "\",\"int\":\"" + value.intValue() + "\",\"long\":\"" + value.longValue()
            + "\",\"float\":\"" + floatBits(value.floatValue()) + "\",\"double\":\""
            + doubleBits(value.doubleValue()) + "\",\"boolean\":" + (value.byteValue() != 0) + "}");
    }

    private static void signedLong(long value) {
        emit("long", Long.toString(value), Long.valueOf(value));
    }

    private static void floating(int bits) {
        float value = Float.intBitsToFloat(bits);
        emit("float", String.format("%08x", bits), Float.valueOf(value == 0.0f ? 0.0f : value));
    }

    private static void doublePrecision(long bits) {
        double value = Double.longBitsToDouble(bits);
        emit("double", String.format("%016x", bits), Double.valueOf(value == 0.0d ? 0.0d : value));
    }

    public static void main(String[] args) {
        System.out.print("[\n");
        for (byte value : new byte[] {-128, -127, -1, 0, 1, 126, 127})
            emit("byte", Byte.toString(value), Byte.valueOf(value));
        for (short value : new short[] {-32768, -32767, -257, -256, -255, -129, -128, -127,
                -1, 0, 1, 127, 128, 129, 255, 256, 257, 32766, 32767})
            emit("short", Short.toString(value), Short.valueOf(value));
        for (int value : new int[] {Integer.MIN_VALUE, Integer.MIN_VALUE + 1, -65537, -65536,
                -32769, -32768, -257, -256, -255, -129, -128, -1, 0, 1, 127, 128, 129,
                255, 256, 257, 32767, 32768, 65535, 65536, 65537, 16777215, 16777216,
                16777217, Integer.MAX_VALUE - 1, Integer.MAX_VALUE})
            emit("int", Integer.toString(value), Integer.valueOf(value));
        for (long value : new long[] {Long.MIN_VALUE, Long.MIN_VALUE + 1, -4294967297L,
                -4294967296L, -2147483649L, -2147483648L, -257L, -256L, -255L, -1L,
                0L, 1L, 255L, 256L, 257L, 2147483647L, 2147483648L, 4294967295L,
                4294967296L, 9007199254740991L, 9007199254740992L, 9007199254740993L,
                Long.MAX_VALUE - 1, Long.MAX_VALUE})
            signedLong(value);
        for (int exponent : new int[] {24, 25, 31, 32, 38, 39, 52, 53, 54, 61, 62}) {
            long midpoint = (1L << exponent) + (1L << (exponent - 24));
            for (long delta : new long[] {-1L, 0L, 1L}) {
                signedLong(midpoint + delta);
                signedLong(-(midpoint + delta));
            }
        }
        for (String bits : new String[] {"00000000", "80000000", "00000001", "007fffff",
                "00800000", "3f000000", "bf000000", "3f666666", "bf666666", "3f800000",
                "437f0000", "43800000", "c3800000", "4effffff", "4f000000", "cf000000",
                "5effffff", "5f000000", "df000000", "7f7fffff", "ff7fffff", "7f800000",
                "ff800000", "7fc00000", "7f800001", "ffc00000"})
            floating(Integer.parseUnsignedInt(bits, 16));
        for (String bits : new String[] {"0000000000000000", "8000000000000000",
                "0000000000000001", "000fffffffffffff", "0010000000000000",
                "3fe0000000000000", "bfe0000000000000", "3feccccccccccccd",
                "bfeccccccccccccd", "3ff0000000000000", "406fe00000000000",
                "4070000000000000", "c070000000000000", "41dfffffffc00000",
                "41e0000000000000", "c1e0000000000000", "43dfffffffffffff",
                "43e0000000000000", "c3e0000000000000", "47efffffe0000000",
                "7fefffffffffffff", "ffefffffffffffff", "7ff0000000000000",
                "fff0000000000000", "7ff8000000000000", "7ff0000000000001",
                "fff8000000000000"})
            doublePrecision(Long.parseUnsignedLong(bits, 16));
        for (double value : new double[] {-2147483648.9, -32768.9, -256.9, -128.9,
                -1.9, -0.9, 0.9, 1.9, 127.9, 128.9, 255.9, 256.9, 32767.9, 2147483647.9,
                2147483648.9})
            doublePrecision(Double.doubleToRawLongBits(value));
        SplittableRandom random = new SplittableRandom(7673955L);
        for (int index = 0; index < 32; index++) {
            signedLong(random.nextLong());
            floating(random.nextInt());
            doublePrecision(random.nextLong());
        }
        System.out.print("\n]\n");
    }
}
