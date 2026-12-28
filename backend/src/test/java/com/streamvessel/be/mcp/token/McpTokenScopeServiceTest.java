package com.streamvessel.be.mcp.token;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.mcp.token.dto.McpTokenDto;
import com.streamvessel.be.mcp.token.dto.McpTokenOnMyConnectionsDto;
import com.streamvessel.be.mcp.token.dto.McpTokenScopeDto;
import com.streamvessel.be.repository.S3ConnectionRepository;
import com.streamvessel.be.repository.UserRepository;
import com.streamvessel.be.repository.entity.Connector;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.service.share.ConnectionAccess;
import com.streamvessel.be.service.share.ConnectionShareService;
import jakarta.validation.Validation;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.stream.IntStream;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

class McpTokenScopeServiceTest {

    private static final Instant NOW = Instant.parse("2026-12-14T10:00:00Z");
    private static final UUID CONNECTION_ID = UUID.fromString("11111111-2222-3333-4444-555555555555");
    private static final UUID TOKEN_ID = UUID.fromString("aaaaaaaa-2222-3333-4444-555555555555");

    private final McpAccessTokenRepository tokenRepository = mock(McpAccessTokenRepository.class);
    private final McpTokenScopeRepository scopeRepository = mock(McpTokenScopeRepository.class);
    private final McpTokenScopeChangeRepository changeRepository = mock(McpTokenScopeChangeRepository.class);
    private final S3ConnectionRepository connectionRepository = mock(S3ConnectionRepository.class);
    private final UserRepository userRepository = mock(UserRepository.class);
    private final ConnectionShareService connectionShareService = mock(ConnectionShareService.class);

    private final McpTokenScopeService service = new McpTokenScopeService(
            tokenRepository,
            scopeRepository,
            changeRepository,
            connectionRepository,
            userRepository,
            new TokenScopeRows(
                    connectionShareService,
                    Validation.buildDefaultValidatorFactory().getValidator()),
            Clock.fixed(NOW, ZoneOffset.UTC));

    private final User user = user(42L, "owner@example.invalid");

    @BeforeEach
    void connectionIsS3() {
        S3ConnectionEntity connection = new S3ConnectionEntity();
        connection.setId(CONNECTION_ID);
        connection.setUserId(42L);
        connection.setConnector(Connector.S3);
        when(connectionShareService.resolveAccess(any(User.class), any(UUID.class)))
                .thenReturn(ConnectionAccess.asOwner(connection));
        when(scopeRepository.save(any(McpTokenScope.class))).thenAnswer(i -> {
            McpTokenScope row = i.getArgument(0);
            row.setId(UUID.randomUUID());
            return row;
        });
    }

    @Test
    void aPlaceIsAddedNormalisedAndRecorded() {
        tokenHeld(token(42L, McpTokenPurpose.AGENT));
        hasRows(row("b", "logs/"));

        McpTokenDto dto = service.add(user, TOKEN_ID, place(" b ", "/reports"));

        assertThat(dto.scopes()).extracting(McpTokenScopeDto::keyPrefix).containsExactly("logs/", "reports/");
        assertThat(dto.scopes()).allSatisfy(place -> assertThat(place.id()).isNotNull());
        ArgumentCaptor<McpTokenScopeChange> change = ArgumentCaptor.forClass(McpTokenScopeChange.class);
        verify(changeRepository).save(change.capture());
        assertThat(change.getValue())
                .extracting("action", "tokenId", "changedByUserId", "bucket", "keyPrefix", "changedAt")
                .containsExactly(McpTokenScopeChange.Action.PLACE_ADDED, TOKEN_ID, 42L, "b", "reports/", NOW);
    }

    /** No rows is the whole account; one row would narrow the key to that place. */
    @Test
    void aWholeAccountKeyIsNotNarrowed() {
        tokenHeld(token(42L, McpTokenPurpose.AGENT));
        hasRows();

        assertConflict(() -> service.add(user, TOKEN_ID, place("b", null)), McpTokenScopeConflict.TokenUnscoped);
        verify(scopeRepository, never()).save(any());
    }

    @Test
    void aPlaceTheKeyHasIsADuplicateOnceNormalised() {
        tokenHeld(token(42L, McpTokenPurpose.AGENT));
        hasRows(row("b", "logs/"));

        assertConflict(
                () -> service.add(user, TOKEN_ID, place("b", "logs")), McpTokenScopeConflict.TokenScopeDuplicate);
        verify(changeRepository, never()).save(any());
    }

