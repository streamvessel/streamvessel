package com.streamvessel.be.controller;

import com.streamvessel.be.controller.dto.BucketExposureDto;
import com.streamvessel.be.controller.dto.BucketMetricsDto;
import com.streamvessel.be.controller.dto.BucketSizeChunkDto;
import com.streamvessel.be.controller.dto.CompleteMultipartUploadRequest;
import com.streamvessel.be.controller.dto.CreateMultipartUploadRequest;
import com.streamvessel.be.controller.dto.EmptiedFoldersDto;
import com.streamvessel.be.controller.dto.EmptiedFoldersRequest;
import com.streamvessel.be.controller.dto.FolderDeletePageDto;
import com.streamvessel.be.controller.dto.ListPageDto;
import com.streamvessel.be.controller.dto.MoveCopyObjectRequest;
import com.streamvessel.be.controller.dto.MultipartUploadIdDto;
import com.streamvessel.be.controller.dto.ObjectMetadataDto;
import com.streamvessel.be.controller.dto.PresignPartsRequest;
import com.streamvessel.be.controller.dto.PresignedLinkDto;
import com.streamvessel.be.controller.dto.PresignedPartsDto;
import com.streamvessel.be.controller.dto.RelayLinksBatchDto;
import com.streamvessel.be.controller.dto.RelayLinksBatchRequest;
import com.streamvessel.be.controller.dto.RelayLinksDto;
import com.streamvessel.be.controller.dto.S3ObjectBrief;
import com.streamvessel.be.controller.dto.UnfinishedUploadDto;
import com.streamvessel.be.controller.dto.UnfinishedUploadPartsDto;
import com.streamvessel.be.controller.dto.UploadLinkDto;
import com.streamvessel.be.controller.dto.UploadLinkRequest;
import com.streamvessel.be.controller.dto.UploadLinksDto;
import com.streamvessel.be.controller.dto.UploadLinksRequest;
import com.streamvessel.be.controller.dto.WrittenObjectDto;
import com.streamvessel.be.service.AuthService;
import com.streamvessel.be.service.BucketExposureService;
import com.streamvessel.be.service.BucketMetricsService;
import com.streamvessel.be.service.S3Service;
import com.streamvessel.be.service.model.ListMode;
import com.streamvessel.be.service.share.upload.ShareUploadService;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import java.beans.PropertyEditorSupport;
import java.io.InputStream;
import java.util.List;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import lombok.RequiredArgsConstructor;
import lombok.SneakyThrows;
import org.springframework.core.io.InputStreamResource;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.WebDataBinder;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.server.ResponseStatusException;

@RestController
@RequestMapping(S3Controller.BASE)
@RequiredArgsConstructor
public class S3Controller {

    public static final String BASE = "/api/s3";
    // The maintenance reads, which app.maintenance.enabled switches off (FeatureSwitchConfiguration).
    public static final String UNFINISHED_UPLOADS = "/object/multipart/uploads";
    public static final String UNFINISHED_UPLOAD_PARTS = "/object/multipart/uploads/parts";
    public static final String BUCKET_EXPOSURE = "/object/bucket/exposure";
    public static final String BUCKET_SIZE = "/object/bucket/size";
    public static final String BUCKET_METRICS = "/object/bucket/metrics";

    /** Its POST is the only endpoint that takes a multipart body, for older clients; see {@link MultipartBodyFilter}. */
    public static final String OBJECT_CONTENT = "/object/content";

    /** SigV4's ceiling on a presigned URL: the presigner refuses a longer one. */
    static final int MAX_LINK_MINUTES = 7 * 24 * 60;

    private final S3Service s3Service;
    private final AuthService authService;
    private final BucketExposureService bucketExposureService;
    private final BucketMetricsService bucketMetricsService;
    private final ShareUploadService shareUploadService;

    /** {@code mode} binds from its lower-case wire name only; anything else is a 400. */
    @InitBinder("mode")
    void bindListMode(WebDataBinder binder) {
        binder.registerCustomEditor(ListMode.class, new PropertyEditorSupport() {
            @Override
            public void setAsText(String text) {
                setValue(ListMode.fromWireName(text));
            }
        });
    }

