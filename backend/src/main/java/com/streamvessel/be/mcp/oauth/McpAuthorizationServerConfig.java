package com.streamvessel.be.mcp.oauth;

import com.streamvessel.be.mcp.McpEndpoints;
import com.streamvessel.be.mcp.token.FilePermissions;
import com.streamvessel.be.mcp.token.McpAccessTokenRepository;
import com.streamvessel.be.mcp.token.McpAutomationPermission;
import com.streamvessel.be.mcp.token.McpScope;
import com.streamvessel.be.mcp.token.McpTokenScope;
import com.streamvessel.be.mcp.token.McpTokenService;
import com.streamvessel.be.mcp.token.TokenScopeRows;
import com.streamvessel.be.mcp.token.dto.McpTokenScopeDto;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.security.SignedInUser;
import com.streamvessel.be.security.outbound.GuardedHttpsGet;
import com.streamvessel.be.service.AuthService;
import jakarta.servlet.Filter;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.time.Clock;
import java.time.Duration;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.stream.Stream;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Profile;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.http.HttpMethod;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.AuthenticationException;
import org.springframework.security.core.GrantedAuthority;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.oauth2.core.AuthorizationGrantType;
import org.springframework.security.oauth2.core.ClientAuthenticationMethod;
import org.springframework.security.oauth2.core.OAuth2AuthenticationException;
import org.springframework.security.oauth2.core.OAuth2Error;
import org.springframework.security.oauth2.core.OAuth2ErrorCodes;
import org.springframework.security.oauth2.core.endpoint.OAuth2AuthorizationRequest;
import org.springframework.security.oauth2.jwt.BadJwtException;
import org.springframework.security.oauth2.server.authorization.OAuth2AuthorizationConsent;
import org.springframework.security.oauth2.server.authorization.OAuth2AuthorizationConsentService;
import org.springframework.security.oauth2.server.authorization.OAuth2AuthorizationServerMetadata;
import org.springframework.security.oauth2.server.authorization.OAuth2AuthorizationServerMetadataClaimNames;
import org.springframework.security.oauth2.server.authorization.authentication.OAuth2AuthorizationCodeRequestAuthenticationContext;
import org.springframework.security.oauth2.server.authorization.authentication.OAuth2AuthorizationCodeRequestAuthenticationException;
import org.springframework.security.oauth2.server.authorization.authentication.OAuth2AuthorizationCodeRequestAuthenticationProvider;
import org.springframework.security.oauth2.server.authorization.authentication.OAuth2AuthorizationCodeRequestAuthenticationToken;
import org.springframework.security.oauth2.server.authorization.authentication.OAuth2AuthorizationConsentAuthenticationContext;
import org.springframework.security.oauth2.server.authorization.authentication.OAuth2AuthorizationConsentAuthenticationProvider;
import org.springframework.security.oauth2.server.authorization.authentication.OAuth2AuthorizationConsentAuthenticationToken;
import org.springframework.security.oauth2.server.authorization.authentication.OAuth2ClientRegistrationAuthenticationProvider;
import org.springframework.security.oauth2.server.authorization.authentication.OAuth2RefreshTokenAuthenticationToken;
import org.springframework.security.oauth2.server.authorization.settings.AuthorizationServerSettings;
import org.springframework.security.oauth2.server.authorization.web.authentication.OAuth2AuthorizationCodeRequestAuthenticationConverter;
import org.springframework.security.oauth2.server.authorization.web.authentication.OAuth2RefreshTokenAuthenticationConverter;
import org.springframework.security.oauth2.server.resource.OAuth2ProtectedResourceMetadata;
import org.springframework.security.oauth2.server.resource.OAuth2ProtectedResourceMetadataClaimNames;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.authentication.AuthenticationConverter;
import org.springframework.security.web.context.SecurityContextHolderFilter;
import org.springframework.security.web.servlet.util.matcher.PathPatternRequestMatcher;
import org.springframework.security.web.util.matcher.OrRequestMatcher;
import org.springframework.security.web.util.matcher.RequestMatcher;
import org.springframework.util.StringUtils;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.web.util.UriComponentsBuilder;
import tools.jackson.core.JacksonException;