    @Test
    void theFiftyFirstPlaceIsRefused() {
        tokenHeld(token(42L, McpTokenPurpose.AGENT));
        hasRows(IntStream.range(0, TokenScopeRows.MAX_SCOPES)
                .mapToObj(i -> row("b", "p" + i + "/"))
                .toArray(McpTokenScope[]::new));

        assertStatus(() -> service.add(user, TOKEN_ID, place("b", "more")), HttpStatus.BAD_REQUEST);
    }

    @Test
    void aMalformedPlaceIsRefusedAsAMintWouldRefuseIt() {
        tokenHeld(token(42L, McpTokenPurpose.AGENT));
        hasRows(row("b", ""));

        assertStatus(() -> service.add(user, TOKEN_ID, place(null, "logs")), HttpStatus.BAD_REQUEST);
        assertStatus(() -> service.add(user, TOKEN_ID, null), HttpStatus.BAD_REQUEST);
    }

    @Test
    void anotherUsersRevokedExpiredOrAutomationKeyIsNotFound() {
        when(tokenRepository.findByIdAndUserIdAndLock(TOKEN_ID, 42L)).thenReturn(Optional.empty());
        assertStatus(() -> service.add(user, TOKEN_ID, place("b", null)), HttpStatus.NOT_FOUND);

        McpAccessToken revoked = token(42L, McpTokenPurpose.AGENT);
        revoked.setRevokedAt(NOW.minusSeconds(1));
        tokenHeld(revoked);
        assertStatus(() -> service.remove(user, TOKEN_ID, UUID.randomUUID()), HttpStatus.NOT_FOUND);

        McpAccessToken expired = token(42L, McpTokenPurpose.AGENT);
        expired.setExpiresAt(NOW);
        tokenHeld(expired);
        assertStatus(() -> service.remove(user, TOKEN_ID, UUID.randomUUID()), HttpStatus.NOT_FOUND);

        tokenHeld(token(42L, McpTokenPurpose.AUTOMATION));
        assertStatus(() -> service.add(user, TOKEN_ID, place("b", null)), HttpStatus.NOT_FOUND);
    }

    @Test
    void aPlaceIsRemovedAndRecorded() {
        tokenHeld(token(42L, McpTokenPurpose.AGENT));
        McpTokenScope logs = row("b", "logs/");
        McpTokenScope reports = row("b", "reports/");
        hasRows(logs, reports);

        McpTokenDto dto = service.remove(user, TOKEN_ID, logs.getId());

        assertThat(dto.scopes()).extracting(McpTokenScopeDto::id).containsExactly(reports.getId());
        verify(scopeRepository).delete(logs);
        ArgumentCaptor<McpTokenScopeChange> change = ArgumentCaptor.forClass(McpTokenScopeChange.class);
        verify(changeRepository).save(change.capture());
        assertThat(change.getValue())
                .extracting("action", "keyPrefix")
                .containsExactly(McpTokenScopeChange.Action.PLACE_REMOVED, "logs/");
    }

    /** An empty set reads as the whole account, so the last place never goes. */
    @Test
    void theLastPlaceIsNotRemoved() {
        tokenHeld(token(42L, McpTokenPurpose.AGENT));
        McpTokenScope only = row("b", "");
        hasRows(only);

        assertConflict(() -> service.remove(user, TOKEN_ID, only.getId()), McpTokenScopeConflict.LastTokenScope);
        verify(scopeRepository, never()).delete(any());
    }

    @Test
    void aPlaceTheKeyDoesNotHaveIsNotFound() {
        tokenHeld(token(42L, McpTokenPurpose.AGENT));
        hasRows(row("b", "logs/"), row("b", "reports/"));

        assertStatus(() -> service.remove(user, TOKEN_ID, UUID.randomUUID()), HttpStatus.NOT_FOUND);
    }

