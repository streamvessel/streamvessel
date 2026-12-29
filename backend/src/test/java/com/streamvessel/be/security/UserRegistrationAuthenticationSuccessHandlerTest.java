package com.streamvessel.be.security;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import com.streamvessel.be.owner.SignUpClosedException;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.security.client.ClientAuthCodeService;
import com.streamvessel.be.security.client.ClientCallbacks;
import com.streamvessel.be.service.AuthService;
import com.streamvessel.be.util.Base64Url;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.slf4j.LoggerFactory;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.mock.web.MockHttpSession;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.context.SecurityContext;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.oauth2.client.authentication.OAuth2AuthenticationToken;
import org.springframework.security.oauth2.core.user.DefaultOAuth2User;
import org.springframework.security.web.context.HttpSessionSecurityContextRepository;

class UserRegistrationAuthenticationSuccessHandlerTest {

    private static final String APP_PATH = "/#/app/";
    private static final String EXTENSION_ID = "abcdefghijklmnopabcdefghijklmnop";
    private static final String CALLBACK = "https://" + EXTENSION_ID + ".chromiumapp.org/";
    private static final String CHALLENGE = "0123456789012345678901234567890123456789012";
    private static final String EMAIL = "signer@example.com";
    private static final long USER_ID = 42L;

    /** A Spring-generated state: random Base64URL, carrying none of our payload. */
    private static final String SPRING_DEFAULT_STATE = "Zm9vYmFyLXJhbmRvbS1jc3JmLXRva2Vu";

    private UserRegistrationAuthenticationSuccessHandler handler;
    private AuthService authService;
    private ClientAuthCodeService clientAuthCodeService;
    private MockHttpServletRequest request;
    private MockHttpServletResponse response;
    private Logger securityLogger;
    private ListAppender<ILoggingEvent> logs;

    @BeforeEach
    void setUp() {
        authService = mock(AuthService.class);
        clientAuthCodeService = mock(ClientAuthCodeService.class);
        handler = new UserRegistrationAuthenticationSuccessHandler(
                authService, clientAuthCodeService, new ClientCallbacks(EXTENSION_ID), APP_PATH);
        request = new MockHttpServletRequest();
        response = new MockHttpServletResponse();

        securityLogger = (Logger) LoggerFactory.getLogger("com.streamvessel.be.security");
        logs = new ListAppender<>();
        logs.start();
        securityLogger.addAppender(logs);
    }

    @AfterEach
    void tearDown() {
        securityLogger.detachAppender(logs);
        SecurityContextHolder.clearContext();
    }

    private static Authentication googleLogin(String email) {
        var authorities = List.of(new SimpleGrantedAuthority("OAUTH2_USER"));
        return new OAuth2AuthenticationToken(
                new DefaultOAuth2User(authorities, Map.of("email", email, "email_verified", true), "email"),
                authorities,
                "google");
    }

    private void givenRegisteredUser() {
        User user = new User();
        user.setId(USER_ID);
        user.setEmail(EMAIL);
        when(authService.processOAuth2Login(any())).thenReturn(user);
        when(clientAuthCodeService.mint(any(), anyString())).thenReturn("minted-code");
    }

    private void givenPackagedState(String callback, String priorPrincipal) {
        request.setParameter(
                "state",
                RedirectStateCodec.encode(new StateWithRedirectURI("csrf", null, callback, CHALLENGE, priorPrincipal)));
    }

    /** Spring stored the Google sign-in in the session before this handler ran, so it must go. */
    @Test
    void aRefusedSignUpEndsTheSessionAndSaysWhy() throws Exception {
        when(authService.processOAuth2Login(any())).thenThrow(new SignUpClosedException());
        MockHttpSession session = new MockHttpSession();
        request.setSession(session);

        handler.onAuthenticationSuccess(request, response, googleLogin(EMAIL));

        assertThat(session.isInvalid()).isTrue();
        assertThat(response.getRedirectedUrl()).isEqualTo("/login?error=sign_in_failed&signInError=SignUpClosed");
    }

