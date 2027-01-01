package com.streamvessel.be.mcp.tool;

import com.streamvessel.be.mcp.McpCallContext;
import com.streamvessel.be.mcp.McpProperties;
import com.streamvessel.be.mcp.McpStorageErrors;
import com.streamvessel.be.mcp.McpToolException;
import com.streamvessel.be.mcp.ToolCaller;
import com.streamvessel.be.mcp.dto.McpAbortOutcome;
import com.streamvessel.be.mcp.dto.McpAbortOutcomes;
import com.streamvessel.be.mcp.dto.McpCompletedPart;
import com.streamvessel.be.mcp.dto.McpMultipartUpload;
import com.streamvessel.be.mcp.dto.McpObjectBrief;
import com.streamvessel.be.mcp.dto.McpUnfinishedUpload;
import com.streamvessel.be.mcp.dto.McpUnfinishedUploads;
import com.streamvessel.be.mcp.dto.McpUploadPart;
import com.streamvessel.be.mcp.dto.McpUploadParts;
import com.streamvessel.be.mcp.dto.McpUploadRef;
import com.streamvessel.be.service.ConnectorGuard;
import com.streamvessel.be.service.S3Service;
import com.streamvessel.be.service.share.ConnectionAccess;
import com.streamvessel.be.service.storage.FileOperation;
import com.streamvessel.be.service.storage.MultipartPart;
import com.streamvessel.be.service.storage.MultipartRules;
import com.streamvessel.be.service.storage.MultipartUploadPage;
import com.streamvessel.be.service.storage.MultipartUploadSummary;
import com.streamvessel.be.service.storage.ObjectAttributes;
import com.streamvessel.be.service.storage.ScopeDeniedException;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StorageGateway;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import lombok.extern.slf4j.Slf4j;
import org.springframework.ai.mcp.annotation.McpTool;
import org.springframework.ai.mcp.annotation.McpToolParam;
import org.springframework.stereotype.Component;

/**
 * Uploading an object too big for one PUT. S3 refuses a single PUT over 5 GiB, so without these an
 * agent holding a large file cannot put it in a bucket at all — {@code create_upload_link} presigns
 * exactly one PUT.
 *
 * The server never handles a part's bytes. It opens the upload, presigns the part URLs, and
 * assembles what the caller reports back — the same division the web app uses, and the reason a
 * 5 GiB upload does not pass through this process.
 *
 * Part URLs are capped like every other presign here rather than at the REST path's twelve hours. A
 * part URL is an unauthenticated write to the user's bucket that lands in a model's context and its
 * host's chat log; an expired one costs another presign, never a re-upload of what already landed.
 */
@Slf4j
@Component
public class McpMultipartTools {

    private final McpCallContext callContext;
    private final S3Service s3Service;
    private final McpProperties.Link link;
    private final int maxPartsPerCall;
    private final int maxUploadsListed;
    private final int maxAbortsPerCall;
    private final Clock clock;

    /** Uploads started inside this window are refused by abort_unfinished_uploads unless the caller
     *  says includeRecent: one of them may be a transfer still running somewhere. */
    private static final Duration RECENT_UPLOAD_WINDOW = Duration.ofHours(24);

    /** Page asked for when looking one upload up by its exact key. The exact key sorts before every
     *  longer key sharing it as a prefix, so only more than this many uploads open at one key can
     *  push the entry off the first page. */
    private static final int LOOKUP_PAGE = 1000;

    private static final String NOT_OPEN_AT_KEY = "No upload is open at that key. It may already be gone - or "
            + "the key or the uploadId may not be the ones it was opened with, in which case that upload is "
            + "still open and still billing its parts.";

    private static final long AZURE_MAXIMUM_PART_BYTES = 4000L * 1024 * 1024;

    private static final String AZURE_DROPS_PARTS = "Azure removes the parts of an upload that is never completed "
            + "by itself, about a week after the last one.";

    private static final String AZURE_LISTS_NO_UPLOADS = "This is an Azure connection, and Azure does not list "
            + "unfinished uploads, so none can be found or discarded here; retrying will not help. "
            + AZURE_DROPS_PARTS;

