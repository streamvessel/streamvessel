package com.streamvessel.be.zoom.token;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.argThat;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.recording.CompanyConnectionsOffException;
import com.streamvessel.be.recording.token.OAuthConnectionGrants;
import com.streamvessel.be.recording.token.OAuthConnectionToken;
import com.streamvessel.be.recording.token.OAuthConnectionTokenRepository;
import com.streamvessel.be.security.EncryptorService;
import com.streamvessel.be.service.account.ConnectionGrant;
import com.streamvessel.be.util.OptionalBean;
import com.streamvessel.be.zoom.CompanyZoom;
import com.streamvessel.be.zoom.ZoomKind;
import com.streamvessel.be.zoom.ZoomProperties;
import com.streamvessel.be.zoom.ZoomReauthorizeException;
import com.streamvessel.be.zoom.api.ZoomInvalidGrantException;
import com.streamvessel.be.zoom.api.ZoomOAuthClient;
import com.streamvessel.be.zoom.api.ZoomTokens;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.mockito.InOrder;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;

/**
 * A refresh token is single-use, so the refresh runs under the token row's lock and re-reads the
 * expiry there; {@code invalid_grant} revokes the grant and every later call is a 409.
 */
class ZoomTokenServiceTest {

    private static final Instant NOW = Instant.parse("2026-10-31T10:00:00Z");
    private static final UUID CONNECTION = UUID.fromString("11111111-2222-3333-4444-555555555555");

    private final OAuthConnectionTokenRepository repository = mock(OAuthConnectionTokenRepository.class);
    private final EncryptorService encryptor = new EncryptorService("test-password", 100);
    private final ZoomOAuthClient oauth = mock(ZoomOAuthClient.class);
    private final PlatformTransactionManager transactions = mock(PlatformTransactionManager.class);
    private final ZoomProperties properties = new ZoomProperties(
            new ZoomProperties.App("pid", "psecret", null), new ZoomProperties.App(null, null, null), List.of());
    private final ZoomTokenService service = new ZoomTokenService(
            repository,
            encryptor,
            oauth,
            properties,
            OptionalBean.none(CompanyZoom.class),
            transactions,
            Clock.fixed(NOW, ZoneOffset.UTC));

    private OAuthConnectionToken row(String access, String refresh, Instant expiresAt) {
        OAuthConnectionToken row = new OAuthConnectionToken();
        String salt = encryptor.createSalt();
        row.setConnectionId(CONNECTION);
        row.setProvider("zoom");
        row.setGrantKind("personal");
        row.setSalt(salt);
        row.setAccessToken(encryptor.encrypt(access, salt));
        row.setRefreshToken(encryptor.encrypt(refresh, salt));
        row.setExpiresAt(expiresAt);
        row.setStatus(OAuthConnectionToken.ACTIVE);
        return row;
    }

    @Test
    void aFreshTokenIsUsedAsItIs() {
        when(repository.findById(CONNECTION)).thenReturn(Optional.of(row("a1", "r1", NOW.plusSeconds(3600))));

        assertThat(service.accessToken(CONNECTION)).isEqualTo("a1");
        verify(oauth, never()).refresh(any(), anyString());
        verify(repository, never()).findForUpdate(any());
    }

    @Test
    void anExpiringTokenIsRefreshedUnderTheRowLockAndTheRotationStored() {
        OAuthConnectionToken stale = row("a1", "r1", NOW.plusSeconds(30));
        when(repository.findById(CONNECTION)).thenReturn(Optional.of(stale));
        when(repository.findForUpdate(CONNECTION)).thenReturn(Optional.of(stale));
        when(oauth.refresh(any(), any())).thenReturn(new ZoomTokens("a2", "r2", 3600));

        assertThat(service.accessToken(CONNECTION)).isEqualTo("a2");

        InOrder order = inOrder(transactions, repository, oauth);
        order.verify(transactions).getTransaction(any());
        order.verify(repository).findForUpdate(CONNECTION);
        order.verify(oauth).refresh(properties.personal(), "r1");
        order.verify(repository).save(stale);
        order.verify(transactions).commit(any());
        assertThat(encryptor.decrypt(stale.getRefreshToken(), stale.getSalt())).isEqualTo("r2");
        assertThat(stale.getExpiresAt()).isEqualTo(NOW.plusSeconds(3600));
    }