/**
 * Spring Security's authorization server, customized for MCP clients. Every override here is
 * load-bearing and listed, with the reason, in docs/design-notes/mcp-oauth.md; each has a test that
 * fails without it.
 *
 * Server role only, like the login chain: the worker role serves no users.
 */
@Configuration
@Profile("server")
public class McpAuthorizationServerConfig {

    static final String AUTHORIZE = "/oauth/authorize";
    static final String TOKEN = "/oauth/token";
    static final String REGISTER = "/oauth/register";
    public static final String METADATA = "/.well-known/oauth-authorization-server";
    static final String INTROSPECT = "/oauth/introspect";
    static final String REVOKE = "/oauth/revoke";
    /** Where the framework sends the user for consent, under the context path; see {@link #consentBounce}. */
    static final String CONSENT = "/oauth/consent";
    /** The web app's consent page, at the root of the same host. */
    static final String CONSENT_PAGE = "/mcp/connect";
    /** The consent's places; see {@link #connectionScopes}. */
    static final String CONNECTION_SCOPES = "connection_scopes";
    /** The consent's automations permission; see {@link #automations}. */
    static final String AUTOMATIONS = "automations";
    /** The consent page's parameter naming a redirect URI the user does not trust; see {@link #untrustedPage}. */
    static final String UNTRUSTED_PARAMETER = "untrusted_redirect_uri";
    /** The refused authorize request, for the page to repeat once the user trusts the URI. */
    static final String RETRY_PARAMETER = "retry";

    /** RFC 9207's metadata flag, which the framework has no constant for. */
    static final String ISS_PARAMETER_SUPPORTED = "authorization_response_iss_parameter_supported";
    /** The CIMD draft's metadata flag. Claude uses CIMD only when it is true and "none" is listed. */
    static final String CLIENT_ID_METADATA_DOCUMENT_SUPPORTED = "client_id_metadata_document_supported";

    /**
     * The only claims the metadata keeps. An allowlist, so a claim a framework release adds is not
     * advertised until it is checked here.
     */
    static final Set<String> ADVERTISED = Set.of(
            OAuth2AuthorizationServerMetadataClaimNames.ISSUER,
            OAuth2AuthorizationServerMetadataClaimNames.AUTHORIZATION_ENDPOINT,
            OAuth2AuthorizationServerMetadataClaimNames.TOKEN_ENDPOINT,
            OAuth2AuthorizationServerMetadataClaimNames.REGISTRATION_ENDPOINT,
            OAuth2AuthorizationServerMetadataClaimNames.SCOPES_SUPPORTED,
            OAuth2AuthorizationServerMetadataClaimNames.RESPONSE_TYPES_SUPPORTED,
            OAuth2AuthorizationServerMetadataClaimNames.GRANT_TYPES_SUPPORTED,
            OAuth2AuthorizationServerMetadataClaimNames.TOKEN_ENDPOINT_AUTH_METHODS_SUPPORTED,
            OAuth2AuthorizationServerMetadataClaimNames.CODE_CHALLENGE_METHODS_SUPPORTED,
            ISS_PARAMETER_SUPPORTED,
            CLIENT_ID_METADATA_DOCUMENT_SUPPORTED);

    @Bean
    RedirectUriPolicy mcpOAuthRedirectUris(
            @Value("${app.mcp.oauth.redirect-uris:"
                            + "https://claude.ai/api/mcp/auth_callback,"
                            + "https://chatgpt.com/connector_platform_oauth_redirect,"
                            + "https://connect.smithery.ai/oauth/callback,"
                            + "https://glama.ai/mcp/inspector/oauth/callback,"
                            + "https://glama.ai/api/app/mcp/oauth/callback,"
                            + "https://mcp.docker.com/oauth/callback,"
                            + "https://vscode.dev/redirect,"
                            + "https://insiders.vscode.dev/redirect,"
                            + "https://www.cursor.com/agents/mcp/oauth/callback}")
                    List<String> allowlist,
            TrustedRedirectUris trusted) {
        return new RedirectUriPolicy(allowlist, trusted);
    }

