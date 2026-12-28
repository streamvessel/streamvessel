package com.streamvessel.be.mcp.suggestion;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.mcp.suggestion.dto.SuggestedPlaceDto;
import com.streamvessel.be.mcp.token.TokenScopeRows;
import com.streamvessel.be.mcp.token.dto.McpTokenScopeDto;
import com.streamvessel.be.repository.entity.Connector;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.service.share.ConnectionAccess;
import com.streamvessel.be.service.share.ConnectionShareService;
import jakarta.validation.Validation;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

class SuggestedPlaceServiceTest {

    private static final Instant NOW = Instant.parse("2026-12-14T10:00:00Z");
    private static final UUID CONNECTION_ID = UUID.fromString("11111111-2222-3333-4444-555555555555");

    private final SuggestedPlaceRepository repository = mock(SuggestedPlaceRepository.class);
    private final ConnectionShareService connectionShareService = mock(ConnectionShareService.class);
    private final SuggestedPlaceService service = new SuggestedPlaceService(
            repository,
            new TokenScopeRows(
                    connectionShareService,
                    Validation.buildDefaultValidatorFactory().getValidator()),
            Clock.fixed(NOW, ZoneOffset.UTC));

    @Test
    void aPlaceIsKeptNormalisedForFifteenMinutes() {
        reaches(Connector.S3);

        service.suggest(user(), place("b", "/logs"));

        ArgumentCaptor<SuggestedPlace> saved = ArgumentCaptor.forClass(SuggestedPlace.class);
        verify(repository).save(saved.capture());
        assertThat(saved.getValue())
                .extracting("userId", "connectionId", "bucket", "keyPrefix", "expiresAt")
                .containsExactly(42L, CONNECTION_ID, "b", "logs/", NOW.plusSeconds(15 * 60));
    }

    @Test
    void aNewPickReplacesTheEarlierOne() {
        reaches(Connector.S3);
        SuggestedPlace earlier = new SuggestedPlace();
        earlier.setUserId(42L);
        earlier.setConnectionId(UUID.randomUUID());
        earlier.setBucket("old");
        when(repository.findById(42L)).thenReturn(Optional.of(earlier));

        service.suggest(user(), place(null, null));

        verify(repository).save(earlier);
        assertThat(earlier.getConnectionId()).isEqualTo(CONNECTION_ID);
        assertThat(earlier.getBucket()).isEmpty();
    }

    /** The same checks as a token's place: a connector the MCP tools cannot serve is refused. */
    @Test
    void aPlaceATokenCouldNotHaveIsRefused() {
        reaches(Connector.GITHUB);

        assertThatThrownBy(() -> service.suggest(user(), place("b", null)))
                .isInstanceOf(ResponseStatusException.class)
                .extracting(e -> ((ResponseStatusException) e).getStatusCode())
                .isEqualTo(HttpStatus.BAD_REQUEST);
        assertThatThrownBy(() -> service.suggest(user(), place(null, "logs")))
                .isInstanceOf(ResponseStatusException.class);
        verify(repository, never()).save(any());
    }

    @Test
    void aPlaceIsReadUntilItExpires() {
        SuggestedPlace place = new SuggestedPlace();
        place.setUserId(42L);
        place.setConnectionId(CONNECTION_ID);
        place.setBucket("b");
        place.setExpiresAt(NOW.plusSeconds(1));
        when(repository.findById(42L)).thenReturn(Optional.of(place));

        assertThat(service.current(42L)).contains(new SuggestedPlaceDto(CONNECTION_ID, "b", null, NOW.plusSeconds(1)));

        place.setExpiresAt(NOW);
        assertThat(service.current(42L)).isEmpty();
    }

    @Test
    void clearingRemovesTheRow() {
        SuggestedPlace place = new SuggestedPlace();
        when(repository.findById(42L)).thenReturn(Optional.of(place));

        service.clear(42L);

        verify(repository).delete(place);
    }

    private void reaches(Connector connector) {
        S3ConnectionEntity connection = new S3ConnectionEntity();
        connection.setId(CONNECTION_ID);
        connection.setUserId(42L);
        connection.setConnector(connector);
        when(connectionShareService.resolveAccess(any(User.class), any(UUID.class)))
                .thenReturn(ConnectionAccess.asOwner(connection));
    }

    private static McpTokenScopeDto place(String bucket, String keyPrefix) {
        return new McpTokenScopeDto(CONNECTION_ID, bucket, keyPrefix, null);
    }

    private static User user() {
        User user = new User();
        user.setId(42L);
        return user;
    }
}
