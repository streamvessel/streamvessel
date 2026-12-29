package com.streamvessel.be.service.storage;

import com.streamvessel.be.controller.dto.S3ObjectBrief;
import com.streamvessel.be.repository.entity.HistoryAccess;
import com.streamvessel.be.repository.entity.SharePermission;
import com.streamvessel.be.service.S3ClientProvider;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.UncheckedIOException;
import java.net.SocketException;
import java.net.SocketTimeoutException;
import java.net.UnknownHostException;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Date;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Consumer;
import java.util.function.Function;
import java.util.function.UnaryOperator;
import java.util.stream.Collectors;
import javax.net.ssl.SSLException;
import software.amazon.awssdk.awscore.AwsRequestOverrideConfiguration;
import software.amazon.awssdk.core.ResponseInputStream;
import software.amazon.awssdk.core.exception.ApiCallAttemptTimeoutException;
import software.amazon.awssdk.core.exception.ApiCallTimeoutException;
import software.amazon.awssdk.core.exception.SdkClientException;
import software.amazon.awssdk.core.sync.RequestBody;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.model.BucketVersioningStatus;
import software.amazon.awssdk.services.s3.model.CORSConfiguration;
import software.amazon.awssdk.services.s3.model.CORSRule;
import software.amazon.awssdk.services.s3.model.CommonPrefix;
import software.amazon.awssdk.services.s3.model.CompleteMultipartUploadRequest;
import software.amazon.awssdk.services.s3.model.CompleteMultipartUploadResponse;
import software.amazon.awssdk.services.s3.model.CompletedMultipartUpload;
import software.amazon.awssdk.services.s3.model.CompletedPart;
import software.amazon.awssdk.services.s3.model.CopyObjectRequest;
import software.amazon.awssdk.services.s3.model.CopyObjectResponse;
import software.amazon.awssdk.services.s3.model.CreateBucketRequest;
import software.amazon.awssdk.services.s3.model.CreateMultipartUploadRequest;
import software.amazon.awssdk.services.s3.model.Delete;
import software.amazon.awssdk.services.s3.model.DeleteObjectRequest;
import software.amazon.awssdk.services.s3.model.DeleteObjectsResponse;
import software.amazon.awssdk.services.s3.model.DeletedObject;
import software.amazon.awssdk.services.s3.model.ExpirationStatus;
import software.amazon.awssdk.services.s3.model.GetObjectRequest;
import software.amazon.awssdk.services.s3.model.GetObjectResponse;
import software.amazon.awssdk.services.s3.model.HeadObjectRequest;
import software.amazon.awssdk.services.s3.model.HeadObjectResponse;
import software.amazon.awssdk.services.s3.model.LifecycleRule;
import software.amazon.awssdk.services.s3.model.LifecycleRuleFilter;
import software.amazon.awssdk.services.s3.model.ListMultipartUploadsResponse;
import software.amazon.awssdk.services.s3.model.ListObjectVersionsRequest;
import software.amazon.awssdk.services.s3.model.ListObjectVersionsResponse;
import software.amazon.awssdk.services.s3.model.ListObjectsV2Request;
import software.amazon.awssdk.services.s3.model.ListObjectsV2Response;
import software.amazon.awssdk.services.s3.model.ListPartsRequest;
import software.amazon.awssdk.services.s3.model.ListPartsResponse;
import software.amazon.awssdk.services.s3.model.MFADeleteStatus;
import software.amazon.awssdk.services.s3.model.MetadataDirective;
import software.amazon.awssdk.services.s3.model.NoSuchKeyException;
import software.amazon.awssdk.services.s3.model.NoncurrentVersionExpiration;
import software.amazon.awssdk.services.s3.model.ObjectIdentifier;
import software.amazon.awssdk.services.s3.model.ObjectLockEnabled;
import software.amazon.awssdk.services.s3.model.PutObjectRequest;
import software.amazon.awssdk.services.s3.model.S3Exception;
import software.amazon.awssdk.services.s3.model.UploadPartCopyRequest;
import software.amazon.awssdk.services.s3.model.UploadPartRequest;
import software.amazon.awssdk.services.s3.presigner.S3Presigner;
import software.amazon.awssdk.services.s3.presigner.model.GetObjectPresignRequest;
import software.amazon.awssdk.services.s3.presigner.model.PresignedPutObjectRequest;
import software.amazon.awssdk.services.s3.presigner.model.PutObjectPresignRequest;
import software.amazon.awssdk.services.s3.presigner.model.UploadPartPresignRequest;

/**
 * AWS SDK v2 ({@code S3Client} + {@code S3Presigner})-backed {@link StorageGateway}. Together
 * with {@link com.streamvessel.be.service.S3ClientProvider} this is the only place that touches
 * the SDK; everything past this boundary is a domain type.
 *
 * <p><b>A client is leased fresh from {@link #leaser} for every call, never held across calls.</b>
 * {@code S3ClientProvider}'s cache can evict and close an idle client at any
 * time; leasing per call is what lets that happen without ever closing one a call still has in
 * flight, and it is also why a gateway built long before an eviction keeps working afterward — its
 * next call simply leases the client rebuilt in the evicted one's place. The one exception is a
 * streamed read: the lease is held past {@link #translated} because the body is read by the caller
 * after the call returns, and is released only when the returned {@link StoredObjectContent} is
 * closed or aborted.
 */
public class V2StorageGateway implements StorageGateway {

    /** v2's error code for a bucket with no CORS configured — v1 returned {@code null} here. */
    private static final String NO_CORS_CONFIGURATION = "NoSuchCORSConfiguration";

    private static final String NO_LIFECYCLE_CONFIGURATION = "NoSuchLifecycleConfiguration";
    private static final String NO_OBJECT_LOCK_CONFIGURATION = "ObjectLockConfigurationNotFoundError";

    /** Multipart part size and the single-PUT/multipart threshold. 16 MiB stays
     *  above S3's 5 MB minimum. */
    private static final long PART_SIZE_BYTES = 16L * 1024 * 1024;

