package com.streamvessel.be.service;

import com.streamvessel.be.email.EmailDeliveryException;
import com.streamvessel.be.repository.ConnectionReportRepository;
import com.streamvessel.be.repository.entity.ConnectionReportEntity;
import com.streamvessel.be.service.ConnectionReportValidator.ValidatedEnvelope;
import com.streamvessel.be.util.LogThrottle;
import com.streamvessel.be.util.OncePerWindow;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.slf4j.event.Level;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.stereotype.Service;
import tools.jackson.databind.JsonNode;

/**
 * Deliberately not {@code @Transactional}: the row must be committed before the notification is
 * attempted, so a provider outage cannot lose a report. {@code saveAndFlush} carries its own
 * {@code REQUIRES_NEW} (see the repository), which is what keeps the duplicate-insert catch working
 * even if a caller ever opens a transaction — a comment here could not.
 */
@Service
@Slf4j
@RequiredArgsConstructor
public class ConnectionReportService {

    private static final Duration WINDOW = Duration.ofHours(1);
    private static final Duration REFUSAL_LOG_INTERVAL = Duration.ofMinutes(1);
    private static final int CLIENT_IP_MAX_LENGTH = 45;

    private final ConnectionReportRepository repository;
    private final ConnectionReportValidator validator;
    private final ConnectionReportMailer mailer;
    private final ConnectionReportProperties properties;
    private final Clock clock;

    /** In memory on purpose: a restart sends one extra digest, which is harmless. */
    private final OncePerWindow digestWindow = new OncePerWindow(WINDOW);

    /**
     * Every refusal path here is reachable at whatever rate an attacker can send, so each gets its
     * own gate: one line a minute, the rest at DEBUG. A gate per condition, so a replay storm cannot
     * hide the first line of a different refusal.
     */
    private final LogThrottle duplicateLog = new LogThrottle(REFUSAL_LOG_INTERVAL);

    private final LogThrottle perIpRefusalLog = new LogThrottle(REFUSAL_LOG_INTERVAL);
    private final LogThrottle globalRefusalLog = new LogThrottle(REFUSAL_LOG_INTERVAL);
    private final LogThrottle noInboxLog = new LogThrottle(REFUSAL_LOG_INTERVAL);

    /**
     * @param body    the strictly decoded body that was parsed — stored verbatim, so the payload
     *                column can never disagree with the tree the validator cleared
     * @param rawBody the bytes as they arrived, which is what the attachment carries
     * @return the client's own reportId, echoed back — the reference the user was shown
     */
    public String submit(JsonNode root, String body, byte[] rawBody, String clientIp) {
        ValidatedEnvelope envelope = validator.validate(root);
        // Clamp exactly once, before anything reads or writes it: clientIp is caller-influenced
        // (RemoteIpValve trusts the forwarded-for header's value, not just its presence) and
        // client_ip is VARCHAR(45). Clamping only where it's persisted let the per-IP count query
        // and the stored row diverge onto different keys, so an over-length value never matched
        // its own prior rows and the per-IP ceiling never tripped for that caller.
        clientIp = clamp(clientIp);
        Instant now = clock.instant();
        Instant since = now.minus(WINDOW);

        // Before the ceilings: a duplicate means the client never saw our 202, and refusing a retry
        // over a response we lost is the worst available outcome.
        if (repository.existsByReportId(envelope.reportId())) {
            logDuplicate(envelope.rawReportId(), clientIp, now);
            return envelope.rawReportId();
        }

        if (repository.countByClientIpAndCreatedAtAfter(clientIp, since)
                >= properties.report().maxPerIpPerHour()) {
            perIpRefusalLog.log(
                    log, now, Level.INFO, "Connection report refused by the per-IP limit (ip={})", clientIp);
            throw new ReportRejectedException(429, "rate_limited");
        }

        long acceptedThisWindow = repository.countByCreatedAtAfter(since);
        if (acceptedThisWindow >= properties.report().maxPerHour()) {
            // Per-IP assumes an adversary who cannot rotate addresses; this one does not.
            globalRefusalLog.log(
                    log,
                    now,
                    Level.WARN,
                    "Connection report refused by the global limit (ip={}, window={})",
                    clientIp,
                    acceptedThisWindow);
            throw new ReportRejectedException(429, "rate_limited");
        }

        if (!store(envelope, body, clientIp, now)) {
            return envelope.rawReportId();
        }
        log.info(
                "Connection report stored (reportId={}, ip={}, bytes={})",
                envelope.rawReportId(),
                clientIp,
                rawBody.length);

        notify(envelope, root, rawBody, acceptedThisWindow, now);
        return envelope.rawReportId();
    }