    /**
     * The one fetch of a URL a caller chooses (docs/design-notes/mcp-oauth.md). The total is well
     * inside the 10 seconds Claude allows the token endpoint, which can be where a fetch happens. At
     * most 8 at once: a cached client never fetches, so only first sight of a URL and the daily
     * refresh compete for these, and a flood of fresh URLs is refused rather than queued.
     */
    @Bean
    ClientMetadataDocuments.Fetcher clientMetadataFetcher() {
        GuardedHttpsGet guarded = new GuardedHttpsGet(
                Duration.ofSeconds(2), Duration.ofSeconds(5), ClientMetadataDocuments.MAX_DOCUMENT_BYTES, 8);
        return guarded::get;
    }

    @Bean
    McpOAuthClients mcpOAuthClients(
            McpOAuthClientRepository clients,
            McpOAuthAuthorizationRepository authorizations,
            McpOAuthSpentRefreshRepository spentRefreshTokens,
            ClientMetadataDocuments.Fetcher fetcher,
            RedirectUriPolicy redirects,
            Clock clock) {
        return new McpOAuthClients(
                clients, authorizations, spentRefreshTokens, new ClientMetadataDocuments(fetcher, redirects), clock);
    }

    @Bean
    HashingAuthorizationService mcpOAuthAuthorizations(
            McpOAuthClients clients,
            McpOAuthAuthorizationRepository authorizations,
            McpOAuthSpentRefreshRepository spentRefreshTokens,
            McpTokenService tokens,
            McpAccessTokenRepository grants,
            Clock clock) {
        return new HashingAuthorizationService(clients, authorizations, spentRefreshTokens, tokens, grants, clock);
    }