    private final ClientLeaser leaser;
    /** Per-request override for {@link #copyObject}, {@link #replaceObjectMetadata} and
     *  {@link #completeMultipartUpload} — see {@code S3ClientProvider.ClientTimeouts#API_LONG_RUNNING_CALL}.
     *  {@code null} leaves those calls governed by whatever the client itself was built with. */
    private final S3ClientProvider.ClientTimeouts longRunningCallTimeouts;

    private final ProviderCapabilities capabilities;

    public V2StorageGateway(S3Client s3, Function<String, S3Presigner> presignerForBucket) {
        this(s3, presignerForBucket, null);
    }

    /** Fixed-client convenience for tests and any caller with no cache of its own to lease from —
     *  {@code S3ClientProvider} is the one production caller, and always uses the other constructor. */
    public V2StorageGateway(
            S3Client s3,
            Function<String, S3Presigner> presignerForBucket,
            S3ClientProvider.ClientTimeouts longRunningCallTimeouts) {
        this(fixedLeaser(s3, presignerForBucket), longRunningCallTimeouts);
    }

    /** Trusts no condition; the provider's own capabilities come through the other constructor. */
    public V2StorageGateway(ClientLeaser leaser, S3ClientProvider.ClientTimeouts longRunningCallTimeouts) {
        this(leaser, longRunningCallTimeouts, ProviderCapabilities.of(ProviderCapabilities.Provider.S3_COMPATIBLE));
    }

    public V2StorageGateway(
            ClientLeaser leaser,
            S3ClientProvider.ClientTimeouts longRunningCallTimeouts,
            ProviderCapabilities capabilities) {
        this.leaser = leaser;
        this.longRunningCallTimeouts = longRunningCallTimeouts;
        this.capabilities = capabilities;
    }

    @Override
    public ProviderCapabilities capabilities() {
        return capabilities;
    }

    private static ClientLeaser fixedLeaser(S3Client s3, Function<String, S3Presigner> presigners) {
        return () -> new LeasedClient() {
            @Override
            public S3Client client() {
                return s3;
            }

            @Override
            public Function<String, S3Presigner> presigners() {
                return presigners;
            }

            @Override
            public int maxPresignMinutes() {
                return Integer.MAX_VALUE;
            }

            @Override
            public void close() {
                // Not cache-owned: nothing here belongs to this class to release.
            }
        };
    }

    @Override
    public ObjectPage listPage(String bucket, String prefix, String delimiter, int maxKeys, String continuationToken) {
        return translated(live -> {
            ListObjectsV2Response response = live.client()
                    .listObjectsV2(ListObjectsV2Request.builder()
                            .bucket(bucket)
                            .prefix(prefix)
                            .delimiter(delimiter)
                            .maxKeys(maxKeys)
                            .continuationToken(continuationToken)
                            .build());
            List<S3ObjectBrief> objects = response.contents().stream()
                    .map(o -> new S3ObjectBrief(bucket, o.key(), o.size(), toDate(o.lastModified())))
                    .toList();
            List<String> commonPrefixes =
                    response.commonPrefixes().stream().map(CommonPrefix::prefix).toList();
            return new ObjectPage(objects, commonPrefixes, response.nextContinuationToken());
        });
    }

    @Override
    public ObjectPage listPageAfter(String bucket, String prefix, int maxKeys, String startAfter) {
        return translated(live -> {
            ListObjectsV2Response response = live.client()
                    .listObjectsV2(ListObjectsV2Request.builder()
                            .bucket(bucket)
                            .prefix(prefix)
                            .maxKeys(maxKeys)
                            .startAfter(startAfter)
                            .build());
            List<S3ObjectBrief> objects = response.contents().stream()
                    .map(o -> new S3ObjectBrief(bucket, o.key(), o.size(), toDate(o.lastModified())))
                    .toList();
            return new ObjectPage(objects, List.of(), response.nextContinuationToken());
        });
    }

    @Override
    public List<String> listKeys(String bucket, String prefix) {
        return translated(live -> {
            ListObjectsV2Response response = live.client()
                    .listObjectsV2(ListObjectsV2Request.builder()
                            .bucket(bucket)
                            .prefix(prefix)
                            .build());
            return response.contents().stream()
                    .map(software.amazon.awssdk.services.s3.model.S3Object::key)
                    .toList();
        });
    }

    @Override
    public String presignGet(
            String bucket, String key, int expirationMinutes, String contentDisposition, String contentType) {
        return presignGetVersion(bucket, key, null, expirationMinutes, contentDisposition, contentType);
    }

    @Override
    public String presignGetVersion(
            String bucket,
            String key,
            String versionId,
            int expirationMinutes,
            String contentDisposition,
            String contentType) {
        return translated(live -> {
            GetObjectRequest.Builder get =
                    GetObjectRequest.builder().bucket(bucket).key(key).versionId(versionId);
            if (contentDisposition != null) {
                get.responseContentDisposition(contentDisposition);
            }
            if (contentType != null) {
                get.responseContentType(contentType);
            }
            GetObjectPresignRequest request = GetObjectPresignRequest.builder()
                    .signatureDuration(Duration.ofMinutes(cap(live, expirationMinutes)))
                    .getObjectRequest(get.build())
                    .build();
            return live.presigners()
                    .apply(bucket)
                    .presignGetObject(request)
                    .url()
                    .toString();
        });
    }

    @Override
    public String presignPut(String bucket, String key, int expirationMinutes) {
        return presignPut(bucket, key, expirationMinutes, false).url();
    }

