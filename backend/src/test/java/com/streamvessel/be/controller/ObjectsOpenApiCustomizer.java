package com.streamvessel.be.controller;

import static com.streamvessel.be.config.OpenApiGroups.CLIENT_TOKEN;
import static com.streamvessel.be.config.OpenApiGroups.SESSION;
import static java.util.Map.entry;

import com.streamvessel.be.activity.ConnectionActivityController;
import com.streamvessel.be.activity.ConnectionActivityService;
import com.streamvessel.be.config.OpenApiGroups;
import com.streamvessel.be.controller.dto.BucketMetricsErrorResponse;
import com.streamvessel.be.controller.dto.MultipartUploadErrorResponse;
import com.streamvessel.be.controller.dto.error.CodedErrorResponse;
import com.streamvessel.be.controller.dto.error.ErrorResponse;
import com.streamvessel.be.service.S3Service;
import com.streamvessel.be.service.model.ListMode;
import com.streamvessel.be.service.storage.MultipartRules;
import io.swagger.v3.core.converter.ModelConverters;
import io.swagger.v3.oas.models.Components;
import io.swagger.v3.oas.models.OpenAPI;
import io.swagger.v3.oas.models.Operation;
import io.swagger.v3.oas.models.examples.Example;
import io.swagger.v3.oas.models.media.Content;
import io.swagger.v3.oas.models.media.MediaType;
import io.swagger.v3.oas.models.media.Schema;
import io.swagger.v3.oas.models.media.StringSchema;
import io.swagger.v3.oas.models.parameters.Parameter;
import io.swagger.v3.oas.models.parameters.RequestBody;
import io.swagger.v3.oas.models.responses.ApiResponse;
import io.swagger.v3.oas.models.security.SecurityRequirement;
import io.swagger.v3.oas.models.tags.Tag;
import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.stream.Collectors;
import java.util.stream.Stream;
import org.springdoc.core.customizers.OpenApiCustomizer;
import org.springdoc.core.customizers.OperationCustomizer;
import org.springframework.core.annotation.AnnotatedElementUtils;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.method.HandlerMethod;

/**
 * What {@code S3Controller} cannot say for itself in the {@code objects} spec: summaries, parameter
 * rules, nullability, and the error bodies the advices answer with.
 */
public class ObjectsOpenApiCustomizer implements OpenApiCustomizer, OperationCustomizer {

    /** Left out of the spec: only older clients send the form, and new ones must not start. */
    public static final String OLD_FORM_SAVE = "saveObjectFromForm";

    private static final String JSON = "application/json";
    private static final String SCHEMAS = "#/components/schemas/";
    private static final String RESPONSES = "#/components/responses/";

    private static final String LISTING = "Listing";
    private static final String OBJECTS = "Objects";
    private static final String MULTIPART = "Multipart upload";
    private static final String MAINTENANCE = "Maintenance";
    private static final String VERSIONS = "Version history";
    private static final String ACTIVITY = "Connection activity";

    /** The error responses a call can answer with, by status. */
    private enum Errors {
        STORAGE(true, Map.of()),
        MAINTENANCE_READ(
                true,
                Map.of(
                        "400",
                        "MaintenanceBadRequest",
                        "403",
                        "MaintenanceForbidden",
                        "501",
                        "MaintenanceNotImplemented")),
        COMPLETION(true, Map.of("400", "CompletionRefused")),
        /** The save: it may lose its If-Match, and is the one call that takes a file. */
        SAVE(true, Map.of("412", "WriteConflict", "413", "FileTooLarge")),
        /** A version restore: it may lose its expected current version. */
        CONDITIONAL_WRITE(true, Map.of("412", "WriteConflict")),
        /** Owner-only and resolved without the storage gateway, so no provider error reaches it. */
        OWNED(false, Map.of()),
        /** Owner-only too, but it asks the provider: S3 for the region, then CloudWatch. */
        OWNED_METRICS(
                true,
                Map.of(
                        "403", "MetricsForbidden",
                        "409", "MetricsConflict",
                        "501", "MetricsNotImplemented"));

        private static final Map<String, String> COMMON = Map.of("400", "BadRequest", "401", "Unauthorized");
        private static final Map<String, String> PROVIDER = Map.of(
                "403", "Forbidden",
                "404", "NotFound",
                "409", "SecretKeyUnreadable",
                "422", "ProviderRefused",
                "429", "ProviderThrottled",
                "500", "StorageFailed",
                "502", "NoAnswer");

        private final boolean storage;
        private final Map<String, String> overrides;

        Errors(boolean storage, Map<String, String> overrides) {
            this.storage = storage;
            this.overrides = overrides;
        }

        Map<String, String> responses() {
            Map<String, String> responses = new LinkedHashMap<>(COMMON);
            responses.putAll(storage ? PROVIDER : Map.of("404", "OwnedConnectionNotFound"));
            responses.putAll(overrides);
            return responses;
        }
    }

    private record Call(String tag, String summary, String description, String prefix, Errors errors) {

        Call(String tag, String summary, Errors errors) {
            this(tag, summary, null, null, errors);
        }
    }

