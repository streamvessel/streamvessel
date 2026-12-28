package com.streamvessel.be.zoom.token;

import com.streamvessel.be.recording.ReauthorizeRequiredException;
import com.streamvessel.be.recording.oauth.OAuthTokenService;
import com.streamvessel.be.recording.oauth.OAuthTokens;
import com.streamvessel.be.recording.token.OAuthConnectionTokenRepository;
import com.streamvessel.be.security.EncryptorService;
import com.streamvessel.be.zoom.CompanyZoom;
import com.streamvessel.be.zoom.ZoomKind;
import com.streamvessel.be.zoom.ZoomProperties;
import com.streamvessel.be.zoom.ZoomReauthorizeException;
import com.streamvessel.be.zoom.api.ZoomInvalidGrantException;
import com.streamvessel.be.zoom.api.ZoomOAuthClient;
import java.time.Clock;
import java.util.UUID;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.web.server.ResponseStatusException;

/**
 * Holds a Zoom connection's tokens (OAuthTokenService holds the rules) and refreshes them through the
 * Zoom integration of the kind the connection was granted as.
 */
@Service
public class ZoomTokenService extends OAuthTokenService<ZoomKind> {

    public static final String PROVIDER = "zoom";

    private final ZoomOAuthClient oauth;
    private final ZoomProperties properties;
    private final ObjectProvider<CompanyZoom> company;

    public ZoomTokenService(
            OAuthConnectionTokenRepository tokens,
            EncryptorService encryptor,
            ZoomOAuthClient oauth,
            ZoomProperties properties,
            ObjectProvider<CompanyZoom> company,
            PlatformTransactionManager transactionManager,
            Clock clock) {
        super(PROVIDER, tokens, encryptor, transactionManager, clock, ZoomKind::fromWireName);
        this.oauth = oauth;
        this.properties = properties;
        this.company = company;
    }

    @Override
    public boolean configured() {
        return properties.anyConfigured();
    }

    @Override
    public boolean offers(ZoomKind kind) {
        return kind == ZoomKind.PERSONAL || company.getIfAvailable() != null;
    }

    @Override
    protected String displayName() {
        return "Zoom";
    }

    @Override
    protected OAuthTokens refreshWith(ZoomKind kind, String refreshToken) {
        if (!properties.configured(kind)) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Zoom is not configured on this server");
        }
        return oauth.refresh(properties.app(kind), refreshToken);
    }

    @Override
    protected boolean isInvalidGrant(RuntimeException failure) {
        return failure instanceof ZoomInvalidGrantException;
    }

    @Override
    public ReauthorizeRequiredException reauthorize(UUID connectionId) {
        return new ZoomReauthorizeException(connectionId);
    }
}