    /**
     * The answer's headers are read back from the SDK's own signed set rather than rebuilt here, so
     * the two cannot drift.
     */
    @Override
    public PresignedPut presignPut(
            String bucket, String key, int expirationMinutes, boolean ifNoneMatch, ObjectAttributes attributes) {
        return translated(live -> {
            PutObjectRequest.Builder put = withAttributes(
                    PutObjectRequest.builder().bucket(bucket).key(key), attributes, HeaderEncoding.SIGNED);
            if (ifNoneMatch) {
                put.ifNoneMatch("*");
            }
            PresignedPutObjectRequest presigned = live.presigners()
                    .apply(bucket)
                    .presignPutObject(PutObjectPresignRequest.builder()
                            .signatureDuration(Duration.ofMinutes(cap(live, expirationMinutes)))
                            .putObjectRequest(put.build())
                            .build());
            Map<String, String> headers = presigned.signedHeaders().entrySet().stream()
                    .filter(header -> !"host".equalsIgnoreCase(header.getKey()))
                    .collect(Collectors.toUnmodifiableMap(
                            Map.Entry::getKey, header -> String.join(",", header.getValue())));
            return new PresignedPut(presigned.url().toString(), headers);
        });
    }

    @Override
    public String createMultipartUpload(String bucket, String key, ObjectAttributes attributes) {
        return translated(live -> {
            CreateMultipartUploadRequest request = CreateMultipartUploadRequest.builder()
                    .bucket(bucket)
                    .key(key)
                    .contentType(attributes.contentType())
                    .contentEncoding(attributes.contentEncoding())
                    .contentLanguage(attributes.contentLanguage())
                    .cacheControl(attributes.cacheControl())
                    .contentDisposition(ContentDispositionEncoder.encode(attributes.contentDisposition()))
                    .metadata(UserMetadataCodec.encode(attributes.userMetadata()))
                    .storageClass(attributes.storageClass())
                    .build();
            return live.client().createMultipartUpload(request).uploadId();
        });
    }

    /** Signing itself is local, but resolving an AWS bucket's presigner issues GetBucketLocation —
     *  so this call can fail against the service like any other. */
    @Override
    public String presignUploadPart(String bucket, String key, String uploadId, int partNumber, int expirationMinutes) {
        return translated(live -> {
            UploadPartPresignRequest request = UploadPartPresignRequest.builder()
                    .signatureDuration(Duration.ofMinutes(cap(live, expirationMinutes)))
                    .uploadPartRequest(UploadPartRequest.builder()
                            .bucket(bucket)
                            .key(key)
                            .uploadId(uploadId)
                            .partNumber(partNumber)
                            .build())
                    .build();
            return live.presigners()
                    .apply(bucket)
                    .presignUploadPart(request)
                    .url()
                    .toString();
        });
    }

    @Override
    public String uploadPart(String bucket, String key, String uploadId, int partNumber, byte[] content) {
        // fromBytes defensively clones the array and holds the clone for the whole upload; the
        // caller builds this buffer fresh per part and never touches it again, so that clone only
        // doubles peak memory per in-flight part. fromInputStream over the same array does not copy.
        return translated(live -> {
            return live.client()
                    .uploadPart(
                            UploadPartRequest.builder()
                                    .bucket(bucket)
                                    .key(key)
                                    .uploadId(uploadId)
                                    .partNumber(partNumber)
                                    .contentLength((long) content.length)
                                    .overrideConfiguration(longRunningOverride())
                                    .build(),
                            RequestBody.fromInputStream(new ByteArrayInputStream(content), content.length))
                    .eTag();
        });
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
            long lastByte) {
        return uploadPartCopy(bucket, key, uploadId, partNumber, sourceBucket, sourceKey, firstByte, lastByte, null);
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
        return translated(live -> {
            return live.client()
                    .uploadPartCopy(UploadPartCopyRequest.builder()
                            .destinationBucket(bucket)
                            .destinationKey(key)
                            .uploadId(uploadId)
                            .partNumber(partNumber)
                            .sourceBucket(sourceBucket)
                            .sourceKey(sourceKey)
                            .sourceVersionId(sourceVersionId)
                            .copySourceRange("bytes=%d-%d".formatted(firstByte, lastByte))
                            .copySourceIfMatch(expectedETag)
                            .overrideConfiguration(longRunningOverride())
                            .build())
                    .copyPartResult()
                    .eTag();
        });
    }

    @Override
    public CopiedObject completeMultipartUpload(String bucket, String key, String uploadId, List<MultipartPart> parts) {
        return completeMultipartUpload(bucket, key, uploadId, parts, null);
    }

    @Override
    public CopiedObject completeMultipartUpload(
            String bucket, String key, String uploadId, List<MultipartPart> parts, String ifMatch) {
        return translated(live -> {
            List<CompletedPart> completed = parts.stream()
                    .map(p -> CompletedPart.builder()
                            .partNumber(p.partNumber())
                            .eTag(p.eTag())
                            .build())
                    .toList();
            CompleteMultipartUploadResponse done =
                    completeParts(live.client(), bucket, key, uploadId, completed, ifMatch);
            return new CopiedObject(null, done.versionId(), done.eTag());
        });
    }

    @Override
    public void abortMultipartUpload(String bucket, String key, String uploadId) {
        translated(live -> {
            live.client().abortMultipartUpload(b -> b.bucket(bucket).key(key).uploadId(uploadId));
        });
    }

    @Override
    public boolean doesObjectExist(String bucket, String key) {
        // The 404 branch stays inside, ahead of translation: a missing key is an answer here, not a failure.
        return translated(live -> {
            try {
                live.client()
                        .headObject(HeadObjectRequest.builder()
                                .bucket(bucket)
                                .key(key)
                                .build());
                return true;
            } catch (NoSuchKeyException e) {
                return false;
            } catch (S3Exception e) {
                if (e.statusCode() == 404) {
                    return false;
                }
                throw e;
            }
        });
    }

    /** Only starting the request is translated; a failure while draining arrives raw. */
    @Override
    public StoredObjectContent getObject(String bucket, String key) {
        return getObject(bucket, key, null, null, null);
    }

    @Override
    public StoredObjectContent getObject(String bucket, String key, String expectedETag) {
        return getObject(bucket, key, null, null, expectedETag);
    }

    @Override
    public StoredObjectContent getObjectRange(String bucket, String key, long start, long end) {
        return getObject(bucket, key, null, "bytes=%d-%d".formatted(start, end), null);
    }

