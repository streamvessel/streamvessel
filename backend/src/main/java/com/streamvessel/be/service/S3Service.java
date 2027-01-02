package com.streamvessel.be.service;

import static com.streamvessel.be.util.KeyPrefixes.toFolderPrefix;

import com.streamvessel.be.controller.dto.BucketHistorySizeChunkDto;
import com.streamvessel.be.controller.dto.BucketSizeChunkDto;
import com.streamvessel.be.controller.dto.FolderDeletePageDto;
import com.streamvessel.be.controller.dto.ListPageDto;
import com.streamvessel.be.controller.dto.MoveCopyObjectRequest;
import com.streamvessel.be.controller.dto.ObjectMetadataDto;
import com.streamvessel.be.controller.dto.PresignedPartDto;
import com.streamvessel.be.controller.dto.PresignedPartsDto;
import com.streamvessel.be.controller.dto.S3ObjectBrief;
import com.streamvessel.be.controller.dto.UnfinishedUploadDto;
import com.streamvessel.be.controller.dto.UnfinishedUploadPartsDto;
import com.streamvessel.be.controller.dto.UploadLinkDto;
import com.streamvessel.be.controller.dto.UploadLinksDto;
import com.streamvessel.be.controller.dto.WrittenObjectDto;
import com.streamvessel.be.repository.entity.SharePermission;
import com.streamvessel.be.service.model.DeleteResult;
import com.streamvessel.be.service.model.ListMode;
import com.streamvessel.be.service.model.PartialDeleteException;
import com.streamvessel.be.service.model.PartialPrefixCopyException;
import com.streamvessel.be.service.model.PrefixCopy;
import com.streamvessel.be.service.model.PrefixCopyResult;
import com.streamvessel.be.service.model.RelayLinks;
import com.streamvessel.be.service.model.RelayedObject;
import com.streamvessel.be.service.model.RelayedObjectLinks;
import com.streamvessel.be.service.model.StorageClassReading;
import com.streamvessel.be.service.storage.BucketInfo;
import com.streamvessel.be.service.storage.BulkDeleteResponse;
import com.streamvessel.be.service.storage.ContentHeaderRules;
import com.streamvessel.be.service.storage.DeleteFailure;
import com.streamvessel.be.service.storage.FileOperation;
import com.streamvessel.be.service.storage.IfMatchCheck;
import com.streamvessel.be.service.storage.MultipartETag;
import com.streamvessel.be.service.storage.MultipartPart;
import com.streamvessel.be.service.storage.MultipartRules;
import com.streamvessel.be.service.storage.MultipartUploadPage;
import com.streamvessel.be.service.storage.MultipartUploadSummary;
import com.streamvessel.be.service.storage.NameTakenException;
import com.streamvessel.be.service.storage.ObjectAttributes;
import com.streamvessel.be.service.storage.ObjectMeta;
import com.streamvessel.be.service.storage.ObjectPage;
import com.streamvessel.be.service.storage.ObjectVersion;
import com.streamvessel.be.service.storage.ObjectVersionPage;
import com.streamvessel.be.service.storage.PrefixScan;
import com.streamvessel.be.service.storage.PresignedPut;
import com.streamvessel.be.service.storage.ScopeDeniedException;
import com.streamvessel.be.service.storage.ServerSideMultipartCopy;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StorageGateway;
import com.streamvessel.be.service.storage.StoredObjectContent;
import com.streamvessel.be.service.storage.UploadedPart;
import com.streamvessel.be.service.storage.UserMetadataRules;
import java.io.ByteArrayInputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Base64;
import java.util.Comparator;
import java.util.Date;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.BooleanSupplier;
import java.util.function.IntConsumer;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Collectors;
import java.util.stream.IntStream;
import lombok.RequiredArgsConstructor;
import lombok.SneakyThrows;
import lombok.extern.slf4j.Slf4j;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.server.ResponseStatusException;

@Service
@RequiredArgsConstructor
@Slf4j
public class S3Service {

    /** Starts the cursor of a walk whose files are done; no key holds a NUL. */
    private static final String EMPTY_FOLDERS = "\0";

    /** The web app's own GET links (viewers, tab link, archive and text reads); see
     *  docs/design-notes/secrets-and-storage.md. */
    public static final int INTERNAL_GET_LINK_MINUTES = 3 * 60;

    /** The web app's single-PUT upload link; see the same design note. */
    public static final int INTERNAL_PUT_LINK_MINUTES = 60;

    /** The most objects one {@code POST /object/relay-links/batch} relays. */
    public static final int MAX_OBJECTS_PER_RELAY_LINKS_REQUEST = 100;

    /** How many sources a relay batch reads at once; each is one metadata request to the storage. */
    static final int RELAYS_IN_FLIGHT = 8;

    /** The most keys one {@code POST /object/upload-links} signs. */
    public static final int MAX_KEYS_PER_UPLOAD_LINKS_REQUEST = 100;

    /**
     * What a browser tab may show inline, by extension: only formats browsers render, never a
     * scriptable one. Kept the same as tabSafeType in the web app's common/file-types.ts.
     */
    private static final Map<String, String> TAB_SAFE_TYPES = tabSafeTypes();

    private static Map<String, String> tabSafeTypes() {
        var types = new LinkedHashMap<String, String>();
        for (String ext : List.of("jpg", "jpeg", "jpe", "jfif", "pjpeg", "pjp")) {
            types.put(ext, "image/jpeg");
        }
        types.put("png", "image/png");
        types.put("apng", "image/apng");
        types.put("gif", "image/gif");
        types.put("webp", "image/webp");
        types.put("avif", "image/avif");
        types.put("bmp", "image/bmp");
        types.put("ico", "image/x-icon");
        types.put("mp4", "video/mp4");
        types.put("m4v", "video/mp4");
        types.put("webm", "video/webm");
        types.put("ogv", "video/ogg");
        types.put("mp3", "audio/mpeg");
        types.put("m4a", "audio/mp4");
        types.put("aac", "audio/aac");
        types.put("wav", "audio/wav");
        types.put("ogg", "audio/ogg");
        types.put("oga", "audio/ogg");
        types.put("opus", "audio/ogg");
        types.put("weba", "audio/webm");
        types.put("flac", "audio/flac");
        types.put("pdf", "application/pdf");
        // Without the charset a browser falls back to its locale's encoding and garbles UTF-8.
        for (String ext : List.of("txt", "text", "log", "md", "csv", "tsv")) {
            types.put(ext, "text/plain; charset=utf-8");
        }
        return Map.copyOf(types);
    }

    /** Part-URL lifetime. A 100-part window at 64 MiB with four parts in flight on a slow link
     *  finishes in ~2h, so this has wide headroom — and an expired part URL costs only another
     *  presign call, not a re-upload. */
    public static final int PART_URL_EXPIRATION_MINUTES = 12 * 60;

    public static final int MAX_PARTS_PER_PRESIGN_REQUEST = 100;

    /** Rows one unfinished-upload listing answers before it stops: ten pages of the S3 maximum. The
     *  answer shape has no room for a truncation flag, so a bucket with more is cleared in rounds. */
    static final int MAX_UNFINISHED_UPLOADS_LISTED = 10_000;

    private static final int UNFINISHED_UPLOADS_PAGE = 1_000;

    /** Provider round trips one listing makes, whatever survives the grant filter: the row ceiling
     *  bounds nothing when a decorator empties every page, and a marker that does not advance
     *  bounds nothing at all. */
    static final int MAX_UNFINISHED_UPLOAD_PAGES = 100;

    /** S3's highest valid part number. */
    private static final int MAX_PART_NUMBER = 10_000;
    /** S3's ceiling on parts in one upload. Numerically the same as {@link #MAX_PART_NUMBER} today,
     *  but a different limit — it bounds the completion manifest, not the numbering. */
    private static final int MAX_PARTS_PER_UPLOAD = 10_000;

    /** S3's own per-request ceiling, and the largest page {@link #listPage} answers. */
    public static final int MAX_PAGE_SIZE = 1000;

    /** Objects one size chunk counts at most. About fifty provider round trips; a provider
     *  answering fewer keys per page stops at the same object count, just after more pages. */
    static final int CHUNK_OBJECTS = 50_000;

    private static final String NO_SUCH_UPLOAD = "NoSuchUpload";
    private static final String UNCONFIRMED_UPLOAD = "NoSuchUpload: that upload is no longer open, "
            + "and any object at this key is not the one it would have produced";

