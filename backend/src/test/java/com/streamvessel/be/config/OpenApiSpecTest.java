package com.streamvessel.be.config;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.streamvessel.be.StreamVesselApplication;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.function.Consumer;
import java.util.stream.Stream;
import org.junit.jupiter.api.DynamicTest;
import org.junit.jupiter.api.TestFactory;
import org.springdoc.core.models.GroupedOpenApi;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.context.WebApplicationContext;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.SerializationFeature;
import tools.jackson.databind.json.JsonMapper;

/** Keeps each {@code docs/openapi/<group>.json} equal to what the code describes; see docs/testing.md. */
@SpringBootTest(classes = StreamVesselApplication.class, properties = "springdoc.api-docs.enabled=true")
@Import(OpenApiGroups.class)
public class OpenApiSpecTest {

    private static final JsonMapper JSON =
            JsonMapper.builder().enable(SerializationFeature.INDENT_OUTPUT).build();

    @Autowired
    private WebApplicationContext context;

    @Autowired
    private List<GroupedOpenApi> groups;

    @TestFactory
    Stream<DynamicTest> theCommittedSpecsMatchTheCode() {
        assertThat(groups).as("no springdoc groups; see OpenApiGroups").isNotEmpty();
        MockMvc mvc = MockMvcBuilders.webAppContextSetup(context).build();
        return groups.stream()
                .map(GroupedOpenApi::getGroup)
                .map(group -> DynamicTest.dynamicTest(
                        group, () -> assertCommittedSpecMatches(mvc, group, OpenApiSupport.specFile(group))));
    }

    /** Also run by the Enterprise code's own spec test, whose files are in {@code ee/}. */
    public static void assertCommittedSpecMatches(MockMvc mvc, String group, Path spec) throws Exception {
        String body = mvc.perform(get("/v3/api-docs/" + group))
                .andExpect(status().isOk())
                .andReturn()
                .getResponse()
                .getContentAsString();
        String generated = JSON.writeValueAsString(JSON.readTree(body)) + "\n";
        if (Boolean.parseBoolean(System.getenv("UPDATE_OPENAPI_SPEC"))) {
            Files.writeString(spec, generated);
        }

        assertThat(spec)
                .as("%s is missing; generate it with UPDATE_OPENAPI_SPEC=true", spec)
                .exists();
        assertThat(Files.readString(spec))
                .as("%s is stale; regenerate it with UPDATE_OPENAPI_SPEC=true", spec)
                .isEqualTo(generated);
        assertThat(unresolvedRefs(JSON.readTree(generated)))
                .as("$refs in %s that name no schema", spec)
                .isEmpty();
    }

    /** Customizers write their {@code $ref}s by hand, and springdoc does not check them. */
    private static List<String> unresolvedRefs(JsonNode spec) {
        List<String> unresolved = new ArrayList<>();
        collectRefs(spec, ref -> {
            if (!ref.startsWith("#/") || spec.at(ref.substring(1)).isMissingNode()) {
                unresolved.add(ref);
            }
        });
        return unresolved;
    }

    private static void collectRefs(JsonNode node, Consumer<String> sink) {
        if (node.has("$ref")) {
            sink.accept(node.get("$ref").asString());
        }
        node.forEach(child -> collectRefs(child, sink));
    }
}
