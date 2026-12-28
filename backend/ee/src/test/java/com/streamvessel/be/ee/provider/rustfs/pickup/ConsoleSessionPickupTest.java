package com.streamvessel.be.ee.provider.rustfs.pickup;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.reset;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import com.streamvessel.be.StreamVesselApplication;
import com.streamvessel.be.ee.provider.lookup.FederatedAccessCheck;
import com.streamvessel.be.ee.provider.lookup.FederatedAccessRevokedException;
import com.streamvessel.be.ee.provider.lookup.TradePermit;
import com.streamvessel.be.ee.provider.pickup.ConsoleSessionEndFilter;
import com.streamvessel.be.ee.provider.pickup.ConsoleSessionPickupController;
import com.streamvessel.be.ee.provider.pickup.PickupAttemptLimiter;
import com.streamvessel.be.ee.provider.pickup.PickupRefusedException;
import com.streamvessel.be.ee.provider.rustfs.lookup.RustFsLookup;
import com.streamvessel.be.ee.service.FederatedKeys;
import com.streamvessel.be.repository.S3ConnectionRepository;
import com.streamvessel.be.repository.entity.CredentialMode;
import com.streamvessel.be.security.UserSessionAuthentication;
import com.streamvessel.be.security.identity.UserIdentityService;
import com.streamvessel.be.util.MutableClock;
import com.streamvessel.be.util.Sha256;
import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.boot.web.servlet.FilterRegistrationBean;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.context.annotation.Primary;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.mock.web.MockHttpSession;
import org.springframework.security.test.web.servlet.setup.SecurityMockMvcConfigurers;
import org.springframework.security.web.context.HttpSessionSecurityContextRepository;
import org.springframework.test.annotation.DirtiesContext;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.context.aot.DisabledInAotMode;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.context.WebApplicationContext;
import org.springframework.web.util.UriComponentsBuilder;

/**
 * Sign-in from the console's session, through the security chain, with the provider's storage stubbed: each
 * refusal the issue lists, the new session id, the end at the console session's expiry, and logs
 * that never hold the session. {@code ConsoleSessionPickupIT} runs the storage half for real, on RustFS.
 */
@SpringBootTest(classes = StreamVesselApplication.class)
@ActiveProfiles({"server", "dedicated-install"})
@TestPropertySource(
        properties = {"provider.storage-endpoint=https://s3.provider.test", "app.front-end.app-path=/after-login"})
@Import(ConsoleSessionPickupTest.Clocks.class)
@DirtiesContext
@DisabledInAotMode
@ExtendWith(OutputCaptureExtension.class)
class ConsoleSessionPickupTest {

    private static final String CONSOLE_ORIGIN = "https://console.provider.test";
    private static final String AFTER_SIGN_IN = "/after-login";
    private static final String SIGN_IN_FAILED = "/login?error=sign_in_failed&signInError=";
    private static final String USERNAME = "pickup-carol";

    // Distinct values, so a log or a redirect holding any of them is caught.
    private static final String ACCESS_KEY_ID = "TEMPACCESSKEYID4PICKUP";
    private static final String SECRET_ACCESS_KEY = "temp-secret-access-key-never-logged";
    private static final String SESSION_TOKEN =
            TestRustFsSessionTokens.withClaims("{\"parent\":\"pickup-carol\",\"exp\":4102444800}");

    @TestConfiguration
    static class Clocks {
        @Bean
        @Primary
        MutableClock pickupClock() {
            return new MutableClock(Instant.now().truncatedTo(ChronoUnit.SECONDS));
        }
    }

    @Autowired
    private WebApplicationContext context;

    @Autowired
    private MutableClock clock;

    @Autowired
    private UserIdentityService identities;

    @Autowired
    private S3ConnectionRepository connections;

    @Autowired
    private FilterRegistrationBean<ConsoleSessionEndFilter> consoleSessionEnd;

    @MockitoBean
    private ConsoleAccountLookup accountLookup;

    @MockitoBean
    private RustFsLookup lookup;

    @MockitoBean
    private FederatedAccessCheck accessCheck;

