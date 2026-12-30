package com.streamvessel.be.config;

import com.streamvessel.be.controller.AnonymousSupportEndpoint;
import com.streamvessel.be.install.InstallConfigController;
import com.streamvessel.be.publiclink.PublicLinkViewController;
import com.streamvessel.be.security.CookieCsrfFilter;
import com.streamvessel.be.security.CustomOAuth2AuthorizationRequestResolver;
import com.streamvessel.be.security.DiscardingAuthorizedClientRepository;
import com.streamvessel.be.security.GithubEmailEnrichingOAuth2UserService;
import com.streamvessel.be.security.LoggingLoginFailureHandler;
import com.streamvessel.be.security.SignedInUser;
import com.streamvessel.be.security.SimpleRedirectLogoutSuccessHandler;
import com.streamvessel.be.security.UserRegistrationAuthenticationSuccessHandler;
import com.streamvessel.be.security.VerifiedEmailUserService;
import com.streamvessel.be.security.client.ClientCallbacks;
import com.streamvessel.be.service.FederatedKeySource;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.time.Duration;
import lombok.RequiredArgsConstructor;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Profile;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.http.HttpMethod;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.security.config.Customizer;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.core.AuthenticationException;
import org.springframework.security.oauth2.client.oidc.userinfo.OidcUserService;
import org.springframework.security.oauth2.client.registration.InMemoryClientRegistrationRepository;
import org.springframework.security.oauth2.client.userinfo.OAuth2UserRequest;
import org.springframework.security.oauth2.client.userinfo.OAuth2UserService;
import org.springframework.security.oauth2.client.web.OAuth2AuthorizedClientRepository;
import org.springframework.security.oauth2.core.user.OAuth2User;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.authentication.www.BasicAuthenticationFilter;
import org.springframework.security.web.csrf.CookieCsrfTokenRepository;
import org.springframework.security.web.csrf.CsrfTokenRequestAttributeHandler;
import org.springframework.security.web.servlet.util.matcher.PathPatternRequestMatcher;
import org.springframework.web.client.RestTemplate;

/**
 * The login surface: the OAuth2 chain and every bean it alone needs. Server-role-only —
 * {@link NoLoginSecurityConfig} supplies the catch-all chain otherwise.
 */
@Configuration
@Profile("server")
@RequiredArgsConstructor
public class OAuthSecurityConfig {

    private final UserRegistrationAuthenticationSuccessHandler userRegistrationAuthenticationSuccessHandler;

    @Value("${app.front-end.app-path}")
    private String redirectAfterLoginPath;