    @Override
    public StoredObjectContent getObjectRange(String bucket, String key, long start, long end, String expectedETag) {
        return getObject(bucket, key, null, "bytes=%d-%d".formatted(start, end), expectedETag);
    }

    @Override
    public StoredObjectContent getObjectVersion(String bucket, String key, String versionId) {
        return getObject(bucket, key, versionId, null, null);
    }

    /**
     * A null {@code versionId} is the current object, a null {@code range} the whole object and a
     * null {@code ifMatch} is unconditional; the SDK leaves out whichever is null.
     *
     * Does not go through {@link #translated}: the body is read after this returns, so the lease is
     * released by {@link StoredObjectContent#close()} or {@code abort()}, and also when the call
     * itself fails.
     */
    private StoredObjectContent getObject(String bucket, String key, String versionId, String range, String ifMatch) {
        LeasedClient live = leaser.lease();
        boolean handedOff = false;
        try {
            ResponseInputStream<GetObjectResponse> stream = live.client()
                    .getObject(GetObjectRequest.builder()
                            .bucket(bucket)
                            .key(key)
                            .versionId(versionId)
                            .range(range)
                            .ifMatch(ifMatch)
                            .build());
            // contentLength is the RANGE's length when one was requested, not the object's.
            StoredObjectContent content =
                    new StoredObjectContent(stream, stream.response().contentLength(), live::close);
            handedOff = true;
            return content;
        } catch (S3Exception e) {
            throw toServiceException(e);
        } catch (SdkClientException e) {
            throw toClientException(e);
        } finally {
            // Anything that escapes without handing the lease off to the returned content - the
            // two translated exceptions above, any other RuntimeException, or an Error - must still
            // release it here; a bare catch list cannot cover Error the way this can.
            if (!handedOff) {
                live.close();
            }
        }
    }

    @Override
    public String putObject(
            String bucket,
            String key,
            InputStream content,
            ObjectAttributes attributes,
            long contentLength,
            String ifMatch) {
        // Translating at this boundary rather than inside putMultipart keeps the abort-on-failure
        // cleanup running against the raw SDK exception, before it is rewritten.
        return translated(live -> {
            // Past one part the body streams as a multipart upload from one part-sized buffer, so
            // memory stays bounded and S3's 5 GB single-PUT ceiling is never reached: a backend
            // upload of a big file, or a copy whose source grew after it was listed.
            if (contentLength > PART_SIZE_BYTES) {
                return putMultipart(live.client(), bucket, key, content, attributes, ifMatch);
            }
            PutObjectRequest request = withAttributes(
                            PutObjectRequest.builder().bucket(bucket).key(key).contentLength(contentLength),
                            attributes,
                            HeaderEncoding.DIRECT)
                    .storageClass(attributes.storageClass())
                    .ifMatch(ifMatch)
                    .overrideConfiguration(longRunningOverride())
                    .build();
            return live.client()
                    .putObject(request, RequestBody.fromInputStream(content, contentLength))
                    .eTag();
        });
    }

    /** How a PUT's headers are written: a presign holds them to ASCII, a direct write to Latin-1. */
    private enum HeaderEncoding {
        DIRECT(ContentDispositionEncoder::encode, UserMetadataCodec::encode),
        SIGNED(ContentDispositionEncoder::encodeForSigning, UserMetadataCodec::encodeForSigning);

        private final UnaryOperator<String> disposition;
        private final UnaryOperator<Map<String, String>> metadata;

        HeaderEncoding(UnaryOperator<String> disposition, UnaryOperator<Map<String, String>> metadata) {
            this.disposition = disposition;
            this.metadata = metadata;
        }
    }

    /** The headers and user metadata a PUT stores; the storage class is the caller's, since a presign ignores it. */
    private static PutObjectRequest.Builder withAttributes(
            PutObjectRequest.Builder put, ObjectAttributes attributes, HeaderEncoding encoding) {
        return put.contentType(attributes.contentType())
                .contentEncoding(attributes.contentEncoding())
                .contentLanguage(attributes.contentLanguage())
                .cacheControl(attributes.cacheControl())
                .contentDisposition(encoding.disposition.apply(attributes.contentDisposition()))
                .metadata(encoding.metadata.apply(attributes.userMetadata()));
    }

    /**
     * Manual multipart upload driven synchronously off one part-sized buffer (bounded memory).
     * Non-final parts are exactly {@link #PART_SIZE_BYTES} (>= S3's 5 MB minimum); the final part
     * is the remainder. Aborts the upload on any failure so no orphaned parts are billed. A non-null
     * {@code ifMatch} conditions the completion, which is the moment the object is replaced.
     */
    private String putMultipart(
            S3Client s3, String bucket, String key, InputStream content, ObjectAttributes attributes, String ifMatch) {
        CreateMultipartUploadRequest create = CreateMultipartUploadRequest.builder()
                .bucket(bucket)
                .key(key)
                .contentType(attributes.contentType())
                .contentEncoding(attributes.contentEncoding())
                .contentLanguage(attributes.contentLanguage())
                .cacheControl(attributes.cacheControl())
                .contentDisposition(ContentDispositionEncoder.encode(attributes.contentDisposition()))
                .metadata(UserMetadataCodec.encode(attributes.userMetadata()))
                .storageClass(attributes.storageClass())
                .build();
        String uploadId = s3.createMultipartUpload(create).uploadId();
        List<CompletedPart> parts = new ArrayList<>();
        try {
            byte[] buffer = new byte[(int) PART_SIZE_BYTES];
            for (int partNumber = 1; ; partNumber++) {
                int read = fill(content, buffer);
                if (read == 0) {
                    break;
                }
                int pn = partNumber;
                String eTag = s3.uploadPart(
                                b -> b.bucket(bucket)
                                        .key(key)
                                        .uploadId(uploadId)
                                        .partNumber(pn)
                                        .overrideConfiguration(longRunningOverride()),
                                RequestBody.fromInputStream(new ByteArrayInputStream(buffer, 0, read), read))
                        .eTag();
                parts.add(CompletedPart.builder()
                        .partNumber(partNumber)
                        .eTag(eTag)
                        .build());
                if (read < buffer.length) {
                    break;
                }
            }
            return completeParts(s3, bucket, key, uploadId, parts, ifMatch).eTag();
        } catch (IOException e) {
            abortQuietly(s3, bucket, key, uploadId);
            throw new UncheckedIOException(e);
        } catch (RuntimeException e) {
            abortQuietly(s3, bucket, key, uploadId);
            throw e;
        }
    }

