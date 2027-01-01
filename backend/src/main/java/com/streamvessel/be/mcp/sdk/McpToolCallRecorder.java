package com.streamvessel.be.mcp.sdk;

import com.streamvessel.be.mcp.McpRateLimiter;
import com.streamvessel.be.mcp.McpToolException;
import com.streamvessel.be.mcp.ToolCaller;
import com.streamvessel.be.mcp.audit.AuditLogEntry;
import com.streamvessel.be.mcp.audit.AuditLogWriter;
import com.streamvessel.be.mcp.audit.AuditOutcome;
import com.streamvessel.be.mcp.transport.McpTokenAuthentication;
import com.streamvessel.be.mcp.transport.McpTokenCaller;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.Timer;
import io.modelcontextprotocol.server.McpServerFeatures.SyncToolSpecification;
import io.modelcontextprotocol.spec.McpSchema.CallToolRequest;
import io.modelcontextprotocol.spec.McpSchema.CallToolResult;
import java.util.Map;
import java.util.Objects;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import java.util.function.Supplier;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.config.BeanPostProcessor;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.stereotype.Component;

/**
 * Wraps every tool call with an audit row, a metric and a rate limit, all keyed by the
 * {@link ToolCaller}: the rate limit by its {@code rateLimitKey}, the audit row by its kind and token.
 *
 * A {@code BeanPostProcessor} over the tool specifications, the same seam
 * {@link McpStrictToolSchemas} uses — not a {@code Filter} bean, which Boot would register into the
 * application-wide chain, and not a second {@code McpSyncServerCustomizer}, which breaks startup.
 * See docs/design-notes/mcp-server.md.
 *
 * Under {@code type=SYNC} the handler body runs on the request thread, so the security context —
 * and with it the token — is populated here.
 *
 * Collaborators arrive as {@code ObjectProvider} and are resolved per call, never injected. A
 * {@code BeanPostProcessor} is built before most of the context, and anything it holds is created
 * that early too — early enough that Micrometer's binders have not run, which silently cost the
 * application every {@code jvm.*} metric. {@code ActuatorMetricsE2ETest} is what caught it.
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class McpToolCallRecorder implements BeanPostProcessor {

    private static final String RATE_LIMITED =
            "This token is making calls too quickly and this one was refused. Wait a few seconds "
                    + "and retry; repeating immediately will be refused again.";

    /** The audit columns' widths. Nothing bounds a tool argument, and an over-long one would fail
     *  the insert — losing the whole row for exactly the calls worth recording. */
    private static final int BUCKET_LENGTH = 255;

    private static final int KEY_LENGTH = 1024;
    private static final String COMPARE_OBJECTS = "compare_objects";

    private static final int TARGET_LENGTH = 1300;

    private final ObjectProvider<McpRateLimiter> rateLimiter;
    private final ObjectProvider<AuditLogWriter> auditLogWriter;
    private final ObjectProvider<MeterRegistry> meterRegistry;

    @Override
    public Object postProcessAfterInitialization(Object bean, String beanName) {
        return ToolSpecifications.map(bean, this::record);
    }

    /**
     * The same three controls for a call that never becomes a tool specification. A resource read
     * arrives on its own JSON-RPC method, so the {@code BeanPostProcessor} seam above never sees it
     * — and unwrapped it would have no ceiling, no metric and no audit row, which is exactly the
     * exemption a second entry point into the same storage must not be.
     *
     * A refusal throws rather than answering: this caller has no {@code CallToolResult} to put an
     * {@code isError} into, and the SDK turns the exception into a JSON-RPC error the client raises.
     *
     * @param arguments spelled as a tool's would be, so one audit row shape covers both paths
     */
    public <T> T recordedCall(String action, Map<String, Object> arguments, Supplier<T> call) {
        ToolCaller caller = caller();
        if (caller == null) {
            return call.get();
        }
        return recordedCall(caller, action, arguments, call);
    }

    /** {@link #recordedCall(String, Map, Supplier)} for a caller passed explicitly. */
    public <T> T recordedCall(ToolCaller caller, String action, Map<String, Object> arguments, Supplier<T> call) {
        CallToolRequest request = new CallToolRequest(action, arguments, null);
        McpRateLimiter limiter = rateLimiter.getObject();
        McpRateLimiter.Admission admission = limiter.tryAcquire(caller.rateLimitKey());
        if (!admission.granted()) {
            meter(caller, request, AuditOutcome.REFUSED, 0);
            if (admission == McpRateLimiter.Admission.REFUSED_FIRST) {
                audit(caller, request, AuditOutcome.REFUSED, 0);
            }
            throw new McpToolException(RATE_LIMITED);
        }
        long startedAt = System.nanoTime();
        AuditOutcome outcome = AuditOutcome.ERROR;
        try {
            T result = call.get();
            outcome = AuditOutcome.OK;
            return result;
        } finally {
            finish(caller, request, outcome, (int) TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - startedAt));
            limiter.release(caller.rateLimitKey());
        }
    }

    private SyncToolSpecification record(SyncToolSpecification spec) {
        var delegate = spec.callHandler();
        return new SyncToolSpecification(spec.tool(), (exchange, request) -> {
            ToolCaller caller = caller();
            if (caller == null) {
                // No token: the security chain refuses these long before here, so this is only the
                // unit tier calling a handler directly. Nothing to budget or attribute.
                return delegate.apply(exchange, request);
            }
            return recorded(caller, request, () -> delegate.apply(exchange, request));
        });
    }

    private CallToolResult recorded(ToolCaller caller, CallToolRequest request, Supplier<CallToolResult> call) {
        McpRateLimiter limiter = rateLimiter.getObject();
        McpRateLimiter.Admission admission = limiter.tryAcquire(caller.rateLimitKey());
        if (!admission.granted()) {
            meter(caller, request, AuditOutcome.REFUSED, 0);
            // The row, unlike the metric, is a write: a refused call holds no in-flight slot, so
            // one per attempt would be unbounded against the pool the ceiling protects.
            if (admission == McpRateLimiter.Admission.REFUSED_FIRST) {
                audit(caller, request, AuditOutcome.REFUSED, 0);
            }
            // Returned, not thrown. McpToolException becomes isError only inside Spring AI's own
            // callback, which is the delegate below — a throw here escapes as a transport error the
            // client raises rather than a tool result the model can read and act on.
            return CallToolResult.builder()
                    .addTextContent(RATE_LIMITED)
                    .isError(true)
                    .build();
        }
        long startedAt = System.nanoTime();
        AuditOutcome outcome = AuditOutcome.ERROR;
        try {
            CallToolResult result = call.get();
            outcome = Boolean.TRUE.equals(result.isError()) ? AuditOutcome.ERROR : AuditOutcome.OK;
            return result;
        } finally {
            // Recorded before the slot is handed back: the audit write takes a pooled connection,
            // and the in-flight cap exists to bound how many of those run at once.
            finish(caller, request, outcome, (int) TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - startedAt));
            limiter.release(caller.rateLimitKey());
        }
    }

    /**
     * The audit row and the metric. Neither may fail the call: the tool has already run, and a
     * bookkeeping failure reported as a tool error would tell the model a delete failed when it
     * did not.
     */
    private void finish(ToolCaller caller, CallToolRequest request, AuditOutcome outcome, int durationMs) {
        meter(caller, request, outcome, durationMs);
        audit(caller, request, outcome, durationMs);
    }

    /** Separately from the row: a metrics failure must not cost the audit someone answers for. */
    private void meter(ToolCaller caller, CallToolRequest request, AuditOutcome outcome, int durationMs) {
        try {
            Timer.builder("mcp.tool.calls")
                    .tag("tool", request.name())
                    .tag("outcome", outcome.name())
                    .tag(
                            "filePermissions",
                            String.join(" ", caller.filePermissions().oauthScopes()))
                    .register(meterRegistry.getObject())
                    .record(durationMs, TimeUnit.MILLISECONDS);
        } catch (RuntimeException e) {
            log.warn(
                    "MCP call could not be metered (callerKind={}, tokenId={}, tool={})",
                    caller.kind(),
                    caller.tokenId(),
                    request.name(),
                    e);
        }
    }

    private void audit(ToolCaller caller, CallToolRequest request, AuditOutcome outcome, int durationMs) {
        if (!caller.auditLogEnabled()) {
            return;
        }
        try {
            auditLogWriter.getObject().write(entry(caller, request, outcome, durationMs));
        } catch (RuntimeException e) {
            log.warn(
                    "MCP call could not be audited (callerKind={}, tokenId={}, tool={})",
                    caller.kind(),
                    caller.tokenId(),
                    request.name(),
                    e);
        }
    }

    private static AuditLogEntry entry(
            ToolCaller caller, CallToolRequest request, AuditOutcome outcome, int durationMs) {
        Map<String, Object> arguments = request.arguments() == null ? Map.of() : request.arguments();
        AuditLogEntry entry = new AuditLogEntry();
        entry.setUserId(caller.userId());
        entry.setCallerKind(caller.kind());
        entry.setTokenId(caller.tokenId());
        entry.setAction(request.name());
        entry.setConnectionId(uuid(arguments.get("connectionId")));
        entry.setBucket(fit(text(arguments, "bucket", "sourceBucket"), BUCKET_LENGTH));
        entry.setObjectKey(fit(text(arguments, "key", "sourceKey", "keyPrefix", "prefix"), KEY_LENGTH));
        entry.setTarget(fit(target(request.name(), arguments), TARGET_LENGTH));
        entry.setOutcome(outcome);
        entry.setDurationMs(durationMs);
        return entry;
    }

    /** A comparison's to side; else where a copy or move went; else the automation acted on, with
     *  its new {@code targetUrl} if given; else a new automation's {@code targetUrl}. Built from
     *  raw, unvalidated arguments. */
    private static String target(String action, Map<String, Object> arguments) {
        if (COMPARE_OBJECTS.equals(action)) {
            return comparedTo(arguments);
        }
        String bucket = text(arguments, "destinationBucket");
        String key = text(arguments, "destinationKey");
        if (bucket != null && key != null) {
            return bucket + "/" + key;
        }
        String automationId = text(arguments, "automationId");
        String targetUrl = text(arguments, "targetUrl");
        if (automationId == null) {
            return targetUrl;
        }
        return targetUrl == null ? "automation " + automationId : "automation " + automationId + " -> " + targetUrl;
    }

    /**
     * A comparison's to side as {@code toConnectionId/toBucket/toKey@toVersionId}, each part left
     * out of the call taken from the from side, as the tool takes it, so a version compared with
     * the current file still names that file. The from side's version, which no column holds, is
     * added as {@code (from @versionId)}.
     */
    private static String comparedTo(Map<String, Object> arguments) {
        String versionId = text(arguments, "toVersionId");
        String fromVersionId = text(arguments, "versionId");
        return Objects.requireNonNullElse(
                        text(arguments, "toConnectionId"), String.valueOf(arguments.get("connectionId")))
                + "/" + Objects.requireNonNullElse(text(arguments, "toBucket"), String.valueOf(arguments.get("bucket")))
                + "/" + Objects.requireNonNullElse(text(arguments, "toKey"), String.valueOf(arguments.get("key")))
                + (versionId == null ? "" : "@" + versionId)
                + (fromVersionId == null ? "" : " (from @" + fromVersionId + ")");
    }

    /** The first of {@code names} the call actually carried — tools spell the same thing
     *  differently, and a copy names its source where a read names its key. */
    private static String text(Map<String, Object> arguments, String... names) {
        for (String name : names) {
            if (arguments.get(name) instanceof String value && !value.isEmpty()) {
                return value;
            }
        }
        return null;
    }

    /** Truncated rather than dropped: a row saying what was touched, cut short, beats no row. */
    private static String fit(String value, int length) {
        return value == null || value.length() <= length ? value : value.substring(0, length);
    }

    private static UUID uuid(Object value) {
        try {
            return value instanceof String text ? UUID.fromString(text) : null;
        } catch (IllegalArgumentException e) {
            return null;
        }
    }

    /** The MCP token of this request; the transport's caller, read once at the tool's entry. */
    private static ToolCaller caller() {
        return SecurityContextHolder.getContext().getAuthentication() instanceof McpTokenAuthentication auth
                ? McpTokenCaller.of(auth)
                : null;
    }
}
