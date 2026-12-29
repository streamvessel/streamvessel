package com.streamvessel.be.service.versioning;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.streamvessel.be.repository.entity.HistoryAccess;
import com.streamvessel.be.repository.entity.SharePermission;
import com.streamvessel.be.service.share.Grant;
import com.streamvessel.be.service.share.ShareScope;
import com.streamvessel.be.service.storage.ProviderCapabilities;
import com.streamvessel.be.service.storage.ScopedStorageGateway;
import com.streamvessel.be.service.storage.StorageGateway;
import com.streamvessel.be.service.versioning.ObjectVersionService.RecipientRestoreWithoutIfMatch;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.web.server.ResponseStatusException;

/** The open question of a recipient's restore without If-Match, decided in one place. */
class RecipientRestoreChoiceTest {

    private static StorageGateway recipientOn(boolean honoursIfMatch) {
        StorageGateway storage = mock(StorageGateway.class);
        when(storage.capabilities()).thenReturn(new ProviderCapabilities(honoursIfMatch, honoursIfMatch));
        return new ScopedStorageGateway(
                storage,
                new Grant(List.of(new ShareScope("b", "", SharePermission.WRITE, HistoryAccess.SEE))),
                ScopedStorageGateway.Caller.SHARE_RECIPIENT);
    }

    /** The design's way, as shipped: HEAD then copy, the race accepted as save accepts it. */
    @Test
    void aRecipientRestoresWhereTheProviderIgnoresIfMatch() {
        assertThat(ObjectVersionService.RECIPIENT_RESTORE_WITHOUT_IF_MATCH)
                .isEqualTo(RecipientRestoreWithoutIfMatch.CHECKED_BEFORE_WRITE);
        assertThatCode(() -> ObjectVersionService.requireRestoreAllowed(
                        recipientOn(false), RecipientRestoreWithoutIfMatch.CHECKED_BEFORE_WRITE))
                .doesNotThrowAnyException();
    }

    @Test
    void flippedToRefusedARecipientIsRefusedOnlyWhereTheProviderIgnoresIfMatch() {
        assertThatThrownBy(() -> ObjectVersionService.requireRestoreAllowed(
                        recipientOn(false), RecipientRestoreWithoutIfMatch.REFUSED))
                .isInstanceOf(ResponseStatusException.class);
        assertThatCode(() -> ObjectVersionService.requireRestoreAllowed(
                        recipientOn(true), RecipientRestoreWithoutIfMatch.REFUSED))
                .doesNotThrowAnyException();
    }

    @Test
    void theOwnerIsNeverRefused() {
        StorageGateway owner = mock(StorageGateway.class);
        when(owner.capabilities()).thenReturn(new ProviderCapabilities(false, false));

        assertThatCode(() -> ObjectVersionService.requireRestoreAllowed(owner, RecipientRestoreWithoutIfMatch.REFUSED))
                .doesNotThrowAnyException();
    }
}
