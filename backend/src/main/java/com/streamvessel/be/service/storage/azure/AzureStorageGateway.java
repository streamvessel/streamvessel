package com.streamvessel.be.service.storage.azure;

import com.streamvessel.be.controller.dto.S3ObjectBrief;
import com.streamvessel.be.repository.entity.HistoryAccess;
import com.streamvessel.be.repository.entity.SharePermission;
import com.streamvessel.be.service.storage.BucketInfo;
import com.streamvessel.be.service.storage.BucketVersioning;
import com.streamvessel.be.service.storage.BulkDeleteResponse;
import com.streamvessel.be.service.storage.ContentDispositionEncoder;
import com.streamvessel.be.service.storage.CopiedObject;
import com.streamvessel.be.service.storage.CorsRule;
import com.streamvessel.be.service.storage.DeleteFailure;
import com.streamvessel.be.service.storage.DeleteMarkerNotLatestException;
import com.streamvessel.be.service.storage.FileOperation;
import com.streamvessel.be.service.storage.MultipartPart;
import com.streamvessel.be.service.storage.MultipartUploadPage;
import com.streamvessel.be.service.storage.NewestEntryGuard;
import com.streamvessel.be.service.storage.NewestVersionArchivedException;
import com.streamvessel.be.service.storage.NoncurrentVersionExpiry;
import com.streamvessel.be.service.storage.ObjectAttributes;
import com.streamvessel.be.service.storage.ObjectMeta;
import com.streamvessel.be.service.storage.ObjectPage;
import com.streamvessel.be.service.storage.ObjectVersion;
import com.streamvessel.be.service.storage.ObjectVersionPage;
import com.streamvessel.be.service.storage.PresignedPut;
import com.streamvessel.be.service.storage.ProviderCapabilities;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StorageGateway;
import com.streamvessel.be.service.storage.StoredObjectContent;
import com.streamvessel.be.service.storage.UploadedPart;
import com.streamvessel.be.service.storage.UserMetadataCodec;
import com.streamvessel.be.util.KeyPrefixes;
import java.io.ByteArrayInputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.time.DateTimeException;
import java.time.Duration;
import java.time.Instant;
import java.time.ZonedDateTime;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collection;
import java.util.Comparator;
import java.util.Date;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.TreeMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.Semaphore;
import java.util.function.Function;
import java.util.function.Supplier;
import java.util.stream.Collectors;
import java.util.stream.IntStream;
import java.util.stream.Stream;
import org.springframework.util.StringUtils;
import org.w3c.dom.Element;
import software.amazon.awssdk.utils.http.SdkHttpUtils;

/** A container is the bucket, a blob name the key. Rules: {@code docs/design-notes/azure-connections.md}. */
public class AzureStorageGateway implements StorageGateway {

    /** Azure may answer a page with nothing on it and more to come; one call here reads past these. */
    static final int MAX_EMPTY_PAGES = 100;

    private static final int DELETES_IN_FLIGHT = 16;

    private static final Duration COPY_TIMEOUT = Duration.ofMinutes(10);
    private static final long FIRST_COPY_POLL_MILLIS = 250;
    private static final long SLOWEST_COPY_POLL_MILLIS = 5000;
    private static final int SOURCE_LINK_MINUTES = 60;

    static final String META = "x-ms-meta-";

    static final String VERSION_ID_HEADER = "x-ms-version-id";

    private static final String TIER_HEADER = "x-ms-access-tier";

    private static final String ARCHIVE_TIER = "Archive";

    /** Marks the blob that stands for a directory on an account with a hierarchical namespace. */
    private static final String DIRECTORY_MARK = "hdi_isfolder";

    /** S3's header name to the one Azure sets on a blob. A relayed upload may set these and no other. */
    static final Map<String, String> BLOB_HEADERS = Map.of(
            "content-type", "x-ms-blob-content-type",
            "content-encoding", "x-ms-blob-content-encoding",
            "content-language", "x-ms-blob-content-language",
            "content-disposition", "x-ms-blob-content-disposition",
            "cache-control", "x-ms-blob-cache-control");

    private static final List<String> OBJECT_HEADERS = List.of(
            "Content-Type", "Content-Encoding", "Content-Disposition", "Content-Language", "Cache-Control", "ETag");

    private final AzureBlobClient client;
    private final AzureBlobVersions versions;
    private final Function<AzureRelayTicket, String> relayLinks;

    private volatile Optional<Boolean> hierarchical;

    public AzureStorageGateway(AzureBlobClient client, Function<AzureRelayTicket, String> relayLinks) {
        this.client = client;
        this.versions = new AzureBlobVersions(client);
        this.relayLinks = relayLinks;
    }

    private record BlobItem(String name, long size, Date lastModified, String tier, boolean directory) {}

    private record BlobPage(List<BlobItem> blobs, List<String> prefixes, String next) {}

    private BlobPage listBlobs(String container, String prefix, String delimiter, int maxResults, String marker) {
        Element answer = client.listBlobs(container, prefix, delimiter, "metadata", maxResults, marker);
        Element list = AzureXml.child(answer, "Blobs");
        List<BlobItem> blobs = AzureXml.children(list, "Blob").stream()
                .map(AzureStorageGateway::blobItem)
                .toList();
        List<String> prefixes = AzureXml.children(list, "BlobPrefix").stream()
                .map(AzureXml::name)
                .toList();
        return new BlobPage(blobs, prefixes, AzureXml.text(answer, "NextMarker"));
    }

    private static BlobItem blobItem(Element blob) {
        Element properties = AzureXml.child(blob, "Properties");
        String length = AzureXml.text(properties, "Content-Length");
        return new BlobItem(
                AzureXml.name(blob),
                length == null ? 0 : Long.parseLong(length),
                httpDate(AzureXml.text(properties, "Last-Modified")),
                AzureXml.text(properties, "AccessTier"),
                isDirectory(blob));
    }

    static boolean isDirectory(Element listedBlob) {
        return "true".equalsIgnoreCase(AzureXml.text(AzureXml.child(listedBlob, "Metadata"), DIRECTORY_MARK));
    }