    public McpMultipartTools(McpCallContext callContext, S3Service s3Service, McpProperties properties, Clock clock) {
        this.callContext = callContext;
        this.s3Service = s3Service;
        this.link = properties.link();
        this.maxPartsPerCall = properties.multipart().maxPartsPerCall();
        this.maxUploadsListed = properties.multipart().maxUploadsListed();
        this.maxAbortsPerCall = properties.multipart().maxAbortsPerCall();
        this.clock = clock;
    }

    @McpTool(
            name = "start_multipart_upload",
            description = "Opens a multipart upload for a file too big for one PUT (storage refuses "
                    + "a single PUT over about 5 GiB), or for one whose userMetadata create_upload_link refuses "
                    + "as too large. Returns an uploadId; nothing appears at the key until "
                    + "complete_multipart_upload runs, and the parts are billed until it does - so "
                    + "call abort_multipart_upload if you give up. Then: presign_upload_parts for "
                    + "URLs, PUT each part yourself keeping the ETag each returns, and complete with "
                    + "those ETags.",
            annotations =
                    @McpTool.McpAnnotations(
                            title = "Start a large upload",
                            readOnlyHint = false,
                            destructiveHint = true,
                            openWorldHint = false))
    public McpMultipartUpload startMultipartUpload(
            @McpToolParam(description = "Connection id from list_connections.") UUID connectionId,
            @McpToolParam(description = "Bucket name.") String bucket,
            @McpToolParam(description = "Full object key.") String key,
            @McpToolParam(description = McpObjectGuards.CONTENT_TYPE_OF_PARTS, required = false) String contentType,
            @McpToolParam(description = McpObjectGuards.CONTENT_ENCODING, required = false) String contentEncoding,
            @McpToolParam(description = McpObjectGuards.CONTENT_LANGUAGE, required = false) String contentLanguage,
            @McpToolParam(description = McpObjectGuards.CACHE_CONTROL, required = false) String cacheControl,
            @McpToolParam(description = McpObjectGuards.CONTENT_DISPOSITION, required = false)
                    String contentDisposition,
            @McpToolParam(description = McpObjectGuards.USER_METADATA, required = false)
                    Map<String, String> userMetadata,
            @McpToolParam(
                            description = "Allow this upload to replace an object already at the "
                                    + "key. Checked now and again at completion, which is when the replacement "
                                    + "actually happens.",
                            required = false)
                    Boolean overwrite) {
        return startMultipartUpload(
                callContext.caller(),
                connectionId,
                bucket,
                key,
                contentType,
                contentEncoding,
                contentLanguage,
                cacheControl,
                contentDisposition,
                userMetadata,
                overwrite);
    }

    /** {@link #startMultipartUpload} for a caller passed explicitly. */
    public McpMultipartUpload startMultipartUpload(
            ToolCaller caller,
            UUID connectionId,
            String bucket,
            String key,
            String contentType,
            String contentEncoding,
            String contentLanguage,
            String cacheControl,
            String contentDisposition,
            Map<String, String> userMetadata,
            Boolean overwrite) {
        Set<FileOperation> needed = McpObjectGuards.writing(Boolean.TRUE.equals(overwrite), FileOperation.WRITE);
        Long userId = callContext.requireOperations(caller, needed);
        ObjectAttributes attributes = McpObjectGuards.storedAttributes(
                contentType, contentEncoding, contentLanguage, cacheControl, contentDisposition, userMetadata);
        return McpStorageErrors.mapped(userId, connectionId, () -> {
            ConnectionAccess access = callContext.authorizeConnection(caller, needed, connectionId);
            StorageGateway gw = callContext.gatewayFor(caller, access, bucket);
            // At the start, not at completion: an upload opened against a key it may not replace
            // would bill for its parts until someone noticed. The window create_upload_link
            // documents applies here too - a key written between now and the complete is replaced.
            McpObjectGuards.requireRoomUnlessOverwriting(
                    s3Service, gw, bucket, key, overwrite, callContext.allows(caller, FileOperation.REPLACE));
            String uploadId = s3Service.createMultipartUpload(gw, bucket, key, attributes);
            return new McpMultipartUpload(
                    uploadId,
                    MultipartRules.MINIMUM_PART_BYTES,
                    MultipartRules.MAX_PART_NUMBER,
                    maxPartsPerCall,
                    startNote(key, ConnectorGuard.isAzure(access.connection())));
        });
    }