    @Bean
    // First, and its matcher covers only the authorization server's own endpoints.
    @Order(Ordered.HIGHEST_PRECEDENCE)
    SecurityFilterChain mcpAuthorizationServerChain(
            HttpSecurity http,
            McpOAuthClients clients,
            HashingAuthorizationService authorizations,
            McpTokenService tokens,
            TokenScopeRows scopeRows,
            AuthService authService,
            McpEndpoints endpoints,
            RedirectUriPolicy redirects,
            Clock clock)
            throws Exception {
        String resourceMetadata = McpEndpoints.PROTECTED_RESOURCE_METADATA_PREFIX + "/**";

        http.oauth2AuthorizationServer(as -> {
            // The framework's endpoints, the protected resource metadata for /mcp, which the
            // resource-server support DCR switches on serves from this chain, and the consent bounce.
            http.securityMatcher(new OrRequestMatcher(
                    as.getEndpointsMatcher(),
                    PathPatternRequestMatcher.withDefaults().matcher(HttpMethod.GET, resourceMetadata),
                    PathPatternRequestMatcher.withDefaults().matcher(HttpMethod.GET, CONSENT)));
            as.registeredClientRepository(clients)
                    .authorizationService(authorizations)
                    .authorizationConsentService(new NeverRememberedConsent())
                    .tokenGenerator(new OpaqueTokenGenerator(clock))
                    .authorizationServerSettings(AuthorizationServerSettings.builder()
                            .authorizationEndpoint(AUTHORIZE)
                            .tokenEndpoint(TOKEN)
                            .clientRegistrationEndpoint(REGISTER)
                            // Not under /oauth2/, which belongs to the OAuth2 login. Neither of
                            // these serves a public client, but the configurer mounts them anyway.
                            .tokenIntrospectionEndpoint(INTROSPECT)
                            .tokenRevocationEndpoint(REVOKE)
                            .jwkSetEndpoint("/oauth/jwks")
                            .build())
                    .authorizationServerMetadataEndpoint(metadata -> metadata.authorizationServerMetadataCustomizer(
                            McpAuthorizationServerConfig::describeAuthorizationServer))
                    .tokenEndpoint(token -> token.accessTokenRequestConverters(converters -> converters.replaceAll(
                            converter -> converter instanceof OAuth2RefreshTokenAuthenticationConverter
                                    ? refreshingTheWholeGrant(converter)
                                    : converter)))
                    .clientAuthentication(client -> client.authenticationConverter(
                                    new PublicClientRefreshAuthentication.Converter(
                                            PathPatternRequestMatcher.withDefaults()
                                                    .matcher(HttpMethod.POST, TOKEN)))
                            .authenticationProvider(new PublicClientRefreshAuthentication.Provider(clients)))
                    .authorizationEndpoint(authorize -> authorize
                            .consentPage(CONSENT)
                            .authorizationResponseHandler((request, response, authentication) ->
                                    answerTrusted(redirects, request, response, authentication))
                            .errorResponseHandler((request, response, exception) ->
                                    refuseTrusted(redirects, request, response, exception))
                            .authorizationRequestConverters(converters -> converters.replaceAll(converter ->
                                    converter instanceof OAuth2AuthorizationCodeRequestAuthenticationConverter
                                            ? offeringNarrowerSets(converter)
                                            : converter))
                            .authenticationProviders(providers -> providers.forEach(provider -> {
                                if (provider instanceof OAuth2AuthorizationCodeRequestAuthenticationProvider p) {
                                    p.setAuthenticationValidator(redirects
                                            .authorizationValidator()
                                            .andThen(context -> requireOwnResource(endpoints, context)));
                                }
                                if (provider instanceof OAuth2AuthorizationConsentAuthenticationProvider p) {
                                    p.setAuthorizationConsentCustomizer(context -> recordConsent(
                                            context, tokens, scopeRows, authService, authorizations, redirects));
                                }
                            })))
                    .clientRegistrationEndpoint(register -> register.openRegistrationAllowed(true)
                            .authenticationProviders(providers -> providers.forEach(provider -> {
                                if (provider instanceof OAuth2ClientRegistrationAuthenticationProvider p) {
                                    // Replaces the whole default chain, leaving out its scope check.
                                    // Safe only because the converter overwrites the scopes; it also
                                    // discards any jwks_uri, so that check has nothing to check.
                                    p.setAuthenticationValidator(redirects.registrationValidator());
                                    p.setRegisteredClientConverter(McpOAuthClients::fromRegistration);
                                }
                            })));
        });
        // Enabling DCR makes the configurer switch on JWT bearer support so it can accept initial
        // access tokens. Registration here is open and no token is a JWT, so the decoder refuses
        // everything and no signing key has to exist.
        http.oauth2ResourceServer(resource -> resource.protectedResourceMetadata(metadata ->
                        metadata.protectedResourceMetadataCustomizer(builder -> describeMcp(endpoints, builder)))
                .jwt(jwt -> jwt.decoder(token -> {
                    throw new BadJwtException("JWTs are not accepted here");
                })));
        // Inline, never a @Bean, like the MCP chain's filters.
        http.addFilterBefore(consentBounce(), SecurityContextHolderFilter.class);
        return http.authorizeHttpRequests(auth -> auth.requestMatchers(REGISTER, TOKEN, METADATA, resourceMetadata)
                        .permitAll()
                        // Mounted by the configurer whether or not anyone needs them. No client of
                        // ours is confidential, and a public one can authenticate here with a spent
                        // code and its verifier, so they are closed outright.
                        .requestMatchers(INTROSPECT, REVOKE)
                        .denyAll()
                        .anyRequest()
                        .authenticated())
                // Only for the browser's authorize request. The framework maps its token,
                // introspection and revocation endpoints to a plain 401, and setting the chain's
                // entry point outright would replace those mappings with this redirect.
                .exceptionHandling(e -> e.defaultAuthenticationEntryPointFor(
                        (request, response, ex) -> response.sendRedirect(signInThenBack(request)),
                        PathPatternRequestMatcher.withDefaults().matcher(HttpMethod.GET, AUTHORIZE)))
                .build();
    }