    /** One row per S3Controller handler, by method name; {@link #checked} keeps the two in step. */
    private static final Map<String, Call> CALLS = checked(Map.ofEntries(
            entry(
                    "listPage",
                    new Call(
                            LISTING,
                            "One page of a folder listing, at most " + S3Service.MAX_PAGE_SIZE + " entries",
                            "Pass nextContinuationToken back as continuationToken for the next page; it is null on"
                                    + " the last.",
                            null,
                            Errors.STORAGE)),
            entry(
                    "getObjectPresignedLink",
                    new Call(
                            OBJECTS,
                            "A presigned download or upload link",
                            "A GET link by default, as an attachment, for expirationMinutes. internal=true signs"
                                    + " for the web app at a fixed lifetime instead; with upload=true it is a PUT"
                                    + " link, with inline=true a link that opens in a tab. inline without internal,"
                                    + " or with upload, is a 400.",
                            null,
                            Errors.STORAGE)),
            entry(
                    "createUploadLink",
                    new Call(
                            OBJECTS,
                            "A presigned single-PUT link that stores attributes",
                            "The body is optional: attributes to store on the object, as on the multipart create."
                                    + " They are signed into the link, so the PUT must send every header in the answer"
                                    + " exactly; a header value that is not printable ASCII is a 400.",
                            null,
                            Errors.STORAGE)),
            entry(
                    "createUploadLinks",
                    new Call(
                            OBJECTS,
                            "Presigned single-PUT links for many keys in one bucket",
                            "The internal upload link of GET /api/s3/object?internal=true&upload=true for 1 to 100"
                                    + " keys at once, answered in the order sent, each lasting expiresInMinutes."
                                    + " Every key is checked as the single link checks it, and one the caller may not"
                                    + " write refuses the whole request; a blank key, no keys or more than 100 is a"
                                    + " 400, before any access check.",
                            null,
                            Errors.STORAGE)),
            entry(
                    "createRelayLinks",
                    new Call(
                            OBJECTS,
                            "Everything a browser copy between two connections needs, in one call",
                            "Reads the source's metadata, presigns a GET for it and a PUT at the destination that"
                                    + " stores the source's attributes. upload is null when an attribute cannot be"
                                    + " signed into a link or the source has a Content-Encoding; copy through the"
                                    + " multipart calls then.",
                            null,
                            Errors.STORAGE)),
            entry(
                    "createRelayLinksBatch",
                    new Call(
                            OBJECTS,
                            "The relay links of up to 100 objects between the same two buckets",
                            "POST /api/s3/object/relay-links for each object, in the order sent. One object the"
                                    + " storage or the caller's access refuses refuses the whole request; a blank"
                                    + " key, no objects or more than 100 is a 400 before any source is read.",
                            null,
                            Errors.STORAGE)),
            entry(
                    "getObjectContent",
                    new Call(OBJECTS, "An object's bytes, streamed through the backend", Errors.STORAGE)),
            entry(
                    "saveObject",
                    new Call(
                            OBJECTS,
                            "Upload a file through the backend",
                            "With If-Match, the file replaces the object only if it is still that revision; a"
                                    + " stale ETag is a 412 (WriteConflict) and nothing is written. A provider that"
                                    + " ignores If-Match on a write replaces the object anyway.",
                            null,
                            Errors.SAVE)),
            entry("getObjectMetadata", new Call(OBJECTS, "An object's metadata", Errors.STORAGE)),
            entry("setObjectMetadata", new Call(OBJECTS, "Replace an object's metadata", Errors.STORAGE)),
            entry("copyObject", new Call(OBJECTS, "Copy an object, or move it with deleteAfterCopy", Errors.STORAGE)),
            entry(
                    "deleteObject",
                    new Call(
                            OBJECTS,
                            "Delete one object, or the first page under a prefix",
                            "key deletes one object; otherwise keyPrefix deletes at most the first "
                                    + S3Service.MAX_PAGE_SIZE
                                    + " objects under it (delete a folder through /api/s3/object/folder/page)."
                                    + " Neither is a 400. Answers 200 with no body.",
                            null,
                            Errors.STORAGE)),
            entry(
                    "deleteFolderPage",
                    new Call(
                            OBJECTS,
                            "Delete one page of a folder, at most " + S3Service.MAX_PAGE_SIZE + " objects",
                            "keyPrefix must end in '/'. Answers how many objects went, deletedKeys (the keys removed,"
                                    + " in listing order), the keys the provider refused, and nextContinuationToken:"
                                    + " pass it back as continuationToken until it is null.",
                            null,
                            Errors.STORAGE)),
            entry(
                    "deleteEmptiedFolders",
                    new Call(
                            OBJECTS,
                            "Remove the folders a move emptied",
                            "For a storage that keeps a folder once its files are gone (Azure with a hierarchical"
                                    + " namespace); elsewhere nothing happens. Each folder ends in '/'. One that still"
                                    + " holds anything stays. Answers kept, the folders still there.",
                            null,
                            Errors.STORAGE)),
            entry(
                    "createMultipartUpload",
                    new Call(
                            MULTIPART,
                            "Start a multipart upload",
                            "Runs CreateMultipartUpload. The body is optional: attributes to stamp on the finished"
                                    + " object.",
                            null,
                            Errors.STORAGE)),
            entry(
                    "presignUploadParts",
                    new Call(
                            MULTIPART,
                            "Presign UploadPart URLs for part numbers",
                            "Presigns UploadPart only; the backend never sees the bytes. Ask in windows of at most "
                                    + S3Service.MAX_PARTS_PER_PRESIGN_REQUEST + " part numbers.",
                            null,
                            Errors.STORAGE)),
            entry(
                    "completeMultipartUpload",
                    new Call(
                            MULTIPART,
                            "Complete a multipart upload",
                            "Runs CompleteMultipartUpload. A NoSuchUpload whose object this manifest evidently"
                                    + " produced answers 200; one it cannot confirm answers 404.",
                            null,
                            Errors.COMPLETION)),
            entry(
                    "abortMultipartUpload",
                    new Call(
                            MULTIPART,
                            "Abort a multipart upload",
                            "Runs AbortMultipartUpload. An upload that is already gone answers 204 too.",
                            null,
                            Errors.STORAGE)),
            entry(
                    "listUnfinishedUploads",
                    new Call(
                            MAINTENANCE,
                            "Open multipart uploads in a bucket",
                            null,
                            "List only uploads whose key starts with this",
                            Errors.MAINTENANCE_READ)),
            entry(
                    "measureUnfinishedUpload",
                    new Call(MAINTENANCE, "Parts and bytes one open upload holds", Errors.MAINTENANCE_READ)),
            entry(
                    "measureBucketChunk",
                    new Call(
                            MAINTENANCE,
                            "Count one bounded chunk of a bucket",
                            null,
                            "Count only keys under this prefix; a scoped connection passes its own so it measures"
                                    + " what it sees",
                            Errors.MAINTENANCE_READ)),
            entry(
                    "measureBucketHistoryChunk",
                    new Call(
                            MAINTENANCE,
                            "Count one bounded chunk of a bucket's history",
                            "Old versions' bytes and number and delete markers, walked from keyMarker and"
                                    + " versionIdMarker; pass the next pair back until both are null.",
                            "Count only keys under this prefix; a scoped connection passes its own so it measures"
                                    + " what it sees",
                            Errors.MAINTENANCE_READ)),
            entry(
                    "readBucketMetrics",
                    new Call(MAINTENANCE, "Amazon's CloudWatch figures for a bucket", Errors.OWNED_METRICS)),
            entry(
                    "checkBucketExposure",
                    new Call(MAINTENANCE, "What an anonymous caller can read from a bucket", Errors.OWNED)),
            entry(
                    "listVersions",
                    new Call(
                            VERSIONS,
                            "One page of a file's history, or of everything under a prefix",
                            "Give key for one file's history, newest first and ended at the first entry of"
                                    + " another key, or prefix for every key under it. The connection's owner only.",
                            "List every key under this instead of one key's history; give key or prefix, not both",
                            Errors.STORAGE)),
            entry("getVersionLink", new Call(VERSIONS, "A link to one version, signed for it alone", Errors.STORAGE)),
            entry(
                    "getVersionContent",
                    new Call(VERSIONS, "One version's bytes, streamed through the backend", Errors.STORAGE)),
            entry("getVersionMetadata", new Call(VERSIONS, "One version's metadata", Errors.STORAGE)),
            entry(
                    "restoreVersion",
                    new Call(
                            VERSIONS,
                            "Make an old version current again by copying it on top",
                            "Keeps every version, so restoring the one it replaced undoes it. A stale"
                                    + " expectedCurrentVersionId or expectedCurrentETag is 412 WriteConflict.",
                            null,
                            Errors.CONDITIONAL_WRITE)),
            entry(
                    "undelete",
                    new Call(
                            VERSIONS,
                            "Bring deleted files back",
                            "Removes every delete marker above each file's newest version. Named keys, or every"
                                    + " deleted file under a prefix one page per call: pass nextKeyMarker back until"
                                    + " none comes. A file written again, or with no version left, is left as it is.",
                            null,
                            Errors.STORAGE)),
            entry(
                    "deleteVersion",
                    new Call(
                            VERSIONS,
                            "Delete one version or delete marker forever",
                            "Cannot be undone. Purging the file's newest entry changes the current file, which"
                                    + " the caller's other permissions must also allow. Recorded in the"
                                    + " connection's activity first: when that cannot be written, 503 and nothing"
                                    + " is deleted.",
                            null,
                            Errors.STORAGE)),
            entry(
                    "connectionActivity",
                    new Call(
                            ACTIVITY,
                            "What happened to a connection's history, newest first",
                            "Restores, undeletes, permanent deletes, versioning turned on or suspended, and a"
                                    + " share's History changed, by whoever made them. The connection's owner only;"
                                    + " anyone else gets 404. Pass nextBefore back as before until it is null.",
                            null,
                            Errors.OWNED))));

