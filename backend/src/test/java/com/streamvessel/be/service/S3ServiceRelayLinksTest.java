package com.streamvessel.be.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.repository.entity.SharePermission;
import com.streamvessel.be.service.model.RelayLinks;
import com.streamvessel.be.service.storage.ObjectAttributes;
import com.streamvessel.be.service.storage.ObjectMeta;
import com.streamvessel.be.service.storage.PresignedPut;
import com.streamvessel.be.service.storage.StorageGateway;
import java.util.LinkedHashMap;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

class S3ServiceRelayLinksTest {

    private final StorageGateway source = mock(StorageGateway.class);
    private final StorageGateway destination = mock(StorageGateway.class);
    private final S3Service s3Service = new S3Service();

    @BeforeEach
    void setUp() {
        when(source.presignGet(eq("a"), eq("x/notes.txt"), anyInt(), anyString(), isNull()))
                .thenReturn("https://s3.test/get");
        when(destination.presignPut(eq("b"), eq("y/notes.txt"), anyInt(), eq(false), any()))
                .thenReturn(new PresignedPut("https://s3.test/put", Map.of("content-type", "text/plain")));
        when(destination.permissionAt("b", "y/notes.txt")).thenReturn(SharePermission.WRITE);
        when(source.effectivePresignMinutes(anyInt())).thenAnswer(asked -> asked.getArgument(0));
        when(destination.effectivePresignMinutes(anyInt())).thenReturn(25);
    }

    private void sourceCarries(Map<String, Object> headers, Map<String, String> userMetadata) {
        Map<String, Object> raw = new LinkedHashMap<>(Map.of("Content-Length", 76L, "ETag", "\"e1\""));
        raw.putAll(headers);
        when(source.getObjectMetadata("a", "x/notes.txt")).thenReturn(new ObjectMeta(raw, userMetadata, null));
    }

    private RelayLinks relayLinks() {
        return s3Service.relayLinks(source, "a", "x/notes.txt", destination, "b", "y/notes.txt");
    }

    @Test
    void answersTheMetadataTheSourceLinkAndAPutCarryingTheSourceAttributes() {
        sourceCarries(
                Map.of(
                        "Content-Type",
                        "text/plain",
                        "Cache-Control",
                        "max-age=60",
                        "Content-Disposition",
                        "attachment; filename=\"notes.txt\""),
                Map.of("owner", "ada"));

        RelayLinks links = relayLinks();

        assertThat(links.sourceMetadata().contentLength()).isEqualTo(76L);
        assertThat(links.sourceUrl()).isEqualTo("https://s3.test/get");
        assertThat(links.upload().url()).isEqualTo("https://s3.test/put");
        assertThat(links.destinationPermission()).isEqualTo(SharePermission.WRITE);
        assertThat(links.expiresInMinutes())
                .as("the shorter of the GET and the PUT")
                .isEqualTo(25);
        ArgumentCaptor<ObjectAttributes> signed = ArgumentCaptor.forClass(ObjectAttributes.class);
        verify(destination).presignPut(eq("b"), eq("y/notes.txt"), anyInt(), eq(false), signed.capture());
        // The disposition names the source key, and a paste lands at another.
        assertThat(signed.getValue())
                .isEqualTo(new ObjectAttributes("text/plain", null, null, "max-age=60", null, Map.of("owner", "ada")));
    }

    @Test
    void leavesTheUploadOutWhenAnAttributeCannotBeSigned() {
        sourceCarries(Map.of("Content-Type", "text/plain", "Cache-Control", "max-age=60, é"), Map.of());

        RelayLinks links = relayLinks();

        assertThat(links.upload()).isNull();
        assertThat(links.sourceUrl()).isEqualTo("https://s3.test/get");
        verify(destination, never()).presignPut(anyString(), anyString(), anyInt(), anyBoolean(), any());
    }

    @Test
    void leavesTheUploadOutForAnEncodedSource() {
        sourceCarries(Map.of("Content-Type", "text/plain", "Content-Encoding", "gzip"), Map.of());

        assertThat(relayLinks().upload()).isNull();
    }

    /** 900 Latin-1 characters fit stored but not signed; see UserMetadataRulesTest. */
    @Test
    void leavesTheUploadOutWhenTheSignedMetadataWouldExceedTheCeiling() {
        sourceCarries(Map.of("Content-Type", "text/plain"), Map.of("note", "é".repeat(900)));

        assertThat(relayLinks().upload()).isNull();
    }
}