    /**
     * One provider page under {@code path}, at most {@link #MAX_PAGE_SIZE} entries. The first
     * {@code CHILDREN} page also carries a row for the listed folder itself, keyed by its prefix. A
     * {@code FOLDERS} page drops the page's objects, so it can come back empty with a token still to
     * follow.
     */
    public ListPageDto listPage(
            StorageGateway gw, String bucket, String path, ListMode mode, int limit, String continuationToken) {
        if (limit < 1 || limit > MAX_PAGE_SIZE) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "limit must be between 1 and " + MAX_PAGE_SIZE);
        }
        String prefix = toFolderPrefix(path);
        ObjectPage page = gw.listPage(bucket, prefix, mode == ListMode.ALL ? null : "/", limit, continuationToken);
        List<S3ObjectBrief> rows = new ArrayList<>();
        page.commonPrefixes().forEach(p -> rows.add(new S3ObjectBrief(bucket, p, null, null)));
        if (mode != ListMode.FOLDERS) {
            rows.addAll(page.objects());
        }
        if (mode == ListMode.CHILDREN
                && continuationToken == null
                && rows.stream().noneMatch(row -> prefix.equals(row.getKey()))) {
            rows.add(new S3ObjectBrief(bucket, prefix, null, null));
        }
        return new ListPageDto(withPermissions(gw, bucket, rows), page.nextContinuationToken());
    }

    private static List<S3ObjectBrief> withPermissions(StorageGateway gw, String bucket, List<S3ObjectBrief> rows) {
        rows.forEach(row -> {
            row.setPermission(gw.permissionAt(bucket, row.getKey()));
            row.setHistory(gw.historyAt(bucket, row.getKey()));
        });
        return rows;
    }

    private static S3ObjectBrief withPermission(StorageGateway gw, S3ObjectBrief row) {
        row.setPermission(gw.permissionAt(row.getBucket(), row.getKey()));
        return row;
    }

    public String getPresignedLinkByKey(StorageGateway gw, String bucket, String key, int expirationMinutes) {
        return gw.presignGet(bucket, key, expirationMinutes, contentDisposition("attachment", key), null);
    }

    /** {@link #getPresignedLinkByKey}, or with {@code inline} {@link #getInternalTabLink}, for one version. */
    public String getVersionLink(
            StorageGateway gw, String bucket, String key, String versionId, int expirationMinutes, boolean inline) {
        String type = inline ? TAB_SAFE_TYPES.get(extensionOf(key)) : null;
        String disposition = contentDisposition(type == null ? "attachment" : "inline", key);
        return gw.presignGetVersion(bucket, key, versionId, expirationMinutes, disposition, type);
    }

    /**
     * The viewer's Open in new tab link: inline only for a passive type named by the key, with the
     * type forced from the name so a mislabelled object cannot run; anything else stays an
     * attachment, since inline its scripts would run on the bucket's origin. See
     * docs/design-notes/secrets-and-storage.md. Sign it for {@link #internalDownloadLinkMinutes}.
     */
    public String getInternalTabLink(StorageGateway gw, String bucket, String key, int expirationMinutes) {
        String type = TAB_SAFE_TYPES.get(extensionOf(key));
        if (type == null) {
            return getPresignedLinkByKey(gw, bucket, key, expirationMinutes);
        }
        return gw.presignGet(bucket, key, expirationMinutes, contentDisposition("inline", key), type);
    }

    private static String extensionOf(String key) {
        String name = key.substring(key.lastIndexOf('/') + 1);
        int dot = name.lastIndexOf('.');
        return dot < 1 ? "" : name.substring(dot + 1).toLowerCase(Locale.ROOT);
    }

    /**
     * The internal single-PUT link for each key, in order, and how long they last; one refused key
     * refuses them all. The lifetime is read after the keys are checked: reading it can wait on STS.
     */
    public UploadLinksDto getPresignedUploadLinksInternal(StorageGateway gw, String bucket, List<String> keys) {
        if (keys == null || keys.isEmpty() || keys.size() > MAX_KEYS_PER_UPLOAD_LINKS_REQUEST) {
            throw new ResponseStatusException(
                    HttpStatus.BAD_REQUEST, "keys must hold 1 to " + MAX_KEYS_PER_UPLOAD_LINKS_REQUEST + " keys");
        }
        keys.forEach(key -> requireNonBlank(bucket, key));
        keys.forEach(key -> requireRoomForNewFile(gw, bucket, key));
        int expirationMinutes = internalUploadLinkMinutes(gw);
        return new UploadLinksDto(
                keys.stream()
                        .map(key -> {
                            PresignedPut put = signNewFileUpload(gw, bucket, key, expirationMinutes);
                            return new UploadLinksDto.UploadLink(key, put.url(), headersOrNull(put));
                        })
                        .toList(),
                expirationMinutes);
    }

    /** How long {@code gw} signs the web app's internal download links: shorter for a share recipient
     *  or for keys that expire sooner. */
    public int internalDownloadLinkMinutes(StorageGateway gw) {
        return gw.effectivePresignMinutes(INTERNAL_GET_LINK_MINUTES);
    }

    /** How long {@code gw} signs the web app's multipart part URLs. */
    public int partUrlMinutes(StorageGateway gw) {
        return gw.effectivePresignMinutes(PART_URL_EXPIRATION_MINUTES);
    }

    /**
     * The web app's single-PUT link that stores {@code attributes} on the object, as a multipart
     * create would. The lifetime is read after the request is checked: reading it can wait on STS.
     */
    public UploadLinkDto getPresignedUploadLinkInternal(
            StorageGateway gw, String bucket, String key, ObjectAttributes attributes) {
        requireNonBlank(bucket, key);
        requireSignable(attributes);
        requireRoomForNewFile(gw, bucket, key);
        int minutes = internalUploadLinkMinutes(gw);
        PresignedPut put = gw.presignPut(bucket, key, minutes, false, attributes);
        return new UploadLinkDto(put.url(), put.headers(), gw.permissionAt(bucket, key), minutes);
    }

    /** The web app's part URLs, checked before their lifetime is read: reading it can wait on STS. */
    public PresignedPartsDto presignUploadParts(
            StorageGateway gw, String bucket, String key, String uploadId, List<Integer> partNumbers) {
        requireNonBlank(bucket, key, uploadId);
        validatePartNumbers(partNumbers);
        int minutes = partUrlMinutes(gw);
        return new PresignedPartsDto(presignUploadParts(gw, bucket, key, uploadId, partNumbers, minutes), minutes);
    }

    /** How long {@code gw} signs the web app's internal upload links: shorter for a share recipient. */
    public int internalUploadLinkMinutes(StorageGateway gw) {
        return gw.effectivePresignMinutes(INTERNAL_PUT_LINK_MINUTES);
    }

    /** The web app's internal single-PUT link, refused for a taken name the caller may not replace. */
    public PresignedPut getPresignedUploadLink(StorageGateway gw, String bucket, String key, int expirationMinutes) {
        requireNonBlank(bucket, key);
        requireRoomForNewFile(gw, bucket, key);
        return signNewFileUpload(gw, bucket, key, expirationMinutes);
    }

    /**
     * Unconditional for a caller who may replace. Anyone else gets the create-only form, which
     * carries the headers the browser must send where the provider keeps the condition.
     */
    private static PresignedPut signNewFileUpload(StorageGateway gw, String bucket, String key, int minutes) {
        return gw.presignPut(bucket, key, minutes, false, ObjectAttributes.NONE);
    }

    private static Map<String, String> headersOrNull(PresignedPut put) {
        return put.headers() == null || put.headers().isEmpty() ? null : put.headers();
    }

    /**
     * A presigned PUT that stores {@code attributes} on the object it creates and, with {@code
     * createOnly}, succeeds only while nothing is at the key; see {@link PresignedPut}.
     */
    public PresignedPut presignUpload(
            StorageGateway gw,
            String bucket,
            String key,
            int expirationMinutes,
            boolean createOnly,
            ObjectAttributes attributes) {
        requireNonBlank(bucket, key);
        requireSignable(attributes);
        return gw.presignPut(bucket, key, expirationMinutes, createOnly, attributes);
    }

    /** How long relay links last: the source's GET and the destination's PUT. */
    record RelayLinkMinutes(int sourceMinutes, int uploadMinutes) {

        /** What a caller is told: every relay needs both links. */
        public int shorter() {
            return Math.min(sourceMinutes, uploadMinutes);
        }
    }

    /** The links of one browser copy between two connections; see {@link RelayLinks}. The PUT never
     *  carries the source's Content-Disposition, which names the source key. */
    public RelayLinks relayLinks(
            StorageGateway source,
            String sourceBucket,
            String sourceKey,
            StorageGateway destination,
            String bucket,
            String key) {
        requireNonBlank(sourceBucket, sourceKey);
        requireNonBlank(bucket, key);
        return relayLinks(
                source, sourceBucket, sourceKey, destination, bucket, key, relayLinkMinutes(source, destination));
    }

    /** Lifetimes are read after the request is checked: reading them can wait on STS. */
    private RelayLinks relayLinks(
            StorageGateway source,
            String sourceBucket,
            String sourceKey,
            StorageGateway destination,
            String bucket,
            String key,
            RelayLinkMinutes minutes) {
        requireRoomForNewFile(destination, bucket, key);
        ObjectMeta sourceMetadata = source.getObjectMetadata(sourceBucket, sourceKey);
        String sourceUrl = getPresignedLinkByKey(source, sourceBucket, sourceKey, minutes.sourceMinutes());
        ObjectAttributes attributes = new ObjectAttributes(
                sourceMetadata.contentType(),
                sourceMetadata.contentEncoding(),
                sourceMetadata.contentLanguage(),
                sourceMetadata.cacheControl(),
                null,
                sourceMetadata.userMetadata());
        // A browser reads the source decoded, so a link labelled with its encoding would store
        // plain bytes as compressed ones.
        boolean signable = attributes.contentEncoding() == null
                && ContentHeaderRules.firstViolationWhenSigned(attributes).isEmpty()
                && UserMetadataRules.firstViolationWhenSigned(attributes.userMetadata())
                        .isEmpty();
        PresignedPut upload =
                signable ? destination.presignPut(bucket, key, minutes.uploadMinutes(), false, attributes) : null;
        return new RelayLinks(
                sourceMetadata, sourceUrl, upload, destination.permissionAt(bucket, key), minutes.shorter());
    }

    /**
     * {@link #relayLinks} for many objects between the same two buckets, in the order given. The
     * sources are read {@link #RELAYS_IN_FLIGHT} at a time; one the storage or the gateway refuses
     * refuses them all.
     */
    public List<RelayedObjectLinks> relayLinks(
            StorageGateway source,
            String sourceBucket,
            StorageGateway destination,
            String bucket,
            List<RelayedObject> objects) {
        if (objects == null || objects.isEmpty() || objects.size() > MAX_OBJECTS_PER_RELAY_LINKS_REQUEST) {
            throw new ResponseStatusException(
                    HttpStatus.BAD_REQUEST,
                    "objects must hold 1 to " + MAX_OBJECTS_PER_RELAY_LINKS_REQUEST + " objects");
        }
        objects.forEach(object -> {
            if (object == null) {
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "objects must not hold null");
            }
            requireNonBlank(sourceBucket, object.sourceKey());
            requireNonBlank(bucket, object.key());
        });
        RelayLinkMinutes minutes = relayLinkMinutes(source, destination);
        RelayLinks[] links = new RelayLinks[objects.size()];
        AtomicInteger next = new AtomicInteger();
        AtomicReference<Throwable> failure = new AtomicReference<>();
        try (ExecutorService workers = Executors.newVirtualThreadPerTaskExecutor()) {
            for (int i = 0; i < Math.min(RELAYS_IN_FLIGHT, objects.size()); i++) {
                workers.submit(() -> {
                    int index;
                    while (failure.get() == null && (index = next.getAndIncrement()) < objects.size()) {
                        RelayedObject object = objects.get(index);
                        try {
                            links[index] = relayLinks(
                                    source,
                                    sourceBucket,
                                    object.sourceKey(),
                                    destination,
                                    bucket,
                                    object.key(),
                                    minutes);
                        } catch (Throwable e) {
                            failure.compareAndSet(null, e);
                        }
                    }
                });
            }
        }
        switch (failure.get()) {
            case null -> {}
            case RuntimeException e -> throw e;
            case Error e -> throw e;
            default -> throw new IllegalStateException(failure.get());
        }
        return IntStream.range(0, links.length)
                .mapToObj(index -> new RelayedObjectLinks(objects.get(index), links[index]))
                .toList();
    }

    /** How long {@code source} and {@code destination} sign relay links; see {@link RelayLinkMinutes}. */
    RelayLinkMinutes relayLinkMinutes(StorageGateway source, StorageGateway destination) {
        return new RelayLinkMinutes(
                source.effectivePresignMinutes(INTERNAL_GET_LINK_MINUTES),
                destination.effectivePresignMinutes(INTERNAL_PUT_LINK_MINUTES));
    }

    public String createMultipartUpload(StorageGateway gw, String bucket, String key, ObjectAttributes attributes) {
        requireNonBlank(bucket, key);
        requireStorable(attributes);
        requireRoomForNewFile(gw, bucket, key);
        return gw.createMultipartUpload(bucket, key, attributes);
    }

    /** Upload only: a taken name is refused before sending, as not every provider honours a create-only link. */
    private static void requireRoomForNewFile(StorageGateway gw, String bucket, String key) {
        if (!mayReplace(gw, bucket, key) && gw.doesObjectExist(bucket, key)) {
            throw new NameTakenException();
        }
    }

    private static boolean mayReplace(StorageGateway gw, String bucket, String key) {
        return FileOperation.allowedBy(gw.permissionAt(bucket, key)).contains(FileOperation.REPLACE);
    }

    /**
     * @param expirationMinutes how long each part URL lasts. The browser path takes
     *                          {@link #PART_URL_EXPIRATION_MINUTES}, sized for an upload window; a
     *                          caller whose URLs land in someone else's context asks for less.
     */
    public List<PresignedPartDto> presignUploadParts(
            StorageGateway gw,
            String bucket,
            String key,
            String uploadId,
            List<Integer> partNumbers,
            int expirationMinutes) {
        requireNonBlank(bucket, key, uploadId);
        validatePartNumbers(partNumbers);
        return partNumbers.stream()
                .map(partNumber -> new PresignedPartDto(
                        partNumber,
                        gw.presignUploadPart(bucket, key, uploadId, partNumber, expirationMinutes),
                        gw.partETag(bucket, key, uploadId, partNumber)))
                .toList();
    }

    public S3ObjectBrief completeMultipartUpload(
            StorageGateway gw, String bucket, String key, String uploadId, List<MultipartPart> parts) {
        requireNonBlank(bucket, key, uploadId);
        validateParts(parts);
        List<MultipartPart> ordered = parts.stream()
                .map(part -> new MultipartPart(part.partNumber(), normaliseETag(part.eTag())))
                .sorted(Comparator.comparingInt(MultipartPart::partNumber))
                .toList();
        try {
            gw.completeMultipartUpload(bucket, key, uploadId, ordered);
        } catch (StorageException e) {
            return handleCompletionFailure(gw, bucket, key, ordered, e);
        }
        return completedObject(gw, bucket, key, headQuietly(gw, bucket, key));
    }

    public void abortMultipartUpload(StorageGateway gw, String bucket, String key, String uploadId) {
        abortMultipartUploadIfPresent(gw, bucket, key, uploadId);
    }

    /**
     * @return false when the provider had no such upload at that key. The browser can ignore that —
     *         it fires abort from both an explicit cancel and beforeunload, which race, and it always
     *         replays the key it opened. A caller working from a transcript cannot: a mistyped key or
     *         a truncated uploadId answers the same way, and reporting it as discarded leaves an
     *         upload billing parts that nothing in this product can list or reach again.
     */
    public boolean abortMultipartUploadIfPresent(StorageGateway gw, String bucket, String key, String uploadId) {
        requireNonBlank(bucket, key, uploadId);
        try {
            gw.abortMultipartUpload(bucket, key, uploadId);
            return true;
        } catch (StorageException e) {
            if (isUploadAlreadyGone(e)) {
                return false;
            }
            throw e;
        }
    }

    /** A stale uploadId can come back as a plain HTTP 404 without the NoSuchUpload code, depending
     *  on the provider — either way the desired end state (gone) is already reached. A 404 that
     *  *does* name its cause is not that case: NoSuchBucket must surface, or abort answers 204
     *  while the upload it failed to reach keeps accruing storage charges. */
    private static boolean isUploadAlreadyGone(StorageException e) {
        return NO_SUCH_UPLOAD.equals(e.getErrorCode())
                || (e.getStatusCode() == 404 && (e.getErrorCode() == null || "NotFound".equals(e.getErrorCode())));
    }

    /**
     * Every open multipart upload under {@code prefix}, drained through the provider's markers up
     * to {@link #MAX_UNFINISHED_UPLOADS_LISTED}. Provider refusals become the statuses the
     * Maintenance page reads, see {@link #asMaintenanceFailure}.
     */
    public List<UnfinishedUploadDto> listUnfinishedUploads(StorageGateway gw, String bucket, String prefix) {
        List<UnfinishedUploadDto> uploads = new ArrayList<>();
        String keyMarker = null;
        String uploadIdMarker = null;
        int pages = 0;
        try {
            while (true) {
                MultipartUploadPage page =
                        gw.listMultipartUploads(bucket, prefix, UNFINISHED_UPLOADS_PAGE, keyMarker, uploadIdMarker);
                for (MultipartUploadSummary upload : page.uploads()) {
                    uploads.add(new UnfinishedUploadDto(
                            bucket, upload.key(), upload.uploadId(), isoInstantOrEmpty(upload.initiatedAt())));
                }
                if (!page.truncated()) {
                    return uploads;
                }
                if (++pages >= MAX_UNFINISHED_UPLOAD_PAGES) {
                    log.warn(
                            "Unfinished upload listing stopped after {} pages in bucket {} under '{}'; {} rows kept",
                            pages,
                            bucket,
                            prefix,
                            uploads.size());
                    return uploads;
                }
                if (uploads.size() >= MAX_UNFINISHED_UPLOADS_LISTED) {
                    log.warn(
                            "Unfinished upload listing stopped at {} rows in bucket {} under '{}'; more are open",
                            uploads.size(),
                            bucket,
                            prefix);
                    return uploads;
                }
                if (isBlank(page.nextKeyMarker()) && isBlank(page.nextUploadIdMarker())) {
                    log.warn("Provider reported a truncated upload listing with no markers in bucket {}", bucket);
                    return uploads;
                }
                keyMarker = isBlank(page.nextKeyMarker()) ? null : page.nextKeyMarker();
                uploadIdMarker = isBlank(page.nextUploadIdMarker()) ? null : page.nextUploadIdMarker();
            }
        } catch (StorageException e) {
            throw asMaintenanceFailure(e);
        }
    }

    /** The parts one open upload holds so far, summed: one {@code ListParts} per call, on demand. */
    public UnfinishedUploadPartsDto measureUnfinishedUpload(
            StorageGateway gw, String bucket, String key, String uploadId) {
        requireNonBlank(bucket, key, uploadId);
        try {
            List<UploadedPart> parts = gw.listParts(bucket, key, uploadId);
            long bytes = 0;
            for (UploadedPart part : parts) {
                bytes += part.size();
            }
            return new UnfinishedUploadPartsDto(parts.size(), bytes);
        } catch (StorageException e) {
            throw asMaintenanceFailure(e);
        }
    }

    /**
     * One bounded piece of a bucket count: every object under {@code prefix} at any depth, summed
     * until {@link #CHUNK_OBJECTS} objects have been counted or the listing ends, with the position
     * to continue from.
     *
     * <p>Bounded per call on purpose. An unbounded server-side drain holds one HTTP request open for
     * as long as the bucket takes to list, and nginx's 600 s read timeout would cut exactly the
     * buckets this feature exists for — losing everything counted. {@link PrefixScan} supplies the
     * request budget that stops a provider whose marker never advances; there is deliberately no
     * second page guard beside it.
     *
     * <p>A refused continuation token — an HTTP 400 naming {@code InvalidArgument} or
     * {@code InvalidToken}, nothing broader — restarts the count from the beginning and is reported
     * as {@code restarted}, so a scoped cloud connection behaves the way the device path does. Every
     * other failure maps through {@link #asMaintenanceFailure} and leaves the caller's stored
     * position untouched.
     */
    public BucketSizeChunkDto measureBucketChunk(
            StorageGateway gw, String bucket, String prefix, String continuationToken) {
        try {
            return countChunk(gw, bucket, prefix, continuationToken, false);
        } catch (StorageException e) {
            if (isRefusedToken(e) && !isBlank(continuationToken)) {
                log.warn(
                        "Continuation token refused in bucket {} under '{}'; counting again from the start",
                        bucket,
                        prefix);
                try {
                    return countChunk(gw, bucket, prefix, null, true);
                } catch (StorageException restartFailure) {
                    // Mapped like any other failure, and deliberately not retried: a refusal with
                    // no token supplied is not a refused token. Nothing above maps a raw
                    // StorageException, so leaving this one uncaught would answer 500 where the
                    // first attempt's identical failure answers 403 or 501.
                    throw asMaintenanceFailure(restartFailure);
                }
            }
            throw asMaintenanceFailure(e);
        }
    }

    /** Entries one history-size chunk lists at most: as many as a size chunk counts. */
    public static final int HISTORY_CHUNK_ENTRIES = CHUNK_OBJECTS;

    /**
     * One bounded piece of a walk over a bucket's history under {@code prefix}: its old versions'
     * bytes and count and its delete markers, listed with ListObjectVersions until
     * {@link #HISTORY_CHUNK_ENTRIES} entries, as many pages as those fill, or the end, with both
     * markers to continue from. Bounded
     * for the reasons {@link #measureBucketChunk} is; each page is summed and dropped, so the heap
     * holds one page at a time. Failures map as the size chunk's do.
     */
    public BucketHistorySizeChunkDto measureBucketHistoryChunk(
            StorageGateway gw, String bucket, String prefix, String keyMarker, String versionIdMarker) {
        return measureBucketHistoryChunk(
                gw, bucket, prefix, keyMarker, versionIdMarker, MAX_PAGE_SIZE, HISTORY_CHUNK_ENTRIES);
    }

    /** {@link #measureBucketHistoryChunk} with its page size and ceiling named, so a test can cross chunks. */
    public BucketHistorySizeChunkDto measureBucketHistoryChunk(
            StorageGateway gw,
            String bucket,
            String prefix,
            String keyMarker,
            String versionIdMarker,
            int pageSize,
            int chunkEntries) {
        if (bucket == null || bucket.isBlank()) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "A bucket is required");
        }
        String fromKey = isBlank(keyMarker) ? null : keyMarker;
        String fromVersion = fromKey == null || isBlank(versionIdMarker) ? null : versionIdMarker;
        long noncurrentBytes = 0;
        int noncurrentVersions = 0;
        int deleteMarkers = 0;
        int entries = 0;
        // Pages bound the chunk too: on a share the gateway drops entries outside the grant, so a
        // page can count nothing and the entry bound alone would let one call walk the whole bucket.
        int pageBudget = Math.max(1, (chunkEntries + pageSize - 1) / pageSize);
        int pages = 0;
        try {
            while (entries < chunkEntries && pages < pageBudget) {
                pages++;
                int asked = Math.min(pageSize, chunkEntries - entries);
                ObjectVersionPage page =
                        gw.listVersionsPage(bucket, prefix == null ? "" : prefix, null, asked, fromKey, fromVersion);
                for (ObjectVersion entry : page.versions()) {
                    entries++;
                    if (entry.deleteMarker()) {
                        deleteMarkers++;
                    } else if (!entry.latest()) {
                        noncurrentVersions++;
                        noncurrentBytes += entry.size() == null ? 0 : entry.size();
                    }
                }
                String nextKey = isBlank(page.nextKeyMarker()) ? null : page.nextKeyMarker();
                String nextVersion = isBlank(page.nextVersionIdMarker()) ? null : page.nextVersionIdMarker();
                boolean ended = nextKey == null && nextVersion == null;
                // A marker that does not move would walk the same page for ever.
                boolean stuck = !ended && Objects.equals(nextKey, fromKey) && Objects.equals(nextVersion, fromVersion);
                if (stuck) {
                    log.warn("Provider repeated its version-listing markers in bucket {}; ending the walk", bucket);
                }
                if (ended || stuck) {
                    fromKey = null;
                    fromVersion = null;
                    break;
                }
                fromKey = nextKey;
                fromVersion = nextVersion;
            }
        } catch (StorageException e) {
            throw asMaintenanceFailure(e);
        }
        return new BucketHistorySizeChunkDto(
                bucket, noncurrentBytes, noncurrentVersions, deleteMarkers, entries, fromKey, fromVersion);
    }

    private BucketSizeChunkDto countChunk(
            StorageGateway gw, String bucket, String prefix, String token, boolean restarted) {
        long[] bytes = {0};
        PrefixScan.Chunk chunk = PrefixScan.scanFrom(gw, bucket, prefix, CHUNK_OBJECTS, token, objects -> {
            for (S3ObjectBrief object : objects) {
                bytes[0] += object.getSize() == null ? 0 : object.getSize();
            }
            return true;
        });
        return new BucketSizeChunkDto(bucket, bytes[0], chunk.scanned(), chunk.nextToken(), restarted);
    }

    private static boolean isRefusedToken(StorageException e) {
        return e.getKind() == StorageException.Kind.SERVICE
                && e.getStatusCode() == 400
                && ("InvalidArgument".equals(e.getErrorCode()) || "InvalidToken".equals(e.getErrorCode()));
    }

    /** Fixed three-digit fraction, to agree with the device path's {@code toISOString()}: the
     *  built-in {@link DateTimeFormatter#ISO_INSTANT} drops the fraction when it is zero, so the
     *  two paths would otherwise format the same instant differently and sort inconsistently. */
    private static final DateTimeFormatter UNFINISHED_UPLOAD_INITIATED_FORMAT =
            DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'").withZone(ZoneOffset.UTC);

    private static String isoInstantOrEmpty(Date date) {
        return date == null ? "" : UNFINISHED_UPLOAD_INITIATED_FORMAT.format(date.toInstant());
    }

    /** A provider that sends an empty marker element has sent no marker; treating "" as a position
     *  restarts the listing at page one and re-reads the same rows to the ceiling. */
    private static boolean isBlank(String marker) {
        return marker == null || marker.isBlank();
    }

    /**
     * The statuses the Maintenance page distinguishes: 403 is "no permission to check this bucket",
     * 501 is "this provider cannot list uploads", 400 is the caller's own bucket or upload id. It
     * reads 404 and 405 as "this backend has no such endpoint yet", so nothing here may answer
     * either. A client-side failure stays what it is, a 500: a network fault is a failure, not a
     * provider that lacks the operation. A bare 404 reaches this from either route; it is answered
     * as {@code NoSuchUpload} in both, because a 404 must never leave this method and a listing
     * cannot 404 for any other reason a caller can act on.
     */
    private static RuntimeException asMaintenanceFailure(StorageException e) {
        if (e.getKind() != StorageException.Kind.SERVICE) {
            return e;
        }
        if (e.isNotImplemented()) {
            return new MultipartUploadException(HttpStatus.NOT_IMPLEMENTED, "NotImplemented");
        }
        // Bad keys (InvalidAccessKeyId, SignatureDoesNotMatch) are no denial of this bucket: they go
        // to StorageExceptionAdvice, which keeps the 403 and names the provider's code.
        if (e.isAccessDenied()) {
            return new MultipartUploadException(HttpStatus.FORBIDDEN, "AccessDenied");
        }
        if ("NoSuchBucket".equals(e.getErrorCode())) {
            return new MultipartUploadException(HttpStatus.BAD_REQUEST, "NoSuchBucket");
        }
        if (e.isNoSuchUpload()) {
            return new MultipartUploadException(HttpStatus.BAD_REQUEST, NO_SUCH_UPLOAD);
        }
        return e;
    }

    public boolean doesObjectExist(StorageGateway gw, String bucket, String key) {
        return gw.doesObjectExist(bucket, key);
    }

    public StoredObjectContent getObjectContent(StorageGateway gw, String bucket, String key) {
        return gw.getObject(bucket, key);
    }

    /** The form file of {@link #saveObject(StorageGateway, String, String, InputStream, long, String, String)}. */
    @SneakyThrows
    public WrittenObjectDto saveObject(
            StorageGateway gw, String bucket, String key, MultipartFile file, String ifMatch) {
        // A large part is spooled to a temp file, so its stream holds a descriptor until closed.
        try (InputStream content = file.getInputStream()) {
            return saveObject(gw, bucket, key, content, file.getSize(), file.getContentType(), ifMatch);
        }
    }

    /** The byte form of {@link #saveObject(StorageGateway, String, String, InputStream, long, String, String)}. */
    public WrittenObjectDto saveObject(
            StorageGateway gw, String bucket, String key, byte[] content, String contentType, String ifMatch) {
        return saveObject(gw, bucket, key, new ByteArrayInputStream(content), content.length, contentType, ifMatch);
    }

    /**
     * Writes the file. A non-null {@code ifMatch} writes it only if the object is still that
     * revision; otherwise nothing is written and a {@link WriteConflictException} is thrown. Null
     * writes unconditionally. The answer carries the new revision's ETag and, for a conditional
     * write, how the condition was held, which depends on what the gateway's provider honours.
     */
    public WrittenObjectDto saveObject(
            StorageGateway gw,
            String bucket,
            String key,
            InputStream content,
            long size,
            String contentType,
            String ifMatch) {
        ObjectAttributes attributes = contentTypeOnly(contentType);
        String expectedETag = isBlank(ifMatch) ? null : ifMatch;
        IfMatchCheck check = checkIfMatch(gw, bucket, key, expectedETag);
        String etag = conditionalPut(gw, bucket, key, content, attributes, size, expectedETag);
        return new WrittenObjectDto(bucket, key, size, new Date(), gw.permissionAt(bucket, key), etag, check);
    }

    /**
     * Where the provider is not known to honour {@code If-Match}, compares the object's current ETag
     * first, so a stale save is refused rather than silently written. The header is still sent: a
     * provider that does honour it closes the moment between the two calls. A missing object fails
     * here as the 404 AWS answers for it.
     */
    private static IfMatchCheck checkIfMatch(StorageGateway gw, String bucket, String key, String expectedETag) {
        if (expectedETag == null) {
            return null;
        }
        if (gw.capabilities().honoursIfMatch()) {
            return IfMatchCheck.CHECKED_BY_PROVIDER;
        }
        String currentETag;
        try {
            currentETag = gw.getObjectMetadata(bucket, key).eTag();
        } catch (StorageException e) {
            if (e.getKind() == StorageException.Kind.SERVICE && e.getStatusCode() == 404) {
                throw bucketMissingOr(gw, bucket, key, e);
            }
            throw e;
        }
        if (!sameRevision(expectedETag, currentETag)) {
            throw WriteConflictException.foundBeforeWrite(expectedETag, currentETag);
        }
        return IfMatchCheck.CHECKED_BEFORE_WRITE;
    }

    /**
     * A HEAD's 404 has no body, so it cannot say whether the key or the whole bucket is gone; a
     * listing can, and a missing bucket must not read as a deleted object. Anything else the
     * listing answers says nothing about the bucket, so the key's 404 stands.
     */
    private static StorageException bucketMissingOr(
            StorageGateway gw, String bucket, String key, StorageException keyMissing) {
        try {
            gw.listPage(bucket, key, null, 1, null);
        } catch (StorageException listing) {
            if ("NoSuchBucket".equals(listing.getErrorCode())) {
                return listing;
            }
        } catch (RuntimeException refused) {
            // A scope may refuse the listing; that leaves the key's 404 as the answer.
        }
        return keyMissing;
    }

    /** One entity tag in an {@code If-Match} list: quoted (weak or strong), the wildcard, or a bare token. */
    private static final Pattern IF_MATCH_ENTRY = Pattern.compile("(?:W/)?\"[^\"]*\"|\\*|[^,\\s]+");

    /**
     * Whether {@code If-Match: expected}, which may list several tags, names the object whose ETag
     * is {@code current}, by HTTP's strong comparison (RFC 9110 13.1.1): {@code *} matches any
     * object, a weak tag on either side matches nothing, quotes do not count and hex compares in any
     * case. An object reported without an ETag matches nothing, as it cannot be shown to be the
     * revision read.
     */
    public static boolean sameRevision(String expected, String current) {
        boolean currentIsStrong = current != null && !current.strip().startsWith("W/");
        Matcher entries = IF_MATCH_ENTRY.matcher(expected);
        while (entries.find()) {
            String entry = entries.group();
            if (entry.equals("*")
                    || (currentIsStrong
                            && !entry.startsWith("W/")
                            && MultipartETag.normalise(entry).equalsIgnoreCase(MultipartETag.normalise(current)))) {
                return true;
            }
        }
        return false;
    }

    /** Only a write that carried If-Match can lose it; any other 412 stays a storage refusal. */
    private static String conditionalPut(
            StorageGateway gw,
            String bucket,
            String key,
            InputStream content,
            ObjectAttributes attributes,
            long contentLength,
            String expectedETag) {
        try {
            return gw.putObject(bucket, key, content, attributes, contentLength, expectedETag);
        } catch (StorageException e) {
            if (expectedETag != null && e.getKind() == StorageException.Kind.SERVICE && e.isWriteConflict()) {
                throw new WriteConflictException(e);
            }
            throw e;
        }
    }

    public void deleteObject(StorageGateway gw, String bucket, String key) {
        gw.deleteObject(bucket, key);
    }

    /** Deletes up to one page under {@code keyPrefix}, at any depth, resuming after the key the last page ended on. */
    public FolderDeletePageDto deleteFolderPage(
            StorageGateway gw, String bucket, String keyPrefix, String continuationToken) {
        String startAfter = isBlank(continuationToken) ? null : decodeFolderCursor(continuationToken);
        if (startAfter != null && startAfter.startsWith(EMPTY_FOLDERS)) {
            String next = deleteEmptyFolders(gw, bucket, keyPrefix, startAfter.substring(EMPTY_FOLDERS.length()));
            return new FolderDeletePageDto(0, List.of(), List.of(), next);
        }
        ObjectPage page = gw.listPageAfter(bucket, keyPrefix, MAX_PAGE_SIZE, startAfter);
        List<String> keys = page.objects().stream().map(S3ObjectBrief::getKey).toList();
        BulkDeleteResponse response = gw.bulkDelete(bucket, keys);
        List<DeleteFailure> refused = response.refused();
        if (!refused.isEmpty()) {
            logRefusals(bucket, refused);
        }
        // A provider that ignores StartAfter lists the same refused keys again; ending there stops the walk.
        boolean more = !isBlank(page.nextContinuationToken())
                && !keys.isEmpty()
                && !keys.getLast().equals(startAfter);
        String next = more ? encodeFolderCursor(keys.getLast()) : deleteEmptyFolders(gw, bucket, keyPrefix, null);
        List<String> deletedKeys = deletedKeysInListingOrder(keys, response);
        return new FolderDeletePageDto(
                deletedKeys.size(),
                deletedKeys,
                refused.stream()
                        .map(failure -> new FolderDeletePageDto.RefusedKey(failure.key(), failure.code()))
                        .toList(),
                next);
    }

    private static boolean removedEmptyFolders(StorageGateway gw, String bucket, String keyPrefix) {
        return removedFolders(bucket, () -> {
            // A share may reach below this folder without covering it.
            if (gw.permissionAt(bucket, keyPrefix) == SharePermission.FULL) {
                String resume = gw.deleteEmptyFolders(bucket, keyPrefix, null);
                while (resume != null) {
                    resume = gw.deleteEmptyFolders(bucket, keyPrefix, resume);
                }
            }
            return true;
        });
    }

    /** The files are gone by now, so a folder that stays is reported and never fails the call. */
    private static boolean removedFolders(String bucket, BooleanSupplier removal) {
        try {
            return removal.getAsBoolean();
        } catch (StorageException | ScopeDeniedException e) {
            log.warn("Emptied folders stay in bucket {}: {}", bucket, e.getMessage());
            return false;
        }
    }

    /** Each folder {@code key} is in, from {@code prefix} down, with its closing slash. */
    private static List<String> foldersOf(String key, String prefix) {
        return IntStream.rangeClosed(Math.max(prefix.length(), 1), key.length())
                .filter(end -> key.charAt(end - 1) == '/')
                .mapToObj(end -> key.substring(0, end))
                .toList();
    }

    private static String deleteEmptyFolders(StorageGateway gw, String bucket, String keyPrefix, String resume) {
        // Asked first: a share may reach below this folder without covering it, and its files are gone by now.
        if (gw.permissionAt(bucket, keyPrefix) != SharePermission.FULL) {
            return null;
        }
        String next = gw.deleteEmptyFolders(bucket, keyPrefix, resume);
        return next == null ? null : encodeFolderCursor(EMPTY_FOLDERS + next);
    }

    /** Removes the folders a move emptied, and answers those still there. */
    public List<String> deleteEmptiedFolders(StorageGateway gw, String bucket, List<String> folders) {
        // A folder with no name would address the bucket itself.
        if (folders.stream()
                .anyMatch(folder ->
                        !folder.endsWith("/") || folder.replace("/", "").isBlank())) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Each folder must have a name and end in '/'");
        }
        // A share may reach below a moved folder without covering it.
        Map<Boolean, List<String>> byFullPermission = folders.stream()
                .collect(Collectors.partitioningBy(folder -> gw.permissionAt(bucket, folder) == SharePermission.FULL));
        List<String> kept = new ArrayList<>(byFullPermission.get(false));
        if (!byFullPermission.get(true).isEmpty()) {
            kept.addAll(gw.deleteEmptiedFolders(bucket, byFullPermission.get(true)));
        }
        return kept;
    }

    /** A backend that names no deletion took every listed key it did not refuse. */
    private static List<String> deletedKeysInListingOrder(List<String> keys, BulkDeleteResponse response) {
        Set<String> refusedKeys =
                response.refused().stream().map(DeleteFailure::key).collect(Collectors.toSet());
        if (response.deletedKeys().isEmpty()) {
            return keys.stream().filter(key -> !refusedKeys.contains(key)).toList();
        }
        Set<String> deleted = new HashSet<>(response.deletedKeys());
        deleted.removeAll(refusedKeys);
        return keys.stream().filter(deleted::contains).toList();
    }

    // Base64: Angular's query encoder leaves '+' alone, which the server would read back as a space.
    private static String encodeFolderCursor(String key) {
        return Base64.getUrlEncoder().withoutPadding().encodeToString(key.getBytes(StandardCharsets.UTF_8));
    }

    private static String decodeFolderCursor(String cursor) {
        try {
            return new String(Base64.getUrlDecoder().decode(cursor), StandardCharsets.UTF_8);
        } catch (IllegalArgumentException e) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "continuationToken is not one this call issued");
        }
    }

    /**
     * A refused key becomes an error rather than a report, unlike
     * {@link #deleteObjectsByPrefixPaged}: this variant answers {@code void} to a caller that
     * renders nothing, so a refusal has nowhere to surface except the status code.
     *
     * <p>It still under-deletes silently for another reason: {@code listKeys} returns one page, so
     * a prefix holding more than ~1000 objects loses the remainder without a word.
     */
    public void deleteObjectsByPrefix(StorageGateway gw, String bucket, String keyPrefix) {
        List<DeleteFailure> failures = gw.deleteObjects(bucket, gw.listKeys(bucket, keyPrefix));
        if (!failures.isEmpty()) {
            logRefusals(bucket, failures);
            throw new ResponseStatusException(HttpStatus.BAD_GATEWAY, describe(failures));
        }
    }

    /** Names one refusal and counts the rest — a prefix can be refused by the thousand. */
    private static String describe(List<DeleteFailure> failures) {
        DeleteFailure first = failures.getFirst();
        return "%d object(s) could not be deleted and still exist, e.g. '%s' (%s)."
                .formatted(failures.size(), first.key(), first.code());
    }

    /**
     * The provider's own wording, which neither caller relays: the REST message and the MCP note
     * both carry the code alone, so this is the only place the detail behind a partial delete is
     * recoverable.
     */
    private void logRefusals(String bucket, List<DeleteFailure> failures) {
        log.warn(
                "Bulk delete on '{}' refused {} key(s); first: {} {} {}",
                bucket,
                failures.size(),
                failures.getFirst().key(),
                failures.getFirst().code(),
                failures.getFirst().message());
    }

    /**
     * Deletes every object under {@code keyPrefix} page by page, up to {@code maxObjects}. Unlike
     * the single-page {@link #deleteObjectsByPrefix} it reports what it did — and a failure partway
     * is a {@link PartialDeleteException} carrying the running count, since the objects already
     * deleted are irreversible. A failure before the first batch rethrows.
     *
     * {@link PrefixScan} spends the ceiling on keys the backend returned rather than on keys that
     * were removed, so a backend that refuses everything ends the run instead of walking the whole
     * prefix looking for keys it is allowed to delete.
     */
    public DeleteResult deleteObjectsByPrefixPaged(
            StorageGateway gw, String bucket, String keyPrefix, int maxObjects, IntConsumer onProgress) {
        List<DeleteFailure> failures = new ArrayList<>();
        // A holder because the catch below has to read it: when the walk stops partway it is the
        // only record of what was already destroyed.
        int[] deleted = {0};
        try {
            PrefixScan.Result scan = PrefixScan.scan(gw, bucket, keyPrefix, maxObjects, objects -> {
                List<String> keys = objects.stream().map(S3ObjectBrief::getKey).toList();
                if (!keys.isEmpty()) {
                    List<DeleteFailure> refused = gw.deleteObjects(bucket, keys);
                    if (!refused.isEmpty()) {
                        logRefusals(bucket, refused);
                    }
                    failures.addAll(refused);
                    deleted[0] += keys.size() - refused.size();
                    onProgress.accept(keys.size() - refused.size());
                }
                return true;
            });
            boolean foldersLeft = !scan.truncated() && !removedEmptyFolders(gw, bucket, keyPrefix);
            return new DeleteResult(deleted[0], failures, scan.truncated(), foldersLeft);
        } catch (StorageException e) {
            // Refused keys are not deletions: with nothing destroyed there is no partial delete to
            // report, and the storage error already describes the situation exactly.
            if (deleted[0] == 0) {
                throw e;
            }
            throw new PartialDeleteException(deleted[0], e);
        }
    }

    /**
     * Copies every object under the source prefix to the destination, page by page, up to
     * {@code maxObjects} — and on a move deletes each source once its copy has landed.
     *
     * A copy is one request per object where a delete is one per thousand, so this walks a far
     * smaller ceiling than {@link #deleteObjectsByPrefixPaged} and reports truncation the same way.
     *
     * The first failure ends the run: each copy is its own request, so a failure is a real error
     * rather than one key the provider singled out, and the next five hundred would almost certainly
     * fail the same way. What was copied stays copied, so both counts leave on a
     * {@link PartialPrefixCopyException}.
     *
     * A {@code ScopeDeniedException} is caught alongside a storage failure, and for a worse reason
     * than tidiness: on a move it arrives from the page delete, after every copy in that page has
     * already landed. Letting it escape would report a bare permission error to a caller whose
     * folder had just been duplicated.
     */
    public PrefixCopyResult copyObjectsByPrefixPaged(
            StorageGateway gw, PrefixCopy request, int maxObjects, IntConsumer onProgress) {
        List<DeleteFailure> undeleted = new ArrayList<>();
        int[] copied = {0};
        int[] sourcesDeleted = {0};
        Set<String> emptied = new LinkedHashSet<>();
        try {
            PrefixScan.Result scan =
                    PrefixScan.scan(gw, request.sourceBucket(), request.sourcePrefix(), maxObjects, objects -> {
                        List<String> moved = new ArrayList<>();
                        for (S3ObjectBrief object : objects) {
                            gw.copyObject(
                                    request.sourceBucket(),
                                    object.getKey(),
                                    request.destinationBucket(),
                                    request.destinationKeyFor(object.getKey()));
                            copied[0]++;
                            moved.add(object.getKey());
                        }
                        if (request.move() && !moved.isEmpty()) {
                            // After the whole page's copies, so a failure part-way through the page
                            // has not yet removed anything it did not copy.
                            List<DeleteFailure> refused = gw.deleteObjects(request.sourceBucket(), moved);
                            if (!refused.isEmpty()) {
                                logRefusals(request.sourceBucket(), refused);
                            }
                            undeleted.addAll(refused);
                            sourcesDeleted[0] += moved.size() - refused.size();
                            moved.forEach(key -> emptied.addAll(foldersOf(key, request.sourcePrefix())));
                        }
                        onProgress.accept(objects.size());
                        return true;
                    });
            boolean removed = emptied.isEmpty()
                    || removedFolders(
                            request.sourceBucket(),
                            () -> gw.deleteEmptiedFolders(request.sourceBucket(), List.copyOf(emptied))
                                    .isEmpty());
            // A folder that still holds what was refused, or not looked at yet, is meant to stay.
            boolean foldersLeft = !removed && undeleted.isEmpty() && !scan.truncated();
            return new PrefixCopyResult(copied[0], undeleted, scan.truncated(), foldersLeft);
        } catch (StorageException | ScopeDeniedException e) {
            if (copied[0] == 0) {
                throw e;
            }
            throw new PartialPrefixCopyException(copied[0], sourcesDeleted[0], e);
        }
    }

    /**
     * One bulk delete of keys the caller chose, reporting what the backend refused. Unlike the two
     * prefix paths this did not pick the keys, so it cannot say whether an accepted one was ever
     * there — only the caller can.
     */
    public List<DeleteFailure> deleteObjects(StorageGateway gw, String bucket, List<String> keys) {
        List<DeleteFailure> refused = gw.deleteObjects(bucket, keys);
        if (!refused.isEmpty()) {
            // The provider's reason lives nowhere else: DeleteFailure#message never reaches a caller.
            logRefusals(bucket, refused);
        }
        return refused;
    }

    public List<String> getBucketList(StorageGateway gw) {
        return gw.listBuckets().stream().map(BucketInfo::name).toList();
    }

    public ObjectMeta getObjectMetadata(StorageGateway gw, String bucket, String key) {
        return gw.getObjectMetadata(bucket, key);
    }

    public ObjectMeta setObjectMetadata(
            StorageGateway gw, String bucket, String key, ObjectMetadataDto objectMetadataDto) {
        // Deliberately unvalidated: this endpoint replaces metadata an object already carries, so
        // refusing a value written before the rules existed would leave it uneditable.
        Map<String, String> userMetadata = objectMetadataDto.getUserMetadata().stream()
                .collect(Collectors.toMap(ObjectMetadataDto.KeyValue::getKey, ObjectMetadataDto.KeyValue::getValue));
        Map<String, Object> headers = objectMetadataDto.getMetadata().stream()
                .collect(Collectors.toMap(
                        ObjectMetadataDto.KeyValue::getKey, ObjectMetadataDto.KeyValue::getValue, (a, b) -> b));
        // Read rather than taken from the request: the caller's map is whatever the editor sent.
        String storageClass = gw.getObjectMetadata(bucket, key).storageClass();
        gw.replaceObjectMetadata(bucket, key, userMetadata, headers, storageClass);
        return getObjectMetadata(gw, bucket, key);
    }

    /**
     * Adds or replaces the entries in {@code set}, drops the names in {@code remove}, and leaves
     * every other entry as it was.
     *
     * <p>The current metadata is read first for two reasons. The merge needs the existing entries —
     * and the gateway's self-copy uses {@code MetadataDirective.REPLACE}, which drops every system
     * header it is not handed, so the write has to carry {@code Content-Type}, its neighbours and
     * the storage class back across or a metadata edit silently resets them.
     *
     * <p>Names are lower-cased because S3 stores them that way and hands them back that way, so an
     * entry written as {@code Author} is {@code author} on the object and would otherwise be added
     * beside itself rather than replaced.
     *
     * @return the metadata as stored afterwards, read back rather than assumed. The second read is
     *         what makes this a confirmation rather than an echo: a backend that dropped or
     *         reshaped an entry would otherwise be reported as a clean success.
     */
    public ObjectMeta mergeUserMetadata(
            StorageGateway gw, String bucket, String key, Map<String, String> set, List<String> remove) {
        ObjectMeta current = gw.getObjectMetadata(bucket, key);
        Map<String, String> merged = new LinkedHashMap<>(current.userMetadata());
        if (remove != null) {
            remove.forEach(name -> merged.remove(name.toLowerCase(Locale.ROOT)));
        }
        if (set != null) {
            set.forEach((name, value) -> merged.put(name.toLowerCase(Locale.ROOT), value));
        }
        gw.replaceObjectMetadata(bucket, key, merged, current.rawMetadata(), current.storageClass());
        return getObjectMetadata(gw, bucket, key);
    }

    /**
     * Reads the object's storage class from its HEAD and, when the HEAD names none, from a listing.
     * Both AWS and several S3-compatible providers leave the class out of a HEAD for their default
     * one, so the listing is what tells "default" apart from "the provider never says". A listing
     * the provider refuses (403, or 501 not supported) is an answer, not a failure: the class
     * simply cannot be read from here.
     */
    public StorageClassReading readStorageClass(StorageGateway gw, String bucket, String key) {
        ObjectMeta head = gw.getObjectMetadata(bucket, key);
        if (head.storageClass() != null && !head.storageClass().isBlank()) {
            return new StorageClassReading(head.storageClass(), StorageClassReading.Source.OBJECT_HEADERS, head);
        }
        String listed;
        try {
            listed = gw.listedStorageClass(bucket, key);
        } catch (StorageException e) {
            if (!e.isAccessDenied() && !e.isNotImplemented()) {
                throw e;
            }
            return new StorageClassReading(null, StorageClassReading.Source.LISTING_REFUSED, head);
        }
        return new StorageClassReading(
                listed,
                listed == null ? StorageClassReading.Source.NOT_REPORTED : StorageClassReading.Source.BUCKET_LISTING,
                head);
    }

    /**
     * Moves the object to {@code storageClass} by copying it onto itself, which keeps its content,
     * headers and user metadata and changes its last-modified time. The copy is pinned to the
     * revision {@code before} was read from, so a file replaced in between is refused rather than
     * rewritten from older bytes. Past {@link ServerSideMultipartCopy#SINGLE_COPY_MAX_BYTES} it goes
     * in parts, and tags are not carried.
     * The caller reads the class back: a provider may accept the copy and keep the old class.
     */
    public void changeStorageClass(
            StorageGateway gw, String bucket, String key, StorageClassReading before, String storageClass) {
        ObjectMeta head = before.head();
        Long size = head.contentLength();
        if (size != null && size > ServerSideMultipartCopy.SINGLE_COPY_MAX_BYTES) {
            ServerSideMultipartCopy.copy(gw, bucket, key, bucket, key, head.withStorageClass(storageClass));
        } else {
            gw.copyObject(bucket, key, bucket, key, storageClass, head.eTag());
        }
    }

    private static String contentDisposition(String type, String key) {
        return ContentDisposition.builder(type)
                .filename(key, StandardCharsets.UTF_8)
                .build()
                .toString();
    }

    /**
     * Size is {@code null} because {@link StorageGateway#copyObject} answers with a date only.
     *
     * <p>A self-copy is harmless alone, but {@link #copyObject(StorageGateway, MoveCopyObjectRequest)}
     * then deletes the source — the object it just wrote. AWS rejects the self-copy so the object
     * survives there; MinIO-family backends accept it and the delete destroys the only copy.
     *
     * <p>MCP refuses this earlier with its own message and keeps doing so deliberately: a
     * {@code BAD_REQUEST} reaching {@code McpStorageErrors} would reach a model as the generic
     * "could not be completed", since only 404 reasons are relayed.
     */
    public S3ObjectBrief copyObject(
            StorageGateway gw, String sourceBucket, String sourceKey, String destinationBucket, String destinationKey) {
        requireDistinct(sourceBucket, sourceKey, destinationBucket, destinationKey);
        // This gateway is always one connection, so the destination is always the same provider —
        // none of the cross-connection risk that keeps the transfer worker from doing this.
        ObjectMeta source = gw.getObjectMetadata(sourceBucket, sourceKey);
        Long size = source.contentLength();
        Date lastModified;
        if (size != null && size > ServerSideMultipartCopy.SINGLE_COPY_MAX_BYTES) {
            ServerSideMultipartCopy.copy(gw, sourceBucket, sourceKey, destinationBucket, destinationKey, source);
            // CompleteMultipartUpload answers no date, and a HEAD right after it can still miss an
            // object S3 is finalizing.
            lastModified = new Date();
        } else {
            // Pinned to the revision that class was read from: without it the provider could copy a
            // newer revision's bytes while this request forces the older one's class.
            lastModified = gw.copyObject(
                    sourceBucket, sourceKey, destinationBucket, destinationKey, source.storageClass(), source.eTag());
        }
        return withPermission(gw, new S3ObjectBrief(destinationBucket, destinationKey, null, lastModified));
    }

    /** The REST entry point: a copy plus the request's optional source deletion (i.e. a move). */
    public S3ObjectBrief copyObject(StorageGateway gw, MoveCopyObjectRequest moveCopyObjectRequest) {
        if (moveCopyObjectRequest.isDeleteAfterCopy()) {
            // Ahead of requireDeletable, and both ahead of the copy: a self-move is a 400 about the
            // request itself, and answering 403 there would report a permission problem for
            // something no permission would make valid — besides touching a backend this path
            // documents itself as never reaching.
            requireDistinct(
                    moveCopyObjectRequest.getSourceBucket(),
                    moveCopyObjectRequest.getSourceKey(),
                    moveCopyObjectRequest.getDestinationBucket(),
                    moveCopyObjectRequest.getDestinationKey());
            requireDeletable(gw, moveCopyObjectRequest.getSourceBucket(), moveCopyObjectRequest.getSourceKey());
        }
        S3ObjectBrief copied = copyObject(
                gw,
                moveCopyObjectRequest.getSourceBucket(),
                moveCopyObjectRequest.getSourceKey(),
                moveCopyObjectRequest.getDestinationBucket(),
                moveCopyObjectRequest.getDestinationKey());
        if (moveCopyObjectRequest.isDeleteAfterCopy()) {
            deleteObject(gw, moveCopyObjectRequest.getSourceBucket(), moveCopyObjectRequest.getSourceKey());
        }
        return copied;
    }

    private static void requireDistinct(
            String sourceBucket, String sourceKey, String destinationBucket, String destinationKey) {
        if (sourceBucket.equals(destinationBucket) && sourceKey.equals(destinationKey)) {
            throw new ResponseStatusException(
                    HttpStatus.BAD_REQUEST, "The source and the destination are the same object.");
        }
    }

    /**
     * A move is two operations and a scoped gateway can only refuse the second, by which point the
     * copy exists — so a recipient holding WRITE but not FULL was told 403, which every caller reads
     * as "nothing happened", while a full duplicate of the object sat in the owner's bucket, billed
     * and unmentioned. Refusing the delete half up front keeps that reading true. The check is exact
     * rather than approximate: it and the gateway's own answer come from the same grant, which
     * {@code PermissionAgreementTest} pins.
     */
    private static void requireDeletable(StorageGateway gw, String bucket, String key) {
        SharePermission permission = gw.permissionAt(bucket, key);
        if (permission == null || !permission.covers(SharePermission.FULL)) {
            // The typed refusal, not a lookalike: MCP tells the two boundaries apart by type, and a
            // plain 403 here would reach the model as the uninformative line.
            throw ScopeDeniedException.share();
        }
    }

    /**
     * S3 answers CompleteMultipartUpload 200 early and can take minutes to finalize, so a lost
     * response leads to a retry that finds the upload id consumed. Reporting 404 would fail a
     * completed upload, which the front end answers by aborting it — but merely finding *an*
     * object here is not proof, since the key may still hold the object this upload was meant to
     * overwrite. Only an object this manifest could have produced counts as success.
     */
    private S3ObjectBrief handleCompletionFailure(
            StorageGateway gw, String bucket, String key, List<MultipartPart> parts, StorageException e) {
        if (NO_SUCH_UPLOAD.equals(e.getErrorCode())) {
            Map<String, Object> raw = headQuietly(gw, bucket, key);
            if (wasAssembledFrom(raw, parts)) {
                return completedObject(gw, bucket, key, raw);
            }
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, UNCONFIRMED_UPLOAD);
        }
        if (isClientPartError(e.getErrorCode())) {
            throw new MultipartUploadException(HttpStatus.BAD_REQUEST, e.getErrorCode());
        }
        throw e;
    }

    /**
     * Whether the object at the key is the one these parts assemble into. An ETag that is not an
     * MD5 (SSE-KMS, or a provider computing its own) answers false: an unknown is not a match.
     */
    private static boolean wasAssembledFrom(Map<String, Object> raw, List<MultipartPart> parts) {
        return raw != null && raw.get("ETag") instanceof String eTag && MultipartETag.matches(eTag, parts);
    }

    /** A credential with PutObject but not HeadObject would otherwise turn a genuine NoSuchUpload
     *  into a 500 here instead of the 404 it should be — treat a failing HEAD as "not found"
     *  rather than let it escape. */
    private Map<String, Object> headQuietly(StorageGateway gw, String bucket, String key) {
        try {
            return gw.getObjectMetadata(bucket, key).rawMetadata();
        } catch (StorageException e) {
            log.warn("Could not read metadata for {}/{} after multipart completion: {}", bucket, key, e.summary());
            return null;
        } catch (RuntimeException e) {
            log.warn("Could not read metadata for {}/{} after multipart completion", bucket, key, e);
            return null;
        }
    }

    /** Errors caused by what the client sent, not by the provider — the front end can act on these.
     *  EntityTooSmall is the likeliest: the 5 MiB per-part floor is the one rule the backend cannot
     *  enforce, since it never sees the bytes. */
    private static boolean isClientPartError(String errorCode) {
        return "EntityTooSmall".equals(errorCode)
                || "InvalidPart".equals(errorCode)
                || "InvalidPartOrder".equals(errorCode);
    }

    /** CompleteMultipartUpload does not report the object's size, so the caller HEADs for it.
     *  Best-effort: the upload has already succeeded, so an unreadable HEAD must not turn it into
     *  an error. Takes the gateway to answer {@code permission} too — a client gating actions off
     *  that field would treat a freshly completed upload as untouchable until it refreshed. */
    private static S3ObjectBrief completedObject(
            StorageGateway gw, String bucket, String key, Map<String, Object> raw) {
        if (raw == null) {
            return withPermission(gw, new S3ObjectBrief(bucket, key, null, new Date()));
        }
        Long size = raw.get("Content-Length") instanceof Number n ? n.longValue() : null;
        Date lastModified = raw.get("Last-Modified") instanceof Date d ? d : new Date();
        return withPermission(gw, new S3ObjectBrief(bucket, key, size, lastModified));
    }

    /** fetch() hands back the raw ETag header, quotes included, and an intermediary may weaken it.
     *  Normalise to the strong quoted form S3 expects so a client-side variation cannot cost a
     *  re-upload of the whole file. */
    private static String normaliseETag(String eTag) {
        String value = eTag.trim();
        if (value.startsWith("W/")) {
            value = value.substring(2).trim();
        }
        if (!value.startsWith("\"")) {
            value = "\"" + value;
        }
        if (!value.endsWith("\"") || value.length() == 1) {
            value = value + "\"";
        }
        return value;
    }

    /** A write that carries only a content type, refused as a 400 if no header can carry it. */
    private static ObjectAttributes contentTypeOnly(String contentType) {
        ObjectAttributes attributes = ObjectAttributes.ofContentType(contentType);
        requireStorable(attributes);
        return attributes;
    }

    private static void requireStorable(ObjectAttributes attributes) {
        validateAttributes(
                ContentHeaderRules.firstViolation(attributes),
                UserMetadataRules.firstViolation(attributes.userMetadata()));
    }

    /** The stored rule first, so metadata too large even stored is not blamed on signing. */
    private static void requireSignable(ObjectAttributes attributes) {
        Map<String, String> userMetadata = attributes.userMetadata();
        validateAttributes(
                ContentHeaderRules.firstViolationWhenSigned(attributes),
                UserMetadataRules.firstViolation(userMetadata)
                        .or(() -> UserMetadataRules.firstViolationWhenSigned(userMetadata)));
    }

    private static void validateAttributes(Optional<String> headerViolation, Optional<String> metadataViolation) {
        headerViolation.ifPresent(detail -> {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid content headers: " + detail + ".");
        });
        metadataViolation.ifPresent(detail -> {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid user metadata: " + detail + ".");
        });
    }

    private static void validatePartNumbers(List<Integer> partNumbers) {
        MultipartRules.partNumberViolation(partNumbers, MAX_PARTS_PER_PRESIGN_REQUEST)
                .ifPresent(detail -> {
                    throw new ResponseStatusException(HttpStatus.BAD_REQUEST, detail);
                });
    }

    private static void validateParts(List<MultipartPart> parts) {
        MultipartRules.manifestViolation(parts).ifPresent(detail -> {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, detail);
        });
    }

    /** A blank uploadId reaches S3 only after we have signed a whole window of useless URLs, so it is
     *  cheaper to refuse it here. Callers pass either (bucket, key) or (bucket, key, uploadId); the
     *  message names only the fields actually being checked. */
    private static void requireNonBlank(String... values) {
        if (Arrays.stream(values).anyMatch(value -> value == null || value.isBlank())) {
            String fields = values.length == 2 ? "bucket and key" : "bucket, key and uploadId";
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, fields + " must not be blank");
        }
    }
}