    private static final Map<String, String> PARAMETERS = Map.ofEntries(
            entry("connectionId", "The caller's own connection, or one shared with them"),
            entry("bucket", "Bucket name; blank is a 400 before any storage call"),
            entry("key", "Object key"),
            entry(
                    "path",
                    "Folder to list; a trailing slash is added when missing. Absent or blank lists the bucket root"),
            entry("limit", "Most entries one page holds. A page can hold fewer, even none, and still return a token"),
            entry("continuationToken", "The previous page's nextContinuationToken; absent or blank for the first page"),
            entry("uploadId", "The id createMultipartUpload answered with"),
            entry(
                    "keyPrefix",
                    "What to delete under: on /object/folder/page a folder ending in '/'; on /object only when key"
                            + " is absent or empty"),
            entry(
                    "internal",
                    "A link for the web app's own use, at the backend's fixed lifetime; expirationMinutes is ignored"),
            entry("upload", "With internal=true: a PUT link to upload the object, not a GET link"),
            entry(
                    "inline",
                    "With internal=true and upload=false: open in a browser tab, inline only for passive types"),
            entry(
                    "expirationMinutes",
                    "Lifetime of a non-internal link, 1 to " + S3Controller.MAX_LINK_MINUTES
                            + " (SigV4's seven days); default 180"),
            entry("contentType", "The type to store the file with; absent, the provider picks its default"),
            entry(
                    "versionId",
                    "The version to read: an id from the version listing, \"null\" for one written before"
                            + " versioning was on"),
            entry("delimiter", "With prefix: '/' lists one level down and answers the folders below it"),
            entry("keyMarker", "The previous page's nextKeyMarker; absent for the first page"),
            entry("versionIdMarker", "The previous page's nextVersionIdMarker, sent with its keyMarker"),
            entry(
                    "If-Match",
                    "The ETag of the revision the caller read; the write happens only if the object is still that"
                            + " revision. Absent writes unconditionally"));

