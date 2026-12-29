package com.streamvessel.be.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.argThat;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.streamvessel.be.controller.advice.StorageExceptionAdvice;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.service.AuthService;
import com.streamvessel.be.service.BucketExposureService;
import com.streamvessel.be.service.BucketMetricsService;
import com.streamvessel.be.service.S3Service;
import com.streamvessel.be.service.share.ConnectionAccess;
import com.streamvessel.be.service.share.upload.ShareUploadService;
import com.streamvessel.be.service.storage.ObjectAttributes;
import com.streamvessel.be.service.storage.ObjectMeta;
import com.streamvessel.be.service.storage.ProviderCapabilities;
import com.streamvessel.be.service.storage.ProviderCapabilities.Provider;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StorageGateway;
import java.io.InputStream;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

/**
 * The web editor's save: its {@code If-Match} reaches the gateway, and a provider's 412 comes back
 * a 412, which is what the editor answers with Reload or Overwrite. Through the real
 * {@link S3Service}, so a save that dropped the header on the way down fails here.
 */
class S3ControllerSaveObjectTest {

    private final StorageGateway gateway = mock(StorageGateway.class);
    private final AuthService authService = mock(AuthService.class);
    private MockMvc mockMvc;

    @BeforeEach
    void setUp() {
        when(authService.getS3Client(any(), eq("bucket"))).thenReturn(gateway);
        when(authService.getS3Access(any(), eq("bucket")))
                .thenReturn(new AuthService.StorageAccess(ConnectionAccess.asOwner(new S3ConnectionEntity()), gateway));
        when(gateway.capabilities()).thenReturn(ProviderCapabilities.of(Provider.AWS));
        mockMvc = MockMvcBuilders.standaloneSetup(new S3Controller(
                        new S3Service(),
                        authService,
                        mock(BucketExposureService.class),
                        mock(BucketMetricsService.class),
                        mock(ShareUploadService.class)))
                .setControllerAdvice(new StorageExceptionAdvice())
                .build();
    }

    @Test
    void theIfMatchHeaderConditionsTheWrite() throws Exception {
        save("\"v1\"").andExpect(status().isOk());

        verify(gateway).putObject(eq("bucket"), eq("notes/a.txt"), any(InputStream.class), any(), eq(2L), eq("\"v1\""));
    }