    /**
     * A signed-out user reaching /oauth/authorize goes to the web app's consent route, which signs
     * them in and sends them back to the same authorize URL. The framework, not the web app, then
     * decides where they go next. Only the path and query travel, so the web app can check the value
     * names this endpoint before following it.
     *
     * Server-relative, like {@link #consentBounce}: the browser stays on the host it asked, which
     * may be either of the two this deployment serves (docs/configuration.md, Domains).
     */
    static String signInThenBack(HttpServletRequest request) {
        String back =
                request.getRequestURI() + (request.getQueryString() == null ? "" : "?" + request.getQueryString());
        return UriComponentsBuilder.fromPath(CONSENT_PAGE)
                .queryParam("continue", "{continue}")
                .encode()
                .buildAndExpand(back)
                .toUriString();
    }

    /**
     * The framework resolves a relative consent page against the context path, so it sends the user
     * to /be/oauth/consent on the host they arrived on. This hands them on, with the same query, to
     * the web app's page at the root of that host.
     */
    private static Filter consentBounce() {
        RequestMatcher consent = PathPatternRequestMatcher.withDefaults().matcher(HttpMethod.GET, CONSENT);
        return (request, response, chain) -> {
            HttpServletRequest http = (HttpServletRequest) request;
            if (!consent.matches(http)) {
                chain.doFilter(request, response);
                return;
            }
            String query = http.getQueryString();
            ((HttpServletResponse) response).sendRedirect(CONSENT_PAGE + (query == null ? "" : "?" + query));
        };
    }

    /**
     * The code, sent only to a redirect URI this request's user may be answered at
     * ({@link RedirectUriPolicy#mayAnswer}); the consent check makes that so already, and this keeps
     * it so whatever path reaches the handler.
     */
    static void answerTrusted(
            RedirectUriPolicy redirects,
            HttpServletRequest request,
            HttpServletResponse response,
            Authentication authentication)
            throws IOException {
        OAuth2AuthorizationCodeRequestAuthenticationToken approved =
                (OAuth2AuthorizationCodeRequestAuthenticationToken) authentication;
        if (!redirects.mayAnswer(approved.getRedirectUri(), (Authentication) approved.getPrincipal())) {
            response.sendRedirect(untrustedPage(approved.getRedirectUri(), null));
            return;
        }
        IssuerIdentifiedResponses.code(request, response, authentication);
    }

    /**
     * An error, sent to the client's redirect URI only when the signed-in user may be answered there.
     * Otherwise the web app's page says why, so an authorize link naming a URI nobody trusts is never
     * a redirect off this host: before sign-in no user trusts anything.
     */
    static void refuseTrusted(
            RedirectUriPolicy redirects,
            HttpServletRequest request,
            HttpServletResponse response,
            AuthenticationException exception)
            throws IOException {
        OAuth2Error error = ((OAuth2AuthenticationException) exception).getError();
        if (RedirectUriPolicy.UNTRUSTED_REDIRECT_URI.equals(error.getErrorCode())) {
            response.sendRedirect(untrustedPage(error.getDescription(), retryable(request)));
            return;
        }
        String target = exception instanceof OAuth2AuthorizationCodeRequestAuthenticationException refused
                        && refused.getAuthorizationCodeRequestAuthentication() != null
                ? refused.getAuthorizationCodeRequestAuthentication().getRedirectUri()
                : null;
        Authentication principal = SecurityContextHolder.getContext().getAuthentication();
        if (StringUtils.hasText(target) && !redirects.mayAnswer(target, principal)) {
            // Signed out, nobody trusts anything yet: sign in and repeat the request, which then
            // answers the client if this user trusts it and shows the page if not.
            response.sendRedirect(
                    !SignedInUser.isSignedIn(principal) && HttpMethod.GET.matches(request.getMethod())
                            ? signInThenBack(request)
                            : untrustedPage(target, null));
            return;
        }
        IssuerIdentifiedResponses.error(request, response, exception);
    }

