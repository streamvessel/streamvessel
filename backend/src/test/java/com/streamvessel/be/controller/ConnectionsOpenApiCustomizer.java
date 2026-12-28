package com.streamvessel.be.controller;

import static com.streamvessel.be.config.OpenApiSupport.defaultErrorResponse;
import static com.streamvessel.be.config.OpenApiSupport.json;
import static com.streamvessel.be.config.OpenApiSupport.ref;

import com.streamvessel.be.config.OpenApiSupport;
import com.streamvessel.be.controller.dto.BucketCreationErrorResponse;
import com.streamvessel.be.controller.dto.error.CodedErrorResponse;
import com.streamvessel.be.controller.dto.error.ErrorResponse;
import com.streamvessel.be.controller.dto.settings.CreatedConnectionDto;
import com.streamvessel.be.controller.dto.settings.TestConnectionResultDto;
import io.swagger.v3.core.converter.ModelConverters;
import io.swagger.v3.oas.models.Components;
import io.swagger.v3.oas.models.OpenAPI;
import io.swagger.v3.oas.models.Operation;
import io.swagger.v3.oas.models.PathItem;
import io.swagger.v3.oas.models.media.Schema;
import io.swagger.v3.oas.models.media.StringSchema;
import io.swagger.v3.oas.models.parameters.HeaderParameter;
import io.swagger.v3.oas.models.responses.ApiResponse;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;
import java.util.stream.Stream;
import org.springdoc.core.customizers.OpenApiCustomizer;

/**
 * What {@code S3ConnectionController} can't describe in its signatures: the two bodies a create
 * answers, the {@code Origin} header four calls read, and the error bodies each call really
 * answers. Those come from Boot's error page (a {@code ResponseStatusException} or a failed
 * {@code @Valid}), the controller's own {@code ErrorResponse}s, {@code RefusalAdvice} and
 * {@code StorageExceptionAdvice}.
 */
public class ConnectionsOpenApiCustomizer implements OpenApiCustomizer {

    private static final String CONNECTIONS = "/api/s3/connections";
    private static final String CONNECTION = CONNECTIONS + "/{connectionId}";
    private static final String CORS_ORIGIN = "Configures bucket CORS for this origin when corsAllowed is set";

    /** Schemas in the order an {@code anyOf} lists them. */
    private static final List<String> SCHEMA_ORDER =
            List.of("ErrorResponse", "BucketCreationErrorResponse", "CodedErrorResponse", "DefaultErrorResponse");

