package com.streamvessel.be.mcp.sdk;

import io.modelcontextprotocol.server.McpServerFeatures.SyncToolSpecification;
import java.util.List;
import java.util.function.UnaryOperator;

/** The bean the MCP tool specifications arrive as, recognised once for the post-processors that
 *  rewrite them. */
final class ToolSpecifications {

    private ToolSpecifications() {}

    /**
     * Applies {@code rewrite} to each specification, or returns {@code bean} untouched when it is
     * something else.
     *
     * By element type, not bean name: the name is Spring AI's to change, the type is not.
     */
    static Object map(Object bean, UnaryOperator<SyncToolSpecification> rewrite) {
        if (!(bean instanceof List<?> beans)
                || beans.isEmpty()
                || !(beans.getFirst() instanceof SyncToolSpecification)) {
            return bean;
        }
        return beans.stream()
                .map(SyncToolSpecification.class::cast)
                .map(rewrite)
                .toList();
    }
}