    @Override
    public ObjectPage listPage(String bucket, String prefix, String delimiter, int maxKeys, String continuationToken) {
        String marker = continuationToken;
        for (int read = 1; ; read++) {
            ObjectPage page = toObjectPage(bucket, delimiter, listBlobs(bucket, prefix, delimiter, maxKeys, marker));
            boolean empty = page.objects().isEmpty() && page.commonPrefixes().isEmpty();
            if (!empty || page.nextContinuationToken() == null || read == MAX_EMPTY_PAGES) {
                return page;
            }
            marker = page.nextContinuationToken();
        }
    }

    private static ObjectPage toObjectPage(String bucket, String delimiter, BlobPage page) {
        Set<String> prefixes = new LinkedHashSet<>(page.prefixes());
        if (AzureBlobClient.blankToNull(delimiter) != null) {
            // An empty directory has only its own blob to show for itself.
            page.blobs().stream()
                    .filter(BlobItem::directory)
                    .forEach(directory -> prefixes.add(directory.name() + delimiter));
        }
        List<S3ObjectBrief> objects = page.blobs().stream()
                .filter(blob -> !blob.directory())
                .map(blob -> new S3ObjectBrief(bucket, blob.name(), blob.size(), blob.lastModified()))
                .toList();
        return new ObjectPage(objects, List.copyOf(prefixes), page.next());
    }

    /**
     * Azure cannot list from a name, so names up to {@code startAfter} are read and dropped; the one caller
     * deletes as it goes, which leaves few. Where Azure would not say its listing order, a directory in the
     * listing tells: the orders differ only below one, and it comes before its contents.
     */
    @Override
    public ObjectPage listPageAfter(String bucket, String prefix, int maxKeys, String startAfter) {
        if (startAfter == null) {
            return listPage(bucket, prefix, null, maxKeys, null);
        }
        Optional<Boolean> asked = isHierarchical(bucket);
        boolean directorySeen = false;
        String marker = null;
        while (true) {
            BlobPage blobs = listBlobs(bucket, prefix, null, maxKeys, marker);
            directorySeen |= blobs.blobs().stream().anyMatch(BlobItem::directory);
            Comparator<String> order = asked.orElse(directorySeen) ? AzureStorageGateway::compareAsPaths : bytewise();
            ObjectPage page = toObjectPage(bucket, null, blobs);
            List<S3ObjectBrief> after = page.objects().stream()
                    .filter(object -> order.compare(object.getKey(), startAfter) > 0)
                    .toList();
            if (!after.isEmpty() || page.nextContinuationToken() == null) {
                return new ObjectPage(after, List.of(), page.nextContinuationToken());
            }
            marker = page.nextContinuationToken();
        }
    }

    private static Comparator<String> bytewise() {
        return (a, b) -> Arrays.compareUnsigned(a.getBytes(StandardCharsets.UTF_8), b.getBytes(StandardCharsets.UTF_8));
    }

    /** An account with directories lists a directory's contents before its next sibling. */
    private static int compareAsPaths(String a, String b) {
        String[] left = a.split("/", -1);
        String[] right = b.split("/", -1);
        for (int i = 0; i < Math.min(left.length, right.length); i++) {
            int compared = bytewise().compare(left[i], right[i]);
            if (compared != 0) {
                return compared;
            }
        }
        return Integer.compare(left.length, right.length);
    }

    /** Asked of the container, not the account's root, which a token for one container cannot reach. */
    private Optional<Boolean> isHierarchical(String container) {
        if (hierarchical == null) {
            try {
                AzureResponse account = client.run(AzureRequest.container("GET", container)
                        .query("restype", "account")
                        .query("comp", "properties"));
                hierarchical = Optional.of("true".equalsIgnoreCase(account.header("x-ms-is-hns-enabled")));
            } catch (StorageException e) {
                if (e.getKind() != StorageException.Kind.SERVICE || e.getStatusCode() >= 500) {
                    throw e;
                }
                hierarchical = Optional.empty();
            }
        }
        return hierarchical;
    }

    @Override
    public List<String> listKeys(String bucket, String prefix) {
        return listPage(bucket, prefix, null, AzureBlobClient.MAX_LIST_RESULTS, null).objects().stream()
                .map(S3ObjectBrief::getKey)
                .toList();
    }

    @Override
    public String presignGet(
            String bucket, String key, int expirationMinutes, String contentDisposition, String contentType) {
        String disposition = ContentDispositionEncoder.encodeForSigning(contentDisposition);
        return link(
                "r",
                Map.of(),
                AzureRelayTicket.get(bucket, key, expiryIn(expirationMinutes), disposition, contentType));
    }

    @Override
    public String presignPut(String bucket, String key, int expirationMinutes) {
        return presignPut(bucket, key, expirationMinutes, false).url();
    }

    @Override
    public PresignedPut presignPut(
            String bucket, String key, int expirationMinutes, boolean ifNoneMatch, ObjectAttributes attributes) {
        Map<String, String> headers = new TreeMap<>(blobHeaders(attributes));
        headers.put("x-ms-blob-type", "BlockBlob");
        if (ifNoneMatch) {
            headers.put("If-None-Match", "*");
        }
        // "c" alone may write a new blob and not replace one, whatever headers the uploader leaves out.
        String url = link(
                ifNoneMatch ? "c" : "cw",
                Map.of(),
                AzureRelayTicket.put(ifNoneMatch, bucket, key, expiryIn(expirationMinutes)));
        return new PresignedPut(url, headers);
    }

    @Override
    public String presignUploadPart(String bucket, String key, String uploadId, int partNumber, int expirationMinutes) {
        AzureRelayTicket part = partTicket(bucket, key, uploadId, partNumber, expirationMinutes);
        return link("w", Map.of("comp", "block", "blockid", part.blockId()), part);
    }

    /** Relayed even with an account key: the permission a block needs also replaces the whole blob. */
    @Override
    public String presignPartOfNewFile(
            String bucket, String key, String uploadId, int partNumber, int expirationMinutes) {
        return relayLink(partTicket(bucket, key, uploadId, partNumber, expirationMinutes));
    }

    private AzureRelayTicket partTicket(
            String bucket, String key, String uploadId, int partNumber, int expirationMinutes) {
        return AzureRelayTicket.putBlock(
                bucket,
                key,
                expiryIn(expirationMinutes),
                AzureUpload.parse(uploadId).blockId(partNumber));
    }

    private String relayLink(AzureRelayTicket ticket) {
        client.account().pathOf(ticket.container(), ticket.blob());
        return relayLinks.apply(ticket);
    }

