package com.streamvessel.be.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.service.AuthService;
import com.streamvessel.be.service.BucketExposureService;
import com.streamvessel.be.service.BucketMetricsService;
import com.streamvessel.be.service.S3Service;
import com.streamvessel.be.service.share.ConnectionAccess;
import com.streamvessel.be.service.share.upload.ShareUploadService;
import com.streamvessel.be.service.storage.StorageGateway;
import com.streamvessel.be.service.storage.StoredObjectContent;
import java.io.ByteArrayInputStream;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

/**
 * Downloading an object hands {@code InputStreamResource} the raw {@code InputStream} off a
 * {@link StoredObjectContent}, discarding the record — which is exactly where the lease behind it
 * used to leak, since {@code InputStreamResource} has never heard of that record and only
 * ever closes the stream it was given. MockMvc is used, not a bare controller call, because the
 * bug is in how the real {@code HttpMessageConverter} writes the response body.
 */
class S3ControllerObjectContentReleaseTest {

    private S3Service s3Service;
    private AuthService authService;
    private MockMvc mockMvc;

    @BeforeEach
    void setUp() {
        s3Service = mock(S3Service.class);
        authService = mock(AuthService.class);
        BucketExposureService bucketExposureService = mock(BucketExposureService.class);
        BucketMetricsService bucketMetricsService = mock(BucketMetricsService.class);
        mockMvc = MockMvcBuilders.standaloneSetup(new S3Controller(
                        s3Service,
                        authService,
                        bucketExposureService,
                        bucketMetricsService,
                        mock(ShareUploadService.class)))
                .build();
    }

    @Test
    void downloadingAnObjectReleasesItsLeaseOnceTheResponseIsWritten() throws Exception {
        StorageGateway gateway = mock(StorageGateway.class);
        when(authService.getS3Client(any(), eq("bucket"))).thenReturn(gateway);
        when(authService.getS3Access(any(), eq("bucket")))
                .thenReturn(new AuthService.StorageAccess(ConnectionAccess.asOwner(new S3ConnectionEntity()), gateway));
        AtomicBoolean released = new AtomicBoolean();
        StoredObjectContent content = new StoredObjectContent(
                new ByteArrayInputStream("hello world".getBytes()), 11, () -> released.set(true));
        when(s3Service.getObjectContent(gateway, "bucket", "key")).thenReturn(content);

        mockMvc.perform(get("/api/s3/object/content")
                        .param("connectionId", UUID.randomUUID().toString())
                        .param("bucket", "bucket")
                        .param("key", "key"))
                .andExpect(status().isOk());

        assertThat(released.get())
                .as("the lease behind a download must be released once the response body is written")
                .isTrue();
    }
}