    private static final Map<String, String> ACTIVITY_PARAMETERS = Map.of(
            "connectionId", "One of the caller's own connections",
            "before", "The previous page's nextBefore; absent for the newest page",
            "limit", "Most rows one page holds; 50 when absent");

    private static final Map<String, Integer> MAXIMUMS =
            Map.of("limit", S3Service.MAX_PAGE_SIZE, "expirationMinutes", S3Controller.MAX_LINK_MINUTES);

    /** Response records: Jackson writes every field, null included, so each is always present. */
    private static final List<String> ALWAYS_PRESENT = List.of(
            "UploadLinksDto",
            "UploadLink",
            "RelayLinksBatchDto",
            "Relay",
            "MultipartUploadIdDto",
            "PresignedPartsDto",
            "PresignedPartDto",
            "S3ObjectBrief",
            "WrittenObjectDto",
            "UnfinishedUploadDto",
            "UnfinishedUploadPartsDto",
            "BucketSizeChunkDto",
            "BucketMetricsDto",
            "ErrorResponse",
            "CodedErrorResponse",
            "FieldError",
            "MultipartUploadErrorResponse",
            "BucketMetricsErrorResponse",
            "ObjectVersionPageDto",
            "ObjectVersionDto",
            "RestoredVersionDto");

    private static final String MODE_DESCRIPTION = "children: files and sub-folders one level down, plus a row for"
            + " the folder itself on the first page; folders: sub-folders only, so a page can be empty with a"
            + " token still to follow; all: every object at any depth, flat, with no folder rows";

    /** A renamed or added handler would otherwise lose its description, or have none, silently. */
    private static Map<String, Call> checked(Map<String, Call> calls) {
        Set<String> handlers = Stream.of(
                        S3Controller.class, ObjectVersionController.class, ConnectionActivityController.class)
                .flatMap(controller -> Arrays.stream(controller.getDeclaredMethods()))
                .filter(method -> AnnotatedElementUtils.hasAnnotation(method, RequestMapping.class))
                .map(java.lang.reflect.Method::getName)
                .filter(name -> !OLD_FORM_SAVE.equals(name))
                .collect(Collectors.toSet());
        if (!handlers.equals(calls.keySet())) {
            throw new IllegalStateException("CALLS " + calls.keySet() + " != handlers " + handlers);
        }
        return calls;
    }

    @Override
    public Operation customize(Operation operation, HandlerMethod handler) {
        String name = handler.getMethod().getName();
        Call call = CALLS.get(name);
        // springdoc numbers clashing method names by scan order; the method name is stable.
        operation.setOperationId(name);
        operation.setTags(List.of(call.tag()));
        operation.setSummary(call.summary());
        operation.setDescription(call.description());
        if (operation.getParameters() != null) {
            operation.getParameters().forEach(parameter -> describe(parameter, call));
        }
        call.errors()
                .responses()
                .forEach((status, response) ->
                        operation.getResponses().addApiResponse(status, new ApiResponse().$ref(RESPONSES + response)));
        if ("saveObject".equals(name)) {
            // The handler reads the body itself, so springdoc sees none.
            operation.setRequestBody(new RequestBody()
                    .description("The file's bytes, up to 20 MB")
                    .required(true)
                    .content(new Content()
                            .addMediaType(
                                    "application/octet-stream",
                                    new MediaType().schema(new StringSchema().format("binary")))));
        }
        return operation;
    }

    private static void describe(Parameter parameter, Call call) {
        String name = parameter.getName();
        if (call.tag().equals(LISTING) && "mode".equals(name)) {
            parameter.description(MODE_DESCRIPTION).schema(new Schema<>().$ref(SCHEMAS + "ListMode"));
            return;
        }
        parameter.setDescription(
                "prefix".equals(name)
                        ? Objects.requireNonNull(call.prefix(), "No prefix description for " + call.summary())
                        : PARAMETERS.get(name));
        if (call.tag().equals(ACTIVITY)) {
            parameter.setDescription(ACTIVITY_PARAMETERS.get(name));
            if ("limit".equals(name)) {
                parameter
                        .getSchema()
                        .minimum(BigDecimal.ONE)
                        .maximum(BigDecimal.valueOf(ConnectionActivityService.PAGE_SIZE));
            }
            return;
        }
        Integer maximum = MAXIMUMS.get(name);
        if (maximum != null) {
            parameter.getSchema().minimum(BigDecimal.ONE).maximum(BigDecimal.valueOf(maximum));
        }
    }

