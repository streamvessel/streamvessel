package com.streamvessel.be.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.spy;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.repository.entity.SharePermission;
import com.streamvessel.be.service.AuthService;
import com.streamvessel.be.service.BucketExposureService;
import com.streamvessel.be.service.BucketMetricsService;
import com.streamvessel.be.service.S3Service;
import com.streamvessel.be.service.share.ConnectionAccess;
import com.streamvessel.be.service.share.Grant;
import com.streamvessel.be.service.share.ShareScope;
import com.streamvessel.be.service.share.upload.ShareUploadService;
import com.streamvessel.be.service.storage.ScopeDeniedException;
import com.streamvessel.be.service.storage.ScopedStorageGateway;
import com.streamvessel.be.service.storage.StorageGateway;
import com.streamvessel.be.service.storage.V2StorageGateway;
import java.net.URI;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.stream.Collectors;
import java.util.stream.IntStream;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import software.amazon.awssdk.auth.credentials.AwsBasicCredentials;
import software.amazon.awssdk.auth.credentials.StaticCredentialsProvider;
import software.amazon.awssdk.regions.Region;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.presigner.S3Presigner;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** Through a real service and presigner; access over a real socket is in UploadLinksE2ETest. */
class S3ControllerUploadLinksTest {

    private static final ObjectMapper JSON = new ObjectMapper();

    private final S3Presigner presigner = S3Presigner.builder()
            .credentialsProvider(StaticCredentialsProvider.create(AwsBasicCredentials.create("ak", "sk")))
            .region(Region.US_EAST_1)
            .build();

    private AuthService authService;
    private MockMvc mockMvc;

    @BeforeEach
    void setUp() {
        authService = mock(AuthService.class);
        serve(plainGateway());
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
    void answersOneHourLongPutLinkPerKeyInTheOrderAsked() throws Exception {
        List<String> keys = List.of("photos/b.jpg", "photos/a.jpg", "photos/nested/c d.jpg");

        JsonNode answer = uploadLinks(keys);

        assertThat(answer.get("expiresInMinutes").asInt()).isEqualTo(60);
        JsonNode links = answer.get("links");
        assertThat(links).hasSize(3);
        for (int index = 0; index < keys.size(); index++) {
            String key = keys.get(index);
            JsonNode link = links.get(index);
            assertThat(link.get("key").asString()).isEqualTo(key);
            URI url = URI.create(link.get("url").asString());
            assertThat(url.getPath()).isEqualTo("/b/" + key);
            assertThat(query(url))
                    .containsEntry("X-Amz-Expires", "3600")
                    .doesNotContainKey("response-content-disposition");
        }
    }

    @Test
    void signsAHundredKeysInOneRequest() throws Exception {
        List<String> keys = bulkKeys(100);

        assertThat(uploadLinks(keys).get("links")).hasSize(100);
    }

    @Test
    void moreThanAHundredKeysIsABadRequest() throws Exception {
        List<String> keys = bulkKeys(101);

        mockMvc.perform(request("b", body(keys))).andExpect(status().isBadRequest());
    }

    @Test
    void noKeysIsABadRequest() throws Exception {
        mockMvc.perform(request("b", body(List.of()))).andExpect(status().isBadRequest());
        mockMvc.perform(request("b", "{}")).andExpect(status().isBadRequest());
    }

    @Test
    void aBlankKeyRefusesTheWholeRequestBeforeAnythingIsSigned() throws Exception {
        StorageGateway gateway = spy(plainGateway());
        serve(gateway);
        List<String> keys = new ArrayList<>(List.of("ok.txt", " "));

        mockMvc.perform(request("b", body(keys))).andExpect(status().isBadRequest());
        keys.set(1, null);
        mockMvc.perform(request("b", body(keys))).andExpect(status().isBadRequest());

        verify(gateway, never()).presignPut(anyString(), anyString(), anyInt(), anyBoolean(), any());
    }

    @Test
    void aKeyOutsideTheGrantRefusesTheWholeRequest() throws Exception {
        serve(new ScopedStorageGateway(plainGateway(), teamGrant(SharePermission.WRITE)));

        assertThat(uploadLinks(List.of("team/a.txt", "team/b.txt")).get("links"))
                .hasSize(2);
        mockMvc.perform(request("b", body(List.of("team/a.txt", "elsewhere/b.txt"))))
                .andExpect(status().isForbidden());
    }

    /** OUT_OF_SCOPE is wire format clients read; Boot's error page does not carry it over a socket. */
    @Test
    void aKeyOutsideTheOwnersScopeIsRefusedAsOutOfScope() throws Exception {
        serve(new ScopedStorageGateway(
                plainGateway(), teamGrant(SharePermission.FULL), ScopedStorageGateway.Caller.OWNER));

        Exception refusal = mockMvc.perform(request("b", body(List.of("team/a.txt", "other/b.txt"))))
                .andExpect(status().isForbidden())
                .andReturn()
                .getResolvedException();

        assertThat(refusal).isInstanceOf(ScopeDeniedException.class);
        assertThat(((ScopeDeniedException) refusal).getReason()).isEqualTo(ScopedStorageGateway.OUT_OF_SCOPE);
    }

    @Test
    void aBlankKeyBesideAKeyOutOfScopeIsABadRequest() throws Exception {
        serve(new ScopedStorageGateway(plainGateway(), teamGrant(SharePermission.WRITE)));

        mockMvc.perform(request("b", body(List.of("elsewhere/a.txt", "")))).andExpect(status().isBadRequest());
    }

    @Test
    void theLifetimeIsWhatTheGatewaySignsFor() throws Exception {
        StorageGateway capped = spy(plainGateway());
        when(capped.effectivePresignMinutes(anyInt())).thenReturn(30);
        serve(capped);

        assertThat(uploadLinks(List.of("a.txt")).get("expiresInMinutes").asInt())
                .isEqualTo(30);
    }

    private StorageGateway plainGateway() {
        return new V2StorageGateway(mock(S3Client.class), bucket -> presigner);
    }

    private void serve(StorageGateway gateway) {
        when(authService.getS3Client(any(), eq("b"))).thenReturn(gateway);
        when(authService.getS3Access(any(), eq("b")))
                .thenReturn(new AuthService.StorageAccess(ConnectionAccess.asOwner(new S3ConnectionEntity()), gateway));
    }

    private static Grant teamGrant(SharePermission permission) {
        return new Grant(List.of(new ShareScope("b", "team/", permission)));
    }

    private static List<String> bulkKeys(int count) {
        return IntStream.range(0, count).mapToObj(i -> "bulk/" + i + ".txt").toList();
    }

    private JsonNode uploadLinks(List<String> keys) throws Exception {
        String answer = mockMvc.perform(request("b", body(keys)))
                .andExpect(status().isOk())
                .andReturn()
                .getResponse()
                .getContentAsString();
        return JSON.readTree(answer);
    }

    private static MockHttpServletRequestBuilder request(String bucket, String body) {
        return post("/api/s3/object/upload-links")
                .param("connectionId", UUID.randomUUID().toString())
                .param("bucket", bucket)
                .contentType(MediaType.APPLICATION_JSON)
                .content(body);
    }

    private static String body(List<String> keys) {
        return JSON.writeValueAsString(Map.of("keys", keys));
    }

    private static Map<String, String> query(URI url) {
        return Arrays.stream(url.getRawQuery().split("&"))
                .map(pair -> pair.split("=", 2))
                .collect(Collectors.toMap(
                        pair -> pair[0],
                        pair -> URLDecoder.decode(pair.length > 1 ? pair[1] : "", StandardCharsets.UTF_8)));
    }
}