    private CompleteMultipartUploadResponse completeParts(
            S3Client s3, String bucket, String key, String uploadId, List<CompletedPart> parts, String ifMatch) {
        return s3.completeMultipartUpload(CompleteMultipartUploadRequest.builder()
                .bucket(bucket)
                .key(key)
                .uploadId(uploadId)
                .ifMatch(ifMatch)
                .multipartUpload(CompletedMultipartUpload.builder().parts(parts).build())
                .overrideConfiguration(longRunningOverride())
                .build());
    }

    /**
     * Applied to the calls that move bytes or make the provider do real work — {@code copyObject},
     * {@code replaceObjectMetadata}'s self-copy, {@code completeMultipartUpload}, {@code putObject}
     * (its own internal multipart fallback included) and {@code uploadPartCopy} — never to a HEAD,
     * a listing, a delete or a CORS call, which are the short ones the API's own bound is sized for.
     * See {@link S3ClientProvider.ClientTimeouts#API_LONG_RUNNING_CALL}. Also applied to the
     * standalone {@code uploadPart}, though only the transfer worker's own gateway ever reaches it,
     * where {@link #longRunningCallTimeouts} is always null.
     * A no-op consumer when {@link #longRunningCallTimeouts} is unset, so every call site adds
     * this unconditionally rather than branching on whether an override applies.
     */
    private Consumer<AwsRequestOverrideConfiguration.Builder> longRunningOverride() {
        return override -> {
            if (longRunningCallTimeouts != null) {
                override.apiCallTimeout(longRunningCallTimeouts.apiCallTimeout())
                        .apiCallAttemptTimeout(longRunningCallTimeouts.apiCallAttemptTimeout());
            }
        };
    }

    private void abortQuietly(S3Client s3, String bucket, String key, String uploadId) {
        try {
            s3.abortMultipartUpload(b -> b.bucket(bucket).key(key).uploadId(uploadId));
        } catch (RuntimeException ignored) {
            // best-effort cleanup; surface the original failure instead
        }
    }

    /** Reads up to {@code buffer.length} bytes, looping past short reads; returns total (0 at EOF). */
    private static int fill(InputStream in, byte[] buffer) throws IOException {
        int total = 0;
        while (total < buffer.length) {
            int r = in.read(buffer, total, buffer.length - total);
            if (r == -1) {
                break;
            }
            total += r;
        }
        return total;
    }

    @Override
    public void deleteObject(String bucket, String key) {
        translated(live -> {
            live.client().deleteObject(b -> b.bucket(bucket).key(key));
        });
    }

    @Override
    public BulkDeleteResponse bulkDelete(String bucket, List<String> keys) {
        if (keys.isEmpty()) {
            return new BulkDeleteResponse(List.of(), List.of());
        }
        return translated(live -> {
            List<ObjectIdentifier> identifiers = keys.stream()
                    .map(k -> ObjectIdentifier.builder().key(k).build())
                    .toList();
            DeleteObjectsResponse response = live.client()
                    .deleteObjects(b -> b.bucket(bucket)
                            .delete(Delete.builder().objects(identifiers).build()));
            return new BulkDeleteResponse(
                    response.deleted().stream().map(DeletedObject::key).toList(),
                    response.errors().stream()
                            .map(e -> new DeleteFailure(e.key(), e.code(), e.message()))
                            .toList());
        });
    }

    /** No local sort: S3 orders by key, so sorting the page it chose by date would make "newest
     *  first" true of the page and false of the bucket. */
    @Override
    public MultipartUploadPage listMultipartUploads(
            String bucket, String prefix, int maxUploads, String keyMarker, String uploadIdMarker) {
        return translated(live -> {
            ListMultipartUploadsResponse response = live.client()
                    .listMultipartUploads(b -> b.bucket(bucket)
                            .prefix(prefix == null ? "" : prefix)
                            .maxUploads(maxUploads)
                            .keyMarker(keyMarker)
                            .uploadIdMarker(uploadIdMarker));
            return new MultipartUploadPage(
                    response.uploads().stream()
                            .map(upload -> new MultipartUploadSummary(
                                    upload.key(), upload.uploadId(), toDate(upload.initiated())))
                            .toList(),
                    Boolean.TRUE.equals(response.isTruncated()),
                    response.nextKeyMarker(),
                    response.nextUploadIdMarker());
        });
    }

    /** Paginates internally: {@code ListParts} caps one page at 1000 parts, and a caller resuming an
     *  interrupted upload needs the whole manifest, up to the 10,000-part ceiling. */
    @Override
    public List<UploadedPart> listParts(String bucket, String key, String uploadId) {
        return translated(live -> {
            List<UploadedPart> parts = new ArrayList<>();
            ListPartsRequest request = ListPartsRequest.builder()
                    .bucket(bucket)
                    .key(key)
                    .uploadId(uploadId)
                    .build();
            for (ListPartsResponse page : live.client().listPartsPaginator(request)) {
                page.parts()
                        .forEach(p ->
                                parts.add(new UploadedPart(p.partNumber(), p.eTag(), p.size() == null ? 0 : p.size())));
            }
            return parts;
        });
    }

    @Override
    public List<BucketInfo> listBuckets() {
        return translated(live -> {
            return live.client().listBuckets().buckets().stream()
                    .map(bucket -> new BucketInfo(bucket.name(), toDate(bucket.creationDate())))
                    .toList();
        });
    }

    @Override
    public void headBucket(String bucket) {
        translated(live -> {
            live.client().headBucket(b -> b.bucket(bucket));
        });
    }

