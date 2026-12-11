import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.SplittableRandom;
import java.util.UUID;

public final class ComponentUuidProbe {
    private static final Set<String> inputs = new LinkedHashSet<>();

    private static String units(String value) {
        StringBuilder result = new StringBuilder();
        for (int index = 0; index < value.length(); index++)
            result.append(String.format("%04x", (int) value.charAt(index)));
        return result.toString();
    }

    public static void main(String[] args) {
        for (String input : new String[] {"", "0", "0-0-0-0-0", "1-2-3-4-5",
                "ffffffff-ffff-ffff-ffff-ffffffffffff", "ABCDEF01-2345-6789-ABCD-EF0123456789",
                "00000000-0000-0000-0000-000000000000", "+1-+2-+3-+4-+5",
                "100000000-10000-10000-10000-1000000000000",
                "7fffffffffffffff-1-2-3-4", "8000000000000000-1-2-3-4",
                "0000000000000000000000000001-1-1-1-1",
                "00000000000000000000000000000-1-1-1-1",
                "-1-2-3-4-5", "1--2-3-4-5", "1-2-3-4--5", "1-2-3-4-5-6",
                "1-2-3-4-", "-2-3-4-5", "1-2-3-4", "1-2-3-4-+",
                " 1-2-3-4-5", "1-2-3-4-5 ", "0x1-2-3-4-5", "g-2-3-4-5",
                "\uff11-\uff12-\uff13-\uff14-\uff15",
                "\u0661-\u0662-\u0663-\u0664-\u0665",
                "\uff21\uff22-\uff43\uff44-\uff25\uff26-\uff41-\uff42",
                "\u22121-2-3-4-5", "\ud800-2-3-4-5", "1\u0000-2-3-4-5",
                "\ud835\udfcf-2-3-4-5"})
            inputs.add(input);
        SplittableRandom random = new SplittableRandom(7673955L);
        for (int index = 0; index < 64; index++) {
            StringBuilder value = new StringBuilder();
            for (int part = 0; part < 5; part++) {
                if (part > 0) value.append('-');
                if (random.nextBoolean()) value.append('+');
                String hex = Long.toHexString(random.nextLong() & Long.MAX_VALUE);
                value.append(hex.substring(0, 1 + random.nextInt(hex.length())));
            }
            inputs.add(value.toString());
        }
        System.out.print("{\"cases\":[\n");
        boolean first = true;
        for (String input : inputs) {
            if (!first) System.out.print(",\n");
            first = false;
            String expected = null;
            try { expected = UUID.fromString(input).toString(); }
            catch (IllegalArgumentException error) { }
            System.out.print("{\"inputUnits\":\"" + units(input) + "\",\"uuid\":"
                + (expected == null ? "null" : "\"" + expected + "\"") + "}");
        }
        System.out.print("\n],\"digitRanges\":[\n");
        first = true;
        for (int start = 0; start <= Character.MAX_VALUE; start++) {
            int digit = Character.digit((char) start, 16);
            if (digit < 0) continue;
            int end = start;
            while (end < Character.MAX_VALUE
                    && Character.digit((char) (end + 1), 16) == digit + end + 1 - start) end++;
            if (!first) System.out.print(",\n");
            first = false;
            System.out.print("[" + start + "," + end + "," + digit + "]");
            start = end;
        }
        System.out.print("\n]}\n");
    }
}