    @Test
    void aRefusedSignUpFromAPackagedClientStaysOutOfTheWebApp() throws Exception {
        when(authService.processOAuth2Login(any())).thenThrow(new SignUpClosedException());
        request.setContextPath("/be");
        givenPackagedState(CALLBACK, null);

        handler.onAuthenticationSuccess(request, response, googleLogin(EMAIL));

        assertThat(response.getRedirectedUrl()).isEqualTo("/be/login?error");
        verifyNoInteractions(clientAuthCodeService);
    }

    /** The session carries the account id and still reads as the Google sign-in. */
    @Test
    void theSessionAnOAuth2SignInLeavesCarriesTheAccountId() throws Exception {
        givenRegisteredUser();
        MockHttpSession session = new MockHttpSession();
        request.setSession(session);
        Authentication google = googleLogin(EMAIL);

        handler.onAuthenticationSuccess(request, response, google);

        SecurityContext saved = (SecurityContext)
                session.getAttribute(HttpSessionSecurityContextRepository.SPRING_SECURITY_CONTEXT_KEY);
        assertThat(saved.getAuthentication()).isInstanceOfSatisfying(UserSessionAuthentication.class, bound -> {
            assertThat(bound.getUserId()).isEqualTo(USER_ID);
            assertThat(bound.getName()).isEqualTo(google.getName());
            assertThat(PrincipalEmail.of(bound)).contains(EMAIL);
        });
        assertThat(SecurityContextHolder.getContext().getAuthentication()).isSameAs(saved.getAuthentication());
    }

    @Test
    void springDefaultState_redirectsToAppPath_andLogsNothing() throws Exception {
        // The common login (no redirect_uri). It is not an error path, so it must stay silent —
        // this used to log "Error decoding state parameter" on every single login.
        request.setParameter("state", SPRING_DEFAULT_STATE);

        handler.onAuthenticationSuccess(request, response, null);

        assertThat(response.getRedirectedUrl()).isEqualTo(APP_PATH);
        assertThat(logs.list).isEmpty();
    }

    @Test
    void noState_redirectsToAppPath_andLogsNothing() throws Exception {
        handler.onAuthenticationSuccess(request, response, null);

        assertThat(response.getRedirectedUrl()).isEqualTo(APP_PATH);
        assertThat(logs.list).isEmpty();
    }

    @Test
    void customState_redirectsToCarriedUri() throws Exception {
        request.setParameter("state", RedirectStateCodec.encode(new StateWithRedirectURI("csrf", "/dashboard")));

        handler.onAuthenticationSuccess(request, response, null);

        assertThat(response.getRedirectedUrl()).isEqualTo("/dashboard");
        assertThat(logs.list).isEmpty();
    }

    @ParameterizedTest(name = "refuses off-site redirect: {0}")
    @ValueSource(
            strings = {
                "https://evil.example/", // absolute
                "http://evil.example/",
                "//evil.example/", // protocol-relative
                "/\\evil.example/", // browsers normalise '\' to '/', so this escapes the origin
                "/\\/evil.example/",
                "\\\\evil.example/",
                "/ok\r\nSet-Cookie: x=y", // header injection
            })
    void offSiteRedirectInState_isRefused_andFallsBackToAppPath(String hostile) throws Exception {
        request.setParameter("state", RedirectStateCodec.encode(new StateWithRedirectURI("csrf", hostile)));

        handler.onAuthenticationSuccess(request, response, null);

        assertThat(response.getRedirectedUrl())
                .as("an authenticated user must never be bounced off-site")
                .isEqualTo(APP_PATH);
        assertThat(logs.list)
                .singleElement()
                .satisfies(event -> assertThat(event.getLevel()).isEqualTo(Level.WARN));
    }