    /** @return false if the row already existed — a concurrent retry lost the unique-index race. */
    private boolean store(ValidatedEnvelope envelope, String body, String clientIp, Instant now) {
        ConnectionReportEntity entity = new ConnectionReportEntity();
        entity.setReportId(envelope.reportId());
        entity.setSchemaVersion(envelope.schemaVersion());
        entity.setContactEmail(envelope.contactEmail());
        entity.setClientIp(clientIp); // already clamped in submit() — one clamp site, not two
        entity.setPayload(body); // the decoded string that was parsed, not a second decode
        entity.setCreatedAt(now);
        try {
            repository.saveAndFlush(entity);
            return true;
        } catch (DataIntegrityViolationException e) {
            // Only a genuine duplicate may become a 202; any other constraint failure must surface
            // rather than be reported as success.
            if (!repository.existsByReportId(envelope.reportId())) {
                throw e;
            }
            log.warn(
                    "Duplicate connection report lost the unique-index race (reportId={}, ip={})",
                    envelope.rawReportId(),
                    clientIp);
            return false;
        }
    }

    private static String clamp(String clientIp) {
        return clientIp.length() > CLIENT_IP_MAX_LENGTH ? clientIp.substring(0, CLIENT_IP_MAX_LENGTH) : clientIp;
    }

    private void notify(
            ValidatedEnvelope envelope, JsonNode root, byte[] rawBody, long acceptedThisWindow, Instant now) {
        if (!properties.hasInbox()) {
            // The row is the report; with nowhere to mail it, the table is where support reads it.
            noInboxLog.log(
                    log,
                    now,
                    Level.WARN,
                    "Connection report not mailed: app.support.inbox is unset (reportId={})",
                    envelope.rawReportId());
            return;
        }
        if (acceptedThisWindow >= properties.report().maxEmailsPerHour()) {
            suppress(acceptedThisWindow, now);
            return;
        }
        try {
            mailer.send(envelope, root, rawBody);
        } catch (EmailDeliveryException e) {
            // The row is committed, so a provider outage must not fail the request.
            log.warn("Connection report notification failed to send (reportId={})", envelope.rawReportId(), e);
        }
    }

    /**
     * Dedupe runs before the rate limits, so a replayed id is never throttled — and one WARN per
     * replay would be unbounded log growth plus noise in the very signal the WARN is there to
     * provide.
     */
    private void logDuplicate(String reportId, String clientIp, Instant now) {
        duplicateLog.log(
                log,
                now,
                Level.WARN,
                "Duplicate connection report, not stored again (reportId={}, ip={})",
                reportId,
                clientIp);
    }

    /**
     * Suppression alone would let an attacker hold the budget exhausted and silence every real
     * report; one digest per window cannot amplify and makes that visible to support.
     *
     * <p>The window advances only after the digest is actually sent, so one transient provider
     * failure cannot silence the whole window. The cost is that two concurrent suppressions can both
     * send one — the same harmless duplicate a restart already allows.
     */
    private void suppress(long acceptedThisWindow, Instant now) {
        log.warn("Connection report notification suppressed by the mail budget (window={})", acceptedThisWindow);
        Instant claimed = digestWindow.claim(now);
        if (claimed == null) {
            return;
        }
        try {
            mailer.sendSuppressionDigest(acceptedThisWindow);
            digestWindow.commit(claimed, now);
        } catch (EmailDeliveryException e) {
            // Its own catch: the per-report one names a reportId, which has nothing to do with this.
            log.warn("Connection report suppression digest failed to send (window={})", acceptedThisWindow, e);
        }
    }
}