    @Override
    public void createBucket(String bucket, String locationConstraint) {
        translated(live -> {
            CreateBucketRequest.Builder request = CreateBucketRequest.builder().bucket(bucket);
            if (locationConstraint != null) {
                request.createBucketConfiguration(c -> c.locationConstraint(locationConstraint));
            }
            live.client().createBucket(request.build());
        });
    }

    @Override
    public ObjectMeta getObjectMetadata(String bucket, String key) {
        return getObjectVersionMetadata(bucket, key, null);
    }

    @Override
    public ObjectMeta getObjectVersionMetadata(String bucket, String key, String versionId) {
        return translated(live -> {
            HeadObjectResponse head = live.client()
                    .headObject(HeadObjectRequest.builder()
                            .bucket(bucket)
                            .key(key)
                            .versionId(versionId)
                            .build());
            return new ObjectMeta(
                    rawMetadata(head), UserMetadataCodec.decode(head.metadata()), head.storageClassAsString());
        });
    }

    /** The guard reads the newest entry and the delete follows, so an entry added between the two can only lower what the purge does. */
    @Override
    public void deleteObjectVersion(String bucket, String key, String versionId, Set<FileOperation> held) {
        NewestEntryGuard.require(latestEntry(bucket, key), versionId, held);
        translated(live -> {
            live.client().deleteObject(versionDelete(bucket, key, versionId));
        });
    }

    /** The entry {@code key} shows now (a version or a delete marker), or null when it has no history. */
    private ObjectVersion latestEntry(String bucket, String key) {
        List<ObjectVersion> page =
                listKeyVersionsPage(bucket, key, 1, null, null).versions();
        return page.isEmpty() || !page.getFirst().latest() ? null : page.getFirst();
    }

    /** An unrestricted gateway may remove any marker. */
    @Override
    public void requireMayRemoveDeleteMarker(String bucket, String key, String markerVersionId) {}

    /** An unrestricted gateway may purge any version. */
    @Override
    public void requireMayPurge(String bucket, String key) {}

    @Override
    public void removeDeleteMarker(String bucket, String key, String markerVersionId) {
        ObjectVersion latest = latestEntry(bucket, key);
        if (latest == null || !latest.deleteMarker() || !latest.versionId().equals(markerVersionId)) {
            throw new DeleteMarkerNotLatestException(key);
        }
        translated(live -> {
            live.client().deleteObject(versionDelete(bucket, key, markerVersionId));
        });
    }

    private static DeleteObjectRequest versionDelete(String bucket, String key, String versionId) {
        return DeleteObjectRequest.builder()
                .bucket(bucket)
                .key(key)
                .versionId(versionId)
                .build();
    }

    @Override
    public String listedStorageClass(String bucket, String key) {
        return translated(live -> {
            // The key itself sorts ahead of every longer key it prefixes, so one entry is enough.
            ListObjectsV2Response response = live.client()
                    .listObjectsV2(ListObjectsV2Request.builder()
                            .bucket(bucket)
                            .prefix(key)
                            .maxKeys(1)
                            .build());
            return response.contents().stream()
                    .filter(o -> key.equals(o.key()))
                    .map(software.amazon.awssdk.services.s3.model.S3Object::storageClassAsString)
                    .filter(storageClass -> storageClass != null && !storageClass.isBlank())
                    .findFirst()
                    .orElse(null);
        });
    }

    @Override
    public void replaceObjectMetadata(
            String bucket,
            String key,
            Map<String, String> userMetadata,
            Map<String, Object> headers,
            String storageClass) {
        translated(live -> {
            CopyObjectRequest.Builder request = CopyObjectRequest.builder()
                    .sourceBucket(bucket)
                    .sourceKey(key)
                    .destinationBucket(bucket)
                    .destinationKey(key)
                    .metadataDirective(MetadataDirective.REPLACE)
                    .storageClass(storageClass)
                    .metadata(UserMetadataCodec.encode(userMetadata))
                    .overrideConfiguration(longRunningOverride());
            applySystemHeaders(request, headers);
            live.client().copyObject(request.build());
        });
    }

    @Override
    public Date copyObject(String sourceBucket, String sourceKey, String destinationBucket, String destinationKey) {
        return copyObject(sourceBucket, sourceKey, destinationBucket, destinationKey, null, null);
    }

    @Override
    public Date copyObject(
            String sourceBucket,
            String sourceKey,
            String destinationBucket,
            String destinationKey,
            String storageClass,
            String expectedETag) {
        return copyObject(
                        sourceBucket,
                        sourceKey,
                        null,
                        destinationBucket,
                        destinationKey,
                        storageClass,
                        expectedETag,
                        null)
                .lastModified();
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
        return translated(live -> {
            CopyObjectRequest request = CopyObjectRequest.builder()
                    .sourceBucket(sourceBucket)
                    .sourceKey(sourceKey)
                    .sourceVersionId(sourceVersionId)
                    .destinationBucket(destinationBucket)
                    .destinationKey(destinationKey)
                    .storageClass(storageClass)
                    .copySourceIfMatch(expectedSourceETag)
                    .ifMatch(expectedDestinationETag)
                    .overrideConfiguration(longRunningOverride())
                    .build();
            CopyObjectResponse response = live.client().copyObject(request);
            return new CopiedObject(
                    toDate(response.copyObjectResult().lastModified()),
                    response.versionId(),
                    response.copyObjectResult().eTag());
        });
    }