    /** One page of a listing; pass {@code nextContinuationToken} back as {@code continuationToken} for the next. */
    @GetMapping("/list/page")
    public ListPageDto listPage(
            @RequestParam UUID connectionId,
            @RequestParam String bucket,
            @RequestParam(required = false) String path,
            @RequestParam(defaultValue = "children") ListMode mode,
            @RequestParam(defaultValue = "" + S3Service.MAX_PAGE_SIZE) int limit,
            @RequestParam(required = false) String continuationToken) {
        return s3Service.listPage(
                authService.getS3Client(connectionId, bucket),
                bucket,
                path,
                mode,
                limit,
                // A blank token is no token: an empty query value would otherwise skip the folder row
                // and reach the provider as a token.
                continuationToken == null || continuationToken.isBlank() ? null : continuationToken);
    }

    @GetMapping("/object")
    public PresignedLinkDto getObjectPresignedLink(
            @RequestParam UUID connectionId,
            @RequestParam String bucket,
            @RequestParam String key,
            @RequestParam(required = false) Integer expirationMinutes,
            @RequestParam(required = false) boolean internal,
            @RequestParam(required = false) boolean upload,
            @RequestParam(required = false) boolean inline) {
        if (inline && (!internal || upload)) {
            throw new ResponseStatusException(
                    HttpStatus.BAD_REQUEST, "inline applies only to an internal download link");
        }
        int minutes = expirationMinutes == null ? 180 : expirationMinutes;
        if (!internal && (minutes < 1 || minutes > MAX_LINK_MINUTES)) {
            throw new ResponseStatusException(
                    HttpStatus.BAD_REQUEST, "expirationMinutes must be between 1 and " + MAX_LINK_MINUTES);
        }
        var storage = authService.getS3Access(connectionId, bucket);
        var s3 = storage.gateway();
        if (internal) {
            if (upload) {
                int uploadMinutes = s3Service.internalUploadLinkMinutes(s3);
                var put = s3Service.getPresignedUploadLink(s3, bucket, key, uploadMinutes);
                boolean confirm = shareUploadService
                        .linksSigned(storage.access(), bucket, List.of(key), uploadMinutes)
                        .contains(key);
                return new PresignedLinkDto(
                        put.url(),
                        PresignedLinkDto.shortened(uploadMinutes, S3Service.INTERNAL_PUT_LINK_MINUTES),
                        put.headers().isEmpty() ? null : put.headers(),
                        confirm ? Boolean.TRUE : null);
            }
            int downloadMinutes = s3Service.internalDownloadLinkMinutes(s3);
            String link = inline
                    ? s3Service.getInternalTabLink(s3, bucket, key, downloadMinutes)
                    : s3Service.getPresignedLinkByKey(s3, bucket, key, downloadMinutes);
            return PresignedLinkDto.lasting(link, downloadMinutes, S3Service.INTERNAL_GET_LINK_MINUTES);
        }
        int effective = s3.effectivePresignMinutes(minutes);
        return PresignedLinkDto.lasting(
                s3Service.getPresignedLinkByKey(s3, bucket, key, effective), effective, minutes);
    }

    @PostMapping("/object/upload-link")
    public UploadLinkDto createUploadLink(
            @RequestParam UUID connectionId,
            @RequestParam String bucket,
            @RequestParam String key,
            @RequestBody(required = false) UploadLinkRequest request) {
        var storage = authService.getS3Access(connectionId, bucket);
        var attributes = (request == null ? new UploadLinkRequest() : request).toAttributes();
        UploadLinkDto link = s3Service.getPresignedUploadLinkInternal(storage.gateway(), bucket, key, attributes);
        shareUploadService.linksSigned(
                storage.access(),
                bucket,
                List.of(key),
                Objects.requireNonNullElse(link.expiresInMinutes(), S3Service.INTERNAL_PUT_LINK_MINUTES));
        return link;
    }

    /** {@code GET /object?internal=true&upload=true} for many keys of one upload batch at once. */
    @PostMapping("/object/upload-links")
    public UploadLinksDto createUploadLinks(
            @RequestParam UUID connectionId, @RequestParam String bucket, @RequestBody UploadLinksRequest request) {
        var storage = authService.getS3Access(connectionId, bucket);
        UploadLinksDto signed = s3Service.getPresignedUploadLinksInternal(storage.gateway(), bucket, request.getKeys());
        Set<String> confirm =
                shareUploadService.linksSigned(storage.access(), bucket, request.getKeys(), signed.expiresInMinutes());
        return confirm.isEmpty() ? signed : signed.confirming(confirm);
    }