    @McpTool(
            name = "presign_upload_parts",
            description =
                    "Short-lived pre-signed PUT URLs for the part numbers given. Upload each "
                            + "part to its URL yourself and keep its ETag: the one listed beside the URL when "
                            + "there is one, else the one the response returns. Completing needs every one of "
                            + "them. Ask again for any URL that expires before you get to it; that costs nothing but the call, and parts already uploaded stay uploaded.",
            annotations =
                    @McpTool.McpAnnotations(
                            title = "Get upload part URLs",
                            readOnlyHint = false,
                            destructiveHint = true,
                            idempotentHint = true,
                            openWorldHint = false))
    public McpUploadParts presignUploadParts(
            @McpToolParam(description = "Connection id from list_connections.") UUID connectionId,
            @McpToolParam(description = "Bucket name.") String bucket,
            @McpToolParam(description = "Full object key.") String key,
            @McpToolParam(description = "uploadId from start_multipart_upload.") String uploadId,
            @McpToolParam(description = "Part numbers to presign, from 1 upwards, with no " + "repeats.")
                    List<Integer> partNumbers,
            @McpToolParam(
                            description = "How long the URLs stay valid, 1-60 minutes (default 15). "
                                    + "Values outside that range are clamped, and expiresInMinutes reports what they "
                                    + "actually got.",
                            required = false)
                    Integer expiresInMinutes) {
        return presignUploadParts(
                callContext.caller(), connectionId, bucket, key, uploadId, partNumbers, expiresInMinutes);
    }

    /** {@link #presignUploadParts} for a caller passed explicitly. */
    public McpUploadParts presignUploadParts(
            ToolCaller caller,
            UUID connectionId,
            String bucket,
            String key,
            String uploadId,
            List<Integer> partNumbers,
            Integer expiresInMinutes) {
        Long userId = callContext.requireOperations(caller, Set.of(FileOperation.WRITE));
        List<Integer> wanted = requirePresignableParts(partNumbers);
        requireUsableUploadId(uploadId);
        int minutes = link.clamp(expiresInMinutes);
        return McpStorageErrors.mapped(userId, connectionId, () -> {
            StorageGateway gw = callContext.authorize(caller, Set.of(FileOperation.WRITE), connectionId, bucket);
            int effective = gw.effectivePresignMinutes(minutes);
            List<McpUploadPart> parts =
                    s3Service.presignUploadParts(gw, bucket, key, uploadId, wanted, effective).stream()
                            .map(part -> new McpUploadPart(part.partNumber(), part.url(), part.eTag()))
                            .toList();
            return new McpUploadParts(
                    parts,
                    effective,
                    ("%d part URLs, valid for %d minutes. PUT each part's bytes to its URL and keep %s - "
                                    + "complete_multipart_upload needs the ETag of every part.")
                            .formatted(
                                    parts.size(),
                                    effective,
                                    parts.stream().anyMatch(part -> part.eTag() != null)
                                            ? "the eTag given beside it here (the response has none)"
                                            : "the ETag from the response header"));
        });
    }

    /**
     * Part sizing is the caller's decision and the ceilings bound it from both ends, so the note
     * gives both. At the 5 MiB floor the 10,000-part ceiling caps a file at about 48.8 GiB — a
     * caller that took the floor as advice and uploaded a 60 GB file would be refused at part
     * 10,001, having already paid to transfer 48.8 GiB of it.
     */
    private String startNote(String key, boolean azure) {
        return ("Upload opened for '%s'. Split the file into at most %d parts of %d to %d bytes "
                        + "each - only the last may be under the minimum - and number them from 1. Pick a "
                        + "part size from the file's own size: the smallest allowed part caps the whole "
                        + "upload at about %d GiB. Nothing is at the key yet. %s")
                .formatted(
                        key,
                        MultipartRules.MAX_PART_NUMBER,
                        MultipartRules.MINIMUM_PART_BYTES,
                        azure ? AZURE_MAXIMUM_PART_BYTES : MultipartRules.MAXIMUM_PART_BYTES,
                        MultipartRules.MINIMUM_PART_BYTES * MultipartRules.MAX_PART_NUMBER / (1024 * 1024 * 1024),
                        azure ? AZURE_DROPS_PARTS : "The parts are billed until you complete or abort.");
    }