    // Two callers saw the same stale token; the second finds the first's refresh inside the lock
    // and must not spend the (already rotated) refresh token again.
    @Test
    void aRefreshThatSomeoneElseFinishedWhileWaitingForTheLockIsNotRepeated() {
        when(repository.findById(CONNECTION)).thenReturn(Optional.of(row("a1", "r1", NOW.plusSeconds(30))));
        when(repository.findForUpdate(CONNECTION)).thenReturn(Optional.of(row("a2", "r2", NOW.plusSeconds(3600))));

        assertThat(service.accessToken(CONNECTION)).isEqualTo("a2");
        verify(oauth, never()).refresh(any(), anyString());
    }

    @Test
    void aTokenZoomRejectedIsRefreshedEvenBeforeItsExpiry() {
        OAuthConnectionToken current = row("a1", "r1", NOW.plusSeconds(3600));
        when(repository.findForUpdate(CONNECTION)).thenReturn(Optional.of(current));
        when(oauth.refresh(any(), any())).thenReturn(new ZoomTokens("a2", "r2", 3600));

        assertThat(service.refresh(CONNECTION, "a1")).isEqualTo("a2");
    }

    @Test
    void aRejectedTokenAlreadyReplacedIsNotRefreshedAgain() {
        when(repository.findForUpdate(CONNECTION)).thenReturn(Optional.of(row("a2", "r2", NOW.plusSeconds(3600))));

        assertThat(service.refresh(CONNECTION, "a1")).isEqualTo("a2");
        verify(oauth, never()).refresh(any(), anyString());
    }

    @Test
    void invalidGrantRevokesTheGrantCommitsItAndAnswersReauthorize() {
        OAuthConnectionToken stale = row("a1", "r1", NOW.minusSeconds(1));
        when(repository.findById(CONNECTION)).thenReturn(Optional.of(stale));
        when(repository.findForUpdate(CONNECTION)).thenReturn(Optional.of(stale));
        when(oauth.refresh(any(), any())).thenThrow(new ZoomInvalidGrantException("invalid_grant"));

        assertThatThrownBy(() -> service.accessToken(CONNECTION)).isInstanceOf(ZoomReauthorizeException.class);

        assertThat(stale.getStatus()).isEqualTo(OAuthConnectionToken.REVOKED);
        verify(repository).save(stale);
        // Committed, not rolled back: the revocation must outlive the 409.
        verify(transactions).commit(any());
        verify(transactions, never()).rollback(any());
    }

    @Test
    void aRefreshRunsInItsOwnTransactionSoACallersRollbackKeepsTheRevocation() {
        OAuthConnectionToken stale = row("a1", "r1", NOW.minusSeconds(1));
        when(repository.findById(CONNECTION)).thenReturn(Optional.of(stale));
        when(repository.findForUpdate(CONNECTION)).thenReturn(Optional.of(stale));
        when(oauth.refresh(any(), any())).thenThrow(new ZoomInvalidGrantException("invalid_grant"));

        assertThatThrownBy(() -> service.accessToken(CONNECTION)).isInstanceOf(ZoomReauthorizeException.class);

        verify(transactions)
                .getTransaction(argThat(definition ->
                        definition.getPropagationBehavior() == TransactionDefinition.PROPAGATION_REQUIRES_NEW));
    }

    @Test
    void aRevokedGrantAnswersReauthorizeWithoutAskingZoom() {
        OAuthConnectionToken revoked = row("a1", "r1", NOW.plusSeconds(3600));
        revoked.setStatus(OAuthConnectionToken.REVOKED);
        when(repository.findById(CONNECTION)).thenReturn(Optional.of(revoked));

        assertThatThrownBy(() -> service.accessToken(CONNECTION)).isInstanceOf(ZoomReauthorizeException.class);
        verify(oauth, never()).refresh(any(), anyString());
    }