    @Override
    public void customise(OpenAPI openApi) {
        Components components = openApi.getComponents();
        OpenApiGroups.addSignInSchemes(components);
        openApi.security(
                List.of(new SecurityRequirement().addList(SESSION), new SecurityRequirement().addList(CLIENT_TOKEN)));
        openApi.setTags(List.of(
                new Tag().name(LISTING).description("Paged folder listings"),
                new Tag().name(OBJECTS),
                new Tag()
                        .name(MULTIPART)
                        .description("Uploads over S3's 5 GiB single-PUT cap: parts go browser to S3 on presigned"
                                + " UploadPart URLs"),
                new Tag().name(MAINTENANCE).description("The Maintenance page's reads"),
                new Tag()
                        .name(VERSIONS)
                        .description("A file's old versions, for the owner and for a share with history"),
                new Tag().name(ACTIVITY).description("The owner's record of changes to a connection's history")));

        components.addSchemas(
                "ListMode",
                typed("string")
                        ._default("children")
                        .description(MODE_DESCRIPTION)
                        ._enum(Arrays.stream(ListMode.values())
                                .map(ListMode::wireName)
                                .map(Object.class::cast)
                                .toList()));
        addErrorSchemas(components);
        describeSchemas(components.getSchemas());
        addErrorResponses(components);
    }

    private static void addErrorSchemas(Components components) {
        var converters = ModelConverters.getInstance(true);
        Stream.of(
                        ErrorResponse.class,
                        CodedErrorResponse.class,
                        MultipartUploadErrorResponse.class,
                        BucketMetricsErrorResponse.class)
                .map(converters::readAll)
                .forEach(schemas -> schemas.forEach(components::addSchemas));
        components.addSchemas(
                "BootErrorBody",
                typed("object")
                        .description("Spring Boot's default error body: a ResponseStatusException, a missing or"
                                + " malformed parameter. It carries no message.")
                        .addProperty("timestamp", typed("string").format("date-time"))
                        .addProperty("status", typed("integer").format("int32"))
                        .addProperty("error", typed("string"))
                        .addProperty("path", typed("string")));
    }

