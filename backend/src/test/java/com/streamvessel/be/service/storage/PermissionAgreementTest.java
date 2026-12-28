package com.streamvessel.be.service.storage;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.streamvessel.be.repository.entity.SharePermission;
import com.streamvessel.be.service.share.Grant;
import com.streamvessel.be.service.share.ShareScope;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.stream.Stream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.MethodSource;
import org.springframework.web.server.ResponseStatusException;

/**
 * The property the whole design rests on: what a client is *told* it may do matches what the
 * server will actually *allow*. Clients gate their UI on {@code S3ObjectBrief.permission}, which
 * comes from {@link StorageGateway#permissionAt}, while requests are enforced by the same
 * gateway's per-operation checks. If those two ever disagree, a client either offers an action
 * that 403s or hides one the user is entitled to — and the over-reporting direction is a security
 * bug, not a cosmetic one.
 *
 * <p>{@link ScopedStorageGatewayTest} and {@code GrantTest} each cover one side in isolation;
 * nothing else binds them together.
 */
class PermissionAgreementTest {

    private static final String BUCKET = "shared-bucket";

    /** Stands in for a real gateway holding the connection's own credentials, which reports FULL
     *  everywhere — a bare mock would report null and make the decorator narrow to nothing. */
    private static StorageGateway unrestrictedDelegate() {
        StorageGateway delegate = mock(StorageGateway.class);
        when(delegate.permissionAt(anyString(), anyString())).thenReturn(SharePermission.FULL);
        return delegate;
    }

    /** Scope layouts worth crossing against the keys below — overlaps, boundaries, whole grants. */
    private static Stream<Grant> grants() {
        return Stream.of(
                new Grant(List.of(new ShareScope(BUCKET, "projects/alpha", SharePermission.READ))),
                new Grant(List.of(new ShareScope(BUCKET, "projects/alpha", SharePermission.WRITE))),
                new Grant(List.of(new ShareScope(BUCKET, "projects/alpha", SharePermission.FULL))),
                new Grant(List.of(new ShareScope(BUCKET, "", SharePermission.READ))),
                new Grant(List.of(new ShareScope("", "", SharePermission.FULL))),
                new Grant(List.of(
                        new ShareScope(BUCKET, "", SharePermission.READ),
                        new ShareScope(BUCKET, "drop", SharePermission.FULL))),
                new Grant(List.of(
                        new ShareScope(BUCKET, "projects/alpha", SharePermission.READ),
                        new ShareScope("other-bucket", "", SharePermission.WRITE))),
                new Grant(List.of(new ShareScope(BUCKET, "drop", SharePermission.WRITE_ONLY))),
                new Grant(List.of(
                        new ShareScope(BUCKET, "", SharePermission.READ),
                        new ShareScope(BUCKET, "drop", SharePermission.WRITE_ONLY))));
    }

    private static final List<String> KEYS = List.of(
            "",
            "projects/alpha/clip.mp4",
            "projects/alpha/",
            "projects/alpha/sub/deep.mp4",
            "projects/alpha-secret/leak.mp4",
            "projects/",
            "drop/old.mp4",
            "keep/old.mp4",
            "top.txt");

    private static final List<String> BUCKETS = List.of(BUCKET, "other-bucket", "private-bucket");

    static Stream<Object[]> cases() {
        List<Object[]> cases = new ArrayList<>();
        grants().forEach(grant ->
                BUCKETS.forEach(bucket -> KEYS.forEach(key -> cases.add(new Object[] {grant, bucket, key}))));
        return cases.stream();
    }

    @ParameterizedTest(name = "[{index}] {1}/{2}")
    @MethodSource("cases")
    void whatTheRowClaimsIsExactlyWhatTheGatewayAllows(Grant grant, String bucket, String key) {
        var gateway = new ScopedStorageGateway(unrestrictedDelegate(), grant);
        SharePermission reported = gateway.permissionAt(bucket, key);

        for (SharePermission required : SharePermission.values()) {
            boolean claimed = reported != null && reported.covers(required);
            boolean allowed = permits(gateway, bucket, key, required);
            assertThat(claimed)
                    .withFailMessage(
                            "permissionAt reported %s at %s/%s, so %s should be %s but the" + " gateway %s it",
                            reported,
                            bucket,
                            key,
                            required,
                            claimed ? "allowed" : "denied",
                            allowed ? "allowed" : "denied")
                    .isEqualTo(allowed);
        }
    }

    @Test
    void aRowReportingNothingCanDoNothing() {
        var grant = new Grant(List.of(new ShareScope(BUCKET, "projects/alpha", SharePermission.FULL)));
        var gateway = new ScopedStorageGateway(unrestrictedDelegate(), grant);

        assertThat(gateway.permissionAt(BUCKET, "projects/")).isNull();
        for (SharePermission required : SharePermission.values()) {
            assertThat(permits(gateway, BUCKET, "projects/", required)).isFalse();
        }
    }

    /** Drives the real operation that each level guards, and reports whether it got past the check. */
    private static boolean permits(ScopedStorageGateway gateway, String bucket, String key, SharePermission required) {
        try {
            switch (required) {
                case READ -> gateway.getObject(bucket, key);
                // What WRITE has and WRITE_ONLY lacks is replacing, which an unconditional link allows.
                case WRITE -> gateway.presignPut(bucket, key, 5);
                case FULL -> gateway.deleteObject(bucket, key);
                case WRITE_ONLY -> gateway.createMultipartUpload(bucket, key, ObjectAttributes.NONE);
            }
            return true;
        } catch (ResponseStatusException denied) {
            return false;
        }
    }

    @Test
    void metadataWritesAgreeWithTheReportedLevelToo() {
        var grant = new Grant(List.of(new ShareScope(BUCKET, "in", SharePermission.READ)));
        var gateway = new ScopedStorageGateway(unrestrictedDelegate(), grant);

        assertThat(gateway.permissionAt(BUCKET, "in/a")).isEqualTo(SharePermission.READ);
        assertThat(permits(gateway, BUCKET, "in/a", SharePermission.WRITE)).isFalse();
        // Agrees with the reported READ: a metadata write is a write.
        assertThatThrownBy(() -> gateway.replaceObjectMetadata(BUCKET, "in/a", Map.of(), Map.of(), null))
                .isInstanceOf(ResponseStatusException.class);
    }
}
