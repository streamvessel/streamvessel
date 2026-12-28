package com.streamvessel.be.service.storage;

import java.util.function.Consumer;
import java.util.function.Function;
import java.util.function.IntSupplier;
import software.amazon.awssdk.auth.credentials.AwsCredentials;
import software.amazon.awssdk.auth.credentials.AwsCredentialsProvider;
import software.amazon.awssdk.auth.credentials.StaticCredentialsProvider;
import software.amazon.awssdk.awscore.AwsRequest;
import software.amazon.awssdk.services.s3.DelegatingS3Client;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.model.PutObjectRequest;
import software.amazon.awssdk.services.s3.model.S3Exception;
import software.amazon.awssdk.services.s3.model.S3Request;
import software.amazon.awssdk.services.s3.model.UploadPartRequest;
import software.amazon.awssdk.services.s3.presigner.S3Presigner;
import software.amazon.awssdk.services.s3.presigner.model.AbortMultipartUploadPresignRequest;
import software.amazon.awssdk.services.s3.presigner.model.CompleteMultipartUploadPresignRequest;
import software.amazon.awssdk.services.s3.presigner.model.CreateMultipartUploadPresignRequest;
import software.amazon.awssdk.services.s3.presigner.model.DeleteObjectPresignRequest;
import software.amazon.awssdk.services.s3.presigner.model.GetObjectPresignRequest;
import software.amazon.awssdk.services.s3.presigner.model.PresignedAbortMultipartUploadRequest;
import software.amazon.awssdk.services.s3.presigner.model.PresignedCompleteMultipartUploadRequest;
import software.amazon.awssdk.services.s3.presigner.model.PresignedCreateMultipartUploadRequest;
import software.amazon.awssdk.services.s3.presigner.model.PresignedDeleteObjectRequest;
import software.amazon.awssdk.services.s3.presigner.model.PresignedGetObjectRequest;
import software.amazon.awssdk.services.s3.presigner.model.PresignedPutObjectRequest;
import software.amazon.awssdk.services.s3.presigner.model.PresignedUploadPartRequest;
import software.amazon.awssdk.services.s3.presigner.model.PutObjectPresignRequest;
import software.amazon.awssdk.services.s3.presigner.model.UploadPartPresignRequest;

/**
 * A client and presigners shared by every user of one endpoint, signing each request with one
 * user's keys. The shared client signs with no keys of its own, so a request that skipped this
 * fails rather than going out as somebody else. See "Keys" in
 * docs/design-notes/federated-connections.md.
 */
public final class UserKeySigning {

    /** The storage's code for session keys it considers expired. */
    static final String EXPIRED_TOKEN = "ExpiredToken";

    private UserKeySigning() {}

    /**
     * {@code live} signing every request with {@code requestKeys} and every link with
     * {@code linkKeys}, a link capped at what {@code linkKeys} have left.
     *
     * @param maxPresignMinutes the link cap, read per signature as the keys renew
     * @param dropRefusedKeys drops keys the storage answered {@code ExpiredToken} to, so the next
     *     signature trades again
     */
    public static LeasedClient signingWith(
            LeasedClient live,
            AwsCredentialsProvider requestKeys,
            AwsCredentialsProvider linkKeys,
            IntSupplier maxPresignMinutes,
            Consumer<AwsCredentials> dropRefusedKeys) {
        S3Client client = new UserKeyS3Client(live.client(), requestKeys, dropRefusedKeys);
        return new LeasedClient() {
            @Override
            public S3Client client() {
                return client;
            }

            @Override
            public Function<String, S3Presigner> presigners() {
                return bucket -> presignerSigningWith(live.presigners().apply(bucket), linkKeys);
            }

            @Override
            public int maxPresignMinutes() {
                return maxPresignMinutes.getAsInt();
            }

            @Override
            public void close() {
                live.close();
            }
        };
    }

    /** {@code presigner}, signing every link with {@code keys}. Closing it leaves {@code presigner} open. */
    public static S3Presigner presignerSigningWith(S3Presigner presigner, AwsCredentialsProvider keys) {
        return new UserKeyPresigner(presigner, keys);
    }