    @Override
    public ObjectVersionPage listVersionsPage(
            String bucket, String prefix, String delimiter, int maxKeys, String keyMarker, String versionIdMarker) {
        return translated(live -> {
            ListObjectVersionsResponse response = live.client()
                    .listObjectVersions(ListObjectVersionsRequest.builder()
                            .bucket(bucket)
                            .prefix(prefix)
                            .delimiter(delimiter)
                            .maxKeys(maxKeys)
                            .keyMarker(keyMarker)
                            // S3 refuses a version marker sent without its key marker.
                            .versionIdMarker(keyMarker == null ? null : versionIdMarker)
                            .build());
            List<ObjectVersion> versions = response.versions().stream()
                    .map(v -> new ObjectVersion(
                            v.key(),
                            v.versionId(),
                            Boolean.TRUE.equals(v.isLatest()),
                            false,
                            v.size(),
                            v.lastModified(),
                            v.eTag(),
                            v.storageClassAsString()))
                    .toList();
            List<ObjectVersion> deleteMarkers = response.deleteMarkers().stream()
                    .map(m -> new ObjectVersion(
                            m.key(),
                            m.versionId(),
                            Boolean.TRUE.equals(m.isLatest()),
                            true,
                            null,
                            m.lastModified(),
                            null,
                            null))
                    .toList();
            boolean more = Boolean.TRUE.equals(response.isTruncated());
            return new ObjectVersionPage(
                    ObjectVersionPage.timeline(versions, deleteMarkers),
                    response.commonPrefixes().stream().map(CommonPrefix::prefix).toList(),
                    more ? response.nextKeyMarker() : null,
                    more ? response.nextVersionIdMarker() : null);
        });
    }

    @Override
    public List<CorsRule> getCorsRules(String bucket) {
        // "no CORS configured" stays inside, ahead of translation: it is an answer, not a failure.
        return translated(live -> {
            try {
                return live.client().getBucketCors(b -> b.bucket(bucket)).corsRules().stream()
                        .map(V2StorageGateway::toDomainRule)
                        .collect(java.util.stream.Collectors.toCollection(ArrayList::new));
            } catch (S3Exception e) {
                if (NO_CORS_CONFIGURATION.equals(errorCode(e))) {
                    return null;
                }
                throw e;
            }
        });
    }

    @Override
    public void putCorsRules(String bucket, List<CorsRule> rules) {
        translated(live -> {
            List<CORSRule> sdkRules =
                    rules.stream().map(V2StorageGateway::toSdkRule).toList();
            live.client()
                    .putBucketCors(b -> b.bucket(bucket)
                            .corsConfiguration(CORSConfiguration.builder()
                                    .corsRules(sdkRules)
                                    .build()));
        });
    }

    @Override
    public BucketVersioning getBucketVersioning(String bucket) {
        return translated(live -> {
            BucketVersioningStatus status =
                    live.client().getBucketVersioning(b -> b.bucket(bucket)).status();
            if (status == BucketVersioningStatus.ENABLED) {
                return BucketVersioning.ON;
            }
            return status == BucketVersioningStatus.SUSPENDED ? BucketVersioning.SUSPENDED : BucketVersioning.NEVER_ON;
        });
    }

    @Override
    public void setBucketVersioning(String bucket, boolean enabled) {
        translated(live -> {
            live.client()
                    .putBucketVersioning(b -> b.bucket(bucket)
                            .versioningConfiguration(v -> v.status(
                                    enabled ? BucketVersioningStatus.ENABLED : BucketVersioningStatus.SUSPENDED)));
        });
    }

    @Override
    public void expireNoncurrentVersions(String bucket, String ruleId, Integer days) {
        translated(live -> {
            Lifecycle read = lifecycle(live, bucket);
            List<LifecycleRule> rules = new ArrayList<>(read.rules());
            boolean hadOurRule = rules.removeIf(rule -> ruleId.equals(rule.id()));
            if (days == null && !hadOurRule) {
                // Nothing of ours to remove: leave the bucket's configuration untouched.
                return;
            }
            if (days != null) {
                rules.add(LifecycleRule.builder()
                        .id(ruleId)
                        .status(ExpirationStatus.ENABLED)
                        .filter(LifecycleRuleFilter.builder().prefix("").build())
                        .noncurrentVersionExpiration(n -> n.noncurrentDays(days))
                        .build());
            }
            if (rules.isEmpty()) {
                live.client().deleteBucketLifecycle(b -> b.bucket(bucket));
            } else {
                // The bucket-wide setting travels with the rules: a write without it resets it.
                live.client().putBucketLifecycleConfiguration(b -> {
                    b.bucket(bucket).lifecycleConfiguration(c -> c.rules(rules));
                    if (read.transitionDefaultMinimumObjectSize() != null) {
                        b.transitionDefaultMinimumObjectSize(read.transitionDefaultMinimumObjectSize());
                    }
                });
            }
        });
    }

    @Override
    public NoncurrentVersionExpiry readNoncurrentVersionExpiry(String bucket) {
        return translated(live -> {
            Integer fewest = lifecycle(live, bucket).rules().stream()
                    .filter(rule -> rule.status() == ExpirationStatus.ENABLED)
                    .map(LifecycleRule::noncurrentVersionExpiration)
                    .filter(expiration -> expiration != null && expiration.noncurrentDays() != null)
                    .map(NoncurrentVersionExpiration::noncurrentDays)
                    .min(Integer::compare)
                    .orElse(null);
            return new NoncurrentVersionExpiry(fewest);
        });
    }

    @Override
    public boolean isMfaDeleteOn(String bucket) {
        return translated(live ->
                live.client().getBucketVersioning(b -> b.bucket(bucket)).mfaDelete() == MFADeleteStatus.ENABLED);
    }

    @Override
    public boolean isObjectLockOn(String bucket) {
        return translated(live -> {
            try {
                var configuration = live.client()
                        .getObjectLockConfiguration(b -> b.bucket(bucket))
                        .objectLockConfiguration();
                return configuration != null && configuration.objectLockEnabled() == ObjectLockEnabled.ENABLED;
            } catch (S3Exception e) {
                if (NO_OBJECT_LOCK_CONFIGURATION.equals(errorCode(e))) {
                    return false;
                }
                throw e;
            }
        });
    }

    /** A bucket's lifecycle as read: its rules, and its bucket-wide transition setting when it has one. */
    private record Lifecycle(List<LifecycleRule> rules, String transitionDefaultMinimumObjectSize) {}

