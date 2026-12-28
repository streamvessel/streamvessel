package com.streamvessel.be.assistant.tool;

import com.streamvessel.be.assistant.aiservice.ToolSpec;
import com.streamvessel.be.feature.ConditionalOnSwitch;
import com.streamvessel.be.feature.FeatureSwitch;
import com.streamvessel.be.mcp.McpStorageErrors;
import com.streamvessel.be.mcp.McpToolException;
import com.streamvessel.be.mcp.ToolCaller;
import com.streamvessel.be.mcp.dto.McpObjectContent;
import com.streamvessel.be.mcp.sdk.McpToolCallRecorder;
import com.streamvessel.be.mcp.tool.McpConnectionTools;
import com.streamvessel.be.mcp.tool.McpMultipartTools;
import com.streamvessel.be.mcp.tool.McpMutationTools;
import com.streamvessel.be.mcp.tool.McpObjectTools;
import com.streamvessel.be.mcp.tool.McpSearchTools;
import com.streamvessel.be.mcp.tool.McpSizeTools;
import com.streamvessel.be.mcp.tool.McpStorageClassTools;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.lang.reflect.Parameter;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import lombok.extern.slf4j.Slf4j;
import org.springframework.ai.mcp.annotation.McpTool;
import org.springframework.ai.mcp.annotation.context.McpSyncRequestContext;
import org.springframework.ai.mcp.annotation.method.tool.utils.McpJsonSchemaGenerator;
import org.springframework.aop.support.AopUtils;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.stereotype.Component;
import tools.jackson.databind.JavaType;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

/**
 * The MCP file tools the assistant may call, run with the caller passed explicitly. Each is the
 * {@code @McpTool} method's overload that takes a {@link ToolCaller}, with the same name and the same
 * input schema the MCP server sends, closed to undeclared arguments. Every call goes through
 * {@link McpToolCallRecorder}, so it has the same rate limit and audit row as an MCP call.
 *
 * Link tools, multipart uploads, the exposure probe and automations are left out, and a
 * {@code read_object} that would answer a download link answers without it: the model never sees a
 * presigned link.
 */
@Slf4j
@Component
@ConditionalOnSwitch(FeatureSwitch.ASSISTANT)
public class AssistantTools {

    /** The tools of docs/design-notes/assistant.md, Tools. measure_bucket exists only with maintenance on. */
    public static final Set<String> NAMES = Set.of(
            "list_connections",
            "list_buckets",
            "list_objects",
            "find_objects",
            "stat_prefix",
            "get_object_metadata",
            "get_storage_class",
            "read_object",
            "measure_bucket",
            "list_multipart_uploads",
            "write_object",
            "copy_object",
            "copy_prefix",
            "set_object_metadata",
            "set_storage_class",
            "move_object",
            "move_prefix",
            "delete_object",
            "delete_objects",
            "delete_prefix",
            "abort_multipart_upload",
            "abort_unfinished_uploads");

    static final String LINK_LEFT_OUT =
            "Too large, or not text, to read here. The user can open it from the file list.";

    private static final JsonMapper JSON = JsonMapper.builder().build();

    private record Entry(ToolSpec spec, Object bean, Method method, List<String> names, List<JavaType> types) {}

    private final Map<String, Entry> tools = new LinkedHashMap<>();
    private final McpToolCallRecorder recorder;

    public AssistantTools(
            McpConnectionTools connectionTools,
            McpObjectTools objectTools,
            McpSearchTools searchTools,
            McpMutationTools mutationTools,
            McpMultipartTools multipartTools,
            McpStorageClassTools storageClassTools,
            ObjectProvider<McpSizeTools> sizeTools,
            McpToolCallRecorder recorder) {
        this.recorder = recorder;
        List<Object> beans = new ArrayList<>(
                List.of(connectionTools, objectTools, searchTools, mutationTools, multipartTools, storageClassTools));
        sizeTools.ifAvailable(beans::add);
        for (Object bean : beans) {
            Class<?> type = AopUtils.getTargetClass(bean);
            for (Method annotated : type.getMethods()) {
                McpTool tool = annotated.getAnnotation(McpTool.class);
                if (tool != null && NAMES.contains(tool.name())) {
                    tools.put(tool.name(), entry(bean, type, annotated, tool));
                }
            }
        }
    }