    private String link(String permissions, Map<String, String> query, AzureRelayTicket ticket) {
        return switch (client.account().credential()) {
            case AzureCredential.AccountKey key -> {
                Map<String, String> signed = new LinkedHashMap<>(query);
                signed.putAll(AzureSignatures.blobSas(
                        client.account(),
                        key,
                        ticket.container(),
                        ticket.blob(),
                        ticket.versionId(),
                        permissions,
                        ticket.expiresAt(),
                        ticket.contentDisposition(),
                        ticket.contentType()));
                yield client.account().urlOf(ticket.container(), ticket.blob()) + "?" + encoded(signed);
            }
            case AzureCredential.SasToken sas -> relayLink(ticket);
        };
    }

    private Instant expiryIn(int minutes) {
        return client.clock().instant().plus(Duration.ofMinutes(effectivePresignMinutes(minutes)));
    }

    @Override
    public int effectivePresignMinutes(int requestedMinutes) {
        return client.account()
                .tokenExpiry()
                .map(at -> Duration.between(client.clock().instant(), at).toMinutes())
                .map(left -> (int) Math.clamp(left, 1, requestedMinutes))
                .orElse(requestedMinutes);
    }

    @Override
    public String createMultipartUpload(String bucket, String key, ObjectAttributes attributes) {
        return AzureUpload.open(attributes).id();
    }

    @Override
    public String partETag(String bucket, String key, String uploadId, int partNumber) {
        return AzureUpload.parse(uploadId).blockId(partNumber);
    }

    @Override
    public String uploadPart(String bucket, String key, String uploadId, int partNumber, byte[] content) {
        String blockId = AzureUpload.parse(uploadId).blockId(partNumber);
        client.run(putBlock(bucket, key, blockId).slow().body(new ByteArrayInputStream(content), content.length));
        return blockId;
    }

    static AzureRequest putBlock(String container, String blob, String blockId) {
        return AzureRequest.blob("PUT", container, blob).query("comp", "block").query("blockid", blockId);
    }

    @Override
    public String uploadPartCopy(
            String bucket,
            String key,
            String uploadId,
            int partNumber,
            String sourceBucket,
            String sourceKey,
            long firstByte,
            long lastByte,
            String expectedETag) {
        return uploadPartCopy(
                bucket, key, uploadId, partNumber, sourceBucket, sourceKey, null, firstByte, lastByte, expectedETag);
    }

    @Override
    public String uploadPartCopy(
            String bucket,
            String key,
            String uploadId,
            int partNumber,
            String sourceBucket,
            String sourceKey,
            String sourceVersionId,
            long firstByte,
            long lastByte,
            String expectedETag) {
        String blockId = AzureUpload.parse(uploadId).blockId(partNumber);
        client.run(putBlock(bucket, key, blockId)
                .slow()
                .header("x-ms-copy-source", readableSource(sourceBucket, sourceKey, sourceVersionId))
                .header("x-ms-source-range", "bytes=" + firstByte + "-" + lastByte)
                .header("x-ms-source-if-match", quoted(expectedETag)));
        return blockId;
    }

    /** Within one account the key that signs the copy opens the version too. Azurite takes no SAS for one. */
    private String copySource(String container, String blob, String versionId) {
        return versionId != null && client.account().credential() instanceof AzureCredential.AccountKey
                ? client.account().urlOf(container, blob) + "?"
                        + encoded(Map.of("versionid", AzureBlobVersions.queryValue(versionId)))
                : readableSource(container, blob, versionId);
    }

    /** The copy source Azure reads. It carries what authorizes the read, so it goes to Azure alone. */
    private String readableSource(String container, String blob, String versionId) {
        AzureAccount account = client.account();
        String version = versionId == null ? null : AzureBlobVersions.queryValue(versionId);
        Map<String, String> query =
                switch (account.credential()) {
                    case AzureCredential.SasToken sas -> {
                        Map<String, String> parameters = new LinkedHashMap<>(sas.parameters());
                        if (version != null) {
                            parameters.put("versionid", version);
                        }
                        yield parameters;
                    }
                    case AzureCredential.AccountKey key ->
                        AzureSignatures.blobSas(
                                account,
                                key,
                                container,
                                blob,
                                version,
                                "r",
                                client.clock().instant().plus(Duration.ofMinutes(SOURCE_LINK_MINUTES)),
                                null,
                                null);
                };
        return account.urlOf(container, blob) + "?" + encoded(query);
    }

    @Override
    public CopiedObject completeMultipartUpload(
            String bucket, String key, String uploadId, List<MultipartPart> parts, String ifMatch) {
        AzureUpload upload = AzureUpload.parse(uploadId);
        byte[] blocks = AzureXml.blockList(parts.stream()
                        .map(part -> upload.blockId(part.partNumber()))
                        .toList())
                .getBytes(StandardCharsets.UTF_8);
        AzureResponse committed = client.run(AzureRequest.blob("PUT", bucket, key)
                .slow()
                .query("comp", "blocklist")
                .headers(blobHeaders(upload.attributes()))
                .header(TIER_HEADER, settable(upload.attributes().storageClass()))
                .header("if-match", quoted(ifMatch))
                .header("content-type", "application/xml")
                .body(new ByteArrayInputStream(blocks), blocks.length));
        return new CopiedObject(null, committed.header(VERSION_ID_HEADER), committed.header("ETag"));
    }

    /**
     * An ETag here says nothing about the parts, but a blob keeps the ids of the blocks it was made
     * from. Parts sent again since would change it, so then it is not the result any more.
     */
    @Override
    public boolean isResultOf(String bucket, String key, String uploadId, List<MultipartPart> parts) {
        AzureUpload upload = AzureUpload.parse(uploadId);
        Element blocks;
        try {
            blocks = blocksOf(bucket, key);
        } catch (StorageException e) {
            // Gone, not readable with this token, or a blob not made of blocks.
            if (Set.of(403, 404, 409).contains(e.getStatusCode())) {
                return false;
            }
            throw e;
        }
        List<Integer> committed = partsIn(blocks, "CommittedBlocks", upload).stream()
                .map(UploadedPart::partNumber)
                .toList();
        return !committed.isEmpty()
                && partsIn(blocks, "UncommittedBlocks", upload).isEmpty()
                && committed.equals(
                        parts.stream().map(MultipartPart::partNumber).sorted().toList());
    }

