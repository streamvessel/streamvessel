package com.streamvessel.be.service.storage;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import java.util.List;
import java.util.function.Consumer;
import org.junit.jupiter.api.Test;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.model.DeleteObjectsResponse;
import software.amazon.awssdk.services.s3.model.DeletedObject;
import software.amazon.awssdk.services.s3.model.S3Error;

/**
 * A bulk delete the backend refuses key by key. It answers 200 with the refusals in the body, so
 * nothing throws and the only way to notice is to read them — which is why this is stubbed at the
 * SDK rather than run against MiniStack: a per-key refusal needs a permission or retention setup
 * the container has no way to express, while the response shape is the SDK's own contract.
 */
class V2StorageGatewayBulkDeleteTest {

    private final S3Client s3 = mock(S3Client.class);
    private final V2StorageGateway gateway = new V2StorageGateway(s3, bucket -> null);

    @SuppressWarnings("unchecked")
    private void backendAnswers(DeleteObjectsResponse response) {
        when(s3.deleteObjects(any(Consumer.class))).thenReturn(response);
    }

    @Test
    void aKeyTheBackendRefusedComesBackAsAFailure() {
        backendAnswers(DeleteObjectsResponse.builder()
                .deleted(DeletedObject.builder().key("bulk/gone.txt").build())
                .errors(S3Error.builder()
                        .key("bulk/locked.txt")
                        .code("AccessDenied")
                        .message("Access Denied")
                        .build())
                .build());

        List<DeleteFailure> failures = gateway.deleteObjects("b", List.of("bulk/gone.txt", "bulk/locked.txt"));

        assertThat(failures).containsExactly(new DeleteFailure("bulk/locked.txt", "AccessDenied", "Access Denied"));
    }

    /** The whole batch refused still answers 200 — the case that made a full count a fiction. */
    @Test
    void aBatchTheBackendRefusedEntirelyReportsEveryKey() {
        backendAnswers(DeleteObjectsResponse.builder()
                .errors(
                        S3Error.builder()
                                .key("a.txt")
                                .code("AccessDenied")
                                .message("no")
                                .build(),
                        S3Error.builder()
                                .key("b.txt")
                                .code("AccessDenied")
                                .message("no")
                                .build())
                .build());

        assertThat(gateway.deleteObjects("b", List.of("a.txt", "b.txt")))
                .extracting(DeleteFailure::key)
                .containsExactly("a.txt", "b.txt");
    }

    @Test
    void aCleanBatchReportsNoFailures() {
        backendAnswers(DeleteObjectsResponse.builder()
                .deleted(DeletedObject.builder().key("a.txt").build())
                .build());

        assertThat(gateway.deleteObjects("b", List.of("a.txt"))).isEmpty();
    }

    @Test
    void theKeysTheBackendRemovedComeBackBesideItsRefusals() {
        backendAnswers(DeleteObjectsResponse.builder()
                .deleted(DeletedObject.builder().key("bulk/gone.txt").build())
                .errors(S3Error.builder()
                        .key("bulk/locked.txt")
                        .code("AccessDenied")
                        .message("Access Denied")
                        .build())
                .build());

        BulkDeleteResponse response = gateway.bulkDelete("b", List.of("bulk/gone.txt", "bulk/locked.txt"));

        assertThat(response.deletedKeys()).containsExactly("bulk/gone.txt");
        assertThat(response.refused()).extracting(DeleteFailure::key).containsExactly("bulk/locked.txt");
    }

    @Test
    void anEmptyKeyListNeverReachesTheBackend() {
        assertThat(gateway.deleteObjects("b", List.of())).isEmpty();

        verifyNoInteractions(s3);
    }
}