    @McpTool(
            name = "complete_multipart_upload",
            description = "Assembles the uploaded parts into the object. Needs every part's number "
                    + "and its ETag, as presign_upload_parts or its PUT gave it. This is the point the object appears - and "
                    + "replaces anything already at the key, which cannot be undone. A part below "
                    + "the minimum size is refused here rather than at upload time.",
            annotations =
                    @McpTool.McpAnnotations(
                            title = "Finish a large upload",
                            readOnlyHint = false,
                            destructiveHint = true,
                            openWorldHint = false))
    public McpObjectBrief completeMultipartUpload(
            @McpToolParam(description = "Connection id from list_connections.") UUID connectionId,
            @McpToolParam(description = "Bucket name.") String bucket,
            @McpToolParam(description = "Full object key.") String key,
            @McpToolParam(description = "uploadId from start_multipart_upload.") String uploadId,
            @McpToolParam(description = "Every part uploaded, as partNumber and eTag.") List<McpCompletedPart> parts,
            @McpToolParam(description = "Allow this to replace an object already at the key.", required = false)
                    Boolean overwrite) {
        return completeMultipartUpload(callContext.caller(), connectionId, bucket, key, uploadId, parts, overwrite);
    }

    /** {@link #completeMultipartUpload} for a caller passed explicitly. */
    public McpObjectBrief completeMultipartUpload(
            ToolCaller caller,
            UUID connectionId,
            String bucket,
            String key,
            String uploadId,
            List<McpCompletedPart> parts,
            Boolean overwrite) {
        Set<FileOperation> needed = McpObjectGuards.writing(Boolean.TRUE.equals(overwrite), FileOperation.WRITE);
        Long userId = callContext.requireOperations(caller, needed);
        List<MultipartPart> uploaded = requireCompletableParts(parts);
        requireUsableUploadId(uploadId);
        return McpStorageErrors.mapped(userId, connectionId, () -> {
            StorageGateway gw = callContext.authorize(caller, needed, connectionId, bucket);
            requireRoomToLand(caller, gw, bucket, key, uploadId, uploaded, overwrite);
            return McpObjectGuards.toBrief(s3Service.completeMultipartUpload(gw, bucket, key, uploadId, uploaded));
        });
    }

    @McpTool(
            name = "list_multipart_uploads",
            description = "Uploads that were started and never finished. Their parts are stored "
                    + "and billed until something removes them, and the uploadId here is the only "
                    + "way to abort one - so this is where to look if an upload was interrupted or "
                    + "its id was lost. Listed in key order, not by date; narrow the prefix if the "
                    + "answer says there are more. olderThanDays keeps only uploads at least that "
                    + "many days old, which is how to find abandoned ones; it filters the page the "
                    + "provider returned, so a truncated answer can still hide older uploads past "
                    + "its boundary. S3 connections only.",
            annotations =
                    @McpTool.McpAnnotations(
                            title = "List unfinished uploads",
                            readOnlyHint = true,
                            destructiveHint = false,
                            openWorldHint = false))
    public McpUnfinishedUploads listMultipartUploads(
            @McpToolParam(description = "Connection id from list_connections.") UUID connectionId,
            @McpToolParam(description = "Bucket name.") String bucket,
            @McpToolParam(description = "Key prefix to look under. Empty covers the whole bucket.", required = false)
                    String prefix,
            @McpToolParam(
                            description = "Keep only uploads started at least this many days ago. 0 keeps every "
                                    + "dated upload; one with no start time is left out of a filtered answer.",
                            required = false)
                    Integer olderThanDays) {
        return listMultipartUploads(callContext.caller(), connectionId, bucket, prefix, olderThanDays);
    }