    private Element blocksOf(String bucket, String key) {
        return client.xml(
                AzureRequest.blob("GET", bucket, key).query("comp", "blocklist").query("blocklisttype", "all"));
    }

    @Override
    public void abortMultipartUpload(String bucket, String key, String uploadId) {
        AzureUpload.parse(uploadId);
    }

    @Override
    public MultipartUploadPage listMultipartUploads(
            String bucket, String prefix, int maxUploads, String keyMarker, String uploadIdMarker) {
        throw AzureErrors.notImplemented("Azure Blob Storage does not list unfinished uploads");
    }

    @Override
    public List<UploadedPart> listParts(String bucket, String key, String uploadId) {
        AzureUpload upload = AzureUpload.parse(uploadId);
        Element blocks;
        try {
            blocks = blocksOf(bucket, key);
        } catch (StorageException e) {
            if ("NoSuchKey".equals(e.getErrorCode())) {
                return List.of(); // opened, and no part has landed yet
            }
            throw e;
        }
        if (!partsIn(blocks, "CommittedBlocks", upload).isEmpty()) {
            throw AzureUpload.noSuchUpload();
        }
        return partsIn(blocks, "UncommittedBlocks", upload);
    }

    private static List<UploadedPart> partsIn(Element blocks, String list, AzureUpload upload) {
        return AzureXml.children(AzureXml.child(blocks, list), "Block").stream()
                .map(block -> {
                    String blockId = AzureXml.text(block, "Name");
                    return new UploadedPart(
                            upload.partNumberOf(blockId), blockId, Long.parseLong(AzureXml.text(block, "Size")));
                })
                .filter(part -> part.partNumber() > 0)
                .sorted(Comparator.comparingInt(UploadedPart::partNumber))
                .toList();
    }

    private AzureResponse head(String container, String blob) {
        return client.run(AzureRequest.blob("HEAD", container, blob));
    }

    @Override
    public boolean doesObjectExist(String bucket, String key) {
        try {
            head(bucket, key);
            return true;
        } catch (StorageException e) {
            if (e.getStatusCode() == 404) {
                return false;
            }
            throw e;
        }
    }

    @Override
    public StoredObjectContent getObject(String bucket, String key, String expectedETag) {
        return content(AzureRequest.blob("GET", bucket, key).header("if-match", quoted(expectedETag)));
    }

    @Override
    public StoredObjectContent getObjectRange(String bucket, String key, long start, long end, String expectedETag) {
        return content(AzureRequest.blob("GET", bucket, key)
                .header("x-ms-range", "bytes=" + start + "-" + end)
                .header("if-match", quoted(expectedETag)));
    }

    private StoredObjectContent content(AzureRequest request) {
        AzureResponse response = client.send(request);
        return new StoredObjectContent(response.body(), response.contentLength());
    }

    @Override
    public ObjectMeta getObjectMetadata(String bucket, String key) {
        AzureResponse head = head(bucket, key);
        return metadataOf(key, head, chosenTier(head));
    }

    /** Null where the tier is the account's default, which a copy must not turn into a choice. */
    private static String chosenTier(AzureResponse head) {
        return "true".equalsIgnoreCase(head.header("x-ms-access-tier-inferred")) ? null : head.header(TIER_HEADER);
    }

    /** A premium account names a tier that no request may set. */
    private static String settable(String tier) {
        return "Premium".equalsIgnoreCase(tier) ? null : tier;
    }

    private static ObjectMeta metadataOf(String key, AzureResponse head, String tier) {
        Map<String, String> userMetadata = new LinkedHashMap<>();
        head.http().forEachHeader((name, values) -> {
            if (name.regionMatches(true, 0, META, 0, META.length()) && !values.isEmpty()) {
                userMetadata.put(name.substring(META.length()), values.getFirst());
            }
        });
        if ("true".equalsIgnoreCase(userMetadata.get(DIRECTORY_MARK))) {
            throw AzureErrors.noSuchKey(key); // a directory, which a listing shows as a folder
        }
        Map<String, Object> raw = new LinkedHashMap<>();
        for (String name : OBJECT_HEADERS) {
            String value = head.header(name);
            if (value != null && !value.isEmpty()) {
                raw.put(name, value);
            }
        }
        if (head.contentLength() >= 0) {
            raw.put("Content-Length", head.contentLength());
        }
        Date lastModified = httpDate(head.header("Last-Modified"));
        if (lastModified != null) {
            raw.put("Last-Modified", lastModified);
        }
        if (head.header(VERSION_ID_HEADER) != null) {
            raw.put(ObjectMeta.VERSION_ID, head.header(VERSION_ID_HEADER));
        }
        return new ObjectMeta(raw, UserMetadataCodec.decode(userMetadata), tier);
    }

    @Override
    public String listedStorageClass(String bucket, String key) {
        return listBlobs(bucket, key, null, 1, null).blobs().stream()
                .filter(blob -> blob.name().equals(key))
                .map(BlobItem::tier)
                .findFirst()
                .orElse(null);
    }

    @Override
    public String putObject(
            String bucket,
            String key,
            InputStream content,
            ObjectAttributes attributes,
            long contentLength,
            String ifMatch) {
        return client.run(AzureRequest.blob("PUT", bucket, key)
                        .slow()
                        .headers(blobHeaders(attributes))
                        .header("x-ms-blob-type", "BlockBlob")
                        .header("x-ms-access-tier", attributes.storageClass())
                        .header("if-match", quoted(ifMatch))
                        .body(content, contentLength))
                .header("ETag");
    }

    @Override
    public void deleteObject(String bucket, String key) {
        try {
            client.run(AzureRequest.blob("DELETE", bucket, key).header("x-ms-delete-snapshots", "include"));
        } catch (StorageException e) {
            // S3 answers a delete of nothing as done, and every caller relies on it.
            if (!"NoSuchKey".equals(e.getErrorCode())) {
                throw e;
            }
        }
    }