    /** One source of an error answer: the response it lands under, what it says, and its body. */
    public enum Refusal {
        INVALID(
                "4XX",
                "400 InvalidRegion or UnknownRegion on the region field (ErrorResponse); any other refused or"
                        + " missing field, including connectionName, is 400 DefaultErrorResponse.",
                "ErrorResponse",
                "DefaultErrorResponse"),
        NO_ORIGIN("4XX", "400 without an Origin header (DefaultErrorResponse).", "DefaultErrorResponse"),
        NOT_S3("4XX", "400 when the connection is not an S3 one (DefaultErrorResponse).", "DefaultErrorResponse"),
        NOT_FOUND("4XX", "404 when the connection is not the caller's (DefaultErrorResponse).", "DefaultErrorResponse"),
        NOT_REACHED(
                "4XX",
                "404 when the connection is neither the caller's nor shared with them (DefaultErrorResponse).",
                "DefaultErrorResponse"),
        NO_BUCKET("4XX", "400 when bucket is missing or blank (DefaultErrorResponse).", "DefaultErrorResponse"),
        NO_KEY("4XX", "400 when key is missing, blank or only a slash (DefaultErrorResponse).", "DefaultErrorResponse"),
        KEY_OUT_OF_SCOPE(
                "4XX",
                "403 when the bucket or key is outside the connection's own scope (reason OUT_OF_SCOPE) or, for"
                        + " a share recipient, outside what was shared and not a folder leading toward it"
                        + " (DefaultErrorResponse).",
                "DefaultErrorResponse"),
        OUT_OF_SCOPE(
                "4XX",
                "403 when the bucket is outside the connection's own scope (reason OUT_OF_SCOPE) or, for a share"
                        + " recipient, outside what was shared (DefaultErrorResponse).",
                "DefaultErrorResponse"),
        LOCKED(
                "4XX",
                "403 FederatedConnectionLocked when the connection is a federated one, which its storage provider"
                        + " manages (CodedErrorResponse).",
                "CodedErrorResponse"),
        UNREADABLE(
                "4XX",
                "409 SecretKeyUnreadable when the stored secret will not decrypt (CodedErrorResponse).",
                "CodedErrorResponse"),
        TEST_FAILED(
                "4XX",
                "422 when checkConnection=true and the test fails, for any storage failure (ErrorResponse:"
                        + " fieldErrors[0] has the code, and the field when one is known; provider is set when the"
                        + " provider answered).",
                "ErrorResponse"),
        PROVIDER_REFUSED(
                "4XX",
                "From the provider (ErrorResponse, with provider {status, message}): its 403, 404 and 429 keep their"
                        + " status; any other 4xx, a 501 and a WrongRegion refusal are 422.",
                "ErrorResponse"),
        BUCKET_REFUSED(
                "4XX",
                "The bucket was refused (BucketCreationErrorResponse, s3ErrorCode): 400 InvalidBucketName,"
                        + " InvalidLocationConstraint or the provider's code for another 4xx; 403 ScopedConnection or"
                        + " AccessDenied; 409 for a name taken, or OperationAborted.",
                "BucketCreationErrorResponse"),
        BUCKET_NOT_RESOLVED(
                "4XX",
                "400 InvalidBucketName when bucket is missing, blank or not a valid bucket name, before any storage"
                        + " call; 404 NoFederatedConnection when the user has no federated connection, having not"
                        + " signed in through the provider; 404 NoSuchBucket or 403 AccessDenied when the provider"
                        + " answers a one-key listing of the link's folder (prefix, or the bucket root) so, with"
                        + " connectionId and provider {status, message} (CodedErrorResponse).",
                "CodedErrorResponse"),
        PROVIDER_REFUSED_OTHERWISE(
                "4XX",
                "From the provider, any other refusal (ErrorResponse, with provider {status, message}): a 403 or 404"
                        + " with another code (InvalidAccessKeyId) and a 429 keep their status; any other 4xx, a 501"
                        + " and a WrongRegion refusal are 422.",
                "ErrorResponse"),
        KEYS_UNAVAILABLE(
                "503",
                "FederatedKeysUnavailable: the federated connection's keys could not be fetched from the provider"
                        + " (CodedErrorResponse, with connectionId)",
                "CodedErrorResponse"),
        NO_BUCKETS("501", "The provider cannot create buckets", "BucketCreationErrorResponse"),
        NO_ANSWER(
                "502",
                "The provider answered with a 5xx (provider is set), or never answered: fieldErrors[0] is"
                        + " serviceEndpoint with UnknownHost, StorageTlsFailed or StorageUnreachable",
                "ErrorResponse");

        final String status;
        final String text;
        final List<String> schemas;

        Refusal(String status, String text, String... schemas) {
            this.status = status;
            this.text = text;
            this.schemas = List.of(schemas);
        }
    }

