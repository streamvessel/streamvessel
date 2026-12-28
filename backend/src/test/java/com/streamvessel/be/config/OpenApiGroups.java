package com.streamvessel.be.config;

import com.streamvessel.be.controller.ConnectionsOpenApiCustomizer;
import com.streamvessel.be.controller.ObjectsOpenApiCustomizer;
import com.streamvessel.be.controller.ShareOpenApiCustomizer;
import com.streamvessel.be.publiclink.PublicLinkOpenApiCustomizer;
import com.streamvessel.be.webhook.WebhookOpenApiCustomizer;
import io.swagger.v3.oas.models.Components;
import io.swagger.v3.oas.models.OpenAPI;
import io.swagger.v3.oas.models.info.Info;
import io.swagger.v3.oas.models.security.SecurityScheme;
import io.swagger.v3.oas.models.servers.Server;
import java.util.List;
import org.springdoc.core.customizers.OpenApiCustomizer;
import org.springdoc.core.models.GroupedOpenApi;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;

/** The API areas {@link OpenApiSpecTest} writes to {@code docs/openapi/<group>.json}; see docs/testing.md. */
@TestConfiguration
public class OpenApiGroups {

    public static final String SESSION_ERRORS = "Signed out, every call answers 401: DefaultErrorResponse on a"
            + " session, no body on a client token. On a session, every write answers 403 DefaultErrorResponse"
            + " for a refused CSRF token.";

    /** The web app's session cookie; the name a security requirement uses. */
    public static final String SESSION = "session";

    /** A packaged client's bearer; the name a security requirement uses. */
    public static final String CLIENT_TOKEN = "clientToken";

    /** The two ways a signed-in caller authenticates, for a group whose routes need one. */
    public static void addSignInSchemes(Components components) {
        components.addSecuritySchemes(
                SESSION,
                new SecurityScheme()
                        .type(SecurityScheme.Type.APIKEY)
                        .in(SecurityScheme.In.COOKIE)
                        .name("JSESSIONID")
                        .description("The web app's signed-in session; a POST or DELETE also sends the "
                                + "XSRF-TOKEN cookie's value as X-XSRF-TOKEN"));
        components.addSecuritySchemes(
                CLIENT_TOKEN,
                new SecurityScheme()
                        .type(SecurityScheme.Type.HTTP)
                        .scheme("bearer")
                        .description("A packaged client's svcs_ token; see docs/design-notes/client-token-auth.md"));
    }

    /** What every group shares: fixed, so no file names the test host. */
    @Bean
    OpenAPI openApiHeader() {
        return header();
    }

    public static OpenAPI header() {
        return new OpenAPI().info(new Info().version("1")).servers(List.of(new Server().url("/be")));
    }

    @Bean
    GroupedOpenApi webhooksGroup() {
        return group(
                        "webhooks",
                        "StreamVessel automations API",
                        "Rules for each call: docs/design-notes/webhook-api.md",
                        new WebhookOpenApiCustomizer(),
                        "/api/webhooks/**")
                .build();
    }

    @Bean
    GroupedOpenApi sharesGroup() {
        var customizer = new ShareOpenApiCustomizer();
        return group(
                        "shares",
                        "StreamVessel connection sharing API",
                        SESSION_ERRORS + " Rules for each call: docs/design-notes/connection-sharing.md",
                        customizer,
                        "/api/s3/shares/**")
                .addOperationCustomizer(customizer)
                .build();
    }

    @Bean
    GroupedOpenApi publicLinksGroup() {
        var customizer = new PublicLinkOpenApiCustomizer();
        return group(
                        "public-links",
                        "StreamVessel public links API",
                        "Owner routes under /api/public-links need a signed-in session; visitor routes under "
                                + "/public/links/{token} need none. Rules for each call: docs/design-notes/public-links.md",
                        customizer,
                        "/api/public-links/**",
                        "/public/links/**")
                .addOperationCustomizer(customizer)
                .build();
    }

    @Bean
    GroupedOpenApi connectionsGroup() {
        return group(
                        "connections",
                        "StreamVessel connections API",
                        "Storage connections, their buckets and bucket CORS. " + SESSION_ERRORS,
                        new ConnectionsOpenApiCustomizer(),
                        "/api/s3/connections/**")
                .build();
    }

    /** The file browser and object routes; connections, shares and transfers are other areas. */
    @Bean
    GroupedOpenApi objectsGroup() {
        var customizer = new ObjectsOpenApiCustomizer();
        return group(
                        "objects",
                        "StreamVessel objects API",
                        "Browse, upload, download, copy, move and delete objects in a user's own S3-compatible"
                                + " buckets. File bytes go between the browser and S3 directly on presigned links;"
                                + " the backend holds them only on /object/content.",
                        customizer,
                        "/api/s3/**")
                .pathsToExclude("/api/s3/connections/**", "/api/s3/shares/**", "/api/s3/transfers/**")
                .addOperationCustomizer(customizer)
                .addOpenApiMethodFilter(method -> !ObjectsOpenApiCustomizer.OLD_FORM_SAVE.equals(method.getName()))
                .build();
    }

    public static GroupedOpenApi.Builder group(
            String name, String title, String description, OpenApiCustomizer customizer, String... paths) {
        return GroupedOpenApi.builder()
                .group(name)
                .pathsToMatch(paths)
                .addOpenApiCustomizer(openApi -> openApi.getInfo().title(title).description(description))
                .addOpenApiCustomizer(customizer);
    }
}