    /**
     * The web app's word that single PUTs through links marked {@code confirmUpload} succeeded, so
     * the owner sees them at once. 204 whatever was found: the answer says nothing about the keys.
     */
    @PostMapping("/object/uploaded")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void confirmUploads(
            @RequestParam UUID connectionId, @RequestParam String bucket, @RequestBody UploadLinksRequest request) {
        List<String> keys = request.getKeys();
        if (keys == null || keys.isEmpty() || keys.size() > S3Service.MAX_KEYS_PER_UPLOAD_LINKS_REQUEST) {
            throw new ResponseStatusException(
                    HttpStatus.BAD_REQUEST,
                    "keys must hold 1 to " + S3Service.MAX_KEYS_PER_UPLOAD_LINKS_REQUEST + " keys");
        }
        var storage = authService.getS3Access(connectionId, bucket);
        shareUploadService.confirmed(storage.access(), bucket, keys);
    }

    @PostMapping("/object/relay-links")
    public RelayLinksDto createRelayLinks(
            @RequestParam UUID sourceConnectionId,
            @RequestParam String sourceBucket,
            @RequestParam String sourceKey,
            @RequestParam UUID connectionId,
            @RequestParam String bucket,
            @RequestParam String key) {
        var source = authService.getS3Client(sourceConnectionId, sourceBucket);
        var destination = authService.getS3Access(connectionId, bucket);
        var links = s3Service.relayLinks(source, sourceBucket, sourceKey, destination.gateway(), bucket, key);
        shareUploadService.linksSigned(destination.access(), bucket, List.of(key), links.expiresInMinutes());
        return RelayLinksDto.of(links, links.expiresInMinutes());
    }

    /** {@code POST /object/relay-links} for up to 100 objects between the same two buckets at once. */
    @PostMapping("/object/relay-links/batch")
    public RelayLinksBatchDto createRelayLinksBatch(
            @RequestParam UUID sourceConnectionId,
            @RequestParam String sourceBucket,
            @RequestParam UUID connectionId,
            @RequestParam String bucket,
            @RequestBody RelayLinksBatchRequest request) {
        var source = authService.getS3Client(sourceConnectionId, sourceBucket);
        var destination = authService.getS3Access(connectionId, bucket);
        var relays = s3Service.relayLinks(source, sourceBucket, destination.gateway(), bucket, request.getObjects());
        shareUploadService.linksSigned(
                destination.access(),
                bucket,
                relays.stream().map(relay -> relay.object().key()).toList(),
                relays.getFirst().links().expiresInMinutes());
        return new RelayLinksBatchDto(
                relays.stream().map(RelayLinksBatchDto.Relay::of).toList(),
                relays.getFirst().links().expiresInMinutes());
    }

    @PostMapping("/object/multipart")
    public MultipartUploadIdDto createMultipartUpload(
            @RequestParam UUID connectionId,
            @RequestParam String bucket,
            @RequestParam String key,
            @RequestBody(required = false) CreateMultipartUploadRequest request) {
        var s3 = authService.getS3Client(connectionId, bucket);
        var attributes = (request == null ? new CreateMultipartUploadRequest() : request).toAttributes();
        return new MultipartUploadIdDto(s3Service.createMultipartUpload(s3, bucket, key, attributes));
    }

    @PostMapping("/object/multipart/parts")
    public PresignedPartsDto presignUploadParts(
            @RequestParam UUID connectionId,
            @RequestParam String bucket,
            @RequestParam String key,
            @RequestParam String uploadId,
            @RequestBody PresignPartsRequest request) {
        var s3 = authService.getS3Client(connectionId, bucket);
        return s3Service.presignUploadParts(s3, bucket, key, uploadId, request.getPartNumbers());
    }

    @PostMapping("/object/multipart/complete")
    public S3ObjectBrief completeMultipartUpload(
            @RequestParam UUID connectionId,
            @RequestParam String bucket,
            @RequestParam String key,
            @RequestParam String uploadId,
            @RequestBody CompleteMultipartUploadRequest request) {
        var storage = authService.getS3Access(connectionId, bucket);
        S3ObjectBrief completed =
                s3Service.completeMultipartUpload(storage.gateway(), bucket, key, uploadId, request.toParts());
        shareUploadService.multipartCompleted(storage.access(), bucket, key);
        return completed;
    }

    @DeleteMapping("/object/multipart")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void abortMultipartUpload(
            @RequestParam UUID connectionId,
            @RequestParam String bucket,
            @RequestParam String key,
            @RequestParam String uploadId) {
        var s3 = authService.getS3Client(connectionId, bucket);
        s3Service.abortMultipartUpload(s3, bucket, key, uploadId);
    }