    private static Entry entry(Object bean, Class<?> type, Method annotated, McpTool tool) {
        Class<?>[] parameters = annotated.getParameterTypes();
        Class<?>[] explicit = new Class<?>[parameters.length + 1];
        explicit[0] = ToolCaller.class;
        System.arraycopy(parameters, 0, explicit, 1, parameters.length);
        Method method;
        try {
            method = type.getMethod(annotated.getName(), explicit);
        } catch (NoSuchMethodException e) {
            throw new IllegalStateException(tool.name() + " has no overload taking a ToolCaller", e);
        }
        List<String> names = new ArrayList<>();
        List<JavaType> types = new ArrayList<>();
        for (Parameter parameter : annotated.getParameters()) {
            names.add(parameter.getName());
            types.add(JSON.getTypeFactory().constructType(parameter.getParameterizedType()));
        }
        ObjectNode schema = (ObjectNode) JSON.readTree(McpJsonSchemaGenerator.generateForMethodInput(annotated));
        schema.put("additionalProperties", false);
        return new Entry(new ToolSpec(tool.name(), tool.description(), schema), bean, method, names, types);
    }

    /** The tools to offer the model, in a stable order. */
    public List<ToolSpec> specs() {
        return tools.values().stream()
                .map(Entry::spec)
                .sorted(Comparator.comparing(ToolSpec::name))
                .toList();
    }

    public boolean has(String name) {
        return tools.containsKey(name);
    }

    /**
     * Runs one tool call for {@code caller}. A refusal, a storage failure or bad arguments come back
     * as a refused {@link ToolRun} the model can read; nothing here throws.
     */
    public ToolRun run(ToolCaller caller, String name, JsonNode arguments) {
        Entry entry = tools.get(name);
        if (entry == null) {
            return ToolRun.refusal("There is no tool named " + name + ".");
        }
        if (!(arguments instanceof ObjectNode object)) {
            return ToolRun.refusal("The arguments must be a JSON object.");
        }
        Object[] values;
        try {
            values = values(entry, object);
        } catch (IllegalArgumentException e) {
            return ToolRun.refusal(e.getMessage());
        }
        @SuppressWarnings("unchecked")
        Map<String, Object> asMap = JSON.convertValue(object, Map.class);
        try {
            Object result = recorder.recordedCall(caller, name, asMap, () -> invoke(entry, caller, values));
            return new ToolRun(JSON.writeValueAsString(withoutLink(result)), false);
        } catch (McpToolException e) {
            return ToolRun.refusal(e.getMessage());
        } catch (RuntimeException e) {
            log.warn("Assistant tool call failed (userId={}, tool={})", caller.userId(), name, e);
            return ToolRun.refusal(McpStorageErrors.UNEXPLAINED);
        }
    }

    /**
     * Why this call's arguments will not be run, or empty when they match the tool's schema exactly.
     * The run asks this before it classifies a call, so the classification and the tool read the
     * same values.
     */
    public Optional<String> argumentRefusal(String name, JsonNode arguments) {
        Entry entry = tools.get(name);
        if (entry == null) {
            return Optional.of("There is no tool named " + name + ".");
        }
        if (!(arguments instanceof ObjectNode)) {
            return Optional.of("The arguments must be a JSON object.");
        }
        return ArgumentCheck.refusal(entry.spec().inputSchema(), arguments, "");
    }

    private static Object[] values(Entry entry, ObjectNode arguments) {
        ArgumentCheck.refusal(entry.spec().inputSchema(), arguments, "").ifPresent(reason -> {
            throw new IllegalArgumentException(reason);
        });
        Object[] values = new Object[entry.names().size()];
        for (int i = 0; i < values.length; i++) {
            JavaType type = entry.types().get(i);
            if (type.getRawClass() == McpSyncRequestContext.class) {
                continue;
            }
            JsonNode value = arguments.get(entry.names().get(i));
            if (value == null || value.isNull()) {
                continue;
            }
            try {
                values[i] = JSON.convertValue(value, type);
            } catch (RuntimeException e) {
                throw new IllegalArgumentException("Argument '" + entry.names().get(i) + "' has the wrong type.");
            }
        }
        return values;
    }

    private static Object invoke(Entry entry, ToolCaller caller, Object[] values) {
        Object[] withCaller = new Object[values.length + 1];
        withCaller[0] = caller;
        System.arraycopy(values, 0, withCaller, 1, values.length);
        try {
            return entry.method().invoke(entry.bean(), withCaller);
        } catch (InvocationTargetException e) {
            if (e.getCause() instanceof RuntimeException runtime) {
                throw runtime;
            }
            throw new IllegalStateException(e.getCause());
        } catch (IllegalAccessException e) {
            throw new IllegalStateException(e);
        }
    }

    static Object withoutLink(Object result) {
        if (result instanceof McpObjectContent content && content.downloadUrl() != null) {
            return new McpObjectContent(
                    content.key(), content.size(), content.contentType(), null, false, null, LINK_LEFT_OUT);
        }
        return result;
    }
}
