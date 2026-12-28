package com.streamvessel.be.zoom;

import com.streamvessel.be.recording.archive.ArchiveRuleRepository;
import com.streamvessel.be.recording.oauth.OAuthConnectService;
import com.streamvessel.be.recording.oauth.OAuthTokens;
import com.streamvessel.be.recording.token.OAuthConnectionTokenRepository;
import com.streamvessel.be.repository.entity.Connector;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.service.account.S3ConnectionService;
import com.streamvessel.be.zoom.api.ZoomApi;
import com.streamvessel.be.zoom.api.ZoomInvalidGrantException;
import com.streamvessel.be.zoom.api.ZoomOAuthClient;
import com.streamvessel.be.zoom.api.ZoomUser;
import com.streamvessel.be.zoom.token.ZoomTokenService;
import java.time.Clock;
import java.util.Optional;
import java.util.UUID;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;

/** Connects a Zoom account ({@link OAuthConnectService}). Each kind is a Zoom app of its own. */
@Service
public class ZoomConnectService extends OAuthConnectService<ZoomKind> {

    private final ZoomProperties properties;
    private final ZoomOAuthClient oauth;
    private final ZoomApi api;
    private final ZoomBrowseService browse;

    public ZoomConnectService(
            ZoomProperties properties,
            ZoomStateSealer sealer,
            ZoomOAuthClient oauth,
            ZoomApi api,
            ZoomTokenService tokenService,
            OAuthConnectionTokenRepository tokens,
            S3ConnectionService connections,
            ZoomBrowseService browse,
            ArchiveRuleRepository rules,
            PlatformTransactionManager transactionManager,
            Clock clock) {
        super("Zoom", Connector.ZOOM, sealer, tokenService, tokens, connections, rules, transactionManager, clock);
        this.properties = properties;
        this.oauth = oauth;
        this.api = api;
        this.browse = browse;
    }

    @Override
    protected Optional<ZoomKind> parseKind(String name) {
        return ZoomKind.parse(name);
    }

    @Override
    protected boolean allowsRedirect(String redirectUri) {
        return properties.allowsRedirect(redirectUri);
    }

    @Override
    protected S3ConnectionEntity requireOwn(Long userId, UUID connectionId) {
        return browse.requireZoom(userId, connectionId);
    }

    @Override
    protected String authorizeUrl() {
        return ZoomOAuthClient.AUTHORIZE_URL;
    }

    @Override
    protected boolean isInvalidGrant(RuntimeException failure) {
        return failure instanceof ZoomInvalidGrantException;
    }

    @Override
    protected boolean configured() {
        return properties.anyConfigured();
    }

    @Override
    protected boolean configured(ZoomKind kind) {
        return properties.configured(kind);
    }

    @Override
    protected String clientId(ZoomKind kind) {
        return properties.app(kind).clientId();
    }

    @Override
    protected Optional<String> scopes(ZoomKind kind) {
        return Optional.empty();
    }

    @Override
    protected OAuthTokens exchange(ZoomKind kind, String code, String redirectUri, String codeVerifier) {
        return oauth.exchange(properties.app(kind), code, redirectUri, codeVerifier);
    }

    @Override
    protected SignedInAccount signedInAccount(OAuthTokens granted) {
        ZoomUser me = api.getUser(granted.accessToken(), ZoomBrowseService.ME);
        return new SignedInAccount(me.id(), me.accountId(), me.email(), me.timezone());
    }
}