    /** One request per blob: Azure's batch needs a permission a SAS token often lacks. */
    @Override
    public BulkDeleteResponse bulkDelete(String bucket, List<String> keys) {
        List<Future<DeleteFailure>> deletes = sideBySide(keys, key -> {
            try {
                deleteObject(bucket, key);
                return null;
            } catch (StorageException e) {
                if (e.getKind() == StorageException.Kind.CLIENT || e.isNoSuchBucket()) {
                    throw e; // about the whole request, as it is on S3
                }
                return new DeleteFailure(key, e.getErrorCode(), e.getMessage());
            }
        });
        List<String> deleted = new ArrayList<>();
        List<DeleteFailure> refused = new ArrayList<>();
        StorageException noAnswer = null;
        for (int i = 0; i < keys.size(); i++) {
            Future<DeleteFailure> delete = deletes.get(i);
            if (delete.state() == Future.State.SUCCESS) {
                DeleteFailure refusal = delete.resultNow();
                if (refusal == null) {
                    deleted.add(keys.get(i));
                } else {
                    refused.add(refusal);
                }
            } else if (delete.exceptionNow() instanceof StorageException e) {
                noAnswer = e;
                refused.add(new DeleteFailure(
                        keys.get(i), e.getErrorCode() == null ? e.noAnswerCode() : e.getErrorCode(), e.getMessage()));
            } else {
                throw new IllegalStateException(delete.exceptionNow());
            }
        }
        if (noAnswer != null && deleted.isEmpty()) {
            throw noAnswer;
        }
        return new BulkDeleteResponse(deleted, refused);
    }

    /** Every key's work done, {@link #DELETES_IN_FLIGHT} at a time; the futures are in the keys' order. */
    private static <T> List<Future<T>> sideBySide(List<String> keys, Function<String, T> work) {
        Semaphore inFlight = new Semaphore(DELETES_IN_FLIGHT);
        try (ExecutorService workers = Executors.newVirtualThreadPerTaskExecutor()) {
            return keys.stream()
                    .map(key -> workers.submit(() -> {
                        inFlight.acquire();
                        try {
                            return work.apply(key);
                        } finally {
                            inFlight.release();
                        }
                    }))
                    .toList();
        }
    }

    /**
     * Told by the {@link #DIRECTORY_MARK} alone, which some tools leave on a flat account too: a file
     * may have the folder's name without its slash.
     */
    @Override
    public String deleteEmptyFolders(String bucket, String prefix, String resume) {
        String[] from = resume == null ? new String[] {null, ""} : resume.split("\n", 2);
        if (from.length < 2) {
            throw StorageException.service("InvalidArgument", 400, "Not a position this listing gave", null);
        }
        BlobPage page = listBlobs(bucket, prefix, null, AzureBlobClient.MAX_LIST_RESULTS, from[0]);
        Set<String> directories = new LinkedHashSet<>();
        // Left by the page before, which could not tell whether they held more.
        pathsTo(from[1], prefix).filter(path -> isDirectory(bucket, path)).forEach(directories::add);
        page.blobs().stream().filter(BlobItem::directory).map(BlobItem::name).forEach(directories::add);
        if (page.next() != null) {
            String last =
                    page.blobs().isEmpty() ? from[1] : page.blobs().getLast().name();
            pathsTo(last, prefix).forEach(directories::remove);
            deleteDeepestFirst(bucket, directories);
            return page.next() + "\n" + last;
        }
        String itself = KeyPrefixes.stripTrailingSlash(prefix);
        if (prefix.endsWith("/") && isDirectory(bucket, itself)) {
            directories.add(itself);
        }
        deleteDeepestFirst(bucket, directories);
        return null;
    }

    /** {@code name} and each folder above it, below {@code prefix}: a caller's {@code resume} reaches no further. */
    private static Stream<String> pathsTo(String name, String prefix) {
        if (!name.startsWith(prefix)) {
            return Stream.empty();
        }
        return IntStream.rangeClosed(prefix.length() + 1, name.length())
                .filter(end -> end == name.length() || name.charAt(end) == '/')
                .mapToObj(end -> name.substring(0, end));
    }

    private void deleteDeepestFirst(String bucket, Set<String> directories) {
        deepestFirst(directories).forEach(level -> deleteEmptied(bucket, level));
    }

    private static Collection<List<String>> deepestFirst(Collection<String> folders) {
        return folders.stream()
                .collect(Collectors.groupingBy(
                        folder -> StringUtils.countOccurrencesOf(folder, "/"),
                        () -> new TreeMap<>(Comparator.<Integer>reverseOrder()),
                        Collectors.toList()))
                .values();
    }

    private void deleteEmptied(String bucket, List<String> directories) {
        List<Future<StorageException>> deletes = sideBySide(directories, directory -> {
            try {
                deleteObject(bucket, directory);
                return null;
            } catch (StorageException e) {
                // Not empty: something in it was refused, or written meanwhile, and keeps its folder.
                return e.getStatusCode() == 409 ? null : e;
            }
        });
        for (Future<StorageException> delete : deletes) {
            StorageException refusal = delete.resultNow();
            if (refusal != null) {
                throw refusal;
            }
        }
    }

    @Override
    public List<String> deleteEmptiedFolders(String bucket, List<String> folders) {
        if (!isHierarchical(bucket).orElse(true)) {
            return List.of();
        }
        List<String> kept = new ArrayList<>();
        for (List<String> level : deepestFirst(folders)) {
            List<Future<Boolean>> removals = sideBySide(level, folder -> isGoneOnceEmpty(bucket, folder));
            for (int i = 0; i < level.size(); i++) {
                Future<Boolean> removal = removals.get(i);
                if (removal.state() != Future.State.SUCCESS) {
                    throw removal.exceptionNow() instanceof StorageException e
                            ? e
                            : new IllegalStateException(removal.exceptionNow());
                }
                if (!removal.resultNow()) {
                    kept.add(level.get(i));
                }
            }
        }
        return kept;
    }

    /**
     * Azure refuses to delete a directory that holds anything, so nothing is listed first. It names a
     * resource type only on an account with directories, where that refusal holds. {@code If-Match} keeps a
     * file written under the directory's name since.
     */
    private boolean isGoneOnceEmpty(String bucket, String folder) {
        String directory = KeyPrefixes.stripTrailingSlash(folder);
        try {
            AzureResponse found = head(bucket, directory);
            if (!"directory".equalsIgnoreCase(found.header("x-ms-resource-type"))) {
                return true;
            }
            String eTag = found.header("ETag");
            if (eTag == null) {
                return false;
            }
            client.run(AzureRequest.blob("DELETE", bucket, directory).header("if-match", eTag));
            return true;
        } catch (StorageException e) {
            if (e.getKind() != StorageException.Kind.SERVICE || e.getStatusCode() >= 500) {
                throw e;
            }
            return e.getStatusCode() == 404;
        }
    }

