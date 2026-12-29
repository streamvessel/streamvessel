package com.streamvessel.be.controller;

import com.streamvessel.be.controller.dto.ObjectMetadataDto;
import com.streamvessel.be.controller.dto.ObjectVersionPageDto;
import com.streamvessel.be.controller.dto.PresignedLinkDto;
import com.streamvessel.be.controller.dto.RestoredVersionDto;
import com.streamvessel.be.controller.dto.UndeleteRequest;
import com.streamvessel.be.controller.dto.UndeleteResultDto;
import com.streamvessel.be.controller.dto.VersionRestoreRequest;
import com.streamvessel.be.service.AuthService;
import com.streamvessel.be.service.storage.StoredObjectContent;
import com.streamvessel.be.service.versioning.ObjectVersionService;
import jakarta.validation.Valid;
import java.util.UUID;
import lombok.RequiredArgsConstructor;
import org.springframework.core.io.InputStreamResource;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * A file's version history, on its own paths so the current-object routes never take a version.
 * The owner, and a recipient whose share has history, get past the gateway; see
 * docs/design-notes/versioning.md.
 */
@RestController
@RequestMapping(S3Controller.BASE + ObjectVersionController.PATH)
@RequiredArgsConstructor
public class ObjectVersionController {

    public static final String PATH = "/object/versions";

    private final AuthService authService;
    private final ObjectVersionService objectVersionService;

    /** One page of exactly {@code key}'s history, or with {@code prefix} of everything under it. */
    @GetMapping
    public ObjectVersionPageDto listVersions(
            @RequestParam UUID connectionId,
            @RequestParam String bucket,
            @RequestParam(required = false) String key,
            @RequestParam(required = false) String prefix,
            @RequestParam(required = false) String delimiter,
            @RequestParam(required = false) String keyMarker,
            @RequestParam(required = false) String versionIdMarker,
            @RequestParam(defaultValue = "" + ObjectVersionService.DEFAULT_PAGE_SIZE) int limit) {
        var s3 = authService.getS3Client(connectionId, bucket);
        return objectVersionService.listVersions(s3, bucket, key, prefix, delimiter, keyMarker, versionIdMarker, limit);
    }

    /** A download link for one version, as {@code GET /object?internal=true} signs one for the current file. */
    @GetMapping("/link")
    public PresignedLinkDto getVersionLink(
            @RequestParam UUID connectionId,
            @RequestParam String bucket,
            @RequestParam String key,
            @RequestParam String versionId,
            @RequestParam(required = false) boolean inline) {
        var s3 = authService.getS3Client(connectionId, bucket);
        return objectVersionService.versionLink(s3, bucket, key, versionId, inline);
    }

    @GetMapping(
            value = "/content",
            produces = {MediaType.APPLICATION_OCTET_STREAM_VALUE})
    public ResponseEntity<InputStreamResource> getVersionContent(
            @RequestParam UUID connectionId,
            @RequestParam String bucket,
            @RequestParam String key,
            @RequestParam String versionId) {
        var s3 = authService.getS3Client(connectionId, bucket);
        StoredObjectContent content = objectVersionService.versionContent(s3, bucket, key, versionId);
        HttpHeaders headers = new HttpHeaders();
        headers.setContentType(MediaType.APPLICATION_OCTET_STREAM);
        headers.setContentLength(content.contentLength());
        return ResponseEntity.ok().headers(headers).body(new InputStreamResource(content.releasingOnClose()));
    }

    @GetMapping("/metadata")
    public ObjectMetadataDto getVersionMetadata(
            @RequestParam UUID connectionId,
            @RequestParam String bucket,
            @RequestParam String key,
            @RequestParam String versionId) {
        var s3 = authService.getS3Client(connectionId, bucket);
        return new ObjectMetadataDto(objectVersionService.versionMetadata(s3, bucket, key, versionId));
    }

    /** Copies the version on top of the current file. A stale pin is 412 {@code WriteConflict}. */
    @PostMapping("/restore")
    public RestoredVersionDto restoreVersion(
            @RequestParam UUID connectionId,
            @RequestParam String bucket,
            @Valid @RequestBody VersionRestoreRequest request) {
        var acting = authService.getActingS3Client(connectionId, bucket);
        return objectVersionService.restore(acting.gateway(), acting.actor(), bucket, request);
    }

    /** Brings deleted files back: named keys, or one page of a prefix per call. */
    @PostMapping("/undelete")
    public UndeleteResultDto undelete(
            @RequestParam UUID connectionId, @RequestParam String bucket, @Valid @RequestBody UndeleteRequest request) {
        var acting = authService.getActingS3Client(connectionId, bucket);
        return objectVersionService.undelete(acting.gateway(), acting.actor(), bucket, request);
    }

    /** Deletes one version or delete marker for good; refused with 503 when it cannot be recorded first. */
    @DeleteMapping
    public ResponseEntity<Void> deleteVersion(
            @RequestParam UUID connectionId,
            @RequestParam String bucket,
            @RequestParam String key,
            @RequestParam String versionId) {
        var acting = authService.getActingS3Client(connectionId, bucket);
        objectVersionService.purge(acting.gateway(), acting.actor(), bucket, key, versionId);
        return ResponseEntity.noContent().build();
    }
}
