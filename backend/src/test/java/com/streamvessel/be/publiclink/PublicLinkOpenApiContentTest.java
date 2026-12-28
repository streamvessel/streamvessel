package com.streamvessel.be.publiclink;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.config.OpenApiSupport;
import java.lang.reflect.Modifier;
import java.util.Arrays;
import java.util.Set;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;

/**
 * What {@code docs/openapi/public-links.json} must say. It reads the committed file, which
 * {@code OpenApiSpecTest} keeps equal to the generated one.
 */
class PublicLinkOpenApiContentTest {

    private static final Set<String> HTTP_METHODS = Set.of("get", "put", "post", "delete", "patch");

    private static JsonNode spec() throws Exception {
        return OpenApiSupport.committedSpec("public-links");
    }

    @Test
    void visitorsNeedNoSignInAndOwnersNeedTheSession() throws Exception {
        spec().path("paths")
                .properties()
                .forEach(path -> path.getValue().properties().stream()
                        .filter(field -> HTTP_METHODS.contains(field.getKey()))
                        .forEach(operation -> {
                            JsonNode security = operation.getValue().path("security");
                            if (path.getKey().startsWith(PublicLinkViewController.PATH)) {
                                assertThat(security.isArray() && security.isEmpty())
                                        .as("%s needs no sign-in", path.getKey())
                                        .isTrue();
                            } else {
                                assertThat(security.toString())
                                        .as("%s needs the session", path.getKey())
                                        .contains("session");
                            }
                        }));
    }

    @Test
    void theGrantHeaderAndRetryAfterAreDescribed() throws Exception {
        JsonNode spec = spec();

        assertThat(spec.path("components")
                        .path("parameters")
                        .path("LinkGrant")
                        .path("name")
                        .asString())
                .isEqualTo(PublicLinkViewController.GRANT_HEADER);
        assertThat(spec.path("paths")
                        .path("/public/links/{token}/list")
                        .path("get")
                        .path("parameters")
                        .toString())
                .contains("#/components/parameters/LinkGrant");
        assertThat(spec.path("paths")
                        .path("/public/links/{token}/unlock")
                        .path("post")
                        .path("responses")
                        .path("429")
                        .path("headers")
                        .has("Retry-After"))
                .isTrue();
    }

    /** A locked link's info has an explicit null name; a client decoding it must accept that. */
    @Test
    void nullFieldsAreNullable() throws Exception {
        assertThat(spec().path("components")
                        .path("schemas")
                        .path("PublicLinkInfoDto")
                        .path("properties")
                        .path("name")
                        .path("type")
                        .toString())
                .contains("\"null\"");
    }

    /** A code added to {@link PublicLinkException} must reach the spec's enum too. */
    @Test
    void theErrorEnumListsEveryCode() throws Exception {
        var declared = Arrays.stream(PublicLinkException.class.getDeclaredFields())
                .filter(f -> Modifier.isStatic(f.getModifiers()) && f.getType() == String.class)
                .map(f -> {
                    try {
                        return (String) f.get(null);
                    } catch (IllegalAccessException e) {
                        throw new IllegalStateException(e);
                    }
                })
                .toList();

        assertThat(spec().path("components")
                        .path("schemas")
                        .path("PublicLinkErrorResponse")
                        .path("properties")
                        .path("error")
                        .path("enum")
                        .values())
                .extracting(JsonNode::asString)
                .containsExactlyInAnyOrderElementsOf(declared);
    }
}