    private boolean isDirectory(String container, String blob) {
        try {
            return "true".equalsIgnoreCase(head(container, blob).header(META + DIRECTORY_MARK));
        } catch (StorageException e) {
            // Not there, or a token that may delete but not read: its files are gone either way.
            if (e.getStatusCode() == 404 || e.getStatusCode() == 403) {
                return false;
            }
            throw e;
        }
    }

    @Override
    public void replaceObjectMetadata(
            String bucket,
            String key,
            Map<String, String> userMetadata,
            Map<String, Object> headers,
            String storageClass) {
        Map<String, String> metadata = metadataHeaders(userMetadata);
        AzureResponse current = head(bucket, key);
        AzureRequest properties = AzureRequest.blob("PUT", bucket, key)
                .query("comp", "properties")
                .header("if-match", current.header("ETag"))
                // Setting the properties clears each one left out, and this one nobody edits.
                .header("x-ms-blob-content-md5", current.header("Content-MD5"));
        headers.forEach((name, value) -> {
            String blobHeader = BLOB_HEADERS.get(name.toLowerCase(Locale.ROOT));
            if (blobHeader != null && value != null) {
                properties.header(blobHeader, headerValue(blobHeader, String.valueOf(value)));
            }
        });
        String written = client.run(properties).header("ETag");
        client.run(AzureRequest.blob("PUT", bucket, key)
                .query("comp", "metadata")
                .header("if-match", written)
                .headers(metadata));
    }

    @Override
    public CopiedObject copyObject(
            String sourceBucket,
            String sourceKey,
            String sourceVersionId,
            String destinationBucket,
            String destinationKey,
            String storageClass,
            String expectedSourceETag,
            String expectedDestinationETag) {
        if (NewestEntryGuard.NULL_VERSION_ID.equals(sourceVersionId)) {
            // No id to ask for, so the copy is pinned to the file that has none.
            String eTag = getObjectVersionMetadata(sourceBucket, sourceKey, sourceVersionId)
                    .eTag();
            return copyObject(
                    sourceBucket,
                    sourceKey,
                    null,
                    destinationBucket,
                    destinationKey,
                    storageClass,
                    expectedSourceETag == null ? eTag : expectedSourceETag,
                    expectedDestinationETag);
        }
        boolean inPlace =
                sourceVersionId == null && sourceBucket.equals(destinationBucket) && sourceKey.equals(destinationKey);
        if (inPlace && storageClass != null) {
            String expected = expectedSourceETag == null ? expectedDestinationETag : expectedSourceETag;
            return changeTier(sourceBucket, sourceKey, storageClass, expected);
        }
        AzureResponse started = client.run(AzureRequest.blob("PUT", destinationBucket, destinationKey)
                .slow()
                .header("x-ms-copy-source", copySource(sourceBucket, sourceKey, sourceVersionId))
                .header(TIER_HEADER, settable(storageClass))
                .header("x-ms-source-if-match", quoted(expectedSourceETag))
                .header("if-match", quoted(expectedDestinationETag)));
        return awaitCopy(destinationBucket, destinationKey, started);
    }

    private CopiedObject awaitCopy(String container, String blob, AzureResponse started) {
        Instant deadline = client.clock().instant().plus(COPY_TIMEOUT);
        long pause = FIRST_COPY_POLL_MILLIS;
        String copyId = started.header("x-ms-copy-id");
        AzureResponse latest = started;
        while ("pending".equalsIgnoreCase(latest.header("x-ms-copy-status"))) {
            if (client.clock().instant().isAfter(deadline)) {
                throw StorageException.client(
                        StorageException.ClientCause.UNREACHABLE, "Azure is still copying the file", null);
            }
            AzureBlobClient.pause(pause);
            pause = Math.min(pause * 2, SLOWEST_COPY_POLL_MILLIS);
            latest = head(container, blob);
            if (copyId != null && !copyId.equals(latest.header("x-ms-copy-id"))) {
                throw StorageException.service("OperationAborted", 409, "The copy was replaced by another write", null);
            }
        }
        String status = latest.header("x-ms-copy-status");
        if (status != null && !"success".equalsIgnoreCase(status)) {
            String why = latest.header("x-ms-copy-status-description");
            throw client.namingOwner(StorageException.service(
                    "OperationAborted", 409, "Azure did not finish the copy" + (why == null ? "" : ": " + why), null));
        }
        return new CopiedObject(
                httpDate(latest.header("Last-Modified")), latest.header(VERSION_ID_HEADER), latest.header("ETag"));
    }

    private CopiedObject changeTier(String container, String blob, String tier, String expectedETag) {
        AzureResponse current = head(container, blob);
        if (expectedETag != null && !quoted(expectedETag).equals(quoted(current.header("ETag")))) {
            throw StorageException.service("PreconditionFailed", 412, "The file has changed", null);
        }
        client.run(
                AzureRequest.blob("PUT", container, blob).query("comp", "tier").header("x-ms-access-tier", tier));
        return new CopiedObject(
                httpDate(current.header("Last-Modified")), current.header(VERSION_ID_HEADER), current.header("ETag"));
    }

    @Override
    public List<BucketInfo> listBuckets() {
        List<BucketInfo> containers = new ArrayList<>();
        String marker = null;
        do {
            Element answer =
                    client.xml(AzureRequest.account("GET").query("comp", "list").query("marker", marker));
            for (Element container : AzureXml.children(AzureXml.child(answer, "Containers"), "Container")) {
                containers.add(new BucketInfo(
                        AzureXml.name(container),
                        httpDate(AzureXml.text(AzureXml.child(container, "Properties"), "Last-Modified"))));
            }
            marker = AzureXml.text(answer, "NextMarker");
        } while (marker != null);
        return containers;
    }

    /** Asked by listing it: a container's SAS token may list its container and not read its properties. */
    @Override
    public void headBucket(String bucket) {
        listBlobs(bucket, null, null, 1, null);
    }

    @Override
    public void createBucket(String bucket, String locationConstraint) {
        client.run(AzureRequest.container("PUT", bucket));
    }

