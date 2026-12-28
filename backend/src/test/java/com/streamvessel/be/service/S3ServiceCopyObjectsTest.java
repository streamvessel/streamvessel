package com.streamvessel.be.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.streamvessel.be.controller.dto.MoveCopyObjectRequest;
import com.streamvessel.be.repository.entity.SharePermission;
import com.streamvessel.be.service.storage.ObjectMeta;
import com.streamvessel.be.service.storage.ServerSideMultipartCopy;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StorageGateway;
import java.util.Date;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.mockito.InOrder;
import org.springframework.web.server.ResponseStatusException;

class S3ServiceCopyObjectsTest {

    /**
     * The move overload deletes the source after copying, so a self-copy would destroy the object
     * it just wrote. Refusing before the gateway is touched is what keeps that unreachable.
     */
    @Test
    void aCopyOntoItsOwnKeyIsRefusedBeforeTheBackendIsTouched() {
        StorageGateway gw = mock(StorageGateway.class);
        var request = new MoveCopyObjectRequest();
        request.setSourceBucket("b");
        request.setSourceKey("same.txt");
        request.setDestinationBucket("b");
        request.setDestinationKey("same.txt");
        request.setDeleteAfterCopy(true);

        assertThatThrownBy(() -> new S3Service().copyObject(gw, request))
                .isInstanceOf(ResponseStatusException.class)
                .hasMessageContaining("same object");

        verifyNoInteractions(gw);
    }

    @Test
    void aCopyToADifferentKeyInTheSameBucketIsAllowed() {
        StorageGateway gw = mock(StorageGateway.class);
        when(gw.getObjectMetadata("b", "a.txt")).thenReturn(new ObjectMeta(Map.of(), Map.of(), "STANDARD_IA"));
        when(gw.copyObject("b", "a.txt", "b", "c.txt", "STANDARD_IA", null)).thenReturn(new Date());

        assertThat(new S3Service().copyObject(gw, "b", "a.txt", "b", "c.txt").getKey())
                .isEqualTo("c.txt");
    }

    /** Same key, different bucket — moving a file between buckets under its own name. */
    @Test
    void aCopyOfTheSameKeyIntoAnotherBucketIsAllowed() {
        StorageGateway gw = mock(StorageGateway.class);
        when(gw.getObjectMetadata("archive", "x.txt")).thenReturn(new ObjectMeta(Map.of(), Map.of(), null));
        when(gw.copyObject("archive", "x.txt", "backup", "x.txt", null, null)).thenReturn(new Date());

        assertThat(new S3Service()
                        .copyObject(gw, "archive", "x.txt", "backup", "x.txt")
                        .getBucket())
                .isEqualTo("backup");
    }

    /** Carrying the class through is the whole point of this shared method's HEAD — both the
     *  browser's move (deleteAfterCopy) and MCP's move_object route through it. */
    @Test
    void theCopyCarriesTheSourcesStorageClass() {
        StorageGateway gw = mock(StorageGateway.class);
        when(gw.getObjectMetadata("b", "a.txt")).thenReturn(new ObjectMeta(Map.of(), Map.of(), "GLACIER_IR"));
        when(gw.copyObject("b", "a.txt", "b", "c.txt", "GLACIER_IR", null)).thenReturn(new Date());

        new S3Service().copyObject(gw, "b", "a.txt", "b", "c.txt");

        verify(gw).copyObject("b", "a.txt", "b", "c.txt", "GLACIER_IR", null);
    }

    /** S3 refuses a single CopyObject past 5 GiB: Cut and Paste and Rename failed outright. */
    @Test
    void aMoveOverFiveGibCopiesInPartsAndDeletesTheSourceOnlyAfterCompletion() {
        StorageGateway gw = gatewayWithBigSource();
        when(anyPartCopy(gw)).thenReturn("part");
        MoveCopyObjectRequest request = bigMove();

        assertThat(new S3Service().copyObject(gw, request).getKey()).isEqualTo("renamed.bin");

        InOrder order = inOrder(gw);
        order.verify(gw).completeMultipartUpload(eq("b"), eq("renamed.bin"), eq("up-1"), any());
        order.verify(gw).deleteObject("b", "big.bin");
        verify(gw, never()).copyObject(anyString(), anyString(), anyString(), anyString(), any(), any());
    }

    @Test
    void aMoveWhoseMultipartCopyFailsLeavesTheSource() {
        StorageGateway gw = gatewayWithBigSource();
        when(anyPartCopy(gw)).thenThrow(StorageException.service("AccessDenied", 403, "no", null));
        MoveCopyObjectRequest request = bigMove();

        assertThatThrownBy(() -> new S3Service().copyObject(gw, request)).isInstanceOf(StorageException.class);

        verify(gw).abortMultipartUpload("b", "renamed.bin", "up-1");
        verify(gw, never()).deleteObject(anyString(), anyString());
    }

    @Test
    void exactlyFiveGibStillTakesTheSingleCopy() {
        StorageGateway gw = mock(StorageGateway.class);
        when(gw.getObjectMetadata("b", "a.bin"))
                .thenReturn(new ObjectMeta(
                        Map.of("Content-Length", ServerSideMultipartCopy.SINGLE_COPY_MAX_BYTES), Map.of(), null));
        when(gw.copyObject("b", "a.bin", "b", "c.bin", null, null)).thenReturn(new Date());

        new S3Service().copyObject(gw, "b", "a.bin", "b", "c.bin");

        verify(gw, never()).createMultipartUpload(anyString(), anyString(), any());
    }

    /** Any part copy, whatever its range or pin. */
    private static String anyPartCopy(StorageGateway gw) {
        return gw.uploadPartCopy(
                anyString(),
                anyString(),
                anyString(),
                anyInt(),
                anyString(),
                anyString(),
                anyLong(),
                anyLong(),
                anyString());
    }

    /** A FULL-permission gateway holding b/big.bin one byte over the single-copy ceiling. */
    private static StorageGateway gatewayWithBigSource() {
        StorageGateway gw = mock(StorageGateway.class);
        long size = ServerSideMultipartCopy.SINGLE_COPY_MAX_BYTES + 1;
        when(gw.permissionAt("b", "big.bin")).thenReturn(SharePermission.FULL);
        when(gw.getObjectMetadata("b", "big.bin"))
                .thenReturn(new ObjectMeta(Map.of("Content-Length", size, "ETag", "\"e\""), Map.of(), null));
        when(gw.createMultipartUpload(anyString(), anyString(), any())).thenReturn("up-1");
        return gw;
    }

    /** b/big.bin moved to b/renamed.bin. */
    private static MoveCopyObjectRequest bigMove() {
        var request = new MoveCopyObjectRequest();
        request.setSourceBucket("b");
        request.setSourceKey("big.bin");
        request.setDestinationBucket("b");
        request.setDestinationKey("renamed.bin");
        request.setDeleteAfterCopy(true);
        return request;
    }
}
