package com.streamvessel.be.controller;

import static org.hamcrest.Matchers.startsWith;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.streamvessel.be.controller.dto.PresignedPartDto;
import com.streamvessel.be.controller.dto.PresignedPartsDto;
import com.streamvessel.be.controller.dto.S3ObjectBrief;
import com.streamvessel.be.controller.dto.UploadLinkDto;
import com.streamvessel.be.controller.dto.UploadLinksDto;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.repository.entity.SharePermission;
import com.streamvessel.be.service.AuthService;
import com.streamvessel.be.service.BucketExposureService;
import com.streamvessel.be.service.BucketMetricsService;
import com.streamvessel.be.service.S3Service;
import com.streamvessel.be.service.model.RelayLinks;
import com.streamvessel.be.service.model.RelayedObject;
import com.streamvessel.be.service.model.RelayedObjectLinks;
import com.streamvessel.be.service.share.ConnectionAccess;
import com.streamvessel.be.service.share.upload.ShareUploadService;
import com.streamvessel.be.service.storage.MultipartPart;
import com.streamvessel.be.service.storage.ObjectAttributes;
import com.streamvessel.be.service.storage.ObjectMeta;
import com.streamvessel.be.service.storage.PresignedPut;
import com.streamvessel.be.service.storage.StorageGateway;
import java.util.Date;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

/**
 * Pins the JSON the typed responses write: each record replaced a {@code Map} and must answer the
 * same single-key object it did, and the completion manifest must still read {@code eTag}.
 */
class S3ControllerWireShapeTest {

    private S3Service s3Service;
    private StorageGateway gateway;
    private AuthService authService;
    private MockMvc mockMvc;

    @BeforeEach
    void setUp() {
        s3Service = mock(S3Service.class);
        authService = mock(AuthService.class);
        gateway = mock(StorageGateway.class);
        when(authService.getS3Client(any(), eq("bucket"))).thenReturn(gateway);
        when(authService.getS3Access(any(), eq("bucket")))
                .thenReturn(new AuthService.StorageAccess(ConnectionAccess.asOwner(new S3ConnectionEntity()), gateway));
        mockMvc = MockMvcBuilders.standaloneSetup(new S3Controller(
                        s3Service,
                        authService,
                        mock(BucketExposureService.class),
                        mock(BucketMetricsService.class),
                        mock(ShareUploadService.class)))
                .build();
    }

    @Test
    void aLinkIsOneKeyObject() throws Exception {
        when(s3Service.getPresignedLinkByKey(gateway, "bucket", "a.txt", 180)).thenReturn("https://s3.test/a");
        when(gateway.effectivePresignMinutes(180)).thenReturn(180);

        mockMvc.perform(get("/api/s3/object")
                        .param("connectionId", UUID.randomUUID().toString())
                        .param("bucket", "bucket")
                        .param("key", "a.txt"))
                .andExpect(status().isOk())
                .andExpect(content().json("{\"presignedLink\":\"https://s3.test/a\"}", true));
    }

    /** A role session can cut a link short, and the caller has to hear it. */
    @Test
    void aLinkCutShortSaysHowLongItLasts() throws Exception {
        when(s3Service.getPresignedLinkByKey(gateway, "bucket", "a.txt", 42)).thenReturn("https://s3.test/a");
        when(gateway.effectivePresignMinutes(180)).thenReturn(42);

        mockMvc.perform(get("/api/s3/object")
                        .param("connectionId", UUID.randomUUID().toString())
                        .param("bucket", "bucket")
                        .param("key", "a.txt"))
                .andExpect(status().isOk())
                .andExpect(content().json("{\"presignedLink\":\"https://s3.test/a\",\"expirationMinutes\":42}", true));
    }

    @Test
    void aStartedUploadIsOneKeyObject() throws Exception {
        when(s3Service.createMultipartUpload(eq(gateway), eq("bucket"), eq("big.bin"), any()))
                .thenReturn("upload-1");

        mockMvc.perform(post("/api/s3/object/multipart")
                        .param("connectionId", UUID.randomUUID().toString())
                        .param("bucket", "bucket")
                        .param("key", "big.bin"))
                .andExpect(status().isOk())
                .andExpect(content().json("{\"uploadId\":\"upload-1\"}", true));
    }

