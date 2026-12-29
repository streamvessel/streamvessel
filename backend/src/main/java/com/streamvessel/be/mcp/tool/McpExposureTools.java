package com.streamvessel.be.mcp.tool;

import com.streamvessel.be.controller.dto.BucketExposureDto;
import com.streamvessel.be.feature.ConditionalOnSwitch;
import com.streamvessel.be.feature.FeatureSwitch;
import com.streamvessel.be.mcp.McpCallContext;
import com.streamvessel.be.mcp.McpStorageErrors;
import com.streamvessel.be.mcp.McpToolException;
import com.streamvessel.be.mcp.ToolCaller;
import com.streamvessel.be.mcp.dto.McpBucketExposure;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.service.BucketExposureService;
import com.streamvessel.be.service.ConnectorGuard;
import com.streamvessel.be.service.account.S3ConnectionService;
import com.streamvessel.be.service.share.ConnectionShareService;
import com.streamvessel.be.service.share.Grant;
import com.streamvessel.be.service.storage.FileOperation;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import lombok.RequiredArgsConstructor;
import org.springframework.ai.mcp.annotation.McpTool;
import org.springframework.ai.mcp.annotation.McpToolParam;
import org.springframework.stereotype.Component;

/**
 * The Maintenance page's exposure check, over MCP. {@code BucketExposureService} does the probing
 * — two unsigned requests answering what a stranger with no credentials could read from a bucket —
 * this class only resolves the connection and shapes the answer for a model.
 *
 * Owner-only, deliberately not {@link McpCallContext#authorize}. Every other
 * tool here resolves through {@code ConnectionShareService#resolveAccess}, which also serves a
 * connection shared with the caller. This one asks for the connection row instead
 * ({@code S3ConnectionService#getConnection(userId, connectionId)}) — the same shape
 * {@code AuthService#getConnection} gives the REST endpoint ({@code
 * S3Controller#checkBucketExposure}), without going through {@code AuthService} itself, whose
 * {@code getUser()} reads session/OAuth2 authentication and does not resolve an MCP bearer token.
 * A connection merely shared with the caller is not theirs to probe, and answers the same
 * not-found a wrong id would — never a 403, which would itself confirm the connection exists. See
 * {@code docs/design-notes/mcp-server.md}'s "Owner-only operations stay owner-only…" rule.
 */
@Component
@ConditionalOnSwitch(FeatureSwitch.MAINTENANCE)
@RequiredArgsConstructor
public class McpExposureTools {

    private static final String PUBLIC = "public";
    private static final String PRIVATE = "private";
    private static final String UNKNOWN = "unknown";

    /** Plain-language text for a reason code, in the vocabulary the web app's Maintenance page uses
     *  for the same reasons (REASON_TEXT in the web app's bucket-exposure.component.ts). These are the
     *  only reasons the server-side probe can produce — "blocked" and "unsupported" are reasons
     *  only a browser-side probe reaches. */
    private static final Map<String, String> REASON_TEXT = Map.of(
            "unaddressable", "could not tell where to ask",
            "empty", "nothing in the bucket to check",
            "timeout", "no answer in 5 seconds",
            "network", "the host did not answer",
            "inconclusive", "something answered, but not clearly this bucket",
            "status", "the bucket answered something unexpected");

    private final McpCallContext callContext;
    private final S3ConnectionService s3ConnectionService;
    private final BucketExposureService bucketExposureService;

    @McpTool(
            name = "check_bucket_exposure",
            description = "Probes one bucket the way an anonymous stranger would: an unsigned "
                    + "listing request and an unsigned read of one object already on it, no "
                    + "credentials of any kind. Each reading comes back public, private or unknown "
                    + "- unknown means the probe could not get a confident answer, never treat it "
                    + "as safe. This changes nothing about the bucket, the connection or any Stream "
                    + "Vessel state, but it does send one request per reading to the bucket's own "
                    + "host on the caller's behalf. Owner-only: works only for a connection this "
                    + "account created itself, never one shared with it - a shared connection's id "
                    + "answers the same not-found a wrong id would. S3 connections only.",
            annotations =
                    @McpTool.McpAnnotations(
                            title = "Check if a bucket is public",
                            readOnlyHint = true,
                            destructiveHint = false,
                            openWorldHint = false))
    public McpBucketExposure checkBucketExposure(
            @McpToolParam(description = "Connection id from list_connections.") UUID connectionId,
            @McpToolParam(description = "Bucket name.") String bucket) {
        return checkBucketExposure(callContext.caller(), connectionId, bucket);
    }