    @SuppressWarnings({"rawtypes", "unchecked"})
    private static void describeSchemas(Map<String, Schema> schemas) {
        ALWAYS_PRESENT.forEach(name -> {
            Schema<?> schema = schemas.get(name);
            schema.setRequired(schema.getProperties().keySet().stream().sorted().toList());
        });
        property(schemas, "PresignedLinkDto", "presignedLink")
                .description("Presigned S3 URL; GET it, or PUT the bytes when upload=true");
        property(schemas, "PresignedLinkDto", "expirationMinutes")
                .description("Present only when the link lasts less than was asked: a share's cap, or a role"
                        + " session that ends sooner");
        schemas.get("PresignedLinkDto").setRequired(List.of("presignedLink"));
        property(schemas, "PresignedPartDto", "url")
                .description("Presigned UploadPart URL: PUT the part's bytes, keep the ETag header it answers with");
        property(schemas, "PresignedPartDto", "eTag")
                .description(
                        "Present only where the storage answers a part's PUT with no ETag (Azure): report this one");
        schemas.get("PresignedPartDto").setRequired(List.of("partNumber", "url"));

        BigDecimal maxPart = BigDecimal.valueOf(MultipartRules.MAX_PART_NUMBER);
        property(schemas, "PresignPartsRequest", "partNumbers")
                .minItems(1)
                .maxItems(S3Service.MAX_PARTS_PER_PRESIGN_REQUEST)
                .uniqueItems(true)
                .description("1 to " + S3Service.MAX_PARTS_PER_PRESIGN_REQUEST + " distinct part numbers; each URL"
                        + " lasts " + S3Service.PART_URL_EXPIRATION_MINUTES / 60 + " hours")
                .getItems()
                .minimum(BigDecimal.ONE)
                .maximum(maxPart);
        schemas.get("PresignPartsRequest").setRequired(List.of("partNumbers"));
        property(schemas, "UploadLinksRequest", "keys")
                .minItems(1)
                .maxItems(S3Service.MAX_KEYS_PER_UPLOAD_LINKS_REQUEST)
                .description("1 to " + S3Service.MAX_KEYS_PER_UPLOAD_LINKS_REQUEST
                        + " object keys in the bucket the query names; none may be blank")
                .getItems()
                .minLength(1);
        schemas.get("UploadLinksRequest").setRequired(List.of("keys"));
        property(schemas, "RelayLinksBatchRequest", "objects")
                .minItems(1)
                .maxItems(S3Service.MAX_OBJECTS_PER_RELAY_LINKS_REQUEST)
                .description("1 to " + S3Service.MAX_OBJECTS_PER_RELAY_LINKS_REQUEST
                        + " objects, read from the source bucket and written to the destination bucket the query"
                        + " names");
        schemas.get("RelayLinksBatchRequest").setRequired(List.of("objects"));
        property(schemas, "RelayedObject", "sourceKey").minLength(1);
        property(schemas, "RelayedObject", "key").minLength(1);
        schemas.get("RelayedObject").setRequired(List.of("key", "sourceKey"));
        property(schemas, "RelayLinksBatchDto", "relays").description("One relay per object, in the order sent");
        property(schemas, "RelayLinksBatchDto", "expiresInMinutes")
                .description("How long every link lasts at least: the shorter of the source GET and the destination"
                        + " PUT, capped for a share recipient");
        property(schemas, "UploadLinksDto", "links").description("One link per key, in the order the keys were sent");
        property(schemas, "UploadLinksDto", "expiresInMinutes")
                .description("How long every link lasts from when it was signed; a share recipient's is capped");
        property(schemas, "UploadLink", "url").description("Presigned S3 URL: PUT the file's bytes to it");
        property(schemas, "CompleteMultipartUploadRequest", "parts")
                .minItems(1)
                .maxItems(MultipartRules.MAX_PART_NUMBER)
                .description("Every uploaded part, each number once, in any order");
        schemas.get("CompleteMultipartUploadRequest").setRequired(List.of("parts"));
        property(schemas, "Part", "partNumber").minimum(BigDecimal.ONE).maximum(maxPart);
        property(schemas, "Part", "eTag").description("The ETag header the part's PUT answered with");
        schemas.get("Part").setRequired(List.of("eTag", "partNumber"));

        nullable(
                schemas,
                "ListPageDto",
                "nextContinuationToken",
                "Pass back as continuationToken for the next page; null on the last");
        schemas.get("ListPageDto").setRequired(List.of("items", "nextContinuationToken"));

        schemas.get("S3ObjectBrief")
                .description("A file, or a folder row: a key ending in / with null size and lastModified");
        nullable(schemas, "S3ObjectBrief", "size", "Bytes; null on a folder row");
        nullable(schemas, "S3ObjectBrief", "lastModified", "Null on a folder row");
        nullable(
                schemas,
                "S3ObjectBrief",
                "permission",
                "FULL on the caller's own connection, the granted level on a shared one, null on a folder they"
                        + " may only browse through");

        schemas.get("WrittenObjectDto")
                .description("What a write through the backend made: the S3ObjectBrief fields and the new revision's"
                        + " ETag");
        nullable(
                schemas,
                "WrittenObjectDto",
                "permission",
                "FULL on the caller's own connection, the granted level on a shared one");
        nullable(
                schemas,
                "WrittenObjectDto",
                "etag",
                "The ETag the provider gave the object written, quotes included; send it as If-Match on the next"
                        + " write. Null when the provider sent none");
        nullable(
                schemas,
                "WrittenObjectDto",
                "ifMatchCheck",
                "How the write's If-Match was held: CHECKED_BY_PROVIDER, or CHECKED_BEFORE_WRITE where the provider"
                        + " is not known to honour it, so the revision was compared just before the write and a change"
                        + " made while the write ran is overwritten. Null for a write without If-Match");

        nullable(
                schemas,
                "BucketSizeChunkDto",
                "nextToken",
                "Pass back as continuationToken; null when the count is done");
        property(schemas, "BucketSizeChunkDto", "restarted")
                .description("The token was refused and the count began again: drop what was accumulated");
        property(schemas, "UnfinishedUploadDto", "initiated")
                .description("ISO 8601 instant, or the empty string when the provider sent none");

        for (String verdict : List.of("listing", "objects")) {
            ((Schema<String>) property(schemas, "BucketExposureDto", verdict))
                    .setEnum(List.of("public", "private", "unknown"));
        }
        property(schemas, "BucketExposureDto", "listingReason").description("Present only when listing is unknown");
        property(schemas, "BucketExposureDto", "objectsReason").description("Present only when objects is unknown");
        property(schemas, "BucketExposureDto", "probedKey").description("Absent when the bucket held nothing to probe");
        schemas.get("BucketExposureDto").setRequired(List.of("bucket", "listing", "objects", "checkedAt"));

        property(schemas, "ObjectMetadataDto", "metadata")
                .description("The provider's system headers (Content-Type, Last-Modified, ...); values are"
                        + " strings, numbers or dates as the provider sent them. Ignored on a write.");
        property(schemas, "ObjectMetadataDto", "userMetadata").description("x-amz-meta-* pairs, without the prefix");

        // springdoc writes CodedErrorResponse out in full rather than as ErrorResponse plus a field.
        for (String name : List.of("ErrorResponse", "CodedErrorResponse")) {
            nullable(schemas, name, "exception", "Always null on these routes");
            nullable(schemas, name, "connectionId", "Null on every storage failure; set on SecretKeyUnreadable");
            nullable(schemas, name, "regionMismatch", "Set only on WrongRegion");
            nullable(
                    schemas,
                    name,
                    "provider",
                    "What the storage provider answered, in its own words; set whenever it answered with an error");
            property(schemas, name, "fieldErrors")
                    .description("Branch on errorCode. Empty only when the provider answered without a code");
        }
        schemas.get("ErrorResponse").description("The app's error body, as StorageExceptionAdvice writes it");
        schemas.get("CodedErrorResponse")
                .description(
                        "ErrorResponse with the code at the top level too: RefusalAdvice's 409 for an unreadable secret key");
        property(schemas, "CodedErrorResponse", "errorCode").description("SecretKeyUnreadable");

        nullable(
                schemas,
                "FieldError",
                "field",
                "region on WrongRegion, serviceEndpoint when the storage never answered, secretKey on"
                        + " SecretKeyUnreadable, null on the provider's own code");
        property(schemas, "FieldError", "errorCode")
                .description("WrongRegion (422); UnknownHost, StorageTlsFailed or StorageUnreachable (502);"
                        + " SecretKeyUnreadable (409); otherwise the provider's own code, such as AccessDenied,"
                        + " NoSuchKey or SlowDown");

        property(schemas, "ProviderErrorDto", "status").description("The provider's HTTP status");
        nullable(schemas, "ProviderErrorDto", "message", "The provider's own text, without the SDK's suffix");
        schemas.get("ProviderErrorDto").setRequired(List.of("status", "message"));

        property(schemas, "MultipartUploadErrorResponse", "s3ErrorCode")
                .description("400: NoSuchBucket, NoSuchUpload, or on completion InvalidPart, InvalidPartOrder,"
                        + " EntityTooSmall; 403: AccessDenied; 501: NotImplemented");

        property(schemas, "ObjectVersionPageDto", "folders")
                .description("With prefix and delimiter: the folders one level down on this page, each a full"
                        + " prefix ending in the delimiter, such as a deleted folder's. Empty otherwise");
        nullable(schemas, "ObjectVersionPageDto", "nextKeyMarker", "Pass back as keyMarker; null on the last page");
        nullable(
                schemas,
                "ObjectVersionPageDto",
                "nextVersionIdMarker",
                "Pass back as versionIdMarker; null on the last page");
    }