    @MockitoBean
    private PickupAttemptLimiter limiter;

    @MockitoBean
    private FederatedKeys federatedKeys;

    private MockMvc mockMvc;

    @BeforeEach
    void setUp() {
        mockMvc = MockMvcBuilders.webAppContextSetup(context)
                .addFilter(consoleSessionEnd.getFilter())
                .apply(SecurityMockMvcConfigurers.springSecurity())
                .build();
        reset(accountLookup, lookup, accessCheck, limiter, federatedKeys);
        when(limiter.allow(anyString())).thenReturn(true);
        when(lookup.identityIssuer()).thenReturn("https://s3.provider.test");
        when(lookup.userNames()).thenReturn(java.util.Set.of(USERNAME, "stream-vessel"));
        when(accountLookup.accountOf(any())).thenReturn(account(USERNAME));
        when(accessCheck.check(USERNAME)).thenReturn(new TradePermit(USERNAME, List.of("readwrite")));
    }

    private static String account(String name) {
        return name;
    }

    /** A started sign-in: the pre-login session and the state the pickup page receives. */
    private record Started(MockHttpSession session, String state) {}

    private Started start() throws Exception {
        MvcResult result =
                mockMvc.perform(get(ConsoleSessionPickupController.START)).andReturn();
        assertThat(result.getResponse().getStatus()).isEqualTo(302);
        String location = result.getResponse().getRedirectedUrl();
        assertThat(location).startsWith("https://console.provider.test/stream-vessel/pickup.html#state=");
        return new Started(
                (MockHttpSession) result.getRequest().getSession(false), location.substring(location.indexOf('=') + 1));
    }

    private static Map<String, String> consoleSession(String state, Instant expiration) {
        return Map.of(
                "state", state,
                "accessKeyId", ACCESS_KEY_ID,
                "secretAccessKey", SECRET_ACCESS_KEY,
                "sessionToken", SESSION_TOKEN,
                "expiration", expiration.toString());
    }

    private static MockHttpServletRequestBuilder pickup(MockHttpSession session, Map<String, String> fields) {
        return pickup(session, fields, CONSOLE_ORIGIN);
    }

    private static MockHttpServletRequestBuilder pickup(
            MockHttpSession session, Map<String, String> fields, String origin) {
        var body = UriComponentsBuilder.newInstance();
        fields.forEach(body::queryParam);
        var request = post(ConsoleSessionPickupController.PICKUP)
                .header("Origin", origin)
                .contentType(MediaType.APPLICATION_FORM_URLENCODED)
                .content(body.build().encode().getQuery());
        return session == null ? request : request.session(session);
    }

    private MockHttpServletResponse pickUp(MockHttpServletRequestBuilder request) throws Exception {
        return mockMvc.perform(request).andReturn().getResponse();
    }

    private Instant inAnHour() {
        return clock.instant().plus(Duration.ofHours(1));
    }

    private static void assertRefused(MockHttpServletResponse response, String errorCode) {
        assertThat(response.getStatus()).isEqualTo(303);
        assertThat(response.getRedirectedUrl()).isEqualTo(SIGN_IN_FAILED + errorCode);
    }

    private static void assertSignedOut(MvcResult result) {
        var session = result.getRequest().getSession(false);
        assertThat(
                        session == null
                                ? null
                                : session.getAttribute(
                                        HttpSessionSecurityContextRepository.SPRING_SECURITY_CONTEXT_KEY))
                .isNull();
    }

