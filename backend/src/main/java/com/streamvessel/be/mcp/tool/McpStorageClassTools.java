package com.streamvessel.be.mcp.tool;

import com.streamvessel.be.mcp.McpCallContext;
import com.streamvessel.be.mcp.McpStorageErrors;
import com.streamvessel.be.mcp.McpToolException;
import com.streamvessel.be.mcp.ToolCaller;
import com.streamvessel.be.mcp.dto.McpStorageClass;
import com.streamvessel.be.mcp.dto.McpStorageClassChange;
import com.streamvessel.be.service.ConnectorGuard;
import com.streamvessel.be.service.S3Service;
import com.streamvessel.be.service.model.StorageClassReading;
import com.streamvessel.be.service.share.ConnectionAccess;
import com.streamvessel.be.service.storage.FileOperation;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StorageGateway;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.regex.Pattern;
import lombok.extern.slf4j.Slf4j;
import org.springframework.ai.mcp.annotation.McpTool;
import org.springframework.ai.mcp.annotation.McpToolParam;
import org.springframework.stereotype.Component;

/** Reading and changing one object's storage class (Standard, Infrequent Access and the like). */
@Slf4j
@Component
public class McpStorageClassTools {

    /** Sent as the caller spells it: some providers name custom classes in lower case. */
    private static final Pattern STORAGE_CLASS_NAME = Pattern.compile("[A-Za-z0-9_-]{1,64}");

    private static final String STORAGE_CLASS_NAME_REFUSED =
            "Name the storage class as the S3 API spells it, e.g. STANDARD or STANDARD_IA. Nothing was changed.";

    private static final Set<FileOperation> READING_STORAGE_CLASS = Set.of(FileOperation.OPEN);

    /** The change reads the class first and answers with it read back, so it opens too. */
    private static final Set<FileOperation> CHANGING_STORAGE_CLASS =
            Set.of(FileOperation.OPEN, FileOperation.WRITE, FileOperation.REPLACE);

    static final String NOT_REPORTED_NOTE = "The provider names no storage class for this object, neither in "
            + "its headers nor in a bucket listing, so it cannot be read from here. Some providers have one "
            + "class only and never name it; the provider's own console shows the bucket's default class.";

    static final String BUCKET_LISTING_NOTE = "The object's headers leave the class out, as providers do for "
            + "their default class; the bucket listing names it.";

    static final String LISTING_REFUSED_NOTE = "The object's headers name no storage class, as providers do for "
            + "their default class, and the provider refused the bucket listing that would name it: this "
            + "connection's keys may not list the bucket, or the provider does not support it. The class "
            + "cannot be read from here; the provider's own console shows it.";

    private final McpCallContext callContext;
    private final S3Service s3Service;

    public McpStorageClassTools(McpCallContext callContext, S3Service s3Service) {
        this.callContext = callContext;
        this.s3Service = s3Service;
    }

    @McpTool(
            name = "get_storage_class",
            description = "Reports the storage class of one object, such as STANDARD or STANDARD_IA "
                    + "(Infrequent Access), and where it was read: OBJECT_HEADERS, or BUCKET_LISTING "
                    + "when the object's headers leave it out, as AWS S3 and several other providers "
                    + "do for their default class. NOT_REPORTED means the provider names no class "
                    + "anywhere this server can read, and LISTING_REFUSED that the provider refused the "
                    + "listing; the note says why. Works on any S3-compatible "
                    + "provider, and on Azure, where it is the access tier (Hot, Cool, Cold, Archive); to "
                    + "change the class of an S3 object, use set_storage_class.",
            annotations =
                    @McpTool.McpAnnotations(
                            title = "Get storage class",
                            readOnlyHint = true,
                            destructiveHint = false,
                            openWorldHint = false))
    public McpStorageClass getStorageClass(
            @McpToolParam(description = "Connection id from list_connections.") UUID connectionId,
            @McpToolParam(description = "Bucket name.") String bucket,
            @McpToolParam(description = "Full object key. A folder has no storage class of its own.") String key) {
        return getStorageClass(callContext.caller(), connectionId, bucket, key);
    }

    /** {@link #getStorageClass} for a caller passed explicitly. */
    public McpStorageClass getStorageClass(ToolCaller caller, UUID connectionId, String bucket, String key) {
        Long userId = callContext.requireOperations(caller, READING_STORAGE_CLASS);
        requireObjectKey(key);
        return McpStorageErrors.mapped(userId, connectionId, () -> {
            StorageGateway gw = callContext.authorize(caller, READING_STORAGE_CLASS, connectionId, bucket);
            StorageClassReading found = s3Service.readStorageClass(gw, bucket, key);
            return new McpStorageClass(
                    key, found.storageClass(), found.reportedBy().name(), noteFor(found));
        });
    }

