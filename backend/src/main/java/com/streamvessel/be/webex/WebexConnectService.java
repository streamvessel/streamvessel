package com.streamvessel.be.webex;

import com.streamvessel.be.recording.archive.ArchiveRuleRepository;
import com.streamvessel.be.recording.oauth.OAuthConnectService;
import com.streamvessel.be.recording.oauth.OAuthTokens;
import com.streamvessel.be.recording.token.OAuthConnectionTokenRepository;
import com.streamvessel.be.repository.entity.Connector;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.service.account.S3ConnectionService;
import com.streamvessel.be.webex.api.WebexApi;
import com.streamvessel.be.webex.api.WebexInvalidGrantException;
import com.streamvessel.be.webex.api.WebexOAuthClient;
import com.streamvessel.be.webex.api.WebexPerson;
import com.streamvessel.be.webex.token.WebexTokenService;
import java.time.Clock;
import java.util.Optional;
import java.util.UUID;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;

/**
 * Connects a Webex account ({@link OAuthConnectService}). Both kinds use the one integration and
 * differ in the scopes they ask for. Once connected, the connection registers its webhook for new
 * recordings ({@link WebexWebhooks}).
 */
@Service
public class WebexConnectService extends OAuthConnectService<WebexKind> {

    /** Space-separated, as the authorize URL takes them. */
    private static final String PERSONAL_SCOPES = "spark:people_read meeting:recordings_read meeting:recordings_write";

    private final WebexProperties properties;
    private final WebexOAuthClient oauth;
    private final WebexApi api;
    private final WebexBrowseService browse;
    private final WebexWebhooks webhooks;
    private final ObjectProvider<CompanyWebex> company;

    public WebexConnectService(
            WebexProperties properties,
            WebexStateSealer sealer,
            WebexOAuthClient oauth,
            WebexApi api,
            WebexTokenService tokenService,
            OAuthConnectionTokenRepository tokens,
            S3ConnectionService connections,
            WebexBrowseService browse,
            ArchiveRuleRepository rules,
            WebexWebhooks webhooks,
            ObjectProvider<CompanyWebex> company,
            PlatformTransactionManager transactionManager,
            Clock clock) {
        super("Webex", Connector.WEBEX, sealer, tokenService, tokens, connections, rules, transactionManager, clock);
        this.properties = properties;
        this.oauth = oauth;
        this.api = api;
        this.browse = browse;
        this.webhooks = webhooks;
        this.company = company;
    }

    @Override
    protected Optional<WebexKind> parseKind(String name) {
        return WebexKind.parse(name);
    }

    @Override
    protected boolean allowsRedirect(String redirectUri) {
        return properties.allowsRedirect(redirectUri);
    }

    @Override
    protected S3ConnectionEntity requireOwn(Long userId, UUID connectionId) {
        return browse.requireWebex(userId, connectionId);
    }

    @Override
    protected String authorizeUrl() {
        return WebexOAuthClient.AUTHORIZE_URL;
    }

    @Override
    protected boolean isInvalidGrant(RuntimeException failure) {
        return failure instanceof WebexInvalidGrantException;
    }

    @Override
    protected boolean configured() {
        return properties.configured();
    }

    @Override
    protected boolean configured(WebexKind kind) {
        return properties.configured();
    }

    @Override
    protected String clientId(WebexKind kind) {
        return properties.clientId();
    }

    @Override
    protected Optional<String> scopes(WebexKind kind) {
        return Optional.of(
                kind == WebexKind.PERSONAL
                        ? PERSONAL_SCOPES
                        : company.getObject().scopes());
    }

    @Override
    protected OAuthTokens exchange(WebexKind kind, String code, String redirectUri, String codeVerifier) {
        return oauth.exchange(code, redirectUri, codeVerifier);
    }

    @Override
    protected SignedInAccount signedInAccount(OAuthTokens granted) {
        WebexPerson me = api.me(granted.accessToken());
        return new SignedInAccount(me.id(), me.orgId(), me.email(), me.timeZone());
    }

    @Override
    protected void connected(UUID connectionId, WebexKind kind, OAuthTokens granted) {
        webhooks.register(connectionId, kind, granted.accessToken());
    }
}