    /**
     * The web app's page for a redirect URI the user does not trust, server-relative like the other
     * hand-offs. It names the URI as text, so a user whose app it is can add it there, behind a
     * typed confirmation, and go on with {@code retry}: the authorize request that was refused, which
     * the page follows only if it is this endpoint, as it does {@code continue}. No {@code retry}
     * for an error a consent POST ended in: its state is spent.
     */
    static String untrustedPage(String uri, String retry) {
        UriComponentsBuilder page =
                UriComponentsBuilder.fromPath(CONSENT_PAGE).queryParam(UNTRUSTED_PARAMETER, "{uri}");
        if (retry == null) {
            return page.encode().buildAndExpand(uri).toUriString();
        }
        return page.queryParam(RETRY_PARAMETER, "{retry}")
                .encode()
                .buildAndExpand(uri, retry)
                .toUriString();
    }

    /** The authorize request itself when it was a GET, which is what a retry can repeat. */
    private static String retryable(HttpServletRequest request) {
        if (!HttpMethod.GET.matches(request.getMethod())) {
            return null;
        }
        return request.getRequestURI() + (request.getQueryString() == null ? "" : "?" + request.getQueryString());
    }

    /**
     * A request is a ceiling: the file permissions its scopes name, together. This adds every
     * {@code files:} scope inside that ceiling and every {@code mcp:} shorthand that fits inside it,
     * and requesting none of ours offers all four, so the consent screen can grant less than was
     * asked for and never more. A request naming only foreign scopes is left alone, and refused.
     */
    static AuthenticationConverter offeringNarrowerSets(AuthenticationConverter delegate) {
        return request -> {
            Authentication converted = delegate.convert(request);
            if (!(converted instanceof OAuth2AuthorizationCodeRequestAuthenticationToken asked)) {
                return converted;
            }
            FilePermissions ceiling = asked.getScopes().isEmpty()
                    ? FilePermissions.ON_CURRENT_FILE
                    : FilePermissions.fromOAuthScopes(asked.getScopes()).orElse(null);
            if (ceiling == null) {
                return converted;
            }
            Set<String> scopes = new LinkedHashSet<>(asked.getScopes());
            scopes.addAll(ceiling.oauthScopes());
            Stream.of(McpScope.values())
                    .filter(shorthand -> shorthand.filePermissions().within(ceiling))
                    .map(McpScope::oauthScope)
                    .forEach(scopes::add);
            return new OAuth2AuthorizationCodeRequestAuthenticationToken(
                    asked.getAuthorizationUri(),
                    asked.getClientId(),
                    (Authentication) asked.getPrincipal(),
                    asked.getRedirectUri(),
                    asked.getState(),
                    scopes,
                    asked.getAdditionalParameters());
        };
    }

    /**
     * A refresh reissues the grant's whole scope, whatever scope it asks for: an access token is
     * authorized by its grant's file permissions, not by the scope it carries.
     */
    static AuthenticationConverter refreshingTheWholeGrant(AuthenticationConverter delegate) {
        return request -> {
            Authentication converted = delegate.convert(request);
            if (!(converted instanceof OAuth2RefreshTokenAuthenticationToken asked)
                    || asked.getScopes().isEmpty()) {
                return converted;
            }
            return new OAuth2RefreshTokenAuthenticationToken(
                    asked.getRefreshToken(),
                    (Authentication) asked.getPrincipal(),
                    Set.of(),
                    asked.getAdditionalParameters());
        };
    }

    /** RFC 8414 metadata, cut to what a client of ours can use (docs/design-notes/mcp-oauth.md). */
    static void describeAuthorizationServer(OAuth2AuthorizationServerMetadata.Builder builder) {
        builder.scopes(scopes -> scopes.addAll(McpOAuthClients.ADVERTISED_SCOPES))
                .tokenEndpointAuthenticationMethods(methods -> {
                    methods.clear();
                    methods.add(ClientAuthenticationMethod.NONE.getValue());
                })
                .grantTypes(grants -> {
                    grants.clear();
                    grants.add(AuthorizationGrantType.AUTHORIZATION_CODE.getValue());
                    grants.add(AuthorizationGrantType.REFRESH_TOKEN.getValue());
                })
                .claim(ISS_PARAMETER_SUPPORTED, true)
                .claim(CLIENT_ID_METADATA_DOCUMENT_SUPPORTED, true)
                .claims(claims -> claims.keySet().retainAll(ADVERTISED));
    }

