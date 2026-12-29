package com.streamvessel.be.service;

import static com.streamvessel.be.TestHosts.HTTPS_APP_STREAMVESSEL_TEST;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.streamvessel.be.service.storage.CorsRule;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StorageGateway;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Captor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

/**
 * Two concerns:
 * <ul>
 *   <li><b>What rule gets written / recognised</b> — the bucket rule must allow every origin the web
 *       app is served from (from configuration, never the caller's header), so the browser keeps
 *       direct S3 access across the app.* cutover.</li>
 *   <li><b>How failures are classified</b> — only a provider without a CORS API (HTTP 501) is a
 *       non-event; permission/network failures surface as {@link CorsStatus#FAILED} rather than a
 *       false "configured".</li>
 * </ul>
 */
@ExtendWith(MockitoExtension.class)
class CorsServiceTest {

    private static final String BUCKET = "bucket";
    private static final String LEGACY_ORIGIN = "https://streamvessel.test";
    private static final String APP_ORIGIN = HTTPS_APP_STREAMVESSEL_TEST;
    private static final List<String> CONFIGURED_ORIGINS = List.of(LEGACY_ORIGIN, APP_ORIGIN);

    @Mock
    private StorageGateway gateway;

    @Captor
    private ArgumentCaptor<List<CorsRule>> rulesCaptor;

    private CorsService corsService;

    @BeforeEach
    void setUp() {
        corsService = new CorsService(CONFIGURED_ORIGINS);
    }

    // --- construction --------------------------------------------------------

    /** An empty origin list would write an AllowedOrigins-less rule into every bucket — refuse to boot. */
    @Test
    void construction_withNoConfiguredOrigins_failsFast() {
        assertThatThrownBy(() -> new CorsService(List.of()))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("app.web-app.origins");
    }

    @Test
    void construction_withOnlyBlankOrigins_failsFast() {
        assertThatThrownBy(() -> new CorsService(List.of("", "  "))).isInstanceOf(IllegalStateException.class);
    }

    // --- setCors: what rule gets written -------------------------------------

    @Test
    void setCors_onABucketWithNoRules_writesEveryConfiguredOrigin() {
        when(gateway.getCorsRules(BUCKET)).thenReturn(null);

        assertThat(corsService.setCors(gateway, BUCKET, LEGACY_ORIGIN).status()).isEqualTo(CorsStatus.CONFIGURED);

        assertThat(writtenRules()).singleElement().satisfies(rule -> {
            assertThat(rule.getAllowedOrigins()).containsExactly(LEGACY_ORIGIN, APP_ORIGIN);
            assertThat(rule.getAllowedMethods()).contains("GET", "PUT", "POST", "DELETE", "HEAD");
            assertThat(rule.getAllowedHeaders()).containsExactly("*");
        });
    }

    /** The cutover guarantee: a user still on the old domain gets the new domain allowed too. */
    @Test
    void setCors_calledFromTheLegacyDomain_alsoAllowsTheNewAppDomain() {
        when(gateway.getCorsRules(BUCKET)).thenReturn(null);

        corsService.setCors(gateway, BUCKET, LEGACY_ORIGIN);

        assertThat(writtenRules().getFirst().getAllowedOrigins()).contains(APP_ORIGIN);
    }

    /**
     * The rule is the configured list regardless of who called — the caller's Origin header is
     * never persisted into the user's bucket policy. A non-browser client can't inject an origin.
     */
    @Test
    void setCors_ignoresTheCallerOrigin_andWritesOnlyTheConfiguredOnes() {
        when(gateway.getCorsRules(BUCKET)).thenReturn(null);

        corsService.setCors(gateway, BUCKET, "https://attacker.example");

        assertThat(writtenRules().getFirst().getAllowedOrigins())
                .containsExactly(LEGACY_ORIGIN, APP_ORIGIN)
                .doesNotContain("https://attacker.example");
    }

    /** Buckets configured by the old code carry our rule id with a single origin — upgrade in place. */
    @Test
    void setCors_onABucketConfiguredByTheOldSingleOriginCode_upgradesTheRuleInPlace() {
        CorsRule stale = new CorsRule(
                "SP_CORS_RULE", List.of("GET"), List.of("*"), List.of(), new ArrayList<>(List.of(LEGACY_ORIGIN)));
        when(gateway.getCorsRules(BUCKET))
                .thenReturn(new ArrayList<>(List.of(stale)))
                .thenReturn(List.of(ourRuleExposing(List.of("ETag"))));

        corsService.setCors(gateway, BUCKET, LEGACY_ORIGIN);

        assertThat(writtenRules())
                .singleElement()
                .satisfies(rule -> assertThat(rule.getAllowedOrigins()).containsExactly(LEGACY_ORIGIN, APP_ORIGIN));
    }