    // A sibling host on the same domain can plant the pre-login session cookie; that id never signs in.
    @Test
    void theConsoleUserSignsInOnANewSessionIdAndReturnsToTheWebApp() throws Exception {
        Started started = start();
        String preLoginId = started.session().getId();

        MvcResult result = mockMvc.perform(pickup(started.session(), consoleSession(started.state(), inAnHour())))
                .andReturn();

        assertThat(result.getResponse().getStatus()).isEqualTo(303);
        assertThat(result.getResponse().getRedirectedUrl()).isEqualTo(AFTER_SIGN_IN);
        assertThat(result.getResponse().getHeader("Cache-Control")).contains("no-store");
        var signedIn = result.getRequest().getSession(false);
        assertThat(signedIn.getId()).isNotEqualTo(preLoginId);
        assertThat(started.session().isInvalid()).isTrue();
        var userId = identities
                .find("https://s3.provider.test", USERNAME)
                .orElseThrow()
                .getId();
        var securityContext = (org.springframework.security.core.context.SecurityContext)
                signedIn.getAttribute(HttpSessionSecurityContextRepository.SPRING_SECURITY_CONTEXT_KEY);
        assertThat(securityContext.getAuthentication())
                .isInstanceOfSatisfying(
                        UserSessionAuthentication.class,
                        auth -> assertThat(auth.getUserId()).isEqualTo(userId));
        assertThat(connections.findByUserIdAndCredentialModeAndIdentityIssuer(
                        userId, CredentialMode.FEDERATED, "https://s3.provider.test"))
                .isPresent();
    }

    @Test
    void theSignInStatusNamesTheConsoleSessionsFingerprint() throws Exception {
        Started started = start();
        MvcResult result = mockMvc.perform(pickup(started.session(), consoleSession(started.state(), inAnHour())))
                .andReturn();
        var signedIn = (MockHttpSession) result.getRequest().getSession(false);

        String status = mockMvc.perform(get("/auth").session(signedIn))
                .andReturn()
                .getResponse()
                .getContentAsString();

        // SHA-256 of ACCESS_KEY_ID, as the console watcher works it out in the browser.
        String expected = Sha256.hex(ACCESS_KEY_ID);
        assertThat(status).contains("\"status\":true").contains("\"consoleFingerprint\":\"" + expected + "\"");
        assertThat(status).doesNotContain(ACCESS_KEY_ID);
    }

    @Test
    void theSessionEndsWhenTheConsoleSessionDoes() throws Exception {
        Started started = start();
        Instant consoleEnd = clock.instant().plus(Duration.ofMinutes(30));
        MvcResult signedIn = mockMvc.perform(pickup(started.session(), consoleSession(started.state(), consoleEnd)))
                .andReturn();
        var session = (MockHttpSession) signedIn.getRequest().getSession(false);
        assertThat(session.getMaxInactiveInterval()).isEqualTo(30 * 60);

        assertThat(mockMvc.perform(get("/auth").session(session))
                        .andReturn()
                        .getResponse()
                        .getContentAsString())
                .contains("true");
        clock.advance(Duration.ofMinutes(30));
        MvcResult after = mockMvc.perform(get("/auth").session(session)).andReturn();

        assertThat(after.getResponse().getContentAsString()).contains("false");
        assertThat(session.isInvalid()).isTrue();
        // Forgotten by the filter itself: Spring Session JDBC tells no listener.
        verify(federatedKeys)
                .forget(identities
                        .find("https://s3.provider.test", USERNAME)
                        .orElseThrow()
                        .getId());
    }

    @Test
    void signingInAsSomeoneElseForgetsThePreviousUsersKeys() throws Exception {
        var previous = new MockHttpSession();
        UserSessionAuthentication.ofProviderIdentity(999_999L).bindTo(previous);
        MvcResult started = mockMvc.perform(
                        get(ConsoleSessionPickupController.START).session(previous))
                .andReturn();
        String location = started.getResponse().getRedirectedUrl();
        String state = location.substring(location.indexOf('=') + 1);

        MvcResult result = mockMvc.perform(pickup(previous, consoleSession(state, inAnHour())))
                .andReturn();

        assertThat(result.getResponse().getRedirectedUrl()).isEqualTo(AFTER_SIGN_IN);
        assertThat(previous.isInvalid()).isTrue();
        verify(federatedKeys).forget(999_999L);
    }