    /**
     * RFC 9728 metadata for /mcp, kept to an allowlist like the AS metadata. The framework names the
     * resource after whatever path followed the well-known prefix, so it is pinned here. The issuer is
     * this host plus the context path, which is what the framework's own metadata reports, except on
     * the dedicated MCP host, which names the web app's (McpEndpoints).
     */
    static void describeMcp(McpEndpoints endpoints, OAuth2ProtectedResourceMetadata.Builder builder) {
        builder.claims(claims -> {
            claims.put("resource", endpoints.resource());
            claims.put("authorization_servers", List.of(endpoints.authorizationServer()));
            claims.put("scopes_supported", McpOAuthClients.ADVERTISED_SCOPES);
            claims.keySet()
                    .retainAll(Set.of(
                            OAuth2ProtectedResourceMetadataClaimNames.RESOURCE,
                            OAuth2ProtectedResourceMetadataClaimNames.AUTHORIZATION_SERVERS,
                            OAuth2ProtectedResourceMetadataClaimNames.SCOPES_SUPPORTED,
                            OAuth2ProtectedResourceMetadataClaimNames.BEARER_METHODS_SUPPORTED));
        });
    }

    /**
     * RFC 8707: a client that names the resource it wants a token for must name this deployment's
     * /mcp or the dedicated MCP host. Anything else is refused with {@code invalid_target}, sent back
     * to the client's already-validated redirect URI. A request that names no resource is let through,
     * as the MCP specification's earlier revisions did not require one.
     */
    static void requireOwnResource(
            McpEndpoints endpoints, OAuth2AuthorizationCodeRequestAuthenticationContext context) {
        OAuth2AuthorizationCodeRequestAuthenticationToken request = context.getAuthentication();
        Object resource = request.getAdditionalParameters().get("resource");
        if (resource != null && !(resource instanceof String asked && endpoints.isOwnResource(asked))) {
            throw new OAuth2AuthorizationCodeRequestAuthenticationException(
                    new OAuth2Error("invalid_target", "resource", null), request);
        }
    }

    /**
     * The consent screen's choices beyond the scope: who is approving, for how long, and where. The
     * scopes the user picked are the consent's authorities; the grant holds what they name together.
     */
    private static void recordConsent(
            OAuth2AuthorizationConsentAuthenticationContext context,
            McpTokenService tokens,
            TokenScopeRows scopeRows,
            AuthService authService,
            HashingAuthorizationService authorizations,
            RedirectUriPolicy redirects) {
        // Read through the builder: build() refuses an empty set, which is what a denial is, and the
        // framework turns that into access_denied only after this has run.
        Set<GrantedAuthority> authorities = new HashSet<>();
        context.getAuthorizationConsent().authorities(authorities::addAll);
        if (authorities.isEmpty()) {
            return;
        }
        User user = authService.getUser();
        List<McpTokenScope> places;
        McpAutomationPermission automations;
        try {
            requireTrustedRedirect(context, redirects);
            places = connectionScopes(context, user, scopeRows);
            automations = automations(context);
        } catch (OAuth2AuthorizationCodeRequestAuthenticationException e) {
            // Spent, as the framework spends a denied one: going Back must not approve a flow the
            // client has been told failed.
            authorizations.remove(context.getAuthorization());
            throw e;
        }
        HashingAuthorizationService.recordConsent(
                context.getAuthorization(),
                user.getId(),
                tokens.oauthGrantExpiry(requestedDays(context)),
                places,
                automations);
    }

    /**
     * Checked again at consent, since the user may have taken the URI off their list after the
     * authorize request.
     */
    private static void requireTrustedRedirect(
            OAuth2AuthorizationConsentAuthenticationContext context, RedirectUriPolicy redirects) {
        String redirectUri = context.getAuthorizationRequest().getRedirectUri();
        if (!redirects.mayAnswer(
                redirectUri, (Authentication) context.getAuthentication().getPrincipal())) {
            throw RedirectUriPolicy.untrusted(redirectUri);
        }
    }