    /** {@link #listMultipartUploads} for a caller passed explicitly. */
    public McpUnfinishedUploads listMultipartUploads(
            ToolCaller caller, UUID connectionId, String bucket, String prefix, Integer olderThanDays) {
        Long userId = callContext.requireOperations(caller, Set.of(FileOperation.WRITE));
        String under = prefix == null ? "" : prefix;
        if (olderThanDays != null && olderThanDays < 0) {
            throw new McpToolException("olderThanDays must be 0 or more: it is a minimum age in days.");
        }
        return McpStorageErrors.mapped(userId, connectionId, () -> {
            StorageGateway gw = gatewayThatListsUploads(caller, connectionId, bucket);
            MultipartUploadPage page = gw.listMultipartUploads(bucket, under, maxUploadsListed);
            Instant now = clock.instant();
            List<McpUnfinishedUpload> onPage = page.uploads().stream()
                    .map(upload -> toUnfinished(upload, now))
                    .toList();
            List<McpUnfinishedUpload> listed = olderThanDays == null
                    ? onPage
                    : onPage.stream()
                            .filter(upload -> upload.ageDays() != null && upload.ageDays() >= olderThanDays)
                            .toList();
            String note = unfinishedNote(onPage.size(), page.truncated(), under)
                    + filterNote(olderThanDays, onPage.size() - listed.size(), listed.size(), page.truncated());
            return new McpUnfinishedUploads(listed, page.truncated(), note);
        });
    }

    private static McpUnfinishedUpload toUnfinished(MultipartUploadSummary upload, Instant now) {
        Instant started = McpObjectTools.toInstant(upload.initiatedAt());
        if (started == null) {
            return new McpUnfinishedUpload(upload.key(), upload.uploadId(), null, null);
        }
        long ageDays = Math.max(0L, Duration.between(started, now).toDays());
        return new McpUnfinishedUpload(upload.key(), upload.uploadId(), started, ageDays);
    }

    /** Appended to the listing note when a filter was asked for; the empty string otherwise. */
    private static String filterNote(Integer olderThanDays, int removed, int kept, boolean truncated) {
        if (olderThanDays == null) {
            return "";
        }
        StringBuilder note = new StringBuilder(
                (" The olderThanDays=%d filter left out %d upload(s) on this page that are younger, or "
                                + "have no start time.")
                        .formatted(olderThanDays, removed));
        if (truncated) {
            note.append(" The provider lists by key, not by date, so older uploads may sit past this page's "
                    + "boundary; narrow the prefix to reach them.");
        }
        if (kept == 0) {
            note.append(" An empty filtered answer does not mean nothing old is open.");
        }
        return note.toString();
    }

    /** How an unfinished upload stops being billed, in the note list_multipart_uploads answers. */
    public static final String UNFINISHED_REMEDY =
            "until you finish it with complete_multipart_upload or discard it with abort_multipart_upload.";

    /** The start of the refusal for an uploadId that cannot be one. */
    public static final String UPLOAD_ID_REFUSAL = "Give the uploadId start_multipart_upload returned: ";

    /** Never claims nothing is open: rows the caller cannot reach are filtered out, and this
     *  text is relayed to the user verbatim. */
    private String unfinishedNote(int listed, boolean truncated, String prefix) {
        String where = prefix.isEmpty() ? "this bucket" : "'" + prefix + "'";
        if (listed == 0) {
            return ("No unfinished uploads under %s that this connection can discard. One it may "
                            + "only read, or one outside what it reaches, is not listed here.")
                    .formatted(where);
        }
        return ("%d unfinished upload(s) under %s. Each is holding its parts, and they are billed " + UNFINISHED_REMEDY
                        + "%s")
                .formatted(
                        listed,
                        where,
                        truncated
                                ? " More are open than this answer carries, and they are listed by key "
                                        + "rather than by date - narrow the prefix to reach the rest."
                                : "");
    }

    @McpTool(
            name = "abort_multipart_upload",
            description = "Discards an upload and the parts already sent, which are billed until "
                    + "they are removed. Cannot touch an object that already exists at the key: "
                    + "until a complete runs, an upload holds nothing but its own parts. Already "
                    + "gone counts as success.",
            annotations =
                    @McpTool.McpAnnotations(
                            title = "Cancel a large upload",
                            readOnlyHint = false,
                            destructiveHint = true,
                            idempotentHint = true,
                            openWorldHint = false))
    public String abortMultipartUpload(
            @McpToolParam(description = "Connection id from list_connections.") UUID connectionId,
            @McpToolParam(description = "Bucket name.") String bucket,
            @McpToolParam(description = "Full object key.") String key,
            @McpToolParam(description = "uploadId from start_multipart_upload.") String uploadId) {
        return abortMultipartUpload(callContext.caller(), connectionId, bucket, key, uploadId);
    }

