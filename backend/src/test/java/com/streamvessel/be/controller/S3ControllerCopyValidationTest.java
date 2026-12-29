package com.streamvessel.be.controller;

import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.streamvessel.be.service.AuthService;
import com.streamvessel.be.service.BucketExposureService;
import com.streamvessel.be.service.BucketMetricsService;
import com.streamvessel.be.service.S3Service;
import com.streamvessel.be.service.share.upload.ShareUploadService;
import java.util.UUID;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

class S3ControllerCopyValidationTest {

    @ParameterizedTest
    @ValueSource(
            strings = {
                "{\"sourceBucket\":\"\",\"sourceKey\":\"a\",\"destinationBucket\":\"b\",\"destinationKey\":\"a\"}",
                "{\"sourceBucket\":\"b\",\"sourceKey\":\"a\",\"destinationBucket\":\" \",\"destinationKey\":\"a\"}",
                "{\"sourceBucket\":\"b\",\"sourceKey\":\"a\",\"destinationKey\":\"a\"}"
            })
    void aCopyNamingABlankBucketIsABadRequestBeforeAnyStorageCall(String body) throws Exception {
        S3Service s3Service = mock(S3Service.class);
        AuthService authService = mock(AuthService.class);
        MockMvc mockMvc = MockMvcBuilders.standaloneSetup(new S3Controller(
                        s3Service,
                        authService,
                        mock(BucketExposureService.class),
                        mock(BucketMetricsService.class),
                        mock(ShareUploadService.class)))
                .build();

        mockMvc.perform(post("/api/s3/object/copy")
                        .param("connectionId", UUID.randomUUID().toString())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isBadRequest());
        verifyNoInteractions(authService, s3Service);
    }
}