    @Test
    void aConsoleExpiryLaterThanTwelveHoursIsNotBelieved() throws Exception {
        Started started = start();
        MvcResult signedIn = mockMvc.perform(pickup(
                        started.session(),
                        consoleSession(started.state(), clock.instant().plus(Duration.ofDays(14)))))
                .andReturn();

        assertThat(signedIn.getRequest().getSession(false).getMaxInactiveInterval())
                .isEqualTo((int) Duration.ofHours(12).toSeconds());
        assertThat(signedIn.getRequest().getSession(false).getAttribute(ConsoleSessionEndFilter.ATTRIBUTE))
                .isEqualTo(clock.instant().plus(Duration.ofHours(12)).getEpochSecond());
    }

    // The page's expiry can be moved later; the one in the token the provider's storage verified cannot.
    @Test
    void theSessionEndsNoLaterThanTheExpiryInTheToken() throws Exception {
        Instant inToken = clock.instant().plus(Duration.ofMinutes(10));
        Started started = start();
        var fields = new java.util.HashMap<>(
                consoleSession(started.state(), clock.instant().plus(Duration.ofHours(11))));
        fields.put(
                "sessionToken",
                TestRustFsSessionTokens.withClaims(
                        "{\"parent\":\"pickup-carol\",\"exp\":" + inToken.getEpochSecond() + "}"));

        MvcResult signedIn = mockMvc.perform(pickup(started.session(), fields)).andReturn();

        assertThat(signedIn.getRequest().getSession(false).getAttribute(ConsoleSessionEndFilter.ATTRIBUTE))
                .isEqualTo(inToken.getEpochSecond());
    }

    @Test
    void anEndedConsoleSessionSendsTheUserToTheConsolesSignIn() throws Exception {
        Started started = start();
        var response = pickUp(pickup(started.session(), consoleSession(started.state(), clock.instant())));

        assertThat(response.getRedirectedUrl()).isEqualTo("https://console.provider.test/buckets");
    }

    @Test
    void keysWithoutASessionTokenAreRefused() throws Exception {
        Started started = start();
        var fields = new java.util.HashMap<>(consoleSession(started.state(), inAnHour()));
        fields.put("sessionToken", "");

        assertRefused(pickUp(pickup(started.session(), fields)), "NotAConsoleSession");
        verify(accountLookup, never()).accountOf(any());
    }

    @Test
    void keysNarrowedByAPolicyOfTheirOwnAreRefused() throws Exception {
        Started started = start();
        var fields = new java.util.HashMap<>(consoleSession(started.state(), inAnHour()));
        fields.put(
                "sessionToken",
                TestRustFsSessionTokens.withClaims(
                        "{\"parent\":\"pickup-carol\",\"exp\":4102444800,\"sessionPolicy\":\"e30\"}"));

        assertRefused(pickUp(pickup(started.session(), fields)), "NotAConsoleSession");
        assertThat(identities.find("https://s3.provider.test", USERNAME)).isEmpty();
    }

    @Test
    void streamVesselsOwnLookupSubjectIsRefused() throws Exception {
        when(accountLookup.accountOf(any())).thenReturn(account("stream-vessel"));
        Started started = start();

        assertRefused(
                pickUp(pickup(started.session(), consoleSession(started.state(), inAnHour()))), "NotAConsoleUser");
    }

    @Test
    void aMissingStateIsRefused() throws Exception {
        Started started = start();
        var fields = new java.util.HashMap<>(consoleSession("unused", inAnHour()));
        fields.remove("state");

        MvcResult result = mockMvc.perform(pickup(started.session(), fields)).andReturn();

        assertRefused(result.getResponse(), "SignInExpired");
        assertSignedOut(result);
        verify(accountLookup, never()).accountOf(any());
    }

    @Test
    void aBadFormStillUsesUpTheState() throws Exception {
        Started started = start();
        var fields = new java.util.HashMap<>(consoleSession(started.state(), inAnHour()));
        fields.remove("accessKeyId");
        assertRefused(pickUp(pickup(started.session(), fields)), "BadPickupRequest");

        assertRefused(pickUp(pickup(started.session(), consoleSession(started.state(), inAnHour()))), "SignInExpired");
    }

