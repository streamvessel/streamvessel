package com.streamvessel.be.assistant.run;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.controller.dto.BucketExposureDto;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.service.BucketExposureService;
import com.streamvessel.be.service.share.ConnectionAccess;
import com.streamvessel.be.service.share.ConnectionShareService;
import com.streamvessel.be.service.share.Grant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

class PublicBucketCheckTest {

    private static final UUID CONNECTION = UUID.fromString("11111111-1111-1111-1111-111111111111");

    private final ConnectionShareService shares = mock(ConnectionShareService.class);
    private final BucketExposureService exposure = mock(BucketExposureService.class);
    private final PublicBucketCheck check = new PublicBucketCheck(shares, exposure);
    private final User user = new User();
    private final S3ConnectionEntity connection = new S3ConnectionEntity();

    @BeforeEach
    void setUp() {
        user.setId(42L);
        connection.setId(CONNECTION);
        when(shares.findAccess(any(), eq(CONNECTION))).thenReturn(Optional.of(ConnectionAccess.asOwner(connection)));
    }

    private void reads(String listing, String objects) {
        when(exposure.checkExposure(any(), eq("site")))
                .thenReturn(new BucketExposureDto("site", listing, objects, null, null, null, null));
    }

    @Test
    void eitherPublicReadingMakesItPublic() {
        reads("private", "public");

        assertThat(check.exposure(user, CONNECTION, "site")).isEqualTo(PublicBucketCheck.Exposure.PUBLIC);
    }

    @Test
    void bothPrivateReadingsMakeItPrivate() {
        reads("private", "private");

        assertThat(check.exposure(user, CONNECTION, "site")).isEqualTo(PublicBucketCheck.Exposure.PRIVATE);
    }

    @Test
    void anUnclearReadingIsUnknown() {
        reads("private", "unknown");

        assertThat(check.exposure(user, CONNECTION, "site")).isEqualTo(PublicBucketCheck.Exposure.UNKNOWN);
    }

    @Test
    void aSharedBucketIsUnknownAndNeverProbed() {
        when(shares.findAccess(any(), eq(CONNECTION)))
                .thenReturn(Optional.of(new ConnectionAccess(connection, false, Grant.UNRESTRICTED, List.of())));

        assertThat(check.exposure(user, CONNECTION, "site")).isEqualTo(PublicBucketCheck.Exposure.UNKNOWN);
        verify(exposure, never()).checkExposure(any(), any());
    }

    @Test
    void aFailedProbeIsUnknown() {
        when(exposure.checkExposure(any(), eq("site"))).thenThrow(new IllegalStateException("timed out"));

        assertThat(check.exposure(user, CONNECTION, "site")).isEqualTo(PublicBucketCheck.Exposure.UNKNOWN);
    }

    @Test
    void anAnswerIsKeptForAWhile() {
        reads("public", "public");

        check.exposure(user, CONNECTION, "site");
        check.exposure(user, CONNECTION, "site");

        verify(exposure, times(1)).checkExposure(any(), eq("site"));
    }
}
