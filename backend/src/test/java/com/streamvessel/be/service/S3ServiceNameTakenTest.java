package com.streamvessel.be.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.repository.entity.SharePermission;
import com.streamvessel.be.service.storage.NameTakenException;
import com.streamvessel.be.service.storage.ObjectAttributes;
import com.streamvessel.be.service.storage.PresignedPut;
import com.streamvessel.be.service.storage.StorageGateway;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

/** An Upload only person learns which file clashed before sending it. */
@ExtendWith(MockitoExtension.class)
class S3ServiceNameTakenTest {

    private static final String BUCKET = "b";
    private static final String KEY = "drop/report.pdf";

    @Mock
    private StorageGateway gateway;

    private final S3Service s3Service = new S3Service();

    @Test
    void uploadOnly_aTakenNameIsRefusedBeforeSigning() {
        when(gateway.permissionAt(BUCKET, KEY)).thenReturn(SharePermission.WRITE_ONLY);
        when(gateway.doesObjectExist(BUCKET, KEY)).thenReturn(true);

        assertThatThrownBy(() -> s3Service.getPresignedUploadLinkInternal(gateway, BUCKET, KEY, ObjectAttributes.NONE))
                .isInstanceOf(NameTakenException.class);
        assertThatThrownBy(() -> s3Service.getPresignedUploadLinksInternal(gateway, BUCKET, List.of(KEY)))
                .isInstanceOf(NameTakenException.class);
        assertThatThrownBy(() -> s3Service.createMultipartUpload(gateway, BUCKET, KEY, ObjectAttributes.NONE))
                .isInstanceOf(NameTakenException.class);
        assertThatThrownBy(() -> s3Service.getPresignedUploadLink(gateway, BUCKET, KEY, 60))
                .isInstanceOf(NameTakenException.class);
        assertThatThrownBy(() -> s3Service.relayLinks(gateway, "src", "a.pdf", gateway, BUCKET, KEY))
                .isInstanceOf(NameTakenException.class);
        verify(gateway, never()).presignPut(anyString(), anyString(), anyInt(), anyBoolean(), any());
        verify(gateway, never()).createMultipartUpload(anyString(), anyString(), any());
    }

    /** The unconditional form needs Replace, so a person who may only add gets the create-only one. */
    @Test
    void uploadOnly_getsCreateOnlyLinksWithTheHeadersToSend() {
        when(gateway.permissionAt(BUCKET, KEY)).thenReturn(SharePermission.WRITE_ONLY);
        when(gateway.effectivePresignMinutes(anyInt())).thenReturn(60);
        when(gateway.presignPut(BUCKET, KEY, 60, false, ObjectAttributes.NONE))
                .thenReturn(new PresignedPut("https://s3.test/new", Map.of("If-None-Match", "*")));

        var links = s3Service.getPresignedUploadLinksInternal(gateway, BUCKET, List.of(KEY));
        var single = s3Service.getPresignedUploadLink(gateway, BUCKET, KEY, 60);

        assertThat(links.links().getFirst().headers()).containsEntry("If-None-Match", "*");
        assertThat(single.headers()).containsEntry("If-None-Match", "*");
        verify(gateway, never()).presignPut(anyString(), anyString(), anyInt());
    }

    @Test
    void someoneWhoMayReplace_isNotAskedAboutTheName() {
        when(gateway.permissionAt(BUCKET, KEY)).thenReturn(SharePermission.WRITE);

        s3Service.createMultipartUpload(gateway, BUCKET, KEY, ObjectAttributes.NONE);

        verify(gateway, never()).doesObjectExist(anyString(), anyString());
        verify(gateway).createMultipartUpload(BUCKET, KEY, ObjectAttributes.NONE);
    }
}