    /** {@link #abortMultipartUpload} for a caller passed explicitly. */
    public String abortMultipartUpload(
            ToolCaller caller, UUID connectionId, String bucket, String key, String uploadId) {
        Long userId = callContext.requireOperations(caller, Set.of(FileOperation.WRITE));
        requireUsableUploadId(uploadId);
        return McpStorageErrors.mapped(userId, connectionId, () -> {
            ConnectionAccess access =
                    callContext.authorizeConnection(caller, Set.of(FileOperation.WRITE), connectionId);
            StorageGateway gw = callContext.gatewayFor(caller, access, bucket);
            // Reported, not swallowed: a mistyped key or a truncated uploadId answers the same
            // way as "already gone", and a caller told "discarded" stops looking for the real one.
            if (!s3Service.abortMultipartUploadIfPresent(gw, bucket, key, uploadId)) {
                throw new McpToolException(("No upload %s is open at '%s' in '%s', so nothing was "
                                + "discarded. It may already be gone - or the key or the uploadId may not "
                                + "be the ones it was opened with, in which case that upload is still open "
                                + "and still billing its parts.")
                        .formatted(uploadId, key, bucket));
            }
            if (ConnectorGuard.isAzure(access.connection())) {
                return "There is nothing to discard on Azure. %s If this upload was completed, its file is at '%s' and stays."
                        .formatted(AZURE_DROPS_PARTS, key);
            }
            return "Upload %s discarded. Nothing was written to '%s'.".formatted(uploadId, key);
        });
    }

    private StorageGateway gatewayThatListsUploads(ToolCaller caller, UUID connectionId, String bucket) {
        ConnectionAccess access = callContext.authorizeConnection(caller, Set.of(FileOperation.WRITE), connectionId);
        if (ConnectorGuard.isAzure(access.connection())) {
            throw new McpToolException(AZURE_LISTS_NO_UPLOADS);
        }
        return callContext.gatewayFor(caller, access, bucket);
    }

    @McpTool(
            name = "abort_unfinished_uploads",
            description = "Discards a list of unfinished uploads and the parts each holds, which "
                    + "are billed until then. Name each one by the key and uploadId "
                    + "list_multipart_uploads reported, and show the user that list first. An "
                    + "upload started in the last 24 hours is refused, not discarded, unless "
                    + "includeRecent is true - it may be a transfer still running. Each distinct "
                    + "entry gets its own outcome; one that is not open at that key is reported as failed and "
                    + "left alone, because a wrong id must not read as done. Cannot touch an object "
                    + "that already exists at a key. S3 connections only.",
            annotations =
                    @McpTool.McpAnnotations(
                            title = "Cancel unfinished uploads",
                            readOnlyHint = false,
                            destructiveHint = true,
                            idempotentHint = false,
                            openWorldHint = false))
    public McpAbortOutcomes abortUnfinishedUploads(
            @McpToolParam(description = "Connection id from list_connections.") UUID connectionId,
            @McpToolParam(description = "Bucket name.") String bucket,
            @McpToolParam(description = "Uploads to discard: key and uploadId as list_multipart_uploads gave them.")
                    List<McpUploadRef> uploads,
            @McpToolParam(
                            description = "Also discard uploads started in the last 24 hours. Default false.",
                            required = false)
                    Boolean includeRecent) {
        return abortUnfinishedUploads(callContext.caller(), connectionId, bucket, uploads, includeRecent);
    }