    @Override
    public List<CorsRule> getCorsRules(String bucket) {
        requireAccountKey();
        List<CorsRule> rules = AzureXml.corsRules(client.xml(serviceProperties("GET")));
        return rules.isEmpty() ? null : rules;
    }

    @Override
    public void putCorsRules(String bucket, List<CorsRule> rules) {
        requireAccountKey();
        byte[] properties = AzureXml.corsProperties(withoutReplaced(rules)).getBytes(StandardCharsets.UTF_8);
        client.run(serviceProperties("PUT")
                .header("content-type", "application/xml")
                .body(new ByteArrayInputStream(properties), properties.length));
    }

    /** Azure keeps no id on a rule, so the caller's own would be added again each time. Azure takes five. */
    private static List<CorsRule> withoutReplaced(List<CorsRule> rules) {
        List<CorsRule> ours =
                rules.stream().filter(rule -> rule.getId() != null).toList();
        return rules.stream()
                .filter(rule ->
                        rule.getId() != null || ours.stream().noneMatch(replacement -> covers(replacement, rule)))
                .toList();
    }

    private static boolean covers(CorsRule replacement, CorsRule rule) {
        return replacement.getAllowedOrigins().containsAll(rule.getAllowedOrigins())
                && replacement.getAllowedMethods().containsAll(rule.getAllowedMethods())
                && replacement.getAllowedHeaders().containsAll(rule.getAllowedHeaders())
                && replacement.getExposedHeaders().containsAll(rule.getExposedHeaders());
    }

    private static AzureRequest serviceProperties(String method) {
        return AzureRequest.account(method).query("restype", "service").query("comp", "properties");
    }

    private void requireAccountKey() {
        if (!(client.account().credential() instanceof AzureCredential.AccountKey)) {
            throw AzureErrors.notImplemented("CORS rules do not apply to a connection with a SAS token");
        }
    }

    /** Azure tells no caller of the Blob service whether an account keeps versions, only what rules it out. */
    @Override
    public BucketVersioning getBucketVersioning(String bucket) {
        if (isHierarchical(bucket).orElse(false)) {
            throw noVersionsWithDirectories();
        }
        return BucketVersioning.NOT_REPORTED;
    }

    private static StorageException noVersionsWithDirectories() {
        return AzureErrors.notImplemented("A storage account with a hierarchical namespace keeps no old versions");
    }

    @Override
    public void setBucketVersioning(String bucket, boolean enabled) {
        throw versioningBelongsToTheAccount();
    }

    @Override
    public void expireNoncurrentVersions(String bucket, String ruleId, Integer days) {
        throw versioningBelongsToTheAccount();
    }

    @Override
    public NoncurrentVersionExpiry readNoncurrentVersionExpiry(String bucket) {
        throw versioningBelongsToTheAccount();
    }

    @Override
    public boolean isMfaDeleteOn(String bucket) {
        throw versioningBelongsToTheAccount();
    }

    @Override
    public boolean isObjectLockOn(String bucket) {
        throw versioningBelongsToTheAccount();
    }

    private static StorageException versioningBelongsToTheAccount() {
        return AzureErrors.notImplemented("Blob versioning is set for the whole storage account, in the Azure portal");
    }

    @Override
    public void deleteObjectVersion(String bucket, String key, String versionId, Set<FileOperation> held) {
        requireMayPurge(bucket, key);
        String current = currentVersionId(bucket, key);
        boolean deletion = AzureBlobVersions.isDeletion(versionId);
        ObjectVersion latest = current == null && !deletion
                ? null
                : new ObjectVersion(key, deletion ? versionId : current, true, deletion, null, null, null, null);
        NewestEntryGuard.require(latest, versionId, held);
        if (deletion) {
            throw notAnOldVersion("Azure keeps no record of a deletion, so there is nothing to delete");
        }
        if (versionId.equals(current) || NewestEntryGuard.NULL_VERSION_ID.equals(versionId)) {
            throw notAnOldVersion("Only an old version can be deleted forever, and this is the current file");
        }
        try {
            // Without this a server that ignores the id would delete the current file.
            headVersion(bucket, key, versionId);
            client.run(AzureBlobVersions.request("DELETE", bucket, key, versionId));
        } catch (StorageException e) {
            // Gone already is done, as on S3. An answer for another version is not that.
            boolean gone = e.getStatusCode() == 404
                    && !e.isNoSuchBucket()
                    && !AzureErrors.NO_SUCH_VERSION.equals(e.getErrorCode());
            if (!gone) {
                throw e;
            }
        }
    }

    private static StorageException notAnOldVersion(String message) {
        return AzureErrors.saying("NotAnOldVersion", 409, message);
    }

    /** Null where the file is deleted, and {@code "null"} where it was written with versioning off. */
    private String currentVersionId(String bucket, String key) {
        try {
            String id = head(bucket, key).header(VERSION_ID_HEADER);
            return id == null ? NewestEntryGuard.NULL_VERSION_ID : id;
        } catch (StorageException e) {
            if (e.getStatusCode() == 404 && !e.isNoSuchBucket()) {
                return null;
            }
            throw e;
        }
    }

    /** Copies the newest version back, and only where there is still no file. */
    @Override
    public void removeDeleteMarker(String bucket, String key, String markerVersionId) {
        List<ObjectVersion> history = versions.topOf(bucket, key, 1);
        if (history.isEmpty() || !history.getFirst().deleteMarker()) {
            throw new DeleteMarkerNotLatestException(key);
        }
        ObjectVersion newest = history.get(1);
        if (ARCHIVE_TIER.equals(newest.storageClass())) {
            throw new NewestVersionArchivedException(key);
        }
        String tier = chosenTier(headVersion(bucket, key, newest.versionId()));
        AzureResponse started;
        try {
            started = client.run(AzureRequest.blob("PUT", bucket, key)
                    .slow()
                    .header("x-ms-copy-source", copySource(bucket, key, newest.versionId()))
                    .header(TIER_HEADER, settable(tier))
                    .header("if-none-match", "*"));
        } catch (StorageException e) {
            if (e.isPreconditionFailed()) {
                throw new DeleteMarkerNotLatestException(key);
            }
            throw e;
        }
        awaitCopy(bucket, key, started);
    }

    /** An unrestricted gateway may bring any file back. */
    @Override
    public void requireMayRemoveDeleteMarker(String bucket, String key, String markerVersionId) {}