    @McpTool(
            name = "set_storage_class",
            description = "S3 connections only. "
                    + "Moves one object to another storage class by copying it onto itself: its "
                    + "content, content type and user metadata stay, its last-modified time changes. "
                    + "Pass the class as the provider names it in the S3 API, e.g. STANDARD or "
                    + "STANDARD_IA. Providers differ: AWS S3 also offers ONEZONE_IA, "
                    + "INTELLIGENT_TIERING, GLACIER_IR, GLACIER and DEEP_ARCHIVE; Cloudflare R2 offers "
                    + "STANDARD and STANDARD_IA; many providers offer STANDARD only and refuse anything "
                    + "else. The answer reads the class back: outcome CHANGED, ALREADY_IN_CLASS (nothing "
                    + "written), PROVIDER_KEPT_CLASS or NOT_CONFIRMED. Infrequent-access and archive "
                    + "classes can carry a minimum storage duration and retrieval fees, and an object "
                    + "in an archive class must be restored before it can be copied, which this tool "
                    + "cannot do. On a versioned bucket the copy adds a new version and the old one "
                    + "stays in its old class; past 5 GiB the object's tags are not carried. Not "
                    + "undoable for free: tell the user what it costs first.",
            annotations =
                    @McpTool.McpAnnotations(
                            title = "Change storage class",
                            readOnlyHint = false,
                            destructiveHint = true,
                            openWorldHint = false))
    public McpStorageClassChange setStorageClass(
            @McpToolParam(description = "Connection id from list_connections.") UUID connectionId,
            @McpToolParam(description = "Bucket name.") String bucket,
            @McpToolParam(description = "Full object key.") String key,
            @McpToolParam(description = "The storage class to move the object to, e.g. STANDARD_IA.")
                    String storageClass) {
        return setStorageClass(callContext.caller(), connectionId, bucket, key, storageClass);
    }

    /** {@link #setStorageClass} for a caller passed explicitly. */
    public McpStorageClassChange setStorageClass(
            ToolCaller caller, UUID connectionId, String bucket, String key, String storageClass) {
        Long userId = callContext.requireOperations(caller, CHANGING_STORAGE_CLASS);
        requireObjectKey(key);
        String requested = requireStorageClassName(storageClass);
        return McpStorageErrors.mapped(userId, connectionId, () -> {
            ConnectionAccess access = callContext.authorizeConnection(caller, CHANGING_STORAGE_CLASS, connectionId);
            if (ConnectorGuard.isAzure(access.connection())) {
                throw new McpToolException("This is an Azure connection, and changing a blob's access tier is not "
                        + "supported here; the Azure portal can. Nothing was changed; retrying will not help.");
            }
            StorageGateway gw = callContext.gatewayFor(caller, access, bucket);
            StorageClassReading before = s3Service.readStorageClass(gw, bucket, key);
            if (requested.equals(before.storageClass())) {
                return change(key, requested, before, before);
            }
            try {
                s3Service.changeStorageClass(gw, bucket, key, before, requested);
            } catch (StorageException e) {
                if (!mayHaveLanded(e)) {
                    warn("change refused", userId, connectionId, e);
                    throw new McpToolException(refusal(e, requested));
                }
                warn("change unanswered", userId, connectionId, e);
                StorageClassReading now = readBackQuietly(gw, bucket, key);
                if (now != null && requested.equals(now.storageClass())) {
                    return change(key, requested, before, now);
                }
                throw new McpToolException(unanswered(e, now));
            }
            // The copy landed: a read-back that fails must not be told as "nothing changed".
            return change(key, requested, before, readBackQuietly(gw, bucket, key));
        });
    }

