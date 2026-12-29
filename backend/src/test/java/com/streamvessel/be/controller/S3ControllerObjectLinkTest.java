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
import com.streamvessel.be.service.storage.V2StorageGateway;
import java.net.URI;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Map;
import java.util.UUID;
import java.util.stream.Collectors;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import software.amazon.awssdk.auth.credentials.AwsBasicCredentials;
import software.amazon.awssdk.auth.credentials.StaticCredentialsProvider;
import software.amazon.awssdk.regions.Region;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.presigner.S3Presigner;
import tools.jackson.databind.ObjectMapper;

/**
 * {@code GET /api/s3/object} through a real service and a real presigner, read back from the
 * signed URL: which disposition and type each mode signs, and how long each link lives. The 400s
 * for a misplaced {@code inline} are checked against real storage in S3ObjectLifecycleE2ETest.
 */
class S3ControllerObjectLinkTest {

    private final S3Presigner presigner = S3Presigner.builder()
            .credentialsProvider(StaticCredentialsProvider.create(AwsBasicCredentials.create("ak", "sk")))
            .region(Region.US_EAST_1)
            .build();
    private static final ObjectMapper JSON = new ObjectMapper();

    private MockMvc mockMvc;

    @BeforeEach
    void setUp() {
        AuthService authService = mock(AuthService.class);
        StorageGateway stubbed = new V2StorageGateway(mock(S3Client.class), bucket -> presigner);
        when(authService.getS3Client(any(), eq("b"))).thenReturn(stubbed);
        when(authService.getS3Access(any(), eq("b")))
                .thenReturn(new AuthService.StorageAccess(ConnectionAccess.asOwner(new S3ConnectionEntity()), stubbed));
        mockMvc = MockMvcBuilders.standaloneSetup(new S3Controller(
                        new S3Service(),
                        authService,
                        mock(BucketExposureService.class),
                        mock(BucketMetricsService.class),
                        mock(ShareUploadService.class)))
                .build();
    }

    @AfterEach
    void close() {
        presigner.close();
    }

    @Test
    void theInternalLinkIsAnAttachmentForThreeHours() throws Exception {
        // A lifetime the internal link ignores, so the Share path cannot pass for it.
        Map<String, String> query =
                link(object("clip.mp4").param("internal", "true").param("expirationMinutes", "5"));

        assertThat(query.get("response-content-disposition")).startsWith("attachment;");
        assertThat(query).containsEntry("X-Amz-Expires", "10800").doesNotContainKey("response-content-type");
    }

    @Test
    void theTabLinkIsInlineAndTypedForThreeHours() throws Exception {
        Map<String, String> query =
                link(object("docs/report.pdf").param("internal", "true").param("inline", "true"));

        assertThat(query.get("response-content-disposition")).startsWith("inline;");
        assertThat(query)
                .containsEntry("response-content-type", "application/pdf")
                .containsEntry("X-Amz-Expires", "10800");
    }

    @Test
    void theInternalUploadLinkLastsAnHour() throws Exception {
        Map<String, String> query =
                link(object("clip.mp4").param("internal", "true").param("upload", "true"));

        assertThat(query).containsEntry("X-Amz-Expires", "3600").doesNotContainKey("response-content-disposition");
    }

    @Test
    void theShareLinkIsAnAttachmentForWhatItAsksOr180Minutes() throws Exception {
        Map<String, String> query = link(object("clip.mp4"));

        assertThat(query.get("response-content-disposition")).startsWith("attachment;");
        assertThat(query).containsEntry("X-Amz-Expires", "10800");
        assertThat(link(object("clip.mp4").param("expirationMinutes", "5"))).containsEntry("X-Amz-Expires", "300");
        assertThat(link(object("clip.mp4").param("expirationMinutes", "10080")))
                .containsEntry("X-Amz-Expires", "604800");
    }

    /** SigV4 refuses a presign past 7 days, which used to surface as a 500. */
    @ParameterizedTest
    @ValueSource(strings = {"0", "-5", "10081"})
    void aShareLifetimeOutsideOneMinuteToSevenDaysIsABadRequest(String minutes) throws Exception {
        mockMvc.perform(object("clip.mp4").param("expirationMinutes", minutes)).andExpect(status().isBadRequest());
    }

    private static MockHttpServletRequestBuilder object(String key) {
        return get("/api/s3/object")
                .param("connectionId", UUID.randomUUID().toString())
                .param("bucket", "b")
                .param("key", key);
    }

    private Map<String, String> link(MockHttpServletRequestBuilder request) throws Exception {
        String body = mockMvc.perform(request)
                .andExpect(status().isOk())
                .andReturn()
                .getResponse()
                .getContentAsString();
        String url = JSON.readTree(body).get("presignedLink").asString();
        return Arrays.stream(URI.create(url).getRawQuery().split("&"))
                .map(pair -> pair.split("=", 2))
                .collect(Collectors.toMap(
                        pair -> pair[0],
                        pair -> URLDecoder.decode(pair.length > 1 ? pair[1] : "", StandardCharsets.UTF_8)));
    }
}
