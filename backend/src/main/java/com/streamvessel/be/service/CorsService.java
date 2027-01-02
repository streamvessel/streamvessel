package com.streamvessel.be.service;

import com.streamvessel.be.service.storage.CorsRule;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StorageGateway;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

@Service
public class CorsService {

    private static final String CORS_RULE_ID = "SP_CORS_RULE";
    private static final List<String> ALLOWED_METHODS = List.of("GET", "PUT", "POST", "DELETE", "HEAD");
    private static final List<String> ALLOWED_HEADERS = List.of("*");
    /** Content-Range is read by the in-browser AVI/WMV player, which streams a file with ranged GETs
     *  and needs each answer's total size. x-amz-version-id and x-amz-delete-marker name the version
     *  a browser's own write or delete made. None of them is required: a rule without them serves
     *  everything else, so a bucket set up before they were added is not out of date. */
    private static final List<String> EXPOSED_HEADERS = List.of(
            "Access-Control-Allowed-Origin",
            "x-amz-acl",
            "ETag",
            "Content-Range",
            "x-amz-version-id",
            "x-amz-delete-marker");

    /** The one exposed header the browser genuinely needs: a multipart upload reads each part's ETag
     *  to complete. Checked on its own, case-insensitively, so the check never depends on a provider
     *  echoing header case verbatim nor on the legacy misspelled entry above. */
    private static final String REQUIRED_EXPOSED_HEADER = "ETag";

    /** The origins a browser may reach the user's buckets from — the domains the web app is served
     *  from. Configured ({@code app.web-app.origins}), never taken from the request: the caller's
     *  Origin header does not get to decide what is written into someone's bucket policy, and a
     *  fixed list keeps both domains present through the app.* cutover. */
    private final List<String> allowedOrigins;

    public CorsService(@Value("${app.web-app.origins}") List<String> allowedOrigins) {
        List<String> origins = allowedOrigins.stream()
                .filter(o -> o != null && !o.isBlank())
                .map(String::trim)
                .toList();
        if (origins.isEmpty()) {
            // Booting with no origins would silently write an empty AllowedOrigins into every
            // bucket (rejected by S3, swallowed here) while persisting corsAllowed=true. Fail loud.
            throw new IllegalStateException(
                    "app.web-app.origins must list at least one web-app origin (set APP_WEBAPP_ORIGINS, "
                            + "e.g. https://files.example.com) — otherwise bucket CORS allows none.");
        }
        this.allowedOrigins = origins;
    }

    /**
     * Writes the browser-upload CORS rule (the configured {@link #allowedOrigins}) onto {@code bucket},
     * returning the per-bucket outcome. Only a provider without a CORS API (HTTP 501) is a non-event —
     * it accepts all origins by default. Every other failure surfaces as {@link CorsStatus#FAILED} so a
     * caller (and ultimately the user) can see that browser uploads to this bucket may be blocked.
     */
    public CorsOutcome setCors(StorageGateway gw, String bucket, String origin) {
        if (origin == null || origin.isBlank()) {
            // No browser origin ⇒ non-browser caller; don't touch the bucket's CORS policy.
            return CorsOutcome.of(bucket, CorsStatus.SKIPPED);
        }
        try {
            List<CorsRule> rules = gw.getCorsRules(bucket);
            rules = rules == null ? new ArrayList<>() : new ArrayList<>(rules);
            // Rewrite our rule from scratch so it always carries exactly the configured origins —
            // widening in place across both domains, never accumulating a rule per caller.
            rules.removeIf(rule -> CORS_RULE_ID.equals(rule.getId()));
            rules.add(buildRule());
            gw.putCorsRules(bucket, rules);
            return verifyExposedHeaderSurvived(gw, bucket);
        } catch (StorageException e) {
            return classifyFailure(bucket, e);
        }
    }

