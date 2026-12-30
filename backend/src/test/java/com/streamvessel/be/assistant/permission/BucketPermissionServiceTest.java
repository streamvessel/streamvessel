package com.streamvessel.be.assistant.permission;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.argThat;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.assistant.aiservice.AiService;
import com.streamvessel.be.assistant.aiservice.AiServiceRepository;
import com.streamvessel.be.assistant.permission.dto.BucketPermissionRequest;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.service.share.ConnectionAccess;
import com.streamvessel.be.service.share.ConnectionShareService;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.web.server.ResponseStatusException;

class BucketPermissionServiceTest {

    private static final UUID AI_SERVICE = UUID.fromString("33333333-3333-3333-3333-333333333333");
    private static final UUID CONNECTION = UUID.fromString("11111111-1111-1111-1111-111111111111");

    private final BucketPermissionRepository repository = mock(BucketPermissionRepository.class);
    private final AiServiceRepository aiServices = mock(AiServiceRepository.class);
    private final ConnectionShareService shares = mock(ConnectionShareService.class);
    private final BucketPermissionService service = new BucketPermissionService(repository, aiServices, shares);
    private final User user = new User();

    @BeforeEach
    void setUp() {
        user.setId(42L);
        when(aiServices.findByIdAndUserId(AI_SERVICE, 42L)).thenReturn(Optional.of(new AiService()));
        when(shares.findAccess(any(), eq(CONNECTION))).thenReturn(Optional.of(mock(ConnectionAccess.class)));
        when(repository.save(any())).thenAnswer(call -> call.getArgument(0));
    }

    private void allowed() {
        when(repository.findByUserIdAndAiServiceIdAndConnectionIdAndBucket(42L, AI_SERVICE, CONNECTION, "photos"))
                .thenReturn(Optional.of(new BucketPermission()));
    }

    @Test
    void aBucketWithNoRowMayNotBeRead() {
        assertThat(service.mayRead(user, AI_SERVICE, CONNECTION, "photos")).isFalse();
    }

    @Test
    void anAllowedBucketMayBeRead() {
        allowed();

        assertThat(service.mayRead(user, AI_SERVICE, CONNECTION, "photos")).isTrue();
    }

    /** A share that ended voids the row before it is cleaned up. */
    @Test
    void aConnectionTheUserNoLongerReachesMayNotBeRead() {
        allowed();
        when(shares.findAccess(any(), eq(CONNECTION))).thenReturn(Optional.empty());

        assertThat(service.mayRead(user, AI_SERVICE, CONNECTION, "photos")).isFalse();
    }

    @Test
    void allowingStoresTheMcpPermissionsReadingNeeds() {
        service.allowReading(user, AI_SERVICE, CONNECTION, "photos");

        verify(repository)
                .save(argThat(row -> row.getAiServiceId().equals(AI_SERVICE)
                        && row.getBucket().equals("photos")
                        && row.getFilePermissions().equals(BucketPermission.READING)));
    }

    @Test
    void allowingTwiceKeepsOneRow() {
        allowed();

        service.allowReading(user, AI_SERVICE, CONNECTION, "photos");

        verify(repository, never()).save(any());
    }

    @Test
    void anAiServiceOfAnotherUserIsNotFound() {
        assertThatThrownBy(
                        () -> service.allow(user, new BucketPermissionRequest(UUID.randomUUID(), CONNECTION, "photos")))
                .isInstanceOf(ResponseStatusException.class);
        verify(repository, never()).save(any());
    }

    @Test
    void aConnectionTheUserDoesNotReachIsRefused() {
        when(shares.resolveAccess(any(), eq(CONNECTION))).thenThrow(ConnectionShareService.connectionNotFound());

        assertThatThrownBy(() -> service.allow(user, new BucketPermissionRequest(AI_SERVICE, CONNECTION, "photos")))
                .isInstanceOf(ResponseStatusException.class);
        verify(repository, never()).save(any());
    }
}
