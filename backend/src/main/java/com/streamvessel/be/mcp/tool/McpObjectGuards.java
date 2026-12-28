package com.streamvessel.be.mcp.tool;

import com.streamvessel.be.controller.dto.S3ObjectBrief;
import com.streamvessel.be.controller.dto.WrittenObjectDto;
import com.streamvessel.be.mcp.McpToolException;
import com.streamvessel.be.mcp.dto.McpObjectBrief;
import com.streamvessel.be.service.S3Service;
import com.streamvessel.be.service.storage.ContentHeaderRules;
import com.streamvessel.be.service.storage.FileOperation;
import com.streamvessel.be.service.storage.NameTakenException;
import com.streamvessel.be.service.storage.ObjectAttributes;
import com.streamvessel.be.service.storage.StorageGateway;
import com.streamvessel.be.service.storage.UserMetadataRules;
import java.util.Arrays;
import java.util.EnumSet;
import java.util.Map;
import java.util.Optional;
import java.util.Set;

/**
 * The checks and the mapping every write tool shares, wherever the tool itself lives.
 *
 * They were on {@code McpMutationTools} until a second tool class needed them, which made a
 * component of tools into a static-utility host for its sibling. A holder is the smaller thing.
 */
final class McpObjectGuards {

    private McpObjectGuards() {}

    static final String CONTENT_TYPE = "Content-Type to store on the object.";
    static final String CONTENT_TYPE_OF_PARTS = "Content-Type of the finished object; left out, the provider "
            + "picks its default, usually application/octet-stream.";
    static final String CONTENT_ENCODING =
            "Content-Encoding to store on the object, such as gzip for a body compressed before upload.";
    static final String CONTENT_LANGUAGE = "Content-Language to store on the object, such as en-US.";
    static final String CACHE_CONTROL = "Cache-Control to store on the object, such as max-age=3600.";
    static final String CONTENT_DISPOSITION =
            "Content-Disposition to store on the object, such as attachment; filename=\"report.pdf\".";
    static final String USER_METADATA = "User metadata to store on the object, as a map of name to value.";

    /** The headers start_multipart_upload stores, refused in words before anything is sent. */
    static ObjectAttributes storedAttributes(
            String contentType,
            String contentEncoding,
            String contentLanguage,
            String cacheControl,
            String contentDisposition,
            Map<String, String> userMetadata) {
        return stored(new ObjectAttributes(
                contentType, contentEncoding, contentLanguage, cacheControl, contentDisposition, userMetadata));
    }

    /** The headers create_upload_link signs into its URL, held to what a signed header may carry. */
    static ObjectAttributes signedAttributes(
            String contentType,
            String contentEncoding,
            String contentLanguage,
            String cacheControl,
            String contentDisposition,
            Map<String, String> userMetadata) {
        ObjectAttributes attributes = new ObjectAttributes(
                contentType, contentEncoding, contentLanguage, cacheControl, contentDisposition, userMetadata);
        checked(attributes, ContentHeaderRules.firstViolationWhenSigned(attributes));
        requireSignableMetadata(attributes.userMetadata());
        return attributes;
    }

    /** write_object's one header, under the rule for a direct write; null when left out or blank. */
    static String contentType(String contentType) {
        return stored(ObjectAttributes.ofContentType(contentType)).contentType();
    }

    private static ObjectAttributes stored(ObjectAttributes attributes) {
        return checked(attributes, ContentHeaderRules.firstViolation(attributes));
    }

    private static ObjectAttributes checked(ObjectAttributes attributes, Optional<String> headerViolation) {
        headerViolation.ifPresent(detail -> {
            throw new McpToolException("Those headers cannot be stored: " + detail + ".");
        });
        requireStorableMetadata(attributes.userMetadata());
        return attributes;
    }

    /**
     * Refuses to write over an object unless the caller said so. Boolean.TRUE.equals, not the
     * value: a null must behave like false, and a JSON null is invisible to schema validation, so
     * it arrives here as a real Java null.
     */
    static void requireAbsentUnlessOverwriting(
            S3Service s3Service, StorageGateway gw, String bucket, String key, Boolean overwrite) {
        if (!Boolean.TRUE.equals(overwrite) && s3Service.doesObjectExist(gw, bucket, key)) {
            throw new McpToolException(
                    "'%s' already exists. Pass overwrite=true to replace it - this cannot be undone.".formatted(key));
        }
    }

    /**
     * Before a link or an upload that the gateway cannot check later: a caller who may replace is
     * held to {@code overwrite}, one who may only create is refused a taken name, which
     * {@code McpStorageErrors} words once for every path that refuses it.
     */
    static void requireRoomUnlessOverwriting(
            S3Service s3Service, StorageGateway gw, String bucket, String key, Boolean overwrite, boolean mayReplace) {
        if (mayReplace) {
            requireAbsentUnlessOverwriting(s3Service, gw, bucket, key, overwrite);
        } else if (s3Service.doesObjectExist(gw, bucket, key)) {
            throw new NameTakenException();
        }
    }

    /** {@code operations}, plus {@link FileOperation#REPLACE} when the call may land on a taken name. */
    static Set<FileOperation> writing(boolean replacing, FileOperation... operations) {
        Set<FileOperation> needed = EnumSet.noneOf(FileOperation.class);
        needed.addAll(Arrays.asList(operations));
        if (replacing) {
            needed.add(FileOperation.REPLACE);
        }
        return needed;
    }

    /**
     * Only the entries being written are checked. What an object already carries is never validated
     * on the way through: values stored before these rules existed would otherwise make it
     * uneditable, which is why {@code POST /object/metadata} validates nothing at all.
     */
    static void requireStorableMetadata(Map<String, String> userMetadata) {
        if (userMetadata == null) {
            return;
        }
        UserMetadataRules.firstViolation(userMetadata).ifPresent(detail -> {
            throw new McpToolException("That metadata cannot be stored: " + detail + ".");
        });
    }

    /** Call after {@link #checked}: what is left to refuse is only the signed size. */
    private static void requireSignableMetadata(Map<String, String> userMetadata) {
        UserMetadataRules.firstViolationWhenSigned(userMetadata).ifPresent(detail -> {
            throw new McpToolException("That metadata is too large for an upload link: " + detail
                    + ". start_multipart_upload accepts it, since the server sends the metadata itself,"
                    + " and even a small file can go up as a single part.");
        });
    }

    /** {@code S3ObjectBrief} lives in controller.dto, outside the mcp DTO package — see
     *  McpToolReturnTypeTest. */
    static McpObjectBrief toBrief(S3ObjectBrief brief) {
        return new McpObjectBrief(
                brief.getBucket(),
                brief.getKey(),
                brief.getSize(),
                brief.getLastModified() == null ? null : brief.getLastModified().toInstant(),
                null,
                null);
    }

    /** A direct write, which knows the ETag of the revision it made. */
    static McpObjectBrief toBrief(WrittenObjectDto written) {
        return new McpObjectBrief(
                written.bucket(),
                written.key(),
                written.size(),
                written.lastModified() == null ? null : written.lastModified().toInstant(),
                written.etag(),
                written.ifMatchCheck() == null ? null : written.ifMatchCheck().name());
    }
}
