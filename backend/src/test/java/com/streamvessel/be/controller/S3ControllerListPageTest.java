package com.streamvessel.be.controller;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.streamvessel.be.controller.dto.ListPageDto;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.service.AuthService;
import com.streamvessel.be.service.BucketExposureService;
import com.streamvessel.be.service.BucketMetricsService;
import com.streamvessel.be.service.S3Service;
import com.streamvessel.be.service.model.ListMode;
import com.streamvessel.be.service.share.ConnectionAccess;
import com.streamvessel.be.service.share.upload.ShareUploadService;
import com.streamvessel.be.service.storage.StorageGateway;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

class S3ControllerListPageTest {

    private S3Service s3Service;
    private StorageGateway gateway;
    private MockMvc mockMvc;

    @BeforeEach
    void setUp() {
        s3Service = mock(S3Service.class);
        AuthService authService = mock(AuthService.class);
        gateway = mock(StorageGateway.class);
        when(authService.getS3Client(any(), eq("bucket"))).thenReturn(gateway);
        when(authService.getS3Access(any(), eq("bucket")))
                .thenReturn(new AuthService.StorageAccess(ConnectionAccess.asOwner(new S3ConnectionEntity()), gateway));
        when(s3Service.listPage(any(), any(), any(), any(), anyInt(), any()))
                .thenReturn(new ListPageDto(List.of(), null));
        mockMvc = MockMvcBuilders.standaloneSetup(new S3Controller(
                        s3Service,
                        authService,
                        mock(BucketExposureService.class),
                        mock(BucketMetricsService.class),
                        mock(ShareUploadService.class)))
                .build();
    }

    @Test
    void theModeIsLowerCaseAndDefaultsToChildren() throws Exception {
        mockMvc.perform(get("/api/s3/list/page")
                        .param("connectionId", UUID.randomUUID().toString())
                        .param("bucket", "bucket"))
                .andExpect(status().isOk());
        mockMvc.perform(get("/api/s3/list/page")
                        .param("connectionId", UUID.randomUUID().toString())
                        .param("bucket", "bucket")
                        .param("mode", "all"))
                .andExpect(status().isOk());

        verify(s3Service).listPage(gateway, "bucket", null, ListMode.CHILDREN, S3Service.MAX_PAGE_SIZE, null);
        verify(s3Service).listPage(gateway, "bucket", null, ListMode.ALL, S3Service.MAX_PAGE_SIZE, null);
    }

    @Test
    void anUnknownModeIsABadRequest() throws Exception {
        mockMvc.perform(get("/api/s3/list/page")
                        .param("connectionId", UUID.randomUUID().toString())
                        .param("bucket", "bucket")
                        .param("mode", "ALL"))
                .andExpect(status().isBadRequest());

        verify(s3Service, never()).listPage(any(), any(), any(), any(), anyInt(), any());
    }

    @Test
    void aBlankTokenIsNoToken() throws Exception {
        mockMvc.perform(get("/api/s3/list/page")
                        .param("connectionId", UUID.randomUUID().toString())
                        .param("bucket", "bucket")
                        .param("continuationToken", ""))
                .andExpect(status().isOk());

        verify(s3Service).listPage(eq(gateway), eq("bucket"), isNull(), eq(ListMode.CHILDREN), anyInt(), isNull());
    }

    @Test
    void thePathTheLimitAndTheTokenReachTheListing() throws Exception {
        mockMvc.perform(get("/api/s3/list/page")
                        .param("connectionId", UUID.randomUUID().toString())
                        .param("bucket", "bucket")
                        .param("path", "reports/2026/")
                        .param("mode", "all")
                        .param("limit", "10")
                        .param("continuationToken", "t1"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items").isArray());

        verify(s3Service).listPage(gateway, "bucket", "reports/2026/", ListMode.ALL, 10, "t1");
    }
}