    @Test
    void uploadLinksAreKeyAndUrlPairsAndTheirLifetime() throws Exception {
        when(s3Service.getPresignedUploadLinksInternal(gateway, "bucket", List.of("a.txt", "b.txt")))
                .thenReturn(new UploadLinksDto(
                        List.of(
                                new UploadLinksDto.UploadLink("a.txt", "https://s3.test/a", null),
                                new UploadLinksDto.UploadLink("b.txt", "https://s3.test/b", null)),
                        60));

        mockMvc.perform(post("/api/s3/object/upload-links")
                        .param("connectionId", UUID.randomUUID().toString())
                        .param("bucket", "bucket")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"keys\":[\"a.txt\",\"b.txt\"]}"))
                .andExpect(status().isOk())
                .andExpect(content()
                        .json(
                                "{\"links\":[{\"key\":\"a.txt\",\"url\":\"https://s3.test/a\"},"
                                        + "{\"key\":\"b.txt\",\"url\":\"https://s3.test/b\"}],"
                                        + "\"expiresInMinutes\":60}",
                                true));
    }

    @Test
    void anUploadLinkIsTheUrlAndTheHeadersToSend() throws Exception {
        when(s3Service.getPresignedUploadLinkInternal(eq(gateway), eq("bucket"), eq("a.txt"), any()))
                .thenReturn(new UploadLinkDto(
                        "https://s3.test/put", Map.of("x-amz-meta-owner", "ada"), SharePermission.WRITE, 45));

        mockMvc.perform(post("/api/s3/object/upload-link")
                        .param("connectionId", UUID.randomUUID().toString())
                        .param("bucket", "bucket")
                        .param("key", "a.txt")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"contentType\":\"text/plain\",\"userMetadata\":{\"owner\":\"ada\"}}"))
                .andExpect(status().isOk())
                .andExpect(content()
                        .json(
                                "{\"url\":\"https://s3.test/put\",\"headers\":{\"x-amz-meta-owner\":\"ada\"},"
                                        + "\"permission\":\"WRITE\",\"expiresInMinutes\":45}",
                                true));

        verify(s3Service)
                .getPresignedUploadLinkInternal(
                        gateway,
                        "bucket",
                        "a.txt",
                        new ObjectAttributes("text/plain", null, null, null, null, Map.of("owner", "ada")));
    }

    @Test
    void relayLinksAreTheMetadataTheSourceUrlAndTheUpload() throws Exception {
        whenRelayLinksAnswer(new PresignedPut("https://s3.test/put", Map.of()), SharePermission.WRITE);

        mockMvc.perform(relayLinksRequest())
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.expiresInMinutes").value(40))
                .andExpect(jsonPath("$.metadata.metadata[0].key").value("Content-Length"))
                .andExpect(jsonPath("$.sourceUrl").value("https://s3.test/get"))
                .andExpect(jsonPath("$.upload.url").value("https://s3.test/put"))
                .andExpect(jsonPath("$.upload.permission").value("WRITE"));
    }

    @Test
    void relayLinksWithoutAnUploadAnswerItAsNull() throws Exception {
        whenRelayLinksAnswer(null, SharePermission.WRITE);

        mockMvc.perform(relayLinksRequest())
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.upload").isEmpty())
                .andExpect(jsonPath("$.sourceUrl").value("https://s3.test/get"));
    }

    @Test
    void aRelayBatchIsEachObjectsKeysAndLinksAndTheirLifetime() throws Exception {
        StorageGateway source = mock(StorageGateway.class);
        StorageGateway destination = mock(StorageGateway.class);
        when(authService.getS3Client(RELAY_SOURCE, "src")).thenReturn(source);
        when(authService.getS3Access(RELAY_SOURCE, "src"))
                .thenReturn(new AuthService.StorageAccess(ConnectionAccess.asOwner(new S3ConnectionEntity()), source));
        when(authService.getS3Client(RELAY_DESTINATION, "bucket")).thenReturn(destination);
        when(authService.getS3Access(RELAY_DESTINATION, "bucket"))
                .thenReturn(
                        new AuthService.StorageAccess(ConnectionAccess.asOwner(new S3ConnectionEntity()), destination));
        RelayedObject object = new RelayedObject("a.txt", "b.txt");
        RelayLinks links = new RelayLinks(
                new ObjectMeta(Map.of("Content-Length", 76L), Map.of(), null),
                "https://s3.test/get",
                new PresignedPut("https://s3.test/put", Map.of()),
                SharePermission.WRITE,
                60);
        when(s3Service.relayLinks(source, "src", destination, "bucket", List.of(object)))
                .thenReturn(List.of(new RelayedObjectLinks(object, links)));

        mockMvc.perform(post("/api/s3/object/relay-links/batch")
                        .param("sourceConnectionId", RELAY_SOURCE.toString())
                        .param("sourceBucket", "src")
                        .param("connectionId", RELAY_DESTINATION.toString())
                        .param("bucket", "bucket")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"objects\":[{\"sourceKey\":\"a.txt\",\"key\":\"b.txt\"}]}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.expiresInMinutes").value(60))
                .andExpect(jsonPath("$.relays[0].sourceKey").value("a.txt"))
                .andExpect(jsonPath("$.relays[0].key").value("b.txt"))
                .andExpect(jsonPath("$.relays[0].links.sourceUrl").value("https://s3.test/get"))
                .andExpect(jsonPath("$.relays[0].links.upload.url").value("https://s3.test/put"))
                .andExpect(jsonPath("$.relays[0].links.upload.permission").value("WRITE"));
    }

    private static final UUID RELAY_SOURCE = UUID.randomUUID();
    private static final UUID RELAY_DESTINATION = UUID.randomUUID();

    /** Each side by its own connection id, so a controller that swapped them answers nothing. */
    private void whenRelayLinksAnswer(PresignedPut upload, SharePermission permission) {
        StorageGateway source = mock(StorageGateway.class);
        StorageGateway destination = mock(StorageGateway.class);
        when(authService.getS3Client(RELAY_SOURCE, "src")).thenReturn(source);
        when(authService.getS3Access(RELAY_SOURCE, "src"))
                .thenReturn(new AuthService.StorageAccess(ConnectionAccess.asOwner(new S3ConnectionEntity()), source));
        when(authService.getS3Client(RELAY_DESTINATION, "bucket")).thenReturn(destination);
        when(authService.getS3Access(RELAY_DESTINATION, "bucket"))
                .thenReturn(
                        new AuthService.StorageAccess(ConnectionAccess.asOwner(new S3ConnectionEntity()), destination));
        when(s3Service.relayLinks(source, "src", "a.txt", destination, "bucket", "b.txt"))
                .thenReturn(new RelayLinks(
                        new ObjectMeta(Map.of("Content-Length", 76L), Map.of(), null),
                        "https://s3.test/get",
                        upload,
                        permission,
                        40));
    }

    private MockHttpServletRequestBuilder relayLinksRequest() {
        return post("/api/s3/object/relay-links")
                .param("sourceConnectionId", RELAY_SOURCE.toString())
                .param("sourceBucket", "src")
                .param("sourceKey", "a.txt")
                .param("connectionId", RELAY_DESTINATION.toString())
                .param("bucket", "bucket")
                .param("key", "b.txt");
    }

    @Test
    void presignedPartsAreAListUnderParts() throws Exception {
        when(s3Service.presignUploadParts(gateway, "bucket", "big.bin", "upload-1", List.of(1, 2)))
                .thenReturn(new PresignedPartsDto(
                        List.of(
                                new PresignedPartDto(1, "https://s3.test/1"),
                                new PresignedPartDto(2, "https://s3.test/2")),
                        50));

        mockMvc.perform(post("/api/s3/object/multipart/parts")
                        .param("connectionId", UUID.randomUUID().toString())
                        .param("bucket", "bucket")
                        .param("key", "big.bin")
                        .param("uploadId", "upload-1")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"partNumbers\":[1,2]}"))
                .andExpect(status().isOk())
                .andExpect(content()
                        .json(
                                "{\"parts\":[{\"partNumber\":1,\"url\":\"https://s3.test/1\"},"
                                        + "{\"partNumber\":2,\"url\":\"https://s3.test/2\"}],"
                                        + "\"expiresInMinutes\":50}",
                                true));
    }

    @Test
    void theManifestReadsETag() throws Exception {
        when(s3Service.completeMultipartUpload(any(), any(), any(), any(), any()))
                .thenReturn(new S3ObjectBrief("bucket", "big.bin", 1L, null));

        mockMvc.perform(post("/api/s3/object/multipart/complete")
                        .param("connectionId", UUID.randomUUID().toString())
                        .param("bucket", "bucket")
                        .param("key", "big.bin")
                        .param("uploadId", "upload-1")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"parts\":[{\"partNumber\":1,\"eTag\":\"\\\"abc\\\"\"},null]}"))
                .andExpect(status().isOk());

        verify(s3Service)
                .completeMultipartUpload(
                        gateway,
                        "bucket",
                        "big.bin",
                        "upload-1",
                        List.of(new MultipartPart(1, "\"abc\""), new MultipartPart(0, null)));
    }

    /** Spec says date-time, so not epoch millis. */
    @Test
    void lastModifiedIsAnIsoString() throws Exception {
        when(s3Service.completeMultipartUpload(any(), any(), any(), any(), any()))
                .thenReturn(new S3ObjectBrief("bucket", "big.bin", 1L, new Date(0)));

        mockMvc.perform(post("/api/s3/object/multipart/complete")
                        .param("connectionId", UUID.randomUUID().toString())
                        .param("bucket", "bucket")
                        .param("key", "big.bin")
                        .param("uploadId", "upload-1")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"parts\":[{\"partNumber\":1,\"eTag\":\"e\"}]}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.lastModified").value(startsWith("1970-01-01T00:00:00")));
    }
}
