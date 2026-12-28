package com.streamvessel.be.ingest;

import java.time.Duration;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.boot.context.properties.bind.DefaultValue;

/**
 * Log ingest settings. Defaults live here and nowhere else. The per-agent limits are ceilings: an
 * agent's own {@link IngestLimits} can lower them, never raise them.
 *
 * @param enabled               whether /ingest/** and /api/ingest/agents answer at all; off is 404
 * @param uploadsPerMinute      presigned uploads (slots included) one instance may mint per minute
 * @param maxSlots              unexpired offline slots one instance may hold
 * @param leaseCallsPerMinute   /ingest/leases calls one instance may make per minute
 * @param maxInstances          instance names one agent may report
 * @param tokenFailuresPerWindow failed token requests per (client id, source IP) per window
 * @param tokenSuccessesPerWindow successful token requests per client id per window
 * @param tokenWindow           the window both token limits count over
 */
@ConfigurationProperties(prefix = "app.ingest")
public record IngestProperties(
        @DefaultValue("false") boolean enabled,
        @DefaultValue("120") int uploadsPerMinute,
        @DefaultValue("8") int maxSlots,
        @DefaultValue("6") int leaseCallsPerMinute,
        @DefaultValue("50") int maxInstances,
        @DefaultValue("10") int tokenFailuresPerWindow,
        @DefaultValue("600") int tokenSuccessesPerWindow,
        @DefaultValue("5m") Duration tokenWindow) {

    public static final Duration TOKEN_LIFETIME = Duration.ofSeconds(900);
    public static final Duration UPLOAD_URL_LIFETIME = Duration.ofMinutes(5);
    public static final Duration SLOT_LIFETIME = Duration.ofHours(1);
}
