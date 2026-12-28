package com.streamvessel.be.ee.config;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.StreamVesselApplication;
import com.streamvessel.be.config.OpenApiGroups;
import com.streamvessel.be.config.OpenApiSpecTest;
import com.streamvessel.be.ee.controller.FederatedBucketOpenApiCustomizer;
import com.streamvessel.be.ee.provider.federation.FederatedBucketController;
import io.swagger.v3.oas.models.OpenAPI;
import java.nio.file.Files;
import java.nio.file.Path;
import org.junit.jupiter.api.Test;
import org.springdoc.core.models.GroupedOpenApi;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.context.WebApplicationContext;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/** Keeps {@code ee/docs/openapi/federated-buckets.json} equal to the code, as {@link OpenApiSpecTest} does in core. */
@SpringBootTest(
        classes = StreamVesselApplication.class,
        properties = {"springdoc.api-docs.enabled=true", "app.enterprise.enabled=true"})
@Import(EnterpriseOpenApiSpecTest.Groups.class)
class EnterpriseOpenApiSpecTest {

    private static final String GROUP = "federated-buckets";
    private static final Path SPEC = Path.of("ee/docs/openapi/" + GROUP + ".json");

    @TestConfiguration
    static class Groups {

        @Bean
        OpenAPI openApiHeader() {
            return OpenApiGroups.header();
        }

        @Bean
        GroupedOpenApi federatedBucketsGroup() {
            return OpenApiGroups.group(
                            GROUP,
                            "StreamVessel federated buckets API",
                            "Opens a bucket from a storage provider's console. " + OpenApiGroups.SESSION_ERRORS,
                            new FederatedBucketOpenApiCustomizer(),
                            FederatedBucketController.BASE + "/**")
                    .build();
        }
    }

    @Autowired
    private WebApplicationContext context;

    @Test
    void theCommittedSpecMatchesTheCode() throws Exception {
        OpenApiSpecTest.assertCommittedSpecMatches(
                MockMvcBuilders.webAppContextSetup(context).build(), GROUP, SPEC);
    }

    /** What the web app's {@code /open} reads: the connection id, or a coded refusal. */
    @Test
    void resolvingABucketAnswersTheConnectionOrACodedRefusal() throws Exception {
        JsonNode spec = new JsonMapper().readTree(Files.readString(SPEC));
        JsonNode responses = spec.path("paths")
                .path("/api/s3/connections/federated/resolve")
                .path("post")
                .path("responses");

        assertThat(responses.path("200").toString()).contains("#/components/schemas/FederatedBucketConnectionDto");
        assertThat(responses.path("4XX").path("description").asString())
                .contains("InvalidBucketName", "NoFederatedConnection", "NoSuchBucket", "AccessDenied");
        assertThat(responses.has("502")).isTrue();
        assertThat(responses.has("503")).isTrue();
        assertThat(spec.path("components")
                        .path("schemas")
                        .path("CodedErrorResponse")
                        .path("properties")
                        .path("errorCode")
                        .path("enum")
                        .toString())
                .contains("NoFederatedConnection", "NoSuchBucket", "AccessDenied", "InvalidBucketName");
    }
}