    @Test
    void markedButCorruptState_fallsBackToAppPath_andWarns() throws Exception {
        request.setParameter("state", RedirectStateCodec.MARKER + Base64Url.encode("not json".getBytes()));

        handler.onAuthenticationSuccess(request, response, null);

        assertThat(response.getRedirectedUrl()).isEqualTo(APP_PATH);
        // A state claiming to be ours that will not decode is a real anomaly worth surfacing.
        assertThat(logs.list)
                .singleElement()
                .satisfies(event -> assertThat(event.getLevel()).isEqualTo(Level.WARN));
    }

    @Test
    void packagedClientState_handsBackAOneShotCodeOnTheAllowlistedCallback() throws Exception {
        givenRegisteredUser();
        givenPackagedState(CALLBACK, null);

        handler.onAuthenticationSuccess(request, response, googleLogin(EMAIL));

        assertThat(response.getRedirectedUrl()).isEqualTo(CALLBACK + "?code=minted-code");
        // The code is bound to the challenge the flow started with, not to anything read back here.
        verify(clientAuthCodeService).mint(USER_ID, CHALLENGE);
        assertThat(logs.list).isEmpty();
    }

    /**
     * The resolver refuses these up front, so one arriving here means a forged state — the same
     * posture the web branch takes for a hostile carried redirect.
     */
    @Test
    void packagedClientState_withUnallowlistedCallback_issuesNoCodeAndFallsBack() throws Exception {
        givenRegisteredUser();
        givenPackagedState("https://" + EXTENSION_ID + ".chromiumapp.org.evil.com/", null);

        handler.onAuthenticationSuccess(request, response, googleLogin(EMAIL));

        assertThat(response.getRedirectedUrl()).isEqualTo(APP_PATH);
        verifyNoInteractions(clientAuthCodeService);
        assertThat(logs.list)
                .singleElement()
                .satisfies(event -> assertThat(event.getLevel()).isEqualTo(Level.WARN));
    }

    @Test
    void packagedClientState_withNoResolvableUser_issuesNoCode() throws Exception {
        when(authService.processOAuth2Login(any())).thenReturn(null);
        givenPackagedState(CALLBACK, null);

        handler.onAuthenticationSuccess(request, response, googleLogin(EMAIL));

        assertThat(response.getRedirectedUrl()).isEqualTo(APP_PATH);
        verifyNoInteractions(clientAuthCodeService);
    }

    /**
     * The auth window borrows the browser's cookie jar, so a flow that started anonymously leaves an
     * authenticated session behind in the ordinary browsing context unless this ends it.
     */
    @Test
    void aSessionTheFlowStartedAnonymouslyIsEndedAfterTheCodeIsIssued() throws Exception {
        givenRegisteredUser();
        givenPackagedState(CALLBACK, null);
        MockHttpSession session = new MockHttpSession();
        request.setSession(session);

        handler.onAuthenticationSuccess(request, response, googleLogin(EMAIL));

        assertThat(response.getRedirectedUrl()).isEqualTo(CALLBACK + "?code=minted-code");
        assertThat(session.isInvalid())
                .as("a session created by the extension's own flow must not outlive it")
                .isTrue();
    }

    /**
     * The counterpart: this session belongs to the web app, and Spring migrated rather than replaced
     * it, so invalidating would sign the user out of the tab they were already working in.
     */
    @Test
    void aWebSessionAlreadySignedInAsTheSamePersonSurvives() throws Exception {
        givenRegisteredUser();
        givenPackagedState(CALLBACK, PrincipalFingerprint.of(googleLogin(EMAIL)));
        MockHttpSession session = new MockHttpSession();
        request.setSession(session);

        handler.onAuthenticationSuccess(request, response, googleLogin(EMAIL));

        assertThat(session.isInvalid())
                .as("signing in to the extension must not sign the same user out of the web app")
                .isFalse();
    }