    static <T extends AwsRequest> T signedWith(T request, AwsCredentialsProvider keys) {
        return RequestOverrides.withOverride(request, override -> override.credentialsProvider(keys));
    }

    private static final class UserKeyS3Client extends DelegatingS3Client {

        private final AwsCredentialsProvider keys;
        private final Consumer<AwsCredentials> dropRefusedKeys;

        UserKeyS3Client(S3Client shared, AwsCredentialsProvider keys, Consumer<AwsCredentials> dropRefusedKeys) {
            super(shared);
            this.keys = keys;
            this.dropRefusedKeys = dropRefusedKeys;
        }

        /**
         * Keys the storage calls expired (its clock ahead of ours) are traded again once, and the
         * call is sent again, unless its body is spent.
         */
        @Override
        protected <T extends S3Request, R> R invokeOperation(T request, Function<T, R> operation) {
            // Resolved here, not by the SDK, so the keys a refusal names are known.
            AwsCredentials signing = keys.resolveCredentials();
            try {
                return operation.apply(signedWith(request, StaticCredentialsProvider.create(signing)));
            } catch (S3Exception refused) {
                if (!EXPIRED_TOKEN.equals(V2StorageGateway.errorCode(refused))) {
                    throw refused;
                }
                dropRefusedKeys.accept(signing);
                if (request instanceof PutObjectRequest || request instanceof UploadPartRequest) {
                    throw refused;
                }
                return operation.apply(signedWith(request, keys));
            }
        }

        /** The shared client outlives this view of it; the cache closes it. */
        @Override
        public void close() {}
    }

    private record UserKeyPresigner(S3Presigner shared, AwsCredentialsProvider keys) implements S3Presigner {

        @Override
        public PresignedGetObjectRequest presignGetObject(GetObjectPresignRequest request) {
            return shared.presignGetObject(request.toBuilder()
                    .getObjectRequest(signedWith(request.getObjectRequest(), keys))
                    .build());
        }

        @Override
        public PresignedPutObjectRequest presignPutObject(PutObjectPresignRequest request) {
            return shared.presignPutObject(request.toBuilder()
                    .putObjectRequest(signedWith(request.putObjectRequest(), keys))
                    .build());
        }

        @Override
        public PresignedDeleteObjectRequest presignDeleteObject(DeleteObjectPresignRequest request) {
            return shared.presignDeleteObject(request.toBuilder()
                    .deleteObjectRequest(signedWith(request.deleteObjectRequest(), keys))
                    .build());
        }

        @Override
        public PresignedCreateMultipartUploadRequest presignCreateMultipartUpload(
                CreateMultipartUploadPresignRequest request) {
            return shared.presignCreateMultipartUpload(request.toBuilder()
                    .createMultipartUploadRequest(signedWith(request.createMultipartUploadRequest(), keys))
                    .build());
        }

        @Override
        public PresignedUploadPartRequest presignUploadPart(UploadPartPresignRequest request) {
            return shared.presignUploadPart(request.toBuilder()
                    .uploadPartRequest(signedWith(request.uploadPartRequest(), keys))
                    .build());
        }

        @Override
        public PresignedCompleteMultipartUploadRequest presignCompleteMultipartUpload(
                CompleteMultipartUploadPresignRequest request) {
            return shared.presignCompleteMultipartUpload(request.toBuilder()
                    .completeMultipartUploadRequest(signedWith(request.completeMultipartUploadRequest(), keys))
                    .build());
        }

        @Override
        public PresignedAbortMultipartUploadRequest presignAbortMultipartUpload(
                AbortMultipartUploadPresignRequest request) {
            return shared.presignAbortMultipartUpload(request.toBuilder()
                    .abortMultipartUploadRequest(signedWith(request.abortMultipartUploadRequest(), keys))
                    .build());
        }

        /** The shared presigner outlives this view of it; its client bundle closes it. */
        @Override
        public void close() {}

        @Override
        public String toString() {
            return "UserKeyPresigner[" + shared + "]";
        }
    }
}