    @Bean
    // This chain has no securityMatcher, so it matches everything. Pinned last so the MCP chain
    // (McpSecurityConfig, HIGHEST_PRECEDENCE + 1) claims /mcp first — bean order would otherwise
    // fall back to registration order, which is filesystem-dependent.
    @Order(Ordered.LOWEST_PRECEDENCE)
    SecurityFilterChain securityFilterChain(
            HttpSecurity httpSecurity,
            ObjectProvider<InMemoryClientRegistrationRepository> clientRegistrations,
            OAuth2UserService<OAuth2UserRequest, OAuth2User> oauth2UserService,
            ClientCallbacks clientCallbacks,
            ObjectProvider<AnonymousSupportEndpoint> supportEndpoints,
            ObjectProvider<FederatedKeySource> federatedKeys)
            throws Exception {
        // Split from otpUrls deliberately: the OTP endpoints are anonymous but must KEEP CSRF —
        // exempting them opens login CSRF, where an attacker's page plants their own authenticated
        // session in the victim's browser.
        // "/test/**" has no prod endpoint: it stays for TestLoginConfiguration's POST /test/login —
        // the permit and its CSRF exemption are how every S3 e2e test logs in.
        String[] csrfExemptUrls = new String[] {
            "/", "/error**", "/webjars/**", "/js/**", "/images/**", "/css/**", "/csrf", "/test/**", "/auth"
        };
        String[] otpUrls = new String[] {"/auth/otp/request", "/auth/otp/verify", "/auth/otp/verify-link"};
        // Public and CSRF-exempt — the opposite call from otpUrls, on purpose. Those plant an
        // authenticated session, so exempting them would open login CSRF; this endpoint creates no
        // session and grants nothing, and what bounds a forged cross-site POST is the controller's
        // in-handler application/json requirement (a text/plain simple request is refused unparsed;
        // an application/json one is not a simple request, so the browser must preflight it) plus
        // the service's ceilings. Every contributed AnonymousSupportEndpoint gets the same call.
        String[] publicSupportUrls = supportEndpoints
                .orderedStream()
                .map(AnonymousSupportEndpoint::path)
                .toArray(String[]::new);
        // Anonymous AND CSRF-exempt, the opposite call from otpUrls: these plant no session, so
        // there is no login CSRF to open. They still go through LoginChallengeService's ceilings.
        String[] clientTokenPublicUrls =
                new String[] {"/auth/token/otp/request", "/auth/token/otp", "/auth/token/exchange"};
        // Anonymous and CSRF-exempt: a visitor holding a public link reads through it. Nothing here
        // plants a session or changes data; the unlock POST only trades a password for a grant.
        String[] publicLinkUrls = new String[] {PublicLinkViewController.PATH + "/**"};

        httpSecurity
                .cors(Customizer.withDefaults())
                .csrf(csrf -> csrf.csrfTokenRepository(getCookieCsrfTokenRepository())
                        // See https://stackoverflow.com/q/74447118/65681
                        .csrfTokenRequestHandler(new CsrfTokenRequestAttributeHandler())
                        .ignoringRequestMatchers(csrfExemptUrls)
                        .ignoringRequestMatchers(publicSupportUrls)
                        .ignoringRequestMatchers(clientTokenPublicUrls)
                        .ignoringRequestMatchers(publicLinkUrls))
                .addFilterAfter(new CookieCsrfFilter(), BasicAuthenticationFilter.class)
                .authorizeHttpRequests(auth -> {
                    auth.requestMatchers(csrfExemptUrls).permitAll();
                    auth.requestMatchers(otpUrls).permitAll();
                    auth.requestMatchers(publicSupportUrls).permitAll();
                    auth.requestMatchers(clientTokenPublicUrls).permitAll();
                    auth.requestMatchers(publicLinkUrls).permitAll();
                    // Read before sign-in, to choose the sign-in page.
                    auth.requestMatchers(HttpMethod.GET, InstallConfigController.PATH)
                            .permitAll();
                    // Anonymous login surface. Known providers redirect from the OAuth2 filter
                    // before authorization; an unknown provider falls through to a plain 404.
                    auth.requestMatchers("/oauth2/authorization/**").permitAll();
                    auth.requestMatchers("/register*", "/dashboard", "/api/**", "/auth/**")
                            .authenticated();
                })
                .exceptionHandling(configurer -> configurer.defaultAuthenticationEntryPointFor(
                        (HttpServletRequest request, HttpServletResponse response, AuthenticationException arg2) ->
                                response.sendError(401),
                        PathPatternRequestMatcher.withDefaults().matcher("/api/**")))
                .logout(httpSecurityLogoutConfigurer -> {
                    // Logging out drops the user's keys here; the worker keeps its own, since
                    // logging out does not stop background access.
                    httpSecurityLogoutConfigurer.addLogoutHandler(
                            (request, response, authentication) -> SignedInUser.idOf(authentication)
                                    .ifPresent(userId -> federatedKeys.ifAvailable(keys -> keys.forget(userId))));
                    httpSecurityLogoutConfigurer.logoutSuccessHandler(new SimpleRedirectLogoutSuccessHandler("/"));
                });
        // Boot registers no repository when no OAuth2 login is configured, which a provider's
        // dedicated install requires; /oauth2/authorization/** then answers a plain 404.
        InMemoryClientRegistrationRepository clientRegistrationRepository = clientRegistrations.getIfAvailable();
        if (clientRegistrationRepository != null) {
            httpSecurity.oauth2Login(configurer -> Customizer.withDefaults()
                    .customize(configurer
                            .authorizationEndpoint(customizer -> customizer.authorizationRequestResolver(
                                    new CustomOAuth2AuthorizationRequestResolver(
                                            clientRegistrationRepository, "/oauth2/authorization", clientCallbacks)))
                            .defaultSuccessUrl(redirectAfterLoginPath, true)
                            .successHandler(userRegistrationAuthenticationSuccessHandler)
                            .failureHandler(new LoggingLoginFailureHandler(clientCallbacks))
                            .userInfoEndpoint(userInfo -> userInfo.userService(oauth2UserService)
                                    .oidcUserService(new VerifiedEmailUserService<>(new OidcUserService())))));
        }
        return httpSecurity.build();
    }

    /** Without this bean Spring keeps the tokens in memory or in the HTTP session. */
    @Bean
    OAuth2AuthorizedClientRepository authorizedClientRepository() {
        return new DiscardingAuthorizedClientRepository();
    }

    private CookieCsrfTokenRepository getCookieCsrfTokenRepository() {
        var csrfTokenRepository = new CookieCsrfTokenRepository();
        csrfTokenRepository.setCookieCustomizer(cookie -> cookie.httpOnly(false).path("/"));
        return csrfTokenRepository;
    }

    @Bean
    public OAuth2UserService<OAuth2UserRequest, OAuth2User> oauth2UserService() {
        var requestFactory = new SimpleClientHttpRequestFactory();
        requestFactory.setConnectTimeout(Duration.ofSeconds(5));
        requestFactory.setReadTimeout(Duration.ofSeconds(10));
        return new VerifiedEmailUserService<>(
                new GithubEmailEnrichingOAuth2UserService(new RestTemplate(requestFactory)));
    }
}
