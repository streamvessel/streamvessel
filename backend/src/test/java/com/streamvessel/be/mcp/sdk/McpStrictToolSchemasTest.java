package com.streamvessel.be.mcp.sdk;

import static org.assertj.core.api.Assertions.assertThat;

import io.modelcontextprotocol.server.McpServerFeatures.SyncToolSpecification;
import io.modelcontextprotocol.spec.McpSchema.CallToolRequest;
import io.modelcontextprotocol.spec.McpSchema.CallToolResult;
import io.modelcontextprotocol.spec.McpSchema.Tool;
import io.modelcontextprotocol.spec.McpSchema.ToolAnnotations;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

class McpStrictToolSchemasTest {

    private final McpStrictToolSchemas processor = new McpStrictToolSchemas();

    @Test
    void aToolsInputSchemaComesBackClosedToUnknownArguments() {
        List<?> processed = (List<?>) processor.postProcessAfterInitialization(
                List.of(specification(schemaWithoutAdditionalProperties())), "toolSpecs");

        assertThat(processed).hasSize(1);
        assertThat(((SyncToolSpecification) processed.getFirst()).tool().inputSchema())
                .containsEntry("additionalProperties", false);
    }

    /** The rewrite must not disturb what the model reads or what the call does. */
    @Test
    void everythingElseAboutTheToolSurvivesTheRewrite() {
        SyncToolSpecification original = specification(schemaWithoutAdditionalProperties());

        SyncToolSpecification closed = McpStrictToolSchemas.closeInputSchema(original);

        assertThat(closed.tool().name()).isEqualTo("delete_prefix");
        assertThat(closed.tool().description()).isEqualTo("Deletes everything under a prefix.");
        assertThat(closed.tool().annotations().destructiveHint()).isTrue();
        assertThat(closed.tool().inputSchema())
                .containsAllEntriesOf(original.tool().inputSchema());
        assertThat(closed.callHandler()).isSameAs(original.callHandler());
    }

    /** A schema that already decided is left as it is — this closes a gap, it does not overrule. */
    @Test
    void aSchemaThatAlreadyDecidesAdditionalPropertiesIsLeftAlone() {
        Map<String, Object> permissive = new LinkedHashMap<>(schemaWithoutAdditionalProperties());
        permissive.put("additionalProperties", true);

        SyncToolSpecification closed = McpStrictToolSchemas.closeInputSchema(specification(permissive));

        assertThat(closed.tool().inputSchema()).containsEntry("additionalProperties", true);
    }

    /**
     * The processor sees every bean in the context, and identifies its target by element type
     * rather than by the bean name Spring AI happens to use.
     */
    @Test
    void beansThatAreNotToolSpecificationsPassThroughUntouched() {
        List<String> unrelated = List.of("a", "b");
        Object other = new Object();

        assertThat(processor.postProcessAfterInitialization(unrelated, "x")).isSameAs(unrelated);
        assertThat(processor.postProcessAfterInitialization(other, "y")).isSameAs(other);
        assertThat(processor.postProcessAfterInitialization(List.of(), "z")).isEqualTo(List.of());
    }

    private static Map<String, Object> schemaWithoutAdditionalProperties() {
        return Map.of(
                "type",
                "object",
                "properties",
                Map.of("keyPrefix", Map.of("type", "string")),
                "required",
                List.of("keyPrefix"));
    }

    private static SyncToolSpecification specification(Map<String, Object> inputSchema) {
        Tool tool = new Tool(
                "delete_prefix",
                null,
                "Deletes everything under a prefix.",
                inputSchema,
                null,
                ToolAnnotations.builder()
                        .readOnlyHint(false)
                        .destructiveHint(true)
                        .build(),
                null,
                null);
        return new SyncToolSpecification(tool, (exchange, request) -> called(request));
    }

    private static CallToolResult called(CallToolRequest request) {
        return CallToolResult.builder()
                .addTextContent("called " + request.name())
                .build();
    }
}