    /** The Maintenance page's listing. On paths distinct from create, presign and abort on purpose:
     *  a backend without these handlers answers 404 here, which the page reads as "not available
     *  yet", where a GET on an existing POST path would answer 405. */
    @GetMapping(UNFINISHED_UPLOADS)
    public List<UnfinishedUploadDto> listUnfinishedUploads(
            @RequestParam UUID connectionId,
            @RequestParam String bucket,
            @RequestParam(required = false, defaultValue = "") String prefix) {
        var s3 = authService.getS3Client(connectionId, bucket);
        return s3Service.listUnfinishedUploads(s3, bucket, prefix);
    }

    @GetMapping(UNFINISHED_UPLOAD_PARTS)
    public UnfinishedUploadPartsDto measureUnfinishedUpload(
            @RequestParam UUID connectionId,
            @RequestParam String bucket,
            @RequestParam String key,
            @RequestParam String uploadId) {
        var s3 = authService.getS3Client(connectionId, bucket);
        return s3Service.measureUnfinishedUpload(s3, bucket, key, uploadId);
    }

    /** The Maintenance page's exposure check. Owner-only, deliberately not {@code getS3Client}:
     *  resolved through {@link AuthService#getConnection}, which never resolves a share, so a
     *  connection shared with the caller is not theirs to probe and answers the same not-found a
     *  wrong id would — never a 403, which would confirm the connection exists.
     *
     *  {@code bucket} is checked against the caller's ownership of the connection, not against
     *  a scoped connection's own {@code bucketPath}: an owner may therefore probe any bucket name
     *  reachable at their own endpoint, and only key selection is refused out of scope. Owner-only
     *  keeps that within one account's own storage, and the probe is unsigned and read-only, so
     *  the reading it produces tells the caller nothing their credentials could not already
     *  establish. Narrowing it to the connection's scope would be the stricter choice. */
    @GetMapping(BUCKET_EXPOSURE)
    public BucketExposureDto checkBucketExposure(@RequestParam UUID connectionId, @RequestParam String bucket) {
        var connection = authService.getConnection(connectionId);
        return bucketExposureService.checkExposure(connection, bucket);
    }

    /** The Maintenance page's size chunk. On a path create, presign and abort do not share, so a
     *  backend without this handler answers 404 here — which the page reads as "not available
     *  yet" — where a GET on an existing POST path would answer 405.
     *
     *  {@code prefix} is what keeps a scoped connection measuring only the part of the bucket it
     *  can see; without it a scoped cloud connection would report the whole bucket. Share-aware
     *  on purpose, unlike the exposure check: the gateway applies the caller's grant, so the walk
     *  is confined to it. */
    @GetMapping(BUCKET_SIZE)
    public BucketSizeChunkDto measureBucketChunk(
            @RequestParam UUID connectionId,
            @RequestParam String bucket,
            @RequestParam(required = false, defaultValue = "") String prefix,
            @RequestParam(required = false) String continuationToken) {
        var s3 = authService.getS3Client(connectionId, bucket);
        return s3Service.measureBucketChunk(s3, bucket, prefix, continuationToken);
    }

    /** Owner-only, and not by accident: CloudWatch reports figures for the whole bucket and
     *  cannot be narrowed to a prefix, so a caller holding a prefix grant must not be served a
     *  total their grant does not cover. Resolved through {@link AuthService#getConnection}, which
     *  never resolves a share — so a connection shared with the caller answers the same not-found
     *  a wrong id would, never a 403, which would itself confirm the connection exists. */
    @GetMapping(BUCKET_METRICS)
    public BucketMetricsDto readBucketMetrics(@RequestParam UUID connectionId, @RequestParam String bucket) {
        var connection = authService.getConnection(connectionId);
        return bucketMetricsService.read(connection, bucket);
    }

    @DeleteMapping("/object")
    public void deleteObject(
            @RequestParam UUID connectionId,
            @RequestParam String bucket,
            @RequestParam(required = false) String key,
            @RequestParam(required = false) String keyPrefix) {
        var s3 = authService.getS3Client(connectionId, bucket);
        if (key != null && !key.isEmpty()) {
            s3Service.deleteObject(s3, bucket, key);
            return;
        }
        if (keyPrefix != null && !keyPrefix.isEmpty()) {
            s3Service.deleteObjectsByPrefix(s3, bucket, keyPrefix);
            return;
        }
        throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Either key or keyPrefix parameter required");
    }