    /** Re-applying over our own rule must widen it in place, never add a second SP rule. */
    @Test
    void setCors_appliedAgainOverItsOwnRule_doesNotAccumulateRules() {
        CorsRule existing = new CorsRule(
                "SP_CORS_RULE",
                List.of("GET", "PUT", "POST", "DELETE", "HEAD"),
                List.of("*"),
                List.of(),
                new ArrayList<>(List.of(LEGACY_ORIGIN, APP_ORIGIN)));
        when(gateway.getCorsRules(BUCKET))
                .thenReturn(new ArrayList<>(List.of(existing)))
                .thenReturn(List.of(ourRuleExposing(List.of("ETag"))));

        corsService.setCors(gateway, BUCKET, APP_ORIGIN);

        assertThat(writtenRules())
                .singleElement()
                .satisfies(rule -> assertThat(rule.getAllowedOrigins()).containsExactly(LEGACY_ORIGIN, APP_ORIGIN));
    }

    @Test
    void setCors_leavesRulesTheUserOwnsAlone() {
        CorsRule foreign =
                new CorsRule("their-rule", List.of("GET"), List.of("*"), List.of(), List.of("https://example.com"));
        when(gateway.getCorsRules(BUCKET)).thenReturn(new ArrayList<>(List.of(foreign)));

        corsService.setCors(gateway, BUCKET, APP_ORIGIN);

        assertThat(writtenRules()).hasSize(2).contains(foreign);
    }

    @Test
    void setCors_withoutABrowserOrigin_isSkippedAndWritesNothing() {
        assertThat(corsService.setCors(gateway, BUCKET, null).status()).isEqualTo(CorsStatus.SKIPPED);

        verifyNoInteractions(gateway);
    }

    /** Browser multipart reads each part's ETag response header; a rule that doesn't expose it
     *  makes the upload impossible to complete. */
    @Test
    void setCors_writesTheETagExposedHeader() {
        when(gateway.getCorsRules(BUCKET)).thenReturn(null);

        corsService.setCors(gateway, BUCKET, APP_ORIGIN);

        assertThat(writtenRules().getFirst().getExposedHeaders()).contains("ETag");
    }

    /** The in-browser AVI player reads a ranged GET's Content-Range for the file's total size. */
    @Test
    void setCors_writesTheContentRangeExposedHeader() {
        when(gateway.getCorsRules(BUCKET)).thenReturn(null);

        corsService.setCors(gateway, BUCKET, APP_ORIGIN);

        assertThat(writtenRules().getFirst().getExposedHeaders()).contains("Content-Range");
    }

    /** The version a browser's own write or delete made, for the web app to name it without a second call. */
    @Test
    void setCors_writesTheVersionExposedHeaders() {
        when(gateway.getCorsRules(BUCKET)).thenReturn(null);

        corsService.setCors(gateway, BUCKET, APP_ORIGIN);

        assertThat(writtenRules().getFirst().getExposedHeaders()).contains("x-amz-version-id", "x-amz-delete-marker");
    }

    /** A bucket set up before the version headers were exposed is still configured: only ETag is required. */
    @Test
    void checkCors_aRuleWithoutTheVersionHeadersIsStillConfigured() {
        when(gateway.getCorsRules(BUCKET))
                .thenReturn(List.of(ourRuleExposing(List.of("Access-Control-Allowed-Origin", "x-amz-acl", "ETag"))));

        assertThat(corsService.checkCors(gateway, BUCKET).status()).isEqualTo(CorsStatus.CONFIGURED);
    }

    // --- setCors: the write must actually stick -------------------------------

    /** A provider can accept PutBucketCors and silently drop ExposeHeaders. Nothing downstream
     *  would notice: checkCors would report NOT_CONFIGURED on every later call and the front end
     *  would re-apply forever, each time believing it had just succeeded. */
    @Test
    void setCors_whenTheProviderDropsTheExposedHeaders_reportsFailed() {
        when(gateway.getCorsRules(BUCKET)).thenReturn(null).thenReturn(List.of(ourRuleExposing(List.of())));

        CorsOutcome outcome = corsService.setCors(gateway, BUCKET, APP_ORIGIN);

        assertThat(outcome.status()).isEqualTo(CorsStatus.FAILED);
        assertThat(outcome.error()).isEqualTo("ExposedHeadersNotPersisted");
    }

