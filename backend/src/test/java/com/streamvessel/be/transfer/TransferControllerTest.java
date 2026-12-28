package com.streamvessel.be.transfer;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.service.AuthService;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.server.ResponseStatusException;

/**
 * MockMvc is built by hand: Boot 4.1's classpath here has no @AutoConfigureMockMvc, and a
 * standalone setup is what keeps this a controller test rather than a context boot.
 */
class TransferControllerTest {

    private static final String IDS = """
            "sourceConnectionId":"3f1a5c88-3e5a-4c6e-9a1b-2d7e4f8a0b13",\
            "destinationConnectionId":"3f1a5c88-3e5a-4c6e-9a1b-2d7e4f8a0b14\"""";

    private TransferService transferService;
    private MockMvc mockMvc;

    @BeforeEach
    void setUp() {
        transferService = mock(TransferService.class);
        AuthService authService = mock(AuthService.class);
        User user = new User();
        user.setId(1L);
        when(authService.getUser()).thenReturn(user);
        mockMvc = MockMvcBuilders.standaloneSetup(new TransferController(authService, transferService))
                .build();
    }

    private String requestWith(
            String sourceBucket, String sourcePrefix, String destinationBucket, String destinationPrefix) {
        return """
                {%s,"sourceBucket":"%s","sourcePrefix":"%s",\
                "destinationBucket":"%s","destinationPrefix":"%s","mode":"COPY"}""".formatted(IDS, sourceBucket, sourcePrefix, destinationBucket, destinationPrefix);
    }

    @Test
    void aSourcePrefixOverTheColumnLimitIsABadRequestNotAServerError() throws Exception {
        String tooLong = "a".repeat(1024);

        mockMvc.perform(post("/api/s3/transfers")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(requestWith("bucket", tooLong, "bucket", "dest/")))
                .andExpect(status().isBadRequest());

        verify(transferService, never()).create(anyLong(), any());
    }

    @Test
    void aDestinationPrefixOverTheColumnLimitIsABadRequest() throws Exception {
        String tooLong = "a".repeat(1024);

        mockMvc.perform(post("/api/s3/transfers")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(requestWith("bucket", "src/", "bucket", tooLong)))
                .andExpect(status().isBadRequest());
    }

    @Test
    void aBucketOverTheColumnLimitIsABadRequest() throws Exception {
        String tooLong = "b".repeat(256);

        mockMvc.perform(post("/api/s3/transfers")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(requestWith(tooLong, "src/", "bucket", "dest/")))
                .andExpect(status().isBadRequest());
    }

    @Test
    void aPrefixAtExactlyTheColumnLimitIsAccepted() throws Exception {
        // 1023 chars, so the trailing slash normalization adds still fits the VARCHAR(1024) column.
        String atLimit = "a".repeat(1023);
        when(transferService.create(anyLong(), any())).thenReturn(new TransferJob());

        mockMvc.perform(post("/api/s3/transfers")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(requestWith("bucket", atLimit, "bucket", "dest/")))
                .andExpect(status().isAccepted());
    }

    @Test
    void aSourceKeyOverS3sKeyLengthLimitIsABadRequest() throws Exception {
        String tooLongKey = "a".repeat(1025);

        mockMvc.perform(post("/api/s3/transfers")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {%s,"sourceBucket":"bucket","sourcePrefix":"src/","sourceKeys":["%s"],\
                                "destinationBucket":"bucket","destinationPrefix":"dest/","mode":"COPY"}""".formatted(IDS, tooLongKey)))
                .andExpect(status().isBadRequest());

        verify(transferService, never()).create(anyLong(), any());
    }

    @Test
    void anOverLimitPageSizeIsABadRequestNotSilentlyClamped() throws Exception {
        UUID id = UUID.randomUUID();

        mockMvc.perform(get("/api/s3/transfers/{id}/objects", id).param("size", "501"))
                .andExpect(status().isBadRequest());

        verify(transferService, never()).listObjects(anyLong(), any(), any(), any());
    }

    @Test
    void listingObjectsReturnsAPagedBodyShapedAsAContentPageNotTheRawEntity() throws Exception {
        UUID id = UUID.randomUUID();
        TransferJobObject succeeded = new TransferJobObject();
        succeeded.setSourceKey("a/one.txt");
        succeeded.setDestinationKey("b/one.txt");
        succeeded.setOutcome(TransferObjectOutcome.SUCCEEDED);
        succeeded.setBytes(10);
        succeeded.setFinishedAt(Instant.now());
        when(transferService.listObjects(eq(1L), eq(id), isNull(), any()))
                .thenReturn(new PageImpl<>(List.of(succeeded)));

        mockMvc.perform(get("/api/s3/transfers/{id}/objects", id))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.content[0].sourceKey").value("a/one.txt"))
                .andExpect(jsonPath("$.content[0].outcome").value("SUCCEEDED"))
                .andExpect(jsonPath("$.totalElements").value(1));
    }

    @Test
    void listingObjectsPassesTheOutcomeFilterThrough() throws Exception {
        UUID id = UUID.randomUUID();
        when(transferService.listObjects(eq(1L), eq(id), eq(TransferObjectOutcome.FAILED), any()))
                .thenReturn(Page.empty());

        mockMvc.perform(get("/api/s3/transfers/{id}/objects", id).param("outcome", "FAILED"))
                .andExpect(status().isOk());

        verify(transferService).listObjects(eq(1L), eq(id), eq(TransferObjectOutcome.FAILED), any());
    }

    @Test
    void aCrossUserJobIdIsNotFoundNotAServerError() throws Exception {
        UUID id = UUID.randomUUID();
        when(transferService.listObjects(eq(1L), eq(id), any(), any()))
                .thenThrow(new ResponseStatusException(HttpStatus.NOT_FOUND));

        mockMvc.perform(get("/api/s3/transfers/{id}/objects", id)).andExpect(status().isNotFound());
    }
}
