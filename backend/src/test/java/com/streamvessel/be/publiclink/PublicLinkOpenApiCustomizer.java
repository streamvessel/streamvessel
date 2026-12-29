package com.streamvessel.be.publiclink;

import static com.streamvessel.be.config.OpenApiGroups.CLIENT_TOKEN;
import static com.streamvessel.be.config.OpenApiGroups.SESSION;
import static com.streamvessel.be.config.OpenApiSupport.DEFAULT_ERROR;
import static com.streamvessel.be.config.OpenApiSupport.defaultErrorResponse;
import static com.streamvessel.be.config.OpenApiSupport.markNullable;
import static com.streamvessel.be.config.OpenApiSupport.ref;
import static com.streamvessel.be.publiclink.PublicLinkException.ALREADY_SHARED;
import static com.streamvessel.be.publiclink.PublicLinkException.EMAIL_REQUIRED;
import static com.streamvessel.be.publiclink.PublicLinkException.EXPIRED;
import static com.streamvessel.be.publiclink.PublicLinkException.FILE_LINK;
import static com.streamvessel.be.publiclink.PublicLinkException.NOT_FOUND;
import static com.streamvessel.be.publiclink.PublicLinkException.PASSWORD_REQUIRED;
import static com.streamvessel.be.publiclink.PublicLinkException.TOO_MANY_ATTEMPTS;
import static com.streamvessel.be.publiclink.PublicLinkException.WRONG_PASSWORD;

import com.streamvessel.be.config.OpenApiGroups;
import com.streamvessel.be.publiclink.dto.PublicLinkErrorResponse;
import com.streamvessel.be.publiclink.dto.UnlockResponse;
import io.swagger.v3.core.converter.ModelConverters;
import io.swagger.v3.oas.models.OpenAPI;
import io.swagger.v3.oas.models.Operation;
import io.swagger.v3.oas.models.examples.Example;
import io.swagger.v3.oas.models.headers.Header;
import io.swagger.v3.oas.models.media.ComposedSchema;
import io.swagger.v3.oas.models.media.Content;
import io.swagger.v3.oas.models.media.IntegerSchema;
import io.swagger.v3.oas.models.media.MediaType;
import io.swagger.v3.oas.models.media.Schema;
import io.swagger.v3.oas.models.media.StringSchema;
import io.swagger.v3.oas.models.parameters.Parameter;
import io.swagger.v3.oas.models.responses.ApiResponse;
import io.swagger.v3.oas.models.security.SecurityRequirement;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.stream.Stream;
import org.springdoc.core.customizers.OpenApiCustomizer;
import org.springdoc.core.customizers.OperationCustomizer;
import org.springframework.http.HttpHeaders;
import org.springframework.web.method.HandlerMethod;

/**
 * What the public-link controllers can't describe: who may call each route, the grant header a
 * password unlock buys, and which {@code {"error": code}} refusals each call can answer with.
 */
public class PublicLinkOpenApiCustomizer implements OpenApiCustomizer, OperationCustomizer {

    private static final String ERROR_SCHEMA = PublicLinkErrorResponse.class.getSimpleName();
    private static final String GRANT_PARAMETER = "LinkGrant";

    private record Call(Class<?> controller, String method) {}

    /** Every call in {@link #REFUSALS} can answer these: the link is unknown, or past its expiry. */
    private static final Map<String, List<String>> BASE = Map.of("404", List.of(NOT_FOUND), "410", List.of(EXPIRED));

    private static final Map<String, List<String>> NEEDS_GRANT = Map.of("401", List.of(PASSWORD_REQUIRED));

    /** What each call can refuse with beyond {@link #BASE}, by status. */
    private static final Map<Call, Map<String, List<String>>> REFUSALS = checked(Map.of(
            new Call(PublicLinkViewController.class, "info"), Map.of(),
            new Call(PublicLinkViewController.class, "unlock"),
                    Map.of("401", List.of(WRONG_PASSWORD), "429", List.of(TOO_MANY_ATTEMPTS)),
            new Call(PublicLinkViewController.class, "list"), NEEDS_GRANT,
            new Call(PublicLinkViewController.class, "file"), NEEDS_GRANT,
            new Call(PublicLinkController.class, "add"),
                    Map.of(
                            "401",
                            List.of(PASSWORD_REQUIRED),
                            "409",
                            List.of(FILE_LINK, ALREADY_SHARED, EMAIL_REQUIRED))));

    /** Fields the service writes as an explicit null; Jackson keeps nulls, so absent is not enough. */
    private static final Map<String, List<String>> NULLABLE = Map.of(
            "PublicLinkInfoDto", List.of("name", "size", "lastModified", "expiresAt", "mcp"),
            "PublicItemDto", List.of("size", "lastModified"),
            "PublicListPageDto", List.of("nextContinuationToken"),
            "PublicLinkDto", List.of("expiresAt"),
            "CreatePublicLinkRequest", List.of("expiresInDays", "password"));