    @Test
    void setCors_whenTheExposedHeaderSurvives_reportsConfigured() {
        when(gateway.getCorsRules(BUCKET)).thenReturn(null).thenReturn(List.of(ourRuleExposing(List.of("ETag"))));

        assertThat(corsService.setCors(gateway, BUCKET, APP_ORIGIN).status()).isEqualTo(CorsStatus.CONFIGURED);
    }

    /**
     * Bucket configuration is eventually consistent, so the read-back can return the rule we just
     * replaced — which on every bucket configured before ETag was added carries our id and the old
     * header list. Failing there would break working connections during precisely the fleet-wide
     * re-apply that adding ETag triggers.
     */
    @Test
    void setCors_whenTheReadBackReturnsTheStalePreviousRule_staysConfigured() {
        when(gateway.getCorsRules(BUCKET))
                .thenReturn(null)
                .thenReturn(List.of(ourRuleExposing(List.of("Access-Control-Allowed-Origin", "x-amz-acl"))));

        assertThat(corsService.setCors(gateway, BUCKET, APP_ORIGIN).status()).isEqualTo(CorsStatus.CONFIGURED);
    }

    /** A read-back missing our rule entirely (or carrying a normalised id) is not evidence the
     *  header was dropped — deliberately CONFIGURED rather than a guess. */
    @Test
    void setCors_whenTheReadBackDoesNotContainOurRule_staysConfigured() {
        when(gateway.getCorsRules(BUCKET)).thenReturn(null).thenReturn(List.of());

        assertThat(corsService.setCors(gateway, BUCKET, APP_ORIGIN).status()).isEqualTo(CorsStatus.CONFIGURED);
    }

    /** Only a read-back that succeeds and shows the header gone is evidence. A credential with
     *  PutBucketCors but not GetBucketCors cannot verify, and the write itself returned success —
     *  failing there would break a connection that works. */
    @Test
    void setCors_whenTheReadBackCannotRun_staysConfigured() {
        when(gateway.getCorsRules(BUCKET)).thenReturn(null).thenThrow(accessDenied());

        assertThat(corsService.setCors(gateway, BUCKET, APP_ORIGIN).status()).isEqualTo(CorsStatus.CONFIGURED);
    }

    // --- setCors: failure classification -------------------------------------

    @Test
    void setCors_whenProviderHasNoCorsApi_reportsNotSupportedAndDoesNotWrite() {
        when(gateway.getCorsRules(BUCKET)).thenThrow(notImplemented());

        assertThat(corsService.setCors(gateway, BUCKET, APP_ORIGIN).status()).isEqualTo(CorsStatus.NOT_SUPPORTED);
        verify(gateway, never()).putCorsRules(any(), any());
    }

    @Test
    void setCors_whenAccessDenied_reportsFailedWithErrorCode() {
        when(gateway.getCorsRules(BUCKET)).thenThrow(accessDenied());

        CorsOutcome outcome = corsService.setCors(gateway, BUCKET, APP_ORIGIN);

        assertThat(outcome.status()).isEqualTo(CorsStatus.FAILED);
        assertThat(outcome.error()).isEqualTo("AccessDenied");
    }

    @Test
    void setCors_whenUnknownHost_reportsFailed() {
        when(gateway.getCorsRules(BUCKET)).thenThrow(unknownHost());

        CorsOutcome outcome = corsService.setCors(gateway, BUCKET, APP_ORIGIN);

        assertThat(outcome.status()).isEqualTo(CorsStatus.FAILED);
        assertThat(outcome.error()).isEqualTo("UnknownHost");
    }

    // --- checkCors -----------------------------------------------------------

    @Test
    void checkCors_whenTheRuleCoversEveryConfiguredOrigin_reportsConfigured() {
        CorsRule complete = new CorsRule(
                "SP_CORS_RULE",
                List.of("GET", "PUT", "POST", "DELETE", "HEAD"),
                List.of("*"),
                List.of("ETag"),
                List.of(LEGACY_ORIGIN, APP_ORIGIN));
        when(gateway.getCorsRules(BUCKET)).thenReturn(List.of(complete));

        assertThat(corsService.checkCors(gateway, BUCKET).status()).isEqualTo(CorsStatus.CONFIGURED);
    }

    /**
     * A bucket left on the legacy-only rule must report "not configured" so the front end
     * re-applies it — that is what migrates existing buckets ahead of the cutover.
     */
    @Test
    void checkCors_whenTheRuleMissesAConfiguredOrigin_reportsNotConfigured() {
        CorsRule legacyOnly = new CorsRule(
                "SP_CORS_RULE",
                List.of("GET", "PUT", "POST", "DELETE", "HEAD"),
                List.of("*"),
                List.of("ETag"),
                List.of(LEGACY_ORIGIN));
        when(gateway.getCorsRules(BUCKET)).thenReturn(List.of(legacyOnly));

        assertThat(corsService.checkCors(gateway, BUCKET).status()).isEqualTo(CorsStatus.NOT_CONFIGURED);
    }