    @SuppressWarnings("rawtypes")
    private static Schema<?> property(Map<String, Schema> schemas, String schema, String property) {
        Schema<?> found = (Schema<?>) schemas.get(schema).getProperties().get(property);
        if (found == null) {
            throw new IllegalStateException(schema + " has no " + property);
        }
        return found;
    }

    /** A {@code $ref} becomes a one-of with null; anything else gets null in its types and enum. */
    @SuppressWarnings({"rawtypes", "unchecked"})
    private static void nullable(Map<String, Schema> schemas, String owner, String name, String description) {
        Schema<?> schema = property(schemas, owner, name);
        if (schema.get$ref() != null) {
            schema = new Schema<>().oneOf(List.of(new Schema<>().$ref(schema.get$ref()), typed("null")));
            schemas.get(owner).getProperties().put(name, schema);
        } else {
            if (schema.getTypes() == null || schema.getTypes().isEmpty()) {
                throw new IllegalStateException(owner + "." + name + " has no type");
            }
            schema.addType("null");
            if (schema.getEnum() != null) {
                List<Object> values = new ArrayList<>(schema.getEnum());
                values.add(null);
                ((Schema<Object>) schema).setEnum(values);
            }
        }
        schema.setDescription(description);
    }

    private static void addErrorResponses(Components components) {
        components.addResponses(
                "BadRequest",
                response("A missing or malformed parameter, a blank bucket, or a refused value", "BootErrorBody"));
        components.addResponses("Unauthorized", new ApiResponse().description("No session and no valid token"));
        components.addResponses(
                "Forbidden",
                response(
                        "The provider refused (AccessDenied), or the path is outside the caller's scope or grant",
                        "ErrorResponse",
                        "BootErrorBody"));
        components.addResponses(
                "NotFound",
                response(
                        "The provider answered 404 (NoSuchKey, NoSuchBucket), or the connection is not the"
                                + " caller's: a missing and another user's id answer alike",
                        "ErrorResponse",
                        "BootErrorBody"));
        components.addResponses(
                "OwnedConnectionNotFound",
                response(
                        "No such connection among the caller's own; one shared with them answers the same",
                        "BootErrorBody"));

        ApiResponse unreadable =
                response("The stored secret key will not decrypt; only the user can re-enter it", "CodedErrorResponse");
        Map<String, Object> unreadableBody = error(
                409,
                "The stored secret key for this connection could not be read. Please re-enter it.",
                "secretKey",
                "SecretKeyUnreadable",
                null);
        unreadableBody.put("connectionId", "3f2a1c9e-7b4d-4e8a-9c1f-2d5b6a7e8f90");
        unreadableBody.put("errorCode", "SecretKeyUnreadable");
        example(unreadable, "SecretKeyUnreadable", unreadableBody);
        components.addResponses("SecretKeyUnreadable", unreadable);

        ApiResponse refused = response(
                "The provider refused with a 4xx other than 403, 404 and 429, or 501 (not supported, so retrying"
                        + " cannot help), a 412 included when the call sent no If-Match; or the signing region is"
                        + " wrong (WrongRegion)",
                "ErrorResponse");
        example(
                refused,
                "ProviderRefused",
                error(
                        422,
                        "The storage provider refused this request.",
                        null,
                        "InvalidRequest",
                        Map.of("status", 400, "message", "The provider's own sentence")));
        Map<String, Object> wrongRegion = error(
                422, "The storage expects requests signed for region 'eu-west-1'.", "region", "WrongRegion", null);
        wrongRegion.put("regionMismatch", Map.of("signedRegion", "us-east-1", "expectedRegion", "eu-west-1"));
        example(refused, "WrongRegion", wrongRegion);
        components.addResponses("ProviderRefused", refused);

        ApiResponse conflict = response(
                "The object is no longer the revision If-Match named, so nothing was written: read it again before"
                        + " writing. Also AWS's 409 ConditionalRequestConflict, another conditional write under way",
                "ErrorResponse");
        example(
                conflict,
                "WriteConflict",
                error(
                        412,
                        "The object changed since it was read.",
                        null,
                        "WriteConflict",
                        Map.of(
                                "status",
                                412,
                                "message",
                                "At least one of the pre-conditions you specified did not hold")));
        components.addResponses("WriteConflict", conflict);

        components.addResponses(
                "FileTooLarge", response("The file is over 20 MB, so nothing was written", "BootErrorBody"));

        ApiResponse throttled = response("The provider answered 429; retry later", "ErrorResponse");
        example(
                throttled,
                "SlowDown",
                error(
                        429,
                        "The storage provider refused this request.",
                        null,
                        "SlowDown",
                        Map.of("status", 429, "message", "Please reduce your request rate.")));
        components.addResponses("ProviderThrottled", throttled);

        ApiResponse noAnswer = response(
                "The provider failed (its own 5xx, with provider set) or never answered (UnknownHost,"
                        + " StorageTlsFailed, StorageUnreachable on field serviceEndpoint)",
                "ErrorResponse");
        example(
                noAnswer,
                "ProviderFailed",
                error(
                        502,
                        "The storage provider failed to answer this request.",
                        null,
                        "InternalError",
                        Map.of("status", 500, "message", "We encountered an internal error. Please try again.")));
        Map.of(
                        "UnknownHost", "The storage address could not be found.",
                        "StorageTlsFailed", "The storage's certificate was not accepted.",
                        "StorageUnreachable", "The storage provider could not be reached.")
                .forEach(
                        (code, message) -> example(noAnswer, code, error(502, message, "serviceEndpoint", code, null)));
        components.addResponses("NoAnswer", noAnswer);
        components.addResponses(
                "StorageFailed",
                response("A storage failure that is neither a provider answer nor a network one", "ErrorResponse"));

        components.addResponses(
                "MaintenanceBadRequest",
                response(
                        "NoSuchBucket or NoSuchUpload (MultipartUploadErrorResponse), or a malformed parameter",
                        "MultipartUploadErrorResponse",
                        "BootErrorBody"));
        components.addResponses(
                "MaintenanceForbidden",
                response(
                        "AccessDenied (MultipartUploadErrorResponse); another provider 403, such as"
                                + " InvalidAccessKeyId for bad keys or a refused key trade (ErrorResponse, with"
                                + " provider {status, message}); or the path is outside the caller's scope",
                        "MultipartUploadErrorResponse",
                        "ErrorResponse",
                        "BootErrorBody"));
        components.addResponses(
                "MaintenanceNotImplemented",
                response("This provider does not implement the operation", "MultipartUploadErrorResponse"));
        components.addResponses(
                "CompletionRefused",
                response(
                        "A part the provider refused (InvalidPart, EntityTooSmall, ...), or a malformed manifest",
                        "MultipartUploadErrorResponse",
                        "BootErrorBody"));
        components.addResponses(
                "MetricsForbidden",
                response("These credentials cannot read CloudWatch for this bucket", "BucketMetricsErrorResponse"));
        components.addResponses(
                "MetricsConflict",
                response(
                        "CloudWatch has no figure for this bucket in its region (BucketMetricsErrorResponse), or"
                                + " the stored secret key will not decrypt (CodedErrorResponse, SecretKeyUnreadable)",
                        "BucketMetricsErrorResponse",
                        "CodedErrorResponse"));
        components.addResponses(
                "MetricsNotImplemented",
                response("Not an AWS connection, or no region to ask", "BucketMetricsErrorResponse"));
    }