    @Test
    void aCompanyGrantIsKeptButNotUsedWithoutTheCompanyCode() {
        OAuthConnectionToken company = row("a1", "r1", NOW.plusSeconds(3600));
        company.setGrantKind("company");
        when(repository.findById(CONNECTION)).thenReturn(Optional.of(company));

        assertThatThrownBy(() -> service.accessToken(CONNECTION)).isInstanceOf(CompanyConnectionsOffException.class);
        assertThatThrownBy(() -> service.kindOf(CONNECTION)).isInstanceOf(CompanyConnectionsOffException.class);
        assertThat(service.offered(CONNECTION)).isFalse();
        assertThat(service.storedKind(CONNECTION)).isEqualTo(ZoomKind.COMPANY);
        assertThat(company.getStatus()).isEqualTo(OAuthConnectionToken.ACTIVE);
        verify(repository, never()).save(any());
    }

    @Test
    void aCompanyGrantIsUsedWithIt() {
        OAuthConnectionToken company = row("a1", "r1", NOW.plusSeconds(3600));
        company.setGrantKind("company");
        when(repository.findById(CONNECTION)).thenReturn(Optional.of(company));
        ZoomTokenService withCompany = new ZoomTokenService(
                repository,
                encryptor,
                oauth,
                properties,
                OptionalBean.of(CompanyZoom.class, mock(CompanyZoom.class)),
                transactions,
                Clock.fixed(NOW, ZoneOffset.UTC));

        assertThat(withCompany.accessToken(CONNECTION)).isEqualTo("a1");
        assertThat(withCompany.offered(CONNECTION)).isTrue();
    }

    @Test
    void aConnectionWithoutAGrantIsNotSaidToBeOff() {
        assertThat(service.offered(CONNECTION)).isTrue();
    }

    @Test
    void noGrantAtAllAnswersReauthorize() {
        when(repository.findById(CONNECTION)).thenReturn(Optional.empty());

        assertThatThrownBy(() -> service.accessToken(CONNECTION)).isInstanceOf(ZoomReauthorizeException.class);
    }

    @Test
    void storingASignInClearsARevocationAndEncryptsBothTokens() {
        OAuthConnectionToken revoked = row("old", "old", NOW.minusSeconds(1));
        revoked.setStatus(OAuthConnectionToken.REVOKED);
        when(repository.findById(CONNECTION)).thenReturn(Optional.of(revoked));
        when(repository.save(any())).thenAnswer(call -> call.getArgument(0));

        OAuthConnectionToken stored = service.store(
                CONNECTION,
                ZoomKind.COMPANY,
                new ZoomTokens("access-token-a9", "r9", 3600),
                "acc",
                "user",
                "Europe/Berlin");

        assertThat(stored.getStatus()).isEqualTo(OAuthConnectionToken.ACTIVE);
        assertThat(stored.getGrantKind()).isEqualTo("company");
        assertThat(stored.getAccessToken()).doesNotContain("access-token-a9");
        assertThat(encryptor.decrypt(stored.getAccessToken(), stored.getSalt())).isEqualTo("access-token-a9");
        assertThat(stored.getTimeZone()).isEqualTo("Europe/Berlin");
    }

    @Test
    void grantsReportKindAndStatus() {
        OAuthConnectionToken revoked = row("a", "r", NOW);
        revoked.setStatus(OAuthConnectionToken.REVOKED);
        when(repository.findAllByConnectionIdIn(List.of(CONNECTION))).thenReturn(List.of(revoked));

        assertThat(new OAuthConnectionGrants(repository).grantsOf(List.of(CONNECTION)))
                .containsEntry(CONNECTION, new ConnectionGrant("personal", "revoked"));
    }
}