    @Test
    void checkCors_whenTheRuleDoesNotExposeETag_reportsNotConfigured() {
        CorsRule noETag = new CorsRule(
                "SP_CORS_RULE",
                List.of("GET", "PUT", "POST", "DELETE", "HEAD"),
                List.of("*"),
                List.of("x-amz-acl"),
                List.of(LEGACY_ORIGIN, APP_ORIGIN));
        when(gateway.getCorsRules(BUCKET)).thenReturn(List.of(noETag));

        assertThat(corsService.checkCors(gateway, BUCKET).status()).isEqualTo(CorsStatus.NOT_CONFIGURED);
    }

    /** Providers may normalise header case on round-trip; the check must not depend on it. */
    @Test
    void checkCors_whenTheRuleExposesETagInAnotherCase_reportsConfigured() {
        CorsRule lowercase = new CorsRule(
                "SP_CORS_RULE",
                List.of("GET", "PUT", "POST", "DELETE", "HEAD"),
                List.of("*"),
                List.of("etag"),
                List.of(LEGACY_ORIGIN, APP_ORIGIN));
        when(gateway.getCorsRules(BUCKET)).thenReturn(List.of(lowercase));

        assertThat(corsService.checkCors(gateway, BUCKET).status()).isEqualTo(CorsStatus.CONFIGURED);
    }

    /** The check must require only ETag, not the whole written list — the legacy
     *  "Access-Control-Allowed-Origin" entry is a misspelling and must never become load-bearing. */
    @Test
    void checkCors_whenTheRuleExposesOnlyETag_reportsConfigured() {
        CorsRule minimal = new CorsRule(
                "SP_CORS_RULE",
                List.of("GET", "PUT", "POST", "DELETE", "HEAD"),
                List.of("*"),
                List.of("ETag"),
                List.of(LEGACY_ORIGIN, APP_ORIGIN));
        when(gateway.getCorsRules(BUCKET)).thenReturn(List.of(minimal));

        assertThat(corsService.checkCors(gateway, BUCKET).status()).isEqualTo(CorsStatus.CONFIGURED);
    }

    @Test
    void checkCors_whenNoRules_reportsNotConfigured() {
        when(gateway.getCorsRules(BUCKET)).thenReturn(null);

        assertThat(corsService.checkCors(gateway, BUCKET).status()).isEqualTo(CorsStatus.NOT_CONFIGURED);
    }

    @Test
    void checkCors_whenProviderHasNoCorsApi_reportsNotSupported() {
        when(gateway.getCorsRules(BUCKET)).thenThrow(notImplemented());

        assertThat(corsService.checkCors(gateway, BUCKET).status()).isEqualTo(CorsStatus.NOT_SUPPORTED);
    }

    @Test
    void checkCors_whenNetworkError_reportsFailed() {
        // Regression: the old checkCorsStatus returned true (CORS configured ✓) for any client-side
        // error, hiding a transient network failure behind a false success. It must now surface.
        when(gateway.getCorsRules(BUCKET)).thenThrow(networkError());

        CorsOutcome outcome = corsService.checkCors(gateway, BUCKET);

        assertThat(outcome.status()).isEqualTo(CorsStatus.FAILED);
        assertThat(outcome.status().isCorsEffective()).isFalse();
    }

    // --- helpers -------------------------------------------------------------

    private List<CorsRule> writtenRules() {
        verify(gateway).putCorsRules(eq(BUCKET), rulesCaptor.capture());
        return rulesCaptor.getValue();
    }

    private static CorsRule ourRuleExposing(List<String> exposedHeaders) {
        return new CorsRule(
                "SP_CORS_RULE",
                List.of("GET", "PUT", "POST", "DELETE", "HEAD"),
                List.of("*"),
                exposedHeaders,
                List.of(LEGACY_ORIGIN, APP_ORIGIN));
    }

    private static StorageException notImplemented() {
        return StorageException.service("NotImplemented", 501, "not implemented", null);
    }

    private static StorageException accessDenied() {
        return StorageException.service("AccessDenied", 403, "access denied", null);
    }

    private static StorageException unknownHost() {
        return StorageException.client(true, "unknown host", null);
    }

    private static StorageException networkError() {
        return StorageException.client(false, "connection reset", null);
    }
}