    private static Schema<Object> typed(String type) {
        return new Schema<>().types(Set.of(type));
    }

    @SuppressWarnings("rawtypes")
    private static ApiResponse response(String description, String... schemas) {
        Schema<?> schema = schemas.length == 1
                ? new Schema<>().$ref(SCHEMAS + schemas[0])
                : new Schema<>()
                        .oneOf(Arrays.stream(schemas)
                                .map(name -> (Schema) new Schema<>().$ref(SCHEMAS + name))
                                .toList());
        return new ApiResponse()
                .description(description)
                .content(new Content().addMediaType(JSON, new MediaType().schema(schema)));
    }

    private static void example(ApiResponse response, String name, Map<String, Object> value) {
        response.getContent().get(JSON).addExamples(name, new Example().value(value));
    }

    private static Map<String, Object> error(
            int status, String message, String field, String errorCode, Map<String, Object> provider) {
        Map<String, Object> fieldError = new LinkedHashMap<>();
        fieldError.put("field", field);
        fieldError.put("errorCode", errorCode);
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("httpStatus", status);
        body.put("exception", null);
        body.put("message", message);
        body.put("connectionId", null);
        body.put("regionMismatch", null);
        body.put("provider", provider);
        body.put("fieldErrors", List.of(fieldError));
        return body;
    }
}