    @Test
    void theOwnerSeesOtherUsersLiveAgentKeysWithOnlyTheirPlacesOnTheOwnersConnections() {
        S3ConnectionEntity owned = new S3ConnectionEntity();
        owned.setId(CONNECTION_ID);
        when(connectionRepository.findAllByUserId(42L)).thenReturn(List.of(owned));

        McpAccessToken recipients = withId(token(7L, McpTokenPurpose.AGENT));
        McpAccessToken noEmail = withId(token(8L, McpTokenPurpose.AGENT));
        McpAccessToken ownersOwn = withId(token(42L, McpTokenPurpose.AGENT));
        McpAccessToken automation = withId(token(7L, McpTokenPurpose.AUTOMATION));
        McpAccessToken revoked = withId(token(7L, McpTokenPurpose.AGENT));
        revoked.setRevokedAt(NOW.minusSeconds(1));
        List<McpTokenScope> rows = List.of(
                rowOf(recipients, "b", "team/"),
                rowOf(noEmail, "b", ""),
                rowOf(ownersOwn, "b", ""),
                rowOf(automation, "b", ""),
                rowOf(revoked, "b", ""));
        when(scopeRepository.findAllByConnectionIdIn(any())).thenReturn(rows);
        when(tokenRepository.findAllById(any()))
                .thenReturn(List.of(recipients, noEmail, ownersOwn, automation, revoked));
        when(userRepository.findAllById(any()))
                .thenReturn(List.of(user(7L, "recipient@example.invalid"), user(8L, null)));

        List<McpTokenOnMyConnectionsDto> listed = service.onConnectionsOf(42L);

        assertThat(listed)
                .extracting(McpTokenOnMyConnectionsDto::tokenId)
                .containsExactly(recipients.getId(), noEmail.getId());
        assertThat(listed.get(0).holderEmail()).isEqualTo("recipient@example.invalid");
        assertThat(listed.get(0).scopes())
                .extracting(McpTokenScopeDto::keyPrefix)
                .containsExactly("team/");
        assertThat(listed.get(1).holderEmail()).isNull();
    }

    @Test
    void anOwnerWithNoConnectionsSeesNothing() {
        when(connectionRepository.findAllByUserId(42L)).thenReturn(List.of());

        assertThat(service.onConnectionsOf(42L)).isEmpty();
        verify(scopeRepository, never()).findAllByConnectionIdIn(any());
    }

    private static McpTokenScopeDto place(String bucket, String keyPrefix) {
        return new McpTokenScopeDto(CONNECTION_ID, bucket, keyPrefix, null);
    }

    private void tokenHeld(McpAccessToken token) {
        token.setId(TOKEN_ID);
        when(tokenRepository.findByIdAndUserIdAndLock(TOKEN_ID, 42L)).thenReturn(Optional.of(token));
    }

    private void hasRows(McpTokenScope... rows) {
        when(scopeRepository.findAllByTokenId(TOKEN_ID)).thenReturn(new ArrayList<>(List.of(rows)));
    }

    private static McpAccessToken token(Long userId, McpTokenPurpose purpose) {
        McpAccessToken token = new McpAccessToken();
        token.setUserId(userId);
        token.setName("agent " + userId);
        token.setPurpose(purpose);
        token.setFilePermissions(McpScope.READ.filePermissions());
        token.setCreatedAt(NOW.minus(Duration.ofDays(1)));
        token.setExpiresAt(NOW.plus(Duration.ofDays(30)));
        return token;
    }

    private static McpAccessToken withId(McpAccessToken token) {
        token.setId(UUID.randomUUID());
        return token;
    }

    private static McpTokenScope row(String bucket, String keyPrefix) {
        McpTokenScope row = new McpTokenScope();
        row.setId(UUID.randomUUID());
        row.setTokenId(TOKEN_ID);
        row.setConnectionId(CONNECTION_ID);
        row.setBucket(bucket);
        row.setKeyPrefix(keyPrefix);
        return row;
    }

    private static McpTokenScope rowOf(McpAccessToken token, String bucket, String keyPrefix) {
        McpTokenScope row = row(bucket, keyPrefix);
        row.setTokenId(token.getId());
        return row;
    }

    private static User user(Long id, String email) {
        User user = new User();
        user.setId(id);
        user.setEmail(email);
        return user;
    }

    private static void assertConflict(Runnable call, McpTokenScopeConflict expected) {
        assertThatThrownBy(call::run)
                .isInstanceOf(McpTokenScopeConflictException.class)
                .extracting(e -> ((McpTokenScopeConflictException) e).getConflict())
                .isEqualTo(expected);
    }

    private static void assertStatus(Runnable call, HttpStatus expected) {
        assertThatThrownBy(call::run)
                .isInstanceOf(ResponseStatusException.class)
                .extracting(e -> ((ResponseStatusException) e).getStatusCode())
                .isEqualTo(expected);
    }
}