    /** {@link #abortUnfinishedUploads} for a caller passed explicitly. */
    public McpAbortOutcomes abortUnfinishedUploads(
            ToolCaller caller, UUID connectionId, String bucket, List<McpUploadRef> uploads, Boolean includeRecent) {
        Long userId = callContext.requireOperations(caller, Set.of(FileOperation.WRITE));
        List<McpUploadRef> wanted = requireAbortableEntries(uploads);
        boolean recentToo = Boolean.TRUE.equals(includeRecent);
        return McpStorageErrors.mapped(userId, connectionId, () -> {
            StorageGateway gw = gatewayThatListsUploads(caller, connectionId, bucket);
            Instant now = clock.instant();
            List<McpAbortOutcome> outcomes = new ArrayList<>(wanted.size());
            for (McpUploadRef ref : wanted) {
                outcomes.add(abortOne(gw, connectionId, bucket, ref, recentToo, now));
            }
            return summarise(outcomes);
        });
    }

    /** Refused whole, before any abort runs: an entry the tool cannot address must not be found out
     *  about after its neighbours are gone. */
    private List<McpUploadRef> requireAbortableEntries(List<McpUploadRef> uploads) {
        if (uploads == null || uploads.isEmpty()) {
            throw new McpToolException("Name at least one upload to discard: its key and uploadId, as "
                    + "list_multipart_uploads reported them.");
        }
        if (uploads.size() > maxAbortsPerCall) {
            throw new McpToolException(("%d uploads is more than one call takes - at most %d. Discard them in "
                            + "batches; each call reports one outcome per upload.")
                    .formatted(uploads.size(), maxAbortsPerCall));
        }
        for (McpUploadRef ref : uploads) {
            if (ref == null || isBlank(ref.key()) || isBlank(ref.uploadId())) {
                throw new McpToolException("Every entry needs a key and an uploadId, as list_multipart_uploads "
                        + "reported them. Nothing was discarded.");
            }
        }
        return uploads.stream().distinct().toList();
    }

    private static boolean isBlank(String value) {
        return value == null || value.isBlank();
    }

    /** Both halves, because a key with several open uploads is exactly the case the uploadId is for. */
    private static boolean names(McpUploadRef ref, MultipartUploadSummary upload) {
        return ref.key().equals(upload.key()) && ref.uploadId().equals(upload.uploadId());
    }

    /**
     * Looked up through the gateway, as the listing tool does and not through the service's HTTP
     * mapping, under the exact key as prefix: the exact key sorts first among the keys that share
     * it. Every failure stays on its own entry so the batch continues.
     */
    private McpAbortOutcome abortOne(
            StorageGateway gw, UUID connectionId, String bucket, McpUploadRef ref, boolean recentToo, Instant now) {
        try {
            Optional<MultipartUploadSummary> open =
                    gw.listMultipartUploads(bucket, ref.key(), LOOKUP_PAGE).uploads().stream()
                            .filter(upload -> names(ref, upload))
                            .findFirst();
            if (open.isEmpty()) {
                return new McpAbortOutcome(ref.key(), ref.uploadId(), McpAbortOutcome.FAILED, NOT_OPEN_AT_KEY);
            }
            Instant started = McpObjectTools.toInstant(open.get().initiatedAt());
            Duration age = started == null ? null : Duration.between(started, now);
            boolean recent = age == null || age.compareTo(RECENT_UPLOAD_WINDOW) < 0;
            if (recent && !recentToo) {
                return new McpAbortOutcome(ref.key(), ref.uploadId(), McpAbortOutcome.REFUSED, "recent");
            }
            if (!s3Service.abortMultipartUploadIfPresent(gw, bucket, ref.key(), ref.uploadId())) {
                return new McpAbortOutcome(
                        ref.key(), ref.uploadId(), McpAbortOutcome.FAILED, "no longer open at that key");
            }
            return new McpAbortOutcome(ref.key(), ref.uploadId(), McpAbortOutcome.ABORTED, null);
        } catch (StorageException | ScopeDeniedException e) {
            log.warn(
                    "MCP batch abort failed for one entry (connectionId={}, key={}): {}",
                    connectionId,
                    ref.key(),
                    McpStorageErrors.logDetail(e));
            return new McpAbortOutcome(
                    ref.key(), ref.uploadId(), McpAbortOutcome.FAILED, McpStorageErrors.describeRunFailure(e));
        }
    }