    /** The editor keeps this as the revision it holds, and sends it as If-Match on its next save. */
    @Test
    void theAnswerCarriesTheNewETagWithTheBriefsFields() throws Exception {
        when(gateway.putObject(any(), any(), any(InputStream.class), any(), anyLong(), any()))
                .thenReturn("\"v2\"");

        save("\"v1\"")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.etag").value("\"v2\""))
                .andExpect(jsonPath("$.bucket").value("bucket"))
                .andExpect(jsonPath("$.key").value("notes/a.txt"))
                .andExpect(jsonPath("$.size").value(2))
                .andExpect(jsonPath("$.lastModified").exists());
    }

    @Test
    void withoutTheHeaderTheWriteIsUnconditional() throws Exception {
        save(null).andExpect(status().isOk());

        verify(gateway).putObject(eq("bucket"), eq("notes/a.txt"), any(InputStream.class), any(), eq(2L), isNull());
    }

    @Test
    void aStaleETagIsA412NamedWriteConflict() throws Exception {
        doThrow(StorageException.service(
                        "PreconditionFailed",
                        412,
                        "At least one of the pre-conditions you specified did not hold",
                        "At least one of the pre-conditions you specified did not hold",
                        null,
                        null))
                .when(gateway)
                .putObject(any(), any(), any(InputStream.class), any(ObjectAttributes.class), anyLong(), any());

        save("\"stale\"")
                .andExpect(status().isPreconditionFailed())
                .andExpect(jsonPath("$.httpStatus").value(412))
                .andExpect(jsonPath("$.fieldErrors[0].errorCode").value(StorageExceptionAdvice.WRITE_CONFLICT))
                .andExpect(jsonPath("$.provider.status").value(412));
    }

    /** AWS's answer while another conditional write to the key is under way: a conflict too, not a 422. */
    @Test
    void aConcurrentConditionalWriteIsAWriteConflictToo() throws Exception {
        doThrow(StorageException.service("ConditionalRequestConflict", 409, "A conflicting operation occurred", null))
                .when(gateway)
                .putObject(any(), any(), any(InputStream.class), any(ObjectAttributes.class), anyLong(), any());

        save("\"v1\"")
                .andExpect(status().isPreconditionFailed())
                .andExpect(jsonPath("$.fieldErrors[0].errorCode").value(StorageExceptionAdvice.WRITE_CONFLICT));
    }

    /** Only a write that carried If-Match can lose it; a 412 without one stays the provider's refusal. */
    @Test
    void a412WithoutIfMatchIsNoWriteConflict() throws Exception {
        doThrow(StorageException.service("PreconditionFailed", 412, "At least one condition failed", null))
                .when(gateway)
                .putObject(any(), any(), any(InputStream.class), any(ObjectAttributes.class), anyLong(), any());

        save(null)
                .andExpect(status().isUnprocessableContent())
                .andExpect(jsonPath("$.fieldErrors[0].errorCode").value("PreconditionFailed"));
    }

    /** What the editor warns on: the provider is not known to honour If-Match, so the backend compared first. */
    @Test
    void onAProviderNotKnownToHonourIfMatchTheAnswerSaysItWasComparedBeforeWriting() throws Exception {
        when(gateway.capabilities()).thenReturn(ProviderCapabilities.of(Provider.S3_COMPATIBLE));
        when(gateway.getObjectMetadata("bucket", "notes/a.txt"))
                .thenReturn(new ObjectMeta(Map.of("ETag", "\"v1\""), Map.of(), null));

        save("\"v1\"")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.ifMatchCheck").value("CHECKED_BEFORE_WRITE"));
    }

    @Test
    void onAwsTheAnswerSaysTheProviderCheckedIt() throws Exception {
        save("\"v1\"")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.ifMatchCheck").value("CHECKED_BY_PROVIDER"));
    }

    /** Found by the compare, the conflict is the same 412 the editor answers with Reload or Overwrite, with no provider text. */
    @Test
    void aStaleETagFoundBeforeWritingIsA412NamedWriteConflict() throws Exception {
        when(gateway.capabilities()).thenReturn(ProviderCapabilities.of(Provider.S3_COMPATIBLE));
        when(gateway.getObjectMetadata("bucket", "notes/a.txt"))
                .thenReturn(new ObjectMeta(Map.of("ETag", "\"v2\""), Map.of(), null));

        save("\"v1\"")
                .andExpect(status().isPreconditionFailed())
                .andExpect(jsonPath("$.fieldErrors[0].errorCode").value(StorageExceptionAdvice.WRITE_CONFLICT))
                .andExpect(jsonPath("$.provider").doesNotExist());
        verify(gateway, never())
                .putObject(any(), any(), any(InputStream.class), any(ObjectAttributes.class), anyLong(), any());
    }

    @Test
    void theFileAndItsTypeAreStoredAsSent() throws Exception {
        var stored = new AtomicReference<byte[]>();
        when(gateway.putObject(any(), any(), any(InputStream.class), any(), anyLong(), any()))
                .thenAnswer(call -> {
                    stored.set(call.<InputStream>getArgument(2).readAllBytes());
                    return "\"v1\"";
                });

        save(null).andExpect(status().isOk());

        assertThat(stored.get()).isEqualTo("hi".getBytes());
        verify(gateway)
                .putObject(
                        any(),
                        any(),
                        any(InputStream.class),
                        argThat(attributes -> "text/plain".equals(attributes.contentType())),
                        anyLong(),
                        any());
    }

    /** Clients from before the save took the file as its body still send a form. */
    @Test
    void aFormStillSaves() throws Exception {
        mockMvc.perform(multipart("/api/s3/object/content")
                        .file(new MockMultipartFile("file", "a.txt", "text/plain", "hi".getBytes()))
                        .param("connectionId", UUID.randomUUID().toString())
                        .param("bucket", "bucket")
                        .param("key", "notes/a.txt")
                        .header(HttpHeaders.IF_MATCH, "\"v1\""))
                .andExpect(status().isOk());

        verify(gateway).putObject(eq("bucket"), eq("notes/a.txt"), any(InputStream.class), any(), eq(2L), eq("\"v1\""));
    }

    private ResultActions save(String ifMatch) throws Exception {
        var request = post("/api/s3/object/content")
                .contentType(MediaType.APPLICATION_OCTET_STREAM)
                .content("hi".getBytes())
                .param("connectionId", UUID.randomUUID().toString())
                .param("bucket", "bucket")
                .param("key", "notes/a.txt")
                .param("contentType", "text/plain");
        if (ifMatch != null) {
            request.header(HttpHeaders.IF_MATCH, ifMatch);
        }
        return mockMvc.perform(request);
    }
}