    @Test
    void anUnexpectedFailureIsStillARedirect() throws Exception {
        when(lookup.identityIssuer()).thenThrow(new IllegalStateException("database is down"));
        Started started = start();

        assertRefused(
                pickUp(pickup(started.session(), consoleSession(started.state(), inAnHour()))), "ProviderUnavailable");
    }

    @Test
    void aSignInThatWasNeverStartedIsRefused() throws Exception {
        MvcResult result = mockMvc.perform(pickup(null, consoleSession("made-up-state", inAnHour())))
                .andReturn();

        assertRefused(result.getResponse(), "SignInExpired");
        assertSignedOut(result);
        verify(accountLookup, never()).accountOf(any());
    }

    @Test
    void aWrongStateUsesUpTheStartedSignIn() throws Exception {
        Started started = start();
        var fields = consoleSession(started.state(), inAnHour());
        MockHttpSession preLogin = started.session();
        // A wrong guess removes the state, so the right one no longer works either.
        mockMvc.perform(pickup(preLogin, Map.of("state", "wrong")));
        MvcResult result = mockMvc.perform(pickup(preLogin, fields)).andReturn();

        assertRefused(result.getResponse(), "SignInExpired");
        assertSignedOut(result);
    }

    @Test
    void aStateUsedOnceCannotSignInAgain() throws Exception {
        Started started = start();
        var fields = consoleSession(started.state(), inAnHour());
        MvcResult first = mockMvc.perform(pickup(started.session(), fields)).andReturn();
        assertThat(first.getResponse().getRedirectedUrl()).isEqualTo(AFTER_SIGN_IN);

        MvcResult again = mockMvc.perform(
                        pickup((MockHttpSession) first.getRequest().getSession(false), fields))
                .andReturn();

        assertRefused(again.getResponse(), "SignInExpired");
    }

    @Test
    void anotherBrowserSessionsStateIsRefused() throws Exception {
        Started victim = start();
        Started attacker = start();

        MvcResult result = mockMvc.perform(pickup(victim.session(), consoleSession(attacker.state(), inAnHour())))
                .andReturn();

        assertRefused(result.getResponse(), "SignInExpired");
        assertSignedOut(result);
    }

    @Test
    void anExpiredStateIsRefused() throws Exception {
        Started started = start();
        clock.advance(Duration.ofMinutes(5));

        assertRefused(pickUp(pickup(started.session(), consoleSession(started.state(), inAnHour()))), "SignInExpired");
    }

    @Test
    void aWrongOriginIsRefused() throws Exception {
        Started started = start();

        MvcResult result = mockMvc.perform(pickup(
                        started.session(), consoleSession(started.state(), inAnHour()), "https://bucket.provider.test"))
                .andReturn();

        assertRefused(result.getResponse(), "WrongOrigin");
        assertSignedOut(result);
        verify(accountLookup, never()).accountOf(any());
    }

    @Test
    void aMissingOriginIsRefused() throws Exception {
        Started started = start();
        var request = post(ConsoleSessionPickupController.PICKUP)
                .session(started.session())
                .contentType(MediaType.APPLICATION_FORM_URLENCODED)
                .content("state=" + started.state());

        assertRefused(pickUp(request), "WrongOrigin");
    }

    @Test
    void theRootUserIsRefused() throws Exception {
        // The provider's storage lists no root user; the session names the root access key.
        when(accountLookup.accountOf(any())).thenReturn(account("storage-root"));
        Started started = start();

        MvcResult result = mockMvc.perform(pickup(started.session(), consoleSession(started.state(), inAnHour())))
                .andReturn();

        assertRefused(result.getResponse(), "NotAConsoleUser");
        assertSignedOut(result);
        assertThat(identities.find("https://s3.provider.test", "storage-root")).isEmpty();
    }

    @Test
    void aServiceAccountIsRefused() throws Exception {
        // The provider's storage lists users without their service accounts.
        when(accountLookup.accountOf(any())).thenReturn(account("svcacct-of-carol"));
        Started started = start();

        MvcResult result = mockMvc.perform(pickup(started.session(), consoleSession(started.state(), inAnHour())))
                .andReturn();

        assertRefused(result.getResponse(), "NotAConsoleUser");
        assertThat(identities.find("https://s3.provider.test", "svcacct-of-carol"))
                .isEmpty();
    }