    private static McpAbortOutcomes summarise(List<McpAbortOutcome> outcomes) {
        int aborted = 0;
        int refused = 0;
        int failed = 0;
        for (McpAbortOutcome outcome : outcomes) {
            switch (outcome.status()) {
                case McpAbortOutcome.ABORTED -> aborted++;
                case McpAbortOutcome.REFUSED -> refused++;
                default -> failed++;
            }
        }
        StringBuilder note = new StringBuilder(
                aborted == 0
                        ? "Nothing was discarded."
                        : "%d upload(s) discarded; their parts are no longer billed.".formatted(aborted));
        if (refused > 0) {
            note.append((" %d refused because they started in the last 24 hours and may still be running; pass "
                            + "includeRecent=true to discard those too, after showing the user.")
                    .formatted(refused));
        }
        if (failed > 0) {
            note.append((" %d could not be discarded; each carries its reason, and unless it says the upload was "
                            + "already gone, that upload is still open and billing its parts.")
                    .formatted(failed));
        }
        return new McpAbortOutcomes(outcomes, aborted, refused, failed, note.toString());
    }

    /**
     * An object that is this upload's own result is a lost answer, not a replacement, so it goes
     * through without overwrite. Checked here and not only at the start: the key can be written in
     * the hours between.
     */
    private void requireRoomToLand(
            ToolCaller caller,
            StorageGateway gw,
            String bucket,
            String key,
            String uploadId,
            List<MultipartPart> parts,
            Boolean overwrite) {
        // Without Replace and delete the gateway checks the name itself at completion, and lets this
        // upload's own result through.
        if (!callContext.allows(caller, FileOperation.REPLACE)
                || Boolean.TRUE.equals(overwrite)
                || !s3Service.doesObjectExist(gw, bucket, key)) {
            return;
        }
        if (gw.isResultOf(bucket, key, uploadId, parts)) {
            return;
        }
        throw new McpToolException(("'%s' already exists and is not this upload's own result. Pass "
                        + "overwrite=true to replace it - this cannot be undone.")
                .formatted(key));
    }

    /** Blank reaches the provider only after a window of useless URLs has been signed, and its
     *  refusal there is a 400 the model is told nothing about. */
    private static void requireUsableUploadId(String uploadId) {
        MultipartRules.uploadIdViolation(uploadId).ifPresent(detail -> {
            throw new McpToolException(UPLOAD_ID_REFUSAL + detail + ".");
        });
    }

    /**
     * Refused rather than trimmed: a caller handed URLs for a different set of parts than it asked
     * for would upload against numbers it never planned, and find out at completion.
     */
    private List<Integer> requirePresignableParts(List<Integer> partNumbers) {
        // The tool's own ceiling first, because its reason is different: the others are S3's rules,
        // this one is what a model can afford to read in one answer.
        if (partNumbers != null && partNumbers.size() > maxPartsPerCall) {
            throw new McpToolException(("%d part URLs is more than one answer carries - at most %d per call. Ask for "
                            + "them in batches; a URL you take too long to use has to be presigned "
                            + "again anyway.")
                    .formatted(partNumbers.size(), maxPartsPerCall));
        }
        MultipartRules.partNumberViolation(partNumbers, maxPartsPerCall).ifPresent(detail -> {
            throw new McpToolException(refusal(detail));
        });
        return partNumbers;
    }

    private static List<MultipartPart> requireCompletableParts(List<McpCompletedPart> parts) {
        List<MultipartPart> uploaded = parts == null
                ? null
                : parts.stream()
                        .map(part -> part == null ? null : new MultipartPart(part.partNumber(), part.eTag()))
                        .toList();
        MultipartRules.manifestViolation(uploaded).ifPresent(detail -> {
            throw new McpToolException(refusal(detail));
        });
        return uploaded;
    }

    /**
     * The shared rules answer in the REST layer's words, which are terse by design. A model reads
     * this one, so it gets the same fact with what to do about it — and it gets it at all, which is
     * the point: a rule left to the service reaches the model as "the request could not be
     * completed".
     */
    private static String refusal(String detail) {
        String advice =
                switch (detail) {
                    case "Duplicate part numbers" ->
                        " Each part goes in the manifest once, even if you " + "presigned it twice.";
                    case "Every part needs an eTag" -> " Each PUT returns one in its ETag response header.";
                    default -> "";
                };
        return detail + "." + advice;
    }
}