    /** A token names what it may do, unless a stored access policy does; then Azure refuses the delete. */
    @Override
    public void requireMayPurge(String bucket, String key) {
        if (tokenLacksDeleteVersion()) {
            throw AzureErrors.saying(
                    "AccessDenied",
                    403,
                    "This connection's SAS token does not include the Delete version permission (x)");
        }
    }

    private boolean tokenLacksDeleteVersion() {
        if (!(client.account().credential() instanceof AzureCredential.SasToken sas)) {
            return false;
        }
        String permissions = sas.parameters().get("sp");
        return permissions != null && !permissions.contains("x");
    }

    @Override
    public HistoryAccess historyAt(String bucket, String key) {
        return HistoryAccess.PURGE;
    }

    @Override
    public HistoryAccess highestHistoryIn(String bucket) {
        return tokenLacksDeleteVersion() ? HistoryAccess.SEE : HistoryAccess.PURGE;
    }

    @Override
    public ObjectVersionPage listVersionsPage(
            String bucket, String prefix, String delimiter, int maxKeys, String keyMarker, String versionIdMarker) {
        return listingVersions(bucket, () -> versions.folderPage(bucket, prefix, delimiter, maxKeys, keyMarker));
    }

    @Override
    public ObjectVersionPage listKeyVersionsPage(
            String bucket, String key, int maxKeys, String keyMarker, String versionIdMarker) {
        return listingVersions(bucket, () -> versions.keyPage(bucket, key, maxKeys, versionIdMarker));
    }

    /** Azure's refusal of the listing itself does not say that this account can never keep versions. */
    private ObjectVersionPage listingVersions(String bucket, Supplier<ObjectVersionPage> listing) {
        try {
            return listing.get();
        } catch (StorageException e) {
            boolean refused = e.getStatusCode() == 400 || e.getStatusCode() == 409;
            if (refused && isHierarchical(bucket).orElse(false)) {
                throw noVersionsWithDirectories();
            }
            throw e;
        }
    }

    /**
     * A file with no version id is always relayed: nothing in a signed link could pin it, and the relay
     * checks what Azure answers.
     */
    @Override
    public String presignGetVersion(
            String bucket,
            String key,
            String versionId,
            int expirationMinutes,
            String contentDisposition,
            String contentType) {
        AzureRelayTicket ticket = AzureRelayTicket.getVersion(
                bucket,
                key,
                versionId,
                expiryIn(expirationMinutes),
                ContentDispositionEncoder.encodeForSigning(contentDisposition),
                contentType);
        return AzureBlobVersions.queryValue(versionId) == null ? relayLink(ticket) : link("r", Map.of(), ticket);
    }

    @Override
    public StoredObjectContent getObjectVersion(String bucket, String key, String versionId) {
        AzureResponse response = client.send(AzureBlobVersions.request("GET", bucket, key, versionId));
        AzureBlobVersions.requireVersion(response, key, versionId);
        return new StoredObjectContent(response.body(), response.contentLength());
    }

    @Override
    public ObjectMeta getObjectVersionMetadata(String bucket, String key, String versionId) {
        AzureResponse head = headVersion(bucket, key, versionId);
        // Its tier even where inferred: a copy that names none takes the tier of the file it replaces.
        return metadataOf(key, head, head.header(TIER_HEADER));
    }

    private AzureResponse headVersion(String bucket, String key, String versionId) {
        AzureResponse head = client.run(AzureBlobVersions.request("HEAD", bucket, key, versionId));
        AzureBlobVersions.requireVersion(head, key, versionId);
        return head;
    }

    @Override
    public SharePermission permissionAt(String bucket, String key) {
        return SharePermission.FULL;
    }

    @Override
    public ProviderCapabilities capabilities() {
        return ProviderCapabilities.of(ProviderCapabilities.Provider.AZURE);
    }

    private static Map<String, String> blobHeaders(ObjectAttributes attributes) {
        Map<String, String> headers = new LinkedHashMap<>(metadataHeaders(attributes.userMetadata()));
        put(headers, "x-ms-blob-content-type", attributes.contentType());
        put(headers, "x-ms-blob-content-encoding", attributes.contentEncoding());
        put(headers, "x-ms-blob-content-language", attributes.contentLanguage());
        put(headers, "x-ms-blob-cache-control", attributes.cacheControl());
        put(headers, "x-ms-blob-content-disposition", attributes.contentDisposition());
        return headers;
    }

    private static void put(Map<String, String> headers, String name, String value) {
        if (value != null) {
            headers.put(name, headerValue(name, value));
        }
    }

    private static String headerValue(String blobHeader, String value) {
        return "x-ms-blob-content-disposition".equals(blobHeader)
                ? ContentDispositionEncoder.encodeForSigning(value)
                : value;
    }

    /** Lowercase, as the signature needs. Any character Azure's identifiers lack becomes {@code _}. */
    private static Map<String, String> metadataHeaders(Map<String, String> userMetadata) {
        Map<String, String> headers = new LinkedHashMap<>();
        UserMetadataCodec.encodeForSigning(userMetadata).forEach((name, value) -> {
            String identifier =
                    name.toLowerCase(Locale.ROOT).replaceAll("[^a-z0-9_]", "_").replaceFirst("^(?=[0-9])", "_");
            if (headers.put(META + identifier, value) != null) {
                String message =
                        "Azure stores metadata names in lowercase letters, digits and underscores, which makes " + name
                                + " the same as another";
                throw StorageException.service("InvalidMetadata", 400, message, message, null, null);
            }
        });
        return headers;
    }

    private static String encoded(Map<String, String> query) {
        return query.entrySet().stream()
                .map(entry -> SdkHttpUtils.urlEncode(entry.getKey()) + "=" + SdkHttpUtils.urlEncode(entry.getValue()))
                .collect(Collectors.joining("&"));
    }

    /** Callers may hold an ETag without its quotes, which Azure's conditions need. */
    static String quoted(String eTag) {
        return eTag == null || eTag.startsWith("\"") || eTag.equals("*") ? eTag : "\"" + eTag + "\"";
    }

    static Date httpDate(String value) {
        if (value == null) {
            return null;
        }
        try {
            return Date.from(ZonedDateTime.parse(value, DateTimeFormatter.RFC_1123_DATE_TIME)
                    .toInstant());
        } catch (DateTimeException malformed) {
            return null;
        }
    }
}
