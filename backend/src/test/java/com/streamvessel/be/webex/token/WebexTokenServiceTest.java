package com.streamvessel.be.webex.token;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.recording.token.OAuthConnectionToken;
import com.streamvessel.be.recording.token.OAuthConnectionTokenRepository;
import com.streamvessel.be.security.EncryptorService;
import com.streamvessel.be.util.OptionalBean;
import com.streamvessel.be.webex.CompanyWebex;
import com.streamvessel.be.webex.WebexProperties;
import com.streamvessel.be.webex.WebexReauthorizeException;
import com.streamvessel.be.webex.api.WebexInvalidGrantException;
import com.streamvessel.be.webex.api.WebexOAuthClient;
import com.streamvessel.be.webex.api.WebexTokens;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.transaction.PlatformTransactionManager;

class WebexTokenServiceTest {

    private static final Instant NOW = Instant.parse("2026-10-31T10:00:00Z");
    private static final UUID CONNECTION = UUID.fromString("11111111-2222-3333-4444-555555555555");

    private final OAuthConnectionTokenRepository repository = mock(OAuthConnectionTokenRepository.class);
    private final EncryptorService encryptor = new EncryptorService("test-password", 100);
    private final WebexOAuthClient oauth = mock(WebexOAuthClient.class);
    private final WebexProperties properties = new WebexProperties("cid", "csecret", List.of(), null, null);
    private final WebexTokenService service = new WebexTokenService(
            repository,
            encryptor,
            oauth,
            properties,
            OptionalBean.of(CompanyWebex.class, mock(CompanyWebex.class)),
            mock(PlatformTransactionManager.class),
            Clock.fixed(NOW, ZoneOffset.UTC));

    private OAuthConnectionToken row(String access, String refresh, Instant expiresAt) {
        OAuthConnectionToken row = new OAuthConnectionToken();
        String salt = encryptor.createSalt();
        row.setConnectionId(CONNECTION);
        row.setProvider("webex");
        row.setGrantKind("personal");
        row.setSalt(salt);
        row.setAccessToken(encryptor.encrypt(access, salt));
        row.setRefreshToken(encryptor.encrypt(refresh, salt));
        row.setExpiresAt(expiresAt);
        row.setStatus(OAuthConnectionToken.ACTIVE);
        return row;
    }

    @Test
    void aRefreshThatKeepsTheRefreshTokenStoresTheOldOneUnderTheNewSalt() {
        OAuthConnectionToken stale = row("a1", "r1", NOW.plusSeconds(30));
        when(repository.findById(CONNECTION)).thenReturn(Optional.of(stale));
        when(repository.findForUpdate(CONNECTION)).thenReturn(Optional.of(stale));
        when(oauth.refresh(any())).thenReturn(new WebexTokens("a2", null, 1209600));

        assertThat(service.accessToken(CONNECTION)).isEqualTo("a2");
        assertThat(encryptor.decrypt(stale.getRefreshToken(), stale.getSalt())).isEqualTo("r1");
        assertThat(encryptor.decrypt(stale.getAccessToken(), stale.getSalt())).isEqualTo("a2");
        assertThat(stale.getExpiresAt()).isEqualTo(NOW.plusSeconds(1209600));
    }

    @Test
    void aCompanyConnectionRefreshesThroughTheSameIntegration() {
        OAuthConnectionToken stale = row("a1", "r1", NOW.plusSeconds(30));
        stale.setGrantKind("company");
        when(repository.findById(CONNECTION)).thenReturn(Optional.of(stale));
        when(repository.findForUpdate(CONNECTION)).thenReturn(Optional.of(stale));
        when(oauth.refresh(any())).thenReturn(new WebexTokens("a2", "r2", 1209600));

        assertThat(service.accessToken(CONNECTION)).isEqualTo("a2");
        verify(oauth).refresh("r1");
    }

    @Test
    void aDeletedCompanyConnectionsTokenStillReachesWebexWithoutTheCompanyCode() {
        WebexTokenService withoutCompany = new WebexTokenService(
                repository,
                encryptor,
                oauth,
                properties,
                OptionalBean.none(CompanyWebex.class),
                mock(PlatformTransactionManager.class),
                Clock.fixed(NOW, ZoneOffset.UTC));
        OAuthConnectionToken row = row("a1", "r1", NOW.plusSeconds(3600));
        row.setGrantKind("company");
        when(repository.findById(CONNECTION)).thenReturn(Optional.of(row));

        assertThat(withoutCompany.accessToken(withoutCompany.held(CONNECTION).orElseThrow()))
                .isEqualTo("a1");
    }

    @Test
    void anInvalidGrantRevokesTheConnection() {
        OAuthConnectionToken stale = row("a1", "r1", NOW.minusSeconds(30));
        when(repository.findById(CONNECTION)).thenReturn(Optional.of(stale));
        when(repository.findForUpdate(CONNECTION)).thenReturn(Optional.of(stale));
        when(oauth.refresh(any())).thenThrow(new WebexInvalidGrantException("invalid_grant"));

        assertThatThrownBy(() -> service.accessToken(CONNECTION)).isInstanceOf(WebexReauthorizeException.class);
        assertThat(stale.getStatus()).isEqualTo(OAuthConnectionToken.REVOKED);
    }
}
