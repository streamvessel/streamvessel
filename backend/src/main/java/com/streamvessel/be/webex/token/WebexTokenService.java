package com.streamvessel.be.webex.token;

import com.streamvessel.be.recording.ReauthorizeRequiredException;
import com.streamvessel.be.recording.oauth.OAuthTokenService;
import com.streamvessel.be.recording.oauth.OAuthTokens;
import com.streamvessel.be.recording.token.OAuthConnectionTokenRepository;
import com.streamvessel.be.security.EncryptorService;
import com.streamvessel.be.webex.CompanyWebex;
import com.streamvessel.be.webex.WebexKind;
import com.streamvessel.be.webex.WebexProperties;
import com.streamvessel.be.webex.WebexReauthorizeException;
import com.streamvessel.be.webex.api.WebexInvalidGrantException;
import com.streamvessel.be.webex.api.WebexOAuthClient;
import java.time.Clock;
import java.util.UUID;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.web.server.ResponseStatusException;

/**
 * Holds a Webex connection's tokens (OAuthTokenService holds the rules) and refreshes them.
 */
@Service
public class WebexTokenService extends OAuthTokenService<WebexKind> {

    public static final String PROVIDER = "webex";

    private final WebexOAuthClient oauth;
    private final WebexProperties properties;
    private final ObjectProvider<CompanyWebex> company;

    public WebexTokenService(
            OAuthConnectionTokenRepository tokens,
            EncryptorService encryptor,
            WebexOAuthClient oauth,
            WebexProperties properties,
            ObjectProvider<CompanyWebex> company,
            PlatformTransactionManager transactionManager,
            Clock clock) {
        super(PROVIDER, tokens, encryptor, transactionManager, clock, WebexKind::fromWireName);
        this.oauth = oauth;
        this.properties = properties;
        this.company = company;
    }

    @Override
    public boolean configured() {
        return properties.configured();
    }

    @Override
    public boolean offers(WebexKind kind) {
        return kind == WebexKind.PERSONAL || company.getIfAvailable() != null;
    }

    @Override
    protected String displayName() {
        return "Webex";
    }

    @Override
    protected OAuthTokens refreshWith(WebexKind kind, String refreshToken) {
        if (!configured()) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Webex is not configured on this server");
        }
        return oauth.refresh(refreshToken);
    }

    @Override
    protected boolean isInvalidGrant(RuntimeException failure) {
        return failure instanceof WebexInvalidGrantException;
    }

    @Override
    public ReauthorizeRequiredException reauthorize(UUID connectionId) {
        return new WebexReauthorizeException(connectionId);
    }
}