    /** No configuration is an answer, not a failure: no rules. */
    private static Lifecycle lifecycle(LeasedClient live, String bucket) {
        try {
            var read = live.client().getBucketLifecycleConfiguration(b -> b.bucket(bucket));
            return new Lifecycle(read.rules(), read.transitionDefaultMinimumObjectSizeAsString());
        } catch (S3Exception e) {
            if (NO_LIFECYCLE_CONFIGURATION.equals(errorCode(e))) {
                return new Lifecycle(List.of(), null);
            }
            throw e;
        }
    }

    /**
     * The single place SDK exceptions become {@link StorageException}, and the single place a
     * client is leased and released for one call. Every public method but the streamed reads
     * routes through it, so the {@link StorageGateway} contract — no SDK type past the boundary —
     * holds for failures too, not just for return values, and the lease never outlives the call.
     */
    private <T> T translated(Function<LeasedClient, T> call) {
        try (LeasedClient live = leaser.lease()) {
            return call.apply(live);
        } catch (S3Exception e) {
            throw toServiceException(e);
        } catch (SdkClientException e) {
            throw toClientException(e);
        }
    }

    /** Unscoped: this gateway holds the connection's own credentials, so nothing is withheld. */
    @Override
    public SharePermission permissionAt(String bucket, String key) {
        return SharePermission.FULL;
    }

    @Override
    public HistoryAccess historyAt(String bucket, String key) {
        return HistoryAccess.PURGE;
    }

    @Override
    public HistoryAccess highestHistoryIn(String bucket) {
        return HistoryAccess.PURGE;
    }

    /** Void counterpart of {@link #translated(Function)} — pass a block lambda so it binds here. */
    private void translated(Consumer<LeasedClient> call) {
        translated(live -> {
            call.accept(live);
            return null;
        });
    }

    private static void applySystemHeaders(CopyObjectRequest.Builder request, Map<String, Object> headers) {
        headers.forEach((name, value) -> {
            if (value == null) {
                return;
            }
            String v = String.valueOf(value);
            switch (name.toLowerCase()) {
                case "content-type" -> request.contentType(v);
                case "content-encoding" -> request.contentEncoding(v);
                case "content-disposition" -> request.contentDisposition(ContentDispositionEncoder.encode(v));
                case "content-language" -> request.contentLanguage(v);
                case "cache-control" -> request.cacheControl(v);
                default -> {
                    /* unknown system header — ignored (user entries go via metadata) */
                }
            }
        });
    }

    /** Best-effort reconstruction of v1's {@code getRawMetadata()} system-header map, for display. */
    private static Map<String, Object> rawMetadata(HeadObjectResponse head) {
        Map<String, Object> raw = new LinkedHashMap<>();
        putIfPresent(raw, "Content-Type", head.contentType());
        putIfPresent(raw, "Content-Length", head.contentLength());
        putIfPresent(raw, "Content-Encoding", head.contentEncoding());
        putIfPresent(raw, "Content-Disposition", head.contentDisposition());
        putIfPresent(raw, "Content-Language", head.contentLanguage());
        putIfPresent(raw, "Cache-Control", head.cacheControl());
        putIfPresent(raw, "ETag", head.eTag());
        putIfPresent(raw, "Last-Modified", toDate(head.lastModified()));
        putIfPresent(raw, ObjectMeta.VERSION_ID, head.versionId());
        return raw;
    }

    private static void putIfPresent(Map<String, Object> map, String key, Object value) {
        if (value != null) {
            map.put(key, value);
        }
    }

    private static CorsRule toDomainRule(CORSRule rule) {
        return new CorsRule(
                rule.id(),
                List.copyOf(rule.allowedMethods()),
                List.copyOf(rule.allowedHeaders()),
                List.copyOf(rule.exposeHeaders()),
                List.copyOf(rule.allowedOrigins()),
                rule.maxAgeSeconds());
    }

    private static CORSRule toSdkRule(CorsRule rule) {
        return CORSRule.builder()
                .id(rule.getId())
                .allowedMethods(rule.getAllowedMethods())
                .allowedHeaders(rule.getAllowedHeaders())
                .exposeHeaders(rule.getExposedHeaders())
                .allowedOrigins(rule.getAllowedOrigins())
                .maxAgeSeconds(rule.getMaxAgeSeconds())
                .build();
    }

    private static Date toDate(Instant instant) {
        return instant == null ? null : Date.from(instant);
    }

    static String errorCode(S3Exception e) {
        return e.awsErrorDetails() == null ? null : e.awsErrorDetails().errorCode();
    }

    static StorageException toServiceException(S3Exception e) {
        return StorageException.service(
                errorCode(e),
                e.statusCode(),
                e.getMessage(),
                e.awsErrorDetails() == null ? null : e.awsErrorDetails().errorMessage(),
                e,
                WrongRegion.of(e).orElse(null));
    }

    @Override
    public int effectivePresignMinutes(int requestedMinutes) {
        Function<LeasedClient, Integer> capped = live -> cap(live, requestedMinutes);
        return translated(capped);
    }

    private static int cap(LeasedClient live, int expirationMinutes) {
        return Math.min(expirationMinutes, live.maxPresignMinutes());
    }

    private static StorageException toClientException(SdkClientException e) {
        return StorageException.client(clientCauseOf(e), e.getMessage(), e);
    }

    /** v2 nests the original {@link UnknownHostException} deeper than v1 did — walk the chain. */
    public static StorageException.ClientCause clientCauseOf(Throwable e) {
        boolean unreachable = false;
        for (Throwable t = e; t != null; t = t.getCause()) {
            if (t instanceof UnknownHostException) {
                return StorageException.ClientCause.UNKNOWN_HOST;
            }
            if (t instanceof SSLException) {
                return StorageException.ClientCause.TLS;
            }
            unreachable |= t instanceof SocketException
                    || t instanceof SocketTimeoutException
                    || t instanceof ApiCallTimeoutException
                    || t instanceof ApiCallAttemptTimeoutException;
        }
        return unreachable ? StorageException.ClientCause.UNREACHABLE : StorageException.ClientCause.OTHER;
    }
}