    /** {@link #checkBucketExposure} for a caller passed explicitly. */
    public McpBucketExposure checkBucketExposure(ToolCaller caller, UUID connectionId, String bucket) {
        Long userId = callContext.requireOperations(caller, Set.of(FileOperation.LIST));
        return McpStorageErrors.mapped(userId, connectionId, () -> {
            // The token-scope check `authorize` would otherwise do: this tool resolves ownership
            // itself (see the class doc) rather than going through `authorize`, so it needs that
            // half on its own. Inside `mapped`, so a scoped-out connection or bucket reaches the
            // model as the same not-found a wrong id would.
            if (!callContext.coversBucket(caller, connectionId, bucket)) {
                throw ConnectionShareService.connectionNotFound();
            }
            S3ConnectionEntity connection = s3ConnectionService.getConnection(userId, connectionId);
            if (ConnectorGuard.isAzure(connection)) {
                throw new McpToolException("This check works on S3 connections only, and this is an Azure one. "
                        + "Whether an Azure container is public is its access level, shown in the Azure portal; "
                        + "retrying will not help.");
            }
            // Said in words, as McpCallContext#refusalOf says it for every tool that goes through
            // authorize: the service's own guard is a 400, which McpStorageErrors flattens to "the
            // request could not be completed" and a model would retry.
            if (!ConnectorGuard.isS3(connection)) {
                throw new McpToolException(ConnectorGuard.toolRefusal(connection.getConnector()));
            }
            // The prefix layer of the same grant: coversBucket answers per bucket, so a token
            // granted b1/team/ still reaches b1 here, and the probed key it is told about has to
            // come from inside team/. The service composes this with the connection's own scope
            // the way every other tool's gateway does.
            Grant grant = callContext.scopesOf(caller).grantFor(connectionId);
            return toMcp(bucketExposureService.checkExposure(connection, bucket, grant));
        });
    }

    private static McpBucketExposure toMcp(BucketExposureDto exposure) {
        return new McpBucketExposure(
                exposure.bucket(),
                exposure.listing(),
                exposure.objects(),
                exposure.listingReason(),
                exposure.objectsReason(),
                exposure.probedKey(),
                exposure.checkedAt(),
                note(exposure));
    }

    /**
     * One sentence summarising both readings — the structured fields carry the full detail, this
     * is what the model relays verbatim. Never claims more than the probe showed: {@code public}
     * wins outright if either reading says so (mirrors the frontend's {@code isPublic}), otherwise
     * both readings must say {@code private} before this calls the bucket private, and anything
     * else says plainly that the check was inconclusive rather than guessing which way.
     */
    private static String note(BucketExposureDto exposure) {
        String listing = exposure.listing();
        String objects = exposure.objects();
        if (PUBLIC.equals(listing) || PUBLIC.equals(objects)) {
            return ("'%s' is publicly readable: an anonymous caller %s. This is a live probe, not "
                            + "a policy audit - it reports only what answered just now.")
                    .formatted(exposure.bucket(), whatIsPublic(listing, objects));
        }
        if (PRIVATE.equals(listing) && PRIVATE.equals(objects)) {
            return ("'%s' refused both probes: nothing in it looks readable without the account's "
                            + "own credentials.")
                    .formatted(exposure.bucket());
        }
        return "Could not get a confident reading on '%s': %s"
                .formatted(exposure.bucket(), unknownReasonClause(exposure));
    }

    private static String whatIsPublic(String listing, String objects) {
        boolean listingPublic = PUBLIC.equals(listing);
        boolean objectsPublic = PUBLIC.equals(objects);
        if (listingPublic && objectsPublic) {
            return "can list its contents and read objects from it";
        }
        return listingPublic ? "can list its contents" : "can read at least one object in it by key";
    }

    /** Never repeats a reason both readings share, the same dedup rule the frontend's {@code
     *  noteFor} applies to the note column. */
    private static String unknownReasonClause(BucketExposureDto exposure) {
        List<String> reasons = new ArrayList<>();
        if (UNKNOWN.equals(exposure.listing()) && exposure.listingReason() != null) {
            reasons.add(reasonText(exposure.listingReason()));
        }
        if (UNKNOWN.equals(exposure.objects())
                && exposure.objectsReason() != null
                && !exposure.objectsReason().equals(exposure.listingReason())) {
            reasons.add(reasonText(exposure.objectsReason()));
        }
        return (reasons.isEmpty() ? "neither probe answered clearly" : String.join("; ", reasons)) + ".";
    }

    private static String reasonText(String reason) {
        return REASON_TEXT.getOrDefault(reason, reason);
    }
}