    @Override
    public void customise(OpenAPI openApi) {
        addSchemas(openApi.getComponents());

        PathItem connections = openApi.getPaths().get(CONNECTIONS);
        PathItem connection = openApi.getPaths().get(CONNECTION);
        PathItem buckets = openApi.getPaths().get(CONNECTION + "/buckets");
        PathItem cors = openApi.getPaths().get(CONNECTION + "/cors");
        PathItem item = openApi.getPaths().get(CONNECTION + "/item");

        Operation create = connections.getPost();
        create.getResponses()
                .get("200")
                .description("The saved connection and its per-bucket CORS outcomes; with checkConnection=true,"
                        + " nothing is saved and the body is the test result")
                .content(json(
                        new Schema<>().oneOf(List.of(ref("CreatedConnectionDto"), ref("TestConnectionResultDto")))));
        origin(create, false, CORS_ORIGIN);
        refuses(
                create,
                "The connection's 404 and the 409 come only with checkConnection=true and a connectionId. The"
                        + " provider's own statuses and the 502 come only from saving, when listing the buckets to"
                        + " configure CORS; with checkConnection=true every storage failure is the 422.",
                Refusal.INVALID,
                Refusal.NOT_FOUND,
                Refusal.LOCKED,
                Refusal.UNREADABLE,
                Refusal.TEST_FAILED,
                Refusal.PROVIDER_REFUSED,
                Refusal.NO_ANSWER);

        refuses(connection.getGet(), null, Refusal.NOT_FOUND);

        Operation update = connection.getPut();
        update.getResponses().get("200").description("Per-bucket CORS outcomes; empty when CORS was not configured");
        origin(update, false, CORS_ORIGIN);
        refuses(
                update,
                "The provider's refusals come from listing the buckets to configure CORS.",
                Refusal.INVALID,
                Refusal.NOT_S3,
                Refusal.NOT_FOUND,
                Refusal.LOCKED,
                Refusal.UNREADABLE,
                Refusal.PROVIDER_REFUSED,
                Refusal.NO_ANSWER);
        refuses(connection.getDelete(), "A missing connection deletes nothing and answers 200.", Refusal.LOCKED);

        refuses(
                buckets.getGet(),
                null,
                Refusal.NOT_S3,
                Refusal.NOT_FOUND,
                Refusal.UNREADABLE,
                Refusal.PROVIDER_REFUSED,
                Refusal.NO_ANSWER);

        Operation createBucket = buckets.getPost();
        origin(
                createBucket,
                false,
                "Configures CORS on the new bucket for this origin when the connection asks for it");
        refuses(
                createBucket,
                null,
                Refusal.BUCKET_REFUSED,
                Refusal.NOT_S3,
                Refusal.NOT_FOUND,
                Refusal.UNREADABLE,
                Refusal.NO_BUCKETS,
                Refusal.NO_ANSWER);

        // springdoc merges the all-buckets and one-bucket handlers into this one operation.
        Operation setCors = cors.getPost();
        setCors.setOperationId("setCors");
        setCors.getParameters().stream()
                .filter(parameter -> "bucket".equals(parameter.getName()))
                .forEach(parameter -> parameter
                        .required(false)
                        .description("The one bucket to configure; without it, every bucket of the connection"));
        setCors.getResponses()
                .get("200")
                .description("Without bucket, every bucket's CORS outcome; with bucket, that bucket's. A bucket that"
                        + " failed is reported here, not as an error, with the provider's answer when it gave one."
                        + " A connection with corsAllowed off has it turned on when the one bucket's rule takes.");
        origin(setCors, true, "The origin to allow on the buckets");
        refuses(
                setCors,
                "The provider's refusals come from listing the buckets, without bucket.",
                Refusal.NO_ORIGIN,
                Refusal.NO_BUCKET,
                Refusal.NOT_S3,
                Refusal.NOT_FOUND,
                Refusal.OUT_OF_SCOPE,
                Refusal.UNREADABLE,
                Refusal.PROVIDER_REFUSED,
                Refusal.NO_ANSWER);

        Operation checkCors = cors.getGet();
        checkCors
                .getResponses()
                .get("200")
                .description("Whether the bucket's CORS rules let the web app in: NOT_CONFIGURED when no rule covers"
                        + " its origins, NOT_SUPPORTED when the provider has no CORS API, FAILED when the check"
                        + " itself failed. Open to a share recipient as well as the owner.");
        refuses(
                checkCors,
                null,
                Refusal.NO_BUCKET,
                Refusal.NOT_S3,
                Refusal.NOT_REACHED,
                Refusal.OUT_OF_SCOPE,
                Refusal.UNREADABLE,
                Refusal.NO_ANSWER);

        Operation describeItem = item.getGet();
        describeItem
                .getResponses()
                .get("200")
                .description("The one item key names, as a listing of its folder stamps it: a file with its size,"
                        + " ETag, last-modified time, content type and the caller's level there; isFolder for a key"
                        + " that only prefixes other keys (written without its slash); exists false for nothing"
                        + " there, never a 404, with the level a write there would have. Open to a share recipient as well as"
                        + " the owner.");
        refuses(
                describeItem,
                null,
                Refusal.NO_BUCKET,
                Refusal.NO_KEY,
                Refusal.NOT_S3,
                Refusal.NOT_REACHED,
                Refusal.KEY_OUT_OF_SCOPE,
                Refusal.UNREADABLE,
                Refusal.PROVIDER_REFUSED,
                Refusal.NO_ANSWER);
    }