    /**
     * Reports whether {@code bucket} already allows browser access for all configured origins.
     * {@link CorsStatus#NOT_CONFIGURED} means no rule covers the full set (a pre-cutover single-origin
     * rule reports this, so the front end re-applies it); {@link CorsStatus#NOT_SUPPORTED} means the
     * provider has no CORS API (allows all origins by default); {@link CorsStatus#FAILED} means the
     * check itself could not complete (permission/network) — not a false "configured".
     */
    public CorsOutcome checkCors(StorageGateway gw, String bucket) {
        try {
            List<CorsRule> rules = gw.getCorsRules(bucket);
            if (rules == null) {
                return CorsOutcome.of(bucket, CorsStatus.NOT_CONFIGURED);
            }
            boolean configured = rules.stream()
                    .anyMatch(rule -> covers(rule.getAllowedOrigins(), allowedOrigins)
                            && covers(rule.getAllowedMethods(), ALLOWED_METHODS)
                            && covers(rule.getAllowedHeaders(), ALLOWED_HEADERS)
                            && exposes(rule.getExposedHeaders(), REQUIRED_EXPOSED_HEADER));
            return CorsOutcome.of(bucket, configured ? CorsStatus.CONFIGURED : CorsStatus.NOT_CONFIGURED);
        } catch (StorageException e) {
            return classifyFailure(bucket, e);
        }
    }

    /**
     * A provider can accept the write and silently drop {@code ExposeHeaders} entirely. Nothing would
     * notice: {@code checkCors} would report NOT_CONFIGURED on every later call and the front end
     * would re-apply forever, each time believing it had just succeeded. Reported once, here.
     *
     * <p>Two deliberate limits on what counts as evidence, both erring toward CONFIGURED:
     *
     * <ul>
     * <li>A read-back that <em>throws</em> proves nothing — the write itself returned success, and a
     * credential with PutBucketCors but not GetBucketCors is not a dropped header.
     * <li>Only an <em>absent or empty</em> {@code ExposeHeaders} counts, never merely one lacking
     * {@code ETag}. Bucket configuration is eventually consistent, so a read-back can return the
     * rule we just replaced — and until this change shipped that rule carried
     * {@code [Access-Control-Allowed-Origin, x-amz-acl]}, our own id, and no ETag. Treating that as
     * a failure would fail working connections during exactly the fleet-wide re-apply that adding
     * ETag to the rule triggers, and via saveConnection it would persist {@code corsAllowed=false}
     * with nothing to flip it back.
     * </ul>
     *
     * <p>The gap that leaves — a provider that persists some exposed headers but strips only ETag —
     * is indistinguishable from a stale read without a second round trip, and reads the same as the
     * behaviour before this check existed.
     */
    private static CorsOutcome verifyExposedHeaderSurvived(StorageGateway gw, String bucket) {
        List<CorsRule> written;
        try {
            written = gw.getCorsRules(bucket);
        } catch (StorageException e) {
            return CorsOutcome.of(bucket, CorsStatus.CONFIGURED);
        }
        boolean dropped = written != null
                && written.stream()
                        .filter(rule -> CORS_RULE_ID.equals(rule.getId()))
                        .anyMatch(rule -> rule.getExposedHeaders() == null
                                || rule.getExposedHeaders().isEmpty());
        return dropped
                ? CorsOutcome.failed(bucket, "ExposedHeadersNotPersisted")
                : CorsOutcome.of(bucket, CorsStatus.CONFIGURED);
    }

    /** A 501 provider is a non-event (allows all origins by default); anything else is a real failure. */
    private static CorsOutcome classifyFailure(String bucket, StorageException e) {
        if (e.isNotImplemented()) {
            return CorsOutcome.of(bucket, CorsStatus.NOT_SUPPORTED);
        }
        return CorsOutcome.failed(bucket, reason(e), e.providerError());
    }

    /** A short, stable reason code for a genuine failure: the provider error code, or the cause. */
    private static String reason(StorageException e) {
        if (e.getKind() == StorageException.Kind.SERVICE && e.getErrorCode() != null) {
            return e.getErrorCode();
        }
        if (e.isUnknownHost()) {
            return "UnknownHost";
        }
        return e.getMessage();
    }

    private CorsRule buildRule() {
        CorsRule rule = new CorsRule();
        rule.setId(CORS_RULE_ID);
        rule.setAllowedMethods(ALLOWED_METHODS);
        rule.setAllowedHeaders(ALLOWED_HEADERS);
        rule.setExposedHeaders(EXPOSED_HEADERS);
        rule.setAllowedOrigins(allowedOrigins);
        return rule;
    }

    private static boolean covers(List<String> actual, List<String> required) {
        return actual != null && new HashSet<>(actual).containsAll(required);
    }

    private static boolean exposes(List<String> actual, String required) {
        return actual != null && actual.stream().anyMatch(required::equalsIgnoreCase);
    }
}