    @DeleteMapping("/object/folder/page")
    public FolderDeletePageDto deleteFolderPage(
            @RequestParam UUID connectionId,
            @RequestParam String bucket,
            @RequestParam String keyPrefix,
            @RequestParam(required = false) String continuationToken) {
        // Prefix matching is literal: without the slash, "a" would also delete "a-archive/".
        if (!keyPrefix.endsWith("/") || "/".equals(keyPrefix)) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "keyPrefix must name a folder and end in '/'");
        }
        return s3Service.deleteFolderPage(
                authService.getS3Client(connectionId, bucket), bucket, keyPrefix, continuationToken);
    }

    /** After a move: removes the folders its files left, where the storage keeps an emptied folder. */
    @PostMapping("/object/folder/emptied")
    public EmptiedFoldersDto deleteEmptiedFolders(
            @RequestParam UUID connectionId,
            @RequestParam String bucket,
            @Valid @RequestBody EmptiedFoldersRequest request) {
        var s3 = authService.getS3Client(connectionId, bucket);
        return new EmptiedFoldersDto(s3Service.deleteEmptiedFolders(s3, bucket, request.folders()));
    }

    @GetMapping(
            value = OBJECT_CONTENT,
            produces = {MediaType.APPLICATION_OCTET_STREAM_VALUE})
    public ResponseEntity<InputStreamResource> getObjectContent(
            @RequestParam UUID connectionId, @RequestParam String bucket, @RequestParam String key) {
        var s3 = authService.getS3Client(connectionId, bucket);
        var s3Object = s3Service.getObjectContent(s3, bucket, key);
        var inputStreamResource = new InputStreamResource(s3Object.releasingOnClose());

        HttpHeaders headers = new HttpHeaders();
        headers.setContentType(MediaType.APPLICATION_OCTET_STREAM);
        headers.setContentLength(s3Object.contentLength());

        return ResponseEntity.ok().headers(headers).body(inputStreamResource);
    }

    @GetMapping(value = "/object/metadata")
    public ObjectMetadataDto getObjectMetadata(
            @RequestParam UUID connectionId, @RequestParam String bucket, @RequestParam String key) {
        var s3 = authService.getS3Client(connectionId, bucket);
        var objectMetadata = s3Service.getObjectMetadata(s3, bucket, key);
        return new ObjectMetadataDto(objectMetadata);
    }

    @PostMapping(value = "/object/metadata")
    public ObjectMetadataDto setObjectMetadata(
            @RequestParam UUID connectionId,
            @RequestParam String bucket,
            @RequestParam String key,
            @RequestBody ObjectMetadataDto objectMetadataDto) {
        var s3 = authService.getS3Client(connectionId, bucket);
        return new ObjectMetadataDto(s3Service.setObjectMetadata(s3, bucket, key, objectMetadataDto));
    }

    /** The body is the file. Its type is a parameter: a form's or a multipart type would have the body parsed. */
    @SneakyThrows
    @PostMapping(value = OBJECT_CONTENT, consumes = MediaType.APPLICATION_OCTET_STREAM_VALUE)
    public WrittenObjectDto saveObject(
            @RequestParam UUID connectionId,
            @RequestParam String bucket,
            @RequestParam String key,
            @RequestParam(required = false) String contentType,
            @RequestHeader(value = HttpHeaders.IF_MATCH, required = false) String ifMatch,
            HttpServletRequest request) {
        try (ReceivedFile file = ReceivedFile.from(request);
                InputStream content = file.open()) {
            var s3 = authService.getS3Client(connectionId, bucket);
            return s3Service.saveObject(s3, bucket, key, content, file.size(), contentType, ifMatch);
        }
    }

    /** For clients from before the save took the file as its body. Goes with {@link MultipartBodyFilter}. */
    @Deprecated
    @SneakyThrows
    @PostMapping(value = OBJECT_CONTENT, consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    public WrittenObjectDto saveObjectFromForm(
            @RequestParam UUID connectionId,
            @RequestParam String bucket,
            @RequestParam String key,
            @RequestParam("file") MultipartFile file,
            @RequestHeader(value = HttpHeaders.IF_MATCH, required = false) String ifMatch) {
        var s3 = authService.getS3Client(connectionId, bucket);
        return s3Service.saveObject(s3, bucket, key, file, ifMatch);
    }

    @PostMapping(value = "/object/copy")
    public S3ObjectBrief copyObject(
            @RequestParam UUID connectionId, @Valid @RequestBody MoveCopyObjectRequest moveCopyObjectRequest) {
        var s3 = authService.getS3Client(connectionId, moveCopyObjectRequest.getSourceBucket());
        return s3Service.copyObject(s3, moveCopyObjectRequest);
    }
}