    private static void addSchemas(Components components) {
        addErrorSchemas(components, List.of("SecretKeyUnreadable", "FederatedConnectionLocked"));
        addMissing(
                components,
                BucketCreationErrorResponse.class,
                CreatedConnectionDto.class,
                TestConnectionResultDto.class);
        // Required, so the create's oneOf is exclusive: each branch needs a field the other never sends.
        components.getSchemas().get("CreatedConnectionDto").required(List.of("connection", "corsOutcomes"));
        components.getSchemas().get("TestConnectionResultDto").required(List.of("mode"));
    }

    /** The error bodies most calls share, and the coded errors this group's calls answer. */
    public static void addErrorSchemas(Components components, List<String> errorCodes) {
        addMissing(components, ErrorResponse.class, CodedErrorResponse.class);
        components
                .getSchemas()
                .get("CodedErrorResponse")
                .addProperty(
                        "errorCode",
                        new StringSchema()._enum(errorCodes).description("The coded errors these calls answer"));
        components.addSchemas("DefaultErrorResponse", defaultErrorResponse());
    }

    private static void addMissing(Components components, Class<?>... types) {
        var converters = ModelConverters.getInstance(true);
        Stream.of(types)
                .forEach(type -> converters.readAll(type).forEach((name, schema) -> {
                    // springdoc's own schema for a type it already saw stays; this only adds the rest.
                    if (!components.getSchemas().containsKey(name)) {
                        components.addSchemas(name, schema);
                    }
                }));
    }

    /**
     * One response per status the refusals land under: their sentences joined, plus {@code note} on
     * the 4XX, and their bodies as one schema or an {@code anyOf}.
     */
    public static void refuses(Operation operation, String note, Refusal... refusals) {
        for (Refusal refusal : refusals) {
            if (!SCHEMA_ORDER.containsAll(refusal.schemas)) {
                throw new IllegalStateException(refusal + " names a schema missing from SCHEMA_ORDER");
            }
        }
        if (note != null && Arrays.stream(refusals).noneMatch(r -> r.status.equals("4XX"))) {
            throw new IllegalStateException("A note goes on the 4XX, and these refusals have none");
        }
        Map<String, List<Refusal>> byStatus = Arrays.stream(refusals)
                .collect(Collectors.groupingBy(r -> r.status, LinkedHashMap::new, Collectors.toList()));
        byStatus.forEach((status, group) -> {
            Stream<String> texts = group.stream().map(r -> r.text);
            if (note != null && status.equals("4XX")) {
                texts = Stream.concat(texts, Stream.of(note));
            }
            List<String> schemas = SCHEMA_ORDER.stream()
                    .filter(schema -> group.stream().anyMatch(r -> r.schemas.contains(schema)))
                    .toList();
            Schema<?> body = schemas.size() == 1
                    ? ref(schemas.getFirst())
                    : new Schema<>()
                            .anyOf(schemas.stream().map(OpenApiSupport::ref).toList());
            operation
                    .getResponses()
                    .addApiResponse(
                            status,
                            new ApiResponse()
                                    .description(texts.collect(Collectors.joining(" ")))
                                    .content(json(body)));
        });
    }

    private static void origin(Operation operation, boolean required, String description) {
        operation.addParametersItem(new HeaderParameter()
                .name("Origin")
                .required(required)
                .description(description)
                .schema(new StringSchema()));
    }
}