    /** {@code after} is null when the read-back failed; nothing is written when {@code before} is already in the class. */
    private static McpStorageClassChange change(
            String key, String requested, StorageClassReading before, StorageClassReading after) {
        String afterClass = after == null ? null : after.storageClass();
        McpStorageClassChange.Outcome outcome;
        String note;
        if (requested.equals(before.storageClass())) {
            outcome = McpStorageClassChange.Outcome.ALREADY_IN_CLASS;
            note = "The object is already in %s; nothing was written.".formatted(requested);
        } else if (requested.equals(afterClass)) {
            outcome = McpStorageClassChange.Outcome.CHANGED;
            note = "The object is now in %s.".formatted(requested);
        } else if (afterClass == null) {
            outcome = McpStorageClassChange.Outcome.NOT_CONFIRMED;
            note = ("The provider accepted the copy, but the class could not be read back, so whether the "
                            + "object is now in %s cannot be checked from here.")
                    .formatted(requested);
        } else {
            outcome = McpStorageClassChange.Outcome.PROVIDER_KEPT_CLASS;
            note = ("The provider accepted the copy but still reports %s, not %s. It may not offer %s, or "
                            + "ignore a class set by copy; check the provider's documentation.")
                    .formatted(afterClass, requested, requested);
        }
        return new McpStorageClassChange(
                key,
                requested,
                before.storageClass(),
                afterClass,
                after == null ? null : after.reportedBy().name(),
                outcome,
                note);
    }

    /** The class read back, or null when that read failed. */
    private StorageClassReading readBackQuietly(StorageGateway gw, String bucket, String key) {
        try {
            return s3Service.readStorageClass(gw, bucket, key);
        } catch (StorageException e) {
            log.warn("MCP storage class read-back failed: {}", e.summary());
            return null;
        }
    }

    /**
     * No answer, or a provider fault: the copy may have been applied even though the call failed,
     * so only a refusal the provider gave (a 4xx, a 501) may be told as "nothing was changed".
     */
    static boolean mayHaveLanded(StorageException e) {
        return e.getKind() == StorageException.Kind.CLIENT || (e.getStatusCode() >= 500 && !e.isNotImplemented());
    }

    static String unanswered(StorageException e, StorageClassReading now) {
        String state = now == null || now.storageClass() == null
                ? "Its class could not be read back."
                : "It now reports %s.".formatted(now.storageClass());
        return McpStorageErrors.describe(e) + " The change may or may not have been applied. " + state
                + " Call get_storage_class before trying again.";
    }

    private static void warn(String what, Long userId, UUID connectionId, StorageException e) {
        log.warn("MCP storage class {} (userId={}, connectionId={}): {}", what, userId, connectionId, e.summary());
    }

    private static String noteFor(StorageClassReading reading) {
        return switch (reading.reportedBy()) {
            case OBJECT_HEADERS -> null;
            case BUCKET_LISTING -> BUCKET_LISTING_NOTE;
            case LISTING_REFUSED -> LISTING_REFUSED_NOTE;
            case NOT_REPORTED -> NOT_REPORTED_NOTE;
        };
    }

    /**
     * Read by the provider's error code, never its wording: the code is what says whether another
     * class, a restore or nothing at all would help.
     */
    static String refusal(StorageException e, String requested) {
        String code = e.getErrorCode();
        if ("InvalidStorageClass".equals(code)) {
            return ("The provider does not offer storage class %s. Nothing was changed. Check the spelling "
                            + "(AWS and R2 use upper case, e.g. STANDARD_IA) and ask the user which classes "
                            + "their provider offers; many offer STANDARD only.")
                    .formatted(requested);
        }
        if ("InvalidObjectState".equals(code)) {
            return "The object is in an archive class and must be restored before it can be copied to "
                    + "another class. Nothing was changed; this tool cannot restore it.";
        }
        if (e.isNotImplemented()) {
            return "The provider does not support changing an object's storage class. Nothing was changed.";
        }
        if (e.isWriteConflict()) {
            return "The object was replaced while its storage class was being changed. Nothing was changed; "
                    + "call set_storage_class again to change the new revision.";
        }
        return McpStorageErrors.describe(e) + " Nothing was changed.";
    }

    private static void requireObjectKey(String key) {
        if (key == null || key.isBlank()) {
            throw new McpToolException("Name the object by its full key.");
        }
        if (key.endsWith("/")) {
            throw new McpToolException("That is a folder prefix, and a folder has no storage class of its own. "
                    + "Name an object inside it; find_objects lists them.");
        }
    }

    /** The class as {@code set_storage_class} sends it, stripped; empty when it would refuse the name. */
    public static Optional<String> storageClassName(String storageClass) {
        String name = storageClass == null ? "" : storageClass.strip();
        return STORAGE_CLASS_NAME.matcher(name).matches() ? Optional.of(name) : Optional.empty();
    }

    private static String requireStorageClassName(String storageClass) {
        return storageClassName(storageClass).orElseThrow(() -> new McpToolException(STORAGE_CLASS_NAME_REFUSED));
    }
}
