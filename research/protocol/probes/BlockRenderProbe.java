package craftbody.research;

import com.google.gson.Gson;
import com.google.gson.GsonBuilder;
import java.lang.reflect.Method;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** 固定版本公开状态接口的渲染数据导出器，输出路径由调用方指定。 */
public final class BlockRenderProbe {
    public static void main(String[] arguments) throws Exception {
        Class.forName("ab").getMethod("a").invoke(null);
        Class.forName("akt").getMethod("a").invoke(null);
        Class<?> stateClass = Class.forName("dtc");
        Class<?> getterClass = Class.forName("dcc");
        Class<?> positionClass = Class.forName("jd");
        Object empty = Class.forName("dcl").getField("a").get(null);
        Object origin = positionClass.getConstructor(int.class, int.class, int.class).newInstance(0, 64, 0);
        Object shifted = positionClass.getConstructor(int.class, int.class, int.class).newInstance(-17, -32, 18);
        Object registry = Class.forName("dfy").getField("q").get(null);
        Method stateId = Class.forName("js").getMethod("a", Object.class);
        Method solid = stateClass.getMethod("e");
        Method blocksMotion = stateClass.getMethod("d");
        Method canOcclude = stateClass.getMethod("p");
        Method solidRender = stateClass.getMethod("i", getterClass, positionClass);
        Method occlusion = stateClass.getMethod("c", getterClass, positionClass);
        Method block = stateClass.getMethod("b");
        Method boxes = Class.forName("exv").getMethod("e");
        Class<?> glass = Class.forName("djo"), leaves = Class.forName("dki"), bounds = Class.forName("ewx");
        Gson gson = new GsonBuilder().serializeNulls().create();
        List<Map<String, Object>> rules = new ArrayList<>();
        List<Integer> states = new ArrayList<>();
        Map<String, Boolean> solidOverrides = new LinkedHashMap<>();
        Map<String, Integer> unique = new LinkedHashMap<>();
        for (Object state : (Iterable<?>) registry) {
            if ((Integer) stateId.invoke(registry, state) != states.size()) throw new IllegalStateException("状态顺序不一致");
            Map<String, Object> rule = new LinkedHashMap<>();
            boolean solidValue = (Boolean) solid.invoke(state);
            if (solidValue != (Boolean) blocksMotion.invoke(state)) {
                solidOverrides.put(String.valueOf(states.size()), solidValue);
            }
            Object kind = block.invoke(state);
            rule.put("waterOverlay", glass.isInstance(kind) || leaves.isInstance(kind));
            List<List<Double>> shape = new ArrayList<>();
            if ((Boolean) canOcclude.invoke(state)) {
                Object first = occlusion.invoke(state, empty, origin);
                Object second = occlusion.invoke(state, empty, shifted);
                if (!gson.toJson(boxes.invoke(first)).equals(gson.toJson(boxes.invoke(second)))) {
                    throw new IllegalStateException("遮挡形状依赖位置");
                }
                for (Object box : (List<?>) boxes.invoke(first)) {
                    List<Double> coordinates = new ArrayList<>();
                    for (String field : new String[] {"a", "b", "c", "d", "e", "f"}) {
                        coordinates.add(bounds.getField(field).getDouble(box));
                    }
                    shape.add(coordinates);
                }
            }
            rule.put("occlusion", shape);
            boolean fullCube = shape.size() == 1 && shape.get(0).equals(List.of(0.0, 0.0, 0.0, 1.0, 1.0, 1.0));
            if (fullCube != (Boolean) solidRender.invoke(state, empty, origin)) {
                throw new IllegalStateException("完整遮挡形状与固体渲染不一致");
            }
            String encoded = gson.toJson(rule);
            Integer index = unique.get(encoded);
            if (index == null) {
                index = rules.size();
                unique.put(encoded, index);
                rules.add(rule);
            }
            states.add(index);
        }
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("gameVersion", "1.21.1");
        result.put("protocolVersion", 767);
        result.put("dataVersion", 3955);
        result.put("solidOverrides", solidOverrides);
        result.put("rules", rules);
        result.put("states", states);
        Files.writeString(Path.of(arguments[0]), gson.toJson(result) + "\n");
    }
}
