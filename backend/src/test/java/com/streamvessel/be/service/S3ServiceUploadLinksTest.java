package com.streamvessel.be.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.streamvessel.be.controller.dto.UploadLinksDto;
import com.streamvessel.be.service.storage.ObjectAttributes;
import com.streamvessel.be.service.storage.PresignedPut;
import com.streamvessel.be.service.storage.StorageGateway;
import java.util.List;
import java.util.Map;
import java.util.stream.IntStream;
import org.junit.jupiter.api.Test;
import org.springframework.web.server.ResponseStatusException;

class S3ServiceUploadLinksTest {

    private final StorageGateway gateway = mock(StorageGateway.class);
    private final S3Service s3Service = new S3Service();

    /** Reading the lifetime can wait on STS, so a request only the caller can fix is refused first. */
    @Test
    void tooManyKeysAreRefusedBeforeTouchingStorage() {
        List<String> keys = IntStream.rangeClosed(0, 100).mapToObj(i -> "k" + i).toList();

        assertThatThrownBy(() -> s3Service.getPresignedUploadLinksInternal(gateway, "b", keys))
                .isInstanceOf(ResponseStatusException.class);
        verifyNoInteractions(gateway);
    }

    @Test
    void everyLinkIsSignedForTheLifetimeReported() {
        when(gateway.effectivePresignMinutes(S3Service.INTERNAL_PUT_LINK_MINUTES))
                .thenReturn(35);
        when(gateway.presignPut("b", "a.txt", 35, false, ObjectAttributes.NONE))
                .thenReturn(new PresignedPut("https://s3.test/a", Map.of()));

        UploadLinksDto links = s3Service.getPresignedUploadLinksInternal(gateway, "b", List.of("a.txt"));

        assertThat(links.expiresInMinutes()).isEqualTo(35);
        assertThat(links.links()).extracting(UploadLinksDto.UploadLink::url).containsExactly("https://s3.test/a");
    }
}