    /** A renamed handler would otherwise lose its refusals from the spec without a failure. */
    private static Map<Call, Map<String, List<String>>> checked(Map<Call, Map<String, List<String>>> refusals) {
        refusals.keySet().forEach(call -> {
            if (Arrays.stream(call.controller().getMethods())
                    .noneMatch(m -> m.getName().equals(call.method()))) {
                throw new IllegalStateException("No handler " + call + "; update REFUSALS");
            }
        });
        return refusals;
    }

    @Override
    public Operation customize(Operation operation, HandlerMethod handler) {
        boolean visitor = handler.getBeanType() == PublicLinkViewController.class;
        String method = handler.getMethod().getName();
        // Both controllers have a list(); springdoc would number one of them by scan order.
        operation.setOperationId(
                visitor ? "visitor" + Character.toUpperCase(method.charAt(0)) + method.substring(1) : method);
        operation.setSecurity(
                visitor
                        ? List.of()
                        : List.of(
                                new SecurityRequirement().addList(SESSION),
                                new SecurityRequirement().addList(CLIENT_TOKEN)));
        var extra = REFUSALS.get(new Call(handler.getBeanType(), method));
        if (extra != null) {
            var refusals = new TreeMap<>(BASE);
            extra.forEach((status, codes) -> refusals.merge(
                    status,
                    codes,
                    (base, more) -> Stream.concat(base.stream(), more.stream()).toList()));
            refusals.forEach((status, codes) -> {
                ApiResponse response = refused(codes);
                if (!visitor && status.equals("401")) {
                    response.description(response.getDescription() + ". Signed out, it is " + DEFAULT_ERROR
                            + " on a session and has no body on a client token");
                    response.getContent()
                            .get("application/json")
                            .schema(new ComposedSchema().anyOf(List.of(ref(ERROR_SCHEMA), ref(DEFAULT_ERROR))));
                }
                operation.getResponses().addApiResponse(status, response);
            });
        }
        return operation;
    }

    @Override
    public void customise(OpenAPI openApi) {
        var components = openApi.getComponents();
        OpenApiGroups.addSignInSchemes(components);
        components.addParameters(
                GRANT_PARAMETER,
                new Parameter()
                        .in("header")
                        .name(PublicLinkViewController.GRANT_HEADER)
                        .required(false)
                        .description("The grant from POST /public/links/{token}/unlock, for a link with a "
                                + "password; valid 12 hours")
                        .schema(new StringSchema()));
        ModelConverters.getInstance().readAll(PublicLinkErrorResponse.class).forEach(components::addSchemas);
        Schema<?> error = components.getSchemas().get(ERROR_SCHEMA);
        // ModelConverters fills the 3.0 type, which a 3.1 spec doesn't write out.
        error.setTypes(Set.of("object"));
        error.addProperty("error", new StringSchema()._enum(errorCodes())).required(List.of("error"));
        Schema<?> unlock = components.getSchemas().get(UnlockResponse.class.getSimpleName());
        unlock.getProperties()
                .get("grant")
                .description("Send this back as the " + PublicLinkViewController.GRANT_HEADER
                        + " request header on the link's other calls; empty when the link has no password");

        components.addSchemas(DEFAULT_ERROR, defaultErrorResponse());
        markNullable(components.getSchemas(), NULLABLE);

        Parameter grant = new Parameter().$ref("#/components/parameters/" + GRANT_PARAMETER);
        openApi.getPaths().values().stream()
                .flatMap(path -> path.readOperations().stream())
                .filter(operation -> operation.getParameters() != null)
                .forEach(operation -> operation
                        .getParameters()
                        .replaceAll(p -> PublicLinkViewController.GRANT_HEADER.equals(p.getName()) ? grant : p));
    }

    private static List<String> errorCodes() {
        return Stream.concat(Stream.of(BASE), REFUSALS.values().stream())
                .flatMap(byStatus -> byStatus.values().stream())
                .flatMap(List::stream)
                .distinct()
                .sorted()
                .toList();
    }

    private static ApiResponse refused(List<String> codes) {
        MediaType json = new MediaType().schema(ref(ERROR_SCHEMA));
        codes.forEach(code -> json.addExamples(code, new Example().value(Map.of("error", code))));
        ApiResponse response = new ApiResponse()
                .description("Refused: " + String.join(" or ", codes))
                .content(new Content().addMediaType("application/json", json));
        if (codes.contains(TOO_MANY_ATTEMPTS)) {
            response.addHeaderObject(
                    HttpHeaders.RETRY_AFTER,
                    new Header()
                            .description("Seconds until this address may try a password again")
                            .schema(new IntegerSchema().format(null)));
        }
        return response;
    }
}
