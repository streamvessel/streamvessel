package com.streamvessel.be.mcp.sdk;

import io.modelcontextprotocol.server.McpServerFeatures.SyncToolSpecification;
import io.modelcontextprotocol.spec.McpSchema.Tool;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Map;
import org.springframework.beans.factory.config.BeanPostProcessor;
import org.springframework.stereotype.Component;

/**
 * Adds {@code "additionalProperties": false} to every tool's generated input schema, so an argument
 * the tool never declared is refused rather than silently dropped.
 *
 * Without it, {@code delete_prefix {"keyPrefix":"logs/","dryRun":true}} is accepted, deletes
 * everything under the prefix and answers {@code isError:false} — data loss reached by a model
 * trying to protect itself. The SDK already validates arguments against this schema before the
 * tool runs; closing it is the missing half. See docs/design-notes/mcp-server.md for why a
 * {@code BeanPostProcessor} rather than an {@code McpSyncServerCustomizer}.
 *
 * An explicit JSON {@code null} is a different failure mode: it is invisible to schema
 * validation, indistinguishable from an absent argument (verified over the transport in
 * {@code McpProtocolE2ETest}), and reaches the tool method as a real Java {@code null} — which is
 * why every tool null-coalesces its optional parameters.
 */
@Component
public class McpStrictToolSchemas implements BeanPostProcessor {

    private static final String ADDITIONAL_PROPERTIES = "additionalProperties";

    @Override
    public Object postProcessAfterInitialization(Object bean, String beanName) {
        return ToolSpecifications.map(bean, McpStrictToolSchemas::closeInputSchema);
    }

    static SyncToolSpecification closeInputSchema(SyncToolSpecification spec) {
        Tool tool = spec.tool();
        Map<String, Object> schema = tool.inputSchema();
        if (schema == null || schema.containsKey(ADDITIONAL_PROPERTIES)) {
            return spec;
        }
        Map<String, Object> closed = new LinkedHashMap<>(schema);
        closed.put(ADDITIONAL_PROPERTIES, false);
        return new SyncToolSpecification(
                new Tool(
                        tool.name(),
                        tool.title(),
                        tool.description(),
                        Collections.unmodifiableMap(closed),
                        tool.outputSchema(),
                        tool.annotations(),
                        tool.meta(),
                        tool.icons()),
                spec.callHandler());
    }
}
