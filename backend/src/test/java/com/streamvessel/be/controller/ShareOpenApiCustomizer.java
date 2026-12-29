package com.streamvessel.be.controller;

import static com.streamvessel.be.config.OpenApiSupport.DEFAULT_ERROR;
import static com.streamvessel.be.config.OpenApiSupport.defaultErrorResponse;
import static com.streamvessel.be.config.OpenApiSupport.json;
import static com.streamvessel.be.config.OpenApiSupport.markNullable;
import static com.streamvessel.be.config.OpenApiSupport.ref;

import com.streamvessel.be.config.OpenApiSupport;
import com.streamvessel.be.controller.dto.ShareErrorResponse;
import io.swagger.v3.core.converter.ModelConverters;
import io.swagger.v3.oas.models.Components;
import io.swagger.v3.oas.models.OpenAPI;
import io.swagger.v3.oas.models.Operation;
import io.swagger.v3.oas.models.media.ComposedSchema;
import io.swagger.v3.oas.models.media.Schema;
import io.swagger.v3.oas.models.responses.ApiResponse;
import java.lang.reflect.Method;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;
import org.springdoc.core.customizers.OpenApiCustomizer;
import org.springdoc.core.customizers.OperationCustomizer;
import org.springframework.core.annotation.AnnotatedElementUtils;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.method.HandlerMethod;

/**
 * What the share controller can't describe: which response fields may be null, the offset-less
 * {@code createdAt}, and each call's refusals: ShareErrorResponse for those the share service
 * writes, DefaultErrorResponse for those Spring rejects before the controller runs.
 */
public class ShareOpenApiCustomizer implements OpenApiCustomizer, OperationCustomizer {

    private static final String SHARE = ShareErrorResponse.class.getSimpleName();

    /** Response schemas and their nullable fields. Jackson writes nulls, so every property is required. */
    private static final Map<String, Set<String>> RESPONSES = Map.of(
            "ConnectionShareDto",
            Set.of("notifiedAt", "acceptedAt", "publicLinkId"),
            "PendingShareDto",
            Set.of("connectionName"),
            "SharedScopeDto",
            Set.of(),
            // The handler passes ResponseStatusException#getReason through, which may be null.
            SHARE,
            Set.of("message"));

    private record Refusal(String status, String description, String... schemas) {}

    private static final Refusal BAD_ID = new Refusal("400", "An id in the path or query is not a UUID", DEFAULT_ERROR);
    private static final Refusal NO_SHARE =
            new Refusal("404", "Share not found, or not yours; the two read the same", SHARE);
    private static final Refusal NO_INVITATION =
            new Refusal("404", "Share not found: no invitation for this connection", SHARE);

    /** Each handler's refusals, by method name. */
    private static final Map<String, List<Refusal>> REFUSALS = checked(Map.of(
            "granted",
            List.of(BAD_ID, new Refusal("404", "S3 connection not found: connectionId names none of yours", SHARE)),
            "share",
            List.of(
                    new Refusal(
                            "400",
                            "The grant is refused (ShareErrorResponse: sharing with yourself, a blank bucket, a key "
                                    + "prefix without a bucket or past the length limit, a scope outside the "
                                    + "connection's bucketPath, a connection with no buckets), or the body is malformed "
                                    + "or fails validation (DefaultErrorResponse)",
                            SHARE,
                            DEFAULT_ERROR),
                    new Refusal("404", "S3 connection not found, or not yours", SHARE),
                    new Refusal(
                            "429",
                            "Too many new recipients in the last hour, or too many connections already shared "
                                    + "with this recipient",
                            SHARE)),
            "notifyRecipient",
            List.of(BAD_ID, NO_SHARE),
            "updatePermission",
            List.of(
                    new Refusal(
                            "400",
                            "shareId is not a UUID, or the body is malformed or names no permission",
                            DEFAULT_ERROR),
                    NO_SHARE),
            "revoke",
            List.of(BAD_ID, NO_SHARE),
            "uploads",
            List.of(BAD_ID, NO_SHARE),
            "accept",
            List.of(BAD_ID, NO_INVITATION),
            "decline",
            List.of(BAD_ID, NO_INVITATION),
            "pending",
            List.of()));

    private static Map<String, List<Refusal>> checked(Map<String, List<Refusal>> refusals) {
        Set<String> handlers = Arrays.stream(ConnectionShareController.class.getDeclaredMethods())
                .filter(method -> AnnotatedElementUtils.hasAnnotation(method, RequestMapping.class))
                .map(Method::getName)
                .collect(Collectors.toSet());
        if (!handlers.equals(refusals.keySet())) {
            throw new IllegalStateException("Handlers " + handlers + " but REFUSALS lists " + refusals.keySet());
        }
        return refusals;
    }

    @Override
    public Operation customize(Operation operation, HandlerMethod handler) {
        for (Refusal refusal : REFUSALS.get(handler.getMethod().getName())) {
            Schema<?> body = refusal.schemas().length == 1
                    ? ref(refusal.schemas()[0])
                    : new ComposedSchema()
                            .anyOf(Arrays.stream(refusal.schemas())
                                    .map(OpenApiSupport::ref)
                                    .toList());
            operation
                    .getResponses()
                    .addApiResponse(
                            refusal.status(),
                            new ApiResponse().description(refusal.description()).content(json(body)));
        }
        return operation;
    }

    @Override
    public void customise(OpenAPI openApi) {
        Components components = openApi.getComponents();
        Map<String, Schema> schemas = components.getSchemas();
        ModelConverters.getInstance(true).readAll(ShareErrorResponse.class).forEach(components::addSchemas);
        components.addSchemas(DEFAULT_ERROR, defaultErrorResponse());

        RESPONSES.keySet().forEach(name -> {
            Schema<?> schema = schema(schemas, name);
            schema.required(List.copyOf(schema.getProperties().keySet()));
        });
        markNullable(schemas, RESPONSES);

        Schema<?> createdAt = property(schemas, "ConnectionShareDto", "createdAt");
        createdAt.setFormat(null);
        createdAt.description("The server's local date and time with no UTC offset, e.g. 2026-11-08T12:00:00.123456");

        property(schemas, "ShareRequest", "recipientEmail").minLength(1);
        property(schemas, "ShareRequest", "bucket")
                .minLength(null)
                .description("Omit to share the whole connection; present but blank is a 400");
        property(schemas, "ShareRequest", "keyPrefix")
                .minLength(null)
                .description("Omit to share the whole bucket; needs a bucket");
    }

    private static Schema<?> property(Map<String, Schema> schemas, String name, String property) {
        Schema<?> found = (Schema<?>) schema(schemas, name).getProperties().get(property);
        if (found == null) {
            throw new IllegalStateException(name + " has no property " + property);
        }
        return found;
    }

    private static Schema<?> schema(Map<String, Schema> schemas, String name) {
        Schema<?> schema = schemas.get(name);
        if (schema == null) {
            throw new IllegalStateException("No schema " + name);
        }
        return schema;
    }
}