    /**
     * Worse than a sign-out: leaving this session alone would leave the web app in that browser
     * silently signed in as whoever just used the extension.
     */
    @Test
    void aWebSessionSignedInAsSomebodyElseIsEnded() throws Exception {
        givenRegisteredUser();
        givenPackagedState(CALLBACK, PrincipalFingerprint.of(googleLogin("someone.else@example.com")));
        MockHttpSession session = new MockHttpSession();
        request.setSession(session);

        handler.onAuthenticationSuccess(request, response, googleLogin(EMAIL));

        assertThat(session.isInvalid()).isTrue();
    }

    /**
     * The same person is one principal whichever provider signed them in, so a GitHub web session
     * and a Google extension sign-in must not read as two people and cost the user their web app.
     */
    @Test
    void theSamePersonComparesEqualAcrossProviders() throws Exception {
        givenRegisteredUser();
        var authorities = List.of(new SimpleGrantedAuthority("OAUTH2_USER"));
        Authentication viaGithub = new OAuth2AuthenticationToken(
                new DefaultOAuth2User(
                        authorities,
                        Map.of("email", EMAIL, "email_verified", true, "login", "a-github-handle"),
                        "login"),
                authorities,
                "github");
        givenPackagedState(CALLBACK, PrincipalFingerprint.of(viaGithub));
        MockHttpSession session = new MockHttpSession();
        request.setSession(session);

        handler.onAuthenticationSuccess(request, response, googleLogin(EMAIL));

        assertThat(session.isInvalid())
                .as("getName() differs between providers; the address is what identifies the user")
                .isFalse();
    }

    /**
     * Accounts resolve case-insensitively (findFirstByEmailIgnoreCaseOrderByIdAsc), so two spellings
     * of one address are one account everywhere else. If the comparison here disagreed, a provider
     * that capitalises differently from the one the web session used would cost the user that
     * session for no reason.
     */
    @Test
    void theSamePersonComparesEqualDespiteAddressCasing() throws Exception {
        givenRegisteredUser();
        givenPackagedState(CALLBACK, PrincipalFingerprint.of(googleLogin("Signer@Example.com")));
        MockHttpSession session = new MockHttpSession();
        request.setSession(session);

        handler.onAuthenticationSuccess(request, response, googleLogin(EMAIL));

        assertThat(session.isInvalid()).isFalse();
    }

    /**
     * The flow borrowed the browser's session whether or not it ended in a code, so a refusal must
     * not leave an authenticated session behind — that silent web-app login is the thing the whole
     * session rule exists to prevent.
     */
    @Test
    void aBorrowedSessionIsEndedEvenWhenNoCodeIsIssued() throws Exception {
        when(authService.processOAuth2Login(any())).thenReturn(null);
        givenPackagedState(CALLBACK, null);
        MockHttpSession session = new MockHttpSession();
        request.setSession(session);

        handler.onAuthenticationSuccess(request, response, googleLogin(EMAIL));

        assertThat(response.getRedirectedUrl()).isEqualTo(APP_PATH);
        assertThat(session.isInvalid()).isTrue();
    }

    /** The state passes through the identity provider, which has no business reading it. */
    @Test
    void theCarriedPriorPrincipalIsNotTheAddressItself() {
        String state = RedirectStateCodec.encode(new StateWithRedirectURI(
                "csrf", null, CALLBACK, CHALLENGE, PrincipalFingerprint.of(googleLogin(EMAIL))));

        assertThat(new String(Base64Url.decode(state.substring(RedirectStateCodec.MARKER.length()))))
                .doesNotContain(EMAIL);
    }

    @Test
    void anOrdinaryWebLoginNeverMintsACode() throws Exception {
        request.setParameter("state", RedirectStateCodec.encode(new StateWithRedirectURI("csrf", "/dashboard")));

        handler.onAuthenticationSuccess(request, response, googleLogin(EMAIL));

        verify(clientAuthCodeService, never()).mint(any(), anyString());
    }
}