    @Test
    void whatTheTradeCheckRefusesIsRefused() throws Exception {
        when(accessCheck.check(USERNAME))
                .thenThrow(new FederatedAccessRevokedException(
                        USERNAME, FederatedAccessRevokedException.Reason.USER_DISABLED));
        Started started = start();
        assertRefused(
                pickUp(pickup(started.session(), consoleSession(started.state(), inAnHour()))),
                "FederatedAccessRevoked");
    }

    @Test
    void aSessionTheProvidersStorageRefusesIsRefused() throws Exception {
        when(accountLookup.accountOf(any()))
                .thenThrow(new PickupRefusedException(
                        PickupRefusedException.Refusal.CONSOLE_SESSION_REFUSED,
                        "the provider's storage refused it with 403"));
        Started started = start();
        var response = pickUp(pickup(started.session(), consoleSession(started.state(), inAnHour())));

        // The console session has ended: back to the console's sign-in, whose next bucket click starts over.
        assertThat(response.getStatus()).isEqualTo(303);
        assertThat(response.getRedirectedUrl()).isEqualTo("https://console.provider.test/buckets");
    }

    @Test
    void theSessionIsTakenOnlyFromAPostBody() throws Exception {
        Started started = start();
        var inQuery = post(ConsoleSessionPickupController.PICKUP + "?state=" + started.state())
                .session(started.session())
                .header("Origin", CONSOLE_ORIGIN)
                .contentType(MediaType.APPLICATION_FORM_URLENCODED)
                .content("accessKeyId=x");
        assertRefused(pickUp(inQuery), "BadPickupRequest");

        assertThat(pickUp(get(ConsoleSessionPickupController.PICKUP).session(started.session()))
                        .getStatus())
                .isEqualTo(405);
    }

    @Test
    void aLargeBodyIsRefusedUnread() throws Exception {
        Started started = start();
        var request = pickup(started.session(), consoleSession(started.state(), inAnHour()))
                .content("sessionToken=" + "x".repeat(ConsoleSessionPickupController.MAX_BODY_BYTES));

        assertRefused(pickUp(request), "BadPickupRequest");
    }

    @Test
    void tooManyPickupsFromOneAddressAreRefused() throws Exception {
        Started started = start();
        when(limiter.allow(anyString())).thenReturn(false);

        assertRefused(
                pickUp(pickup(started.session(), consoleSession(started.state(), inAnHour()))), "TooManyAttempts");
        verify(accountLookup, never()).accountOf(any());
    }

    @Test
    void logsAndRedirectsNeverHoldTheSession(CapturedOutput output) throws Exception {
        Started accepted = start();
        var signedIn = pickUp(pickup(accepted.session(), consoleSession(accepted.state(), inAnHour())));
        Started wrongOrigin = start();
        var refusedOrigin = pickUp(pickup(
                wrongOrigin.session(),
                consoleSession(wrongOrigin.state(), inAnHour()),
                "https://bucket.provider.test"));
        when(accessCheck.check(USERNAME))
                .thenThrow(new FederatedAccessRevokedException(
                        USERNAME, FederatedAccessRevokedException.Reason.NO_POLICY));
        Started revoked = start();
        var refusedUser = pickUp(pickup(revoked.session(), consoleSession(revoked.state(), inAnHour())));

        assertThat(output.getAll()).contains("Console sign-in", USERNAME);
        for (String secret : List.of(ACCESS_KEY_ID, SECRET_ACCESS_KEY, SESSION_TOKEN, accepted.state())) {
            assertThat(output.getAll()).doesNotContain(secret);
            for (var response : List.of(signedIn, refusedOrigin, refusedUser)) {
                assertThat(response.getRedirectedUrl()).doesNotContain(secret);
                assertThat(response.getContentAsString()).doesNotContain(secret);
            }
        }
    }
}