    private static Long requestedDays(OAuth2AuthorizationConsentAuthenticationContext context) {
        Object requested = consentParameter(context, "expires_in_days");
        try {
            return requested == null ? null : Long.valueOf(requested.toString());
        } catch (NumberFormatException e) {
            return null;
        }
    }

    /**
     * The places sent as {@code connection_scopes}, checked as a token's are; absent or empty is the
     * whole account. A refusal goes back to the client as {@code invalid_request}
     * (docs/design-notes/mcp-oauth.md).
     */
    private static List<McpTokenScope> connectionScopes(
            OAuth2AuthorizationConsentAuthenticationContext context, User user, TokenScopeRows scopeRows) {
        Object sent = consentParameter(context, CONNECTION_SCOPES);
        if (sent == null) {
            return List.of();
        }
        if (!(sent instanceof String places)) {
            throw refusedConsent(context, CONNECTION_SCOPES, "sent more than once");
        }
        List<McpTokenScopeDto> requested;
        try {
            requested = HashingAuthorizationService.readPlaces(places);
        } catch (JacksonException e) {
            requested = null;
        }
        // A JSON null is not the whole account: only an absent field or [] is.
        if (requested == null) {
            throw refusedConsent(context, CONNECTION_SCOPES, "not a JSON array of places");
        }
        try {
            return scopeRows.resolve(user, requested);
        } catch (ResponseStatusException e) {
            throw refusedConsent(context, CONNECTION_SCOPES, e.getReason());
        }
    }

    /**
     * {@code automations}: none, view or manage; absent is none. Never read from the OAuth scope, so
     * a client cannot ask for it. Any other value is refused, not read as none.
     */
    private static McpAutomationPermission automations(OAuth2AuthorizationConsentAuthenticationContext context) {
        Object sent = consentParameter(context, AUTOMATIONS);
        if (sent == null) {
            return McpAutomationPermission.NONE;
        }
        if (sent instanceof String chosen) {
            for (McpAutomationPermission permission : McpAutomationPermission.values()) {
                if (permission.name().equalsIgnoreCase(chosen)) {
                    return permission;
                }
            }
        }
        throw refusedConsent(context, AUTOMATIONS, "none, view or manage");
    }

    private static Object consentParameter(OAuth2AuthorizationConsentAuthenticationContext context, String name) {
        return context.<OAuth2AuthorizationConsentAuthenticationToken>getAuthentication()
                .getAdditionalParameters()
                .get(name);
    }

    /** As the framework builds a consent refusal, so the error handler sends it to the client. */
    private static OAuth2AuthorizationCodeRequestAuthenticationException refusedConsent(
            OAuth2AuthorizationConsentAuthenticationContext context, String parameter, String reason) {
        OAuth2AuthorizationConsentAuthenticationToken consent = context.getAuthentication();
        // Never empty here: RedirectUriPolicy refused the request before consent otherwise.
        OAuth2AuthorizationRequest asked = context.getAuthorizationRequest();
        return new OAuth2AuthorizationCodeRequestAuthenticationException(
                new OAuth2Error(OAuth2ErrorCodes.INVALID_REQUEST, parameter + ": " + reason, null),
                new OAuth2AuthorizationCodeRequestAuthenticationToken(
                        consent.getAuthorizationUri(),
                        consent.getClientId(),
                        (Authentication) consent.getPrincipal(),
                        asked.getRedirectUri(),
                        asked.getState(),
                        asked.getScopes(),
                        null));
    }

    /** Every connection shows the consent screen, including one from a client approved before. */
    static final class NeverRememberedConsent implements OAuth2AuthorizationConsentService {
        @Override
        public void save(OAuth2AuthorizationConsent consent) {}

        @Override
        public void remove(OAuth2AuthorizationConsent consent) {}

        @Override
        public OAuth2AuthorizationConsent findById(String registeredClientId, String principalName) {
            return null;
        }
    }
}
