package com.streamvessel.be.mcp.tool;

import static com.streamvessel.be.mcp.token.McpAutomationPermission.MANAGE;
import static com.streamvessel.be.mcp.token.McpAutomationPermission.VIEW;

import com.streamvessel.be.feature.ConditionalOnSwitch;
import com.streamvessel.be.feature.FeatureSwitch;
import com.streamvessel.be.mcp.McpCallContext;
import com.streamvessel.be.mcp.McpStorageErrors;
import com.streamvessel.be.mcp.McpToolException;
import com.streamvessel.be.mcp.dto.McpApprovedAddresses;
import com.streamvessel.be.mcp.dto.McpAutomation;
import com.streamvessel.be.mcp.dto.McpAutomationActivity;
import com.streamvessel.be.mcp.dto.McpAutomationDelivery;
import com.streamvessel.be.mcp.dto.McpAutomationHeader;
import com.streamvessel.be.mcp.dto.McpAutomationPage;
import com.streamvessel.be.mcp.dto.McpAutomationSecret;
import com.streamvessel.be.mcp.dto.McpAutomationTestResult;
import com.streamvessel.be.mcp.dto.McpCreatedAutomation;
import com.streamvessel.be.mcp.token.McpAutomationPermission;
import com.streamvessel.be.provider.federation.FederatedKeysUnavailableException;
import com.streamvessel.be.security.SecretDecryptionException;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.webhook.WebhookCaller;
import com.streamvessel.be.webhook.WebhookCallers;
import com.streamvessel.be.webhook.WebhookException;
import com.streamvessel.be.webhook.WebhookSubscriptionService;
import com.streamvessel.be.webhook.WebhookTestService;
import com.streamvessel.be.webhook.dto.AutomationKind;
import com.streamvessel.be.webhook.dto.AutomationPage;
import com.streamvessel.be.webhook.dto.AutomationResponse;
import com.streamvessel.be.webhook.dto.CheckInterval;
import com.streamvessel.be.webhook.dto.CreateAutomationRequest;
import com.streamvessel.be.webhook.dto.CreatedAutomationResponse;
import com.streamvessel.be.webhook.dto.HeaderRequest;
import com.streamvessel.be.webhook.dto.Limits;
import com.streamvessel.be.webhook.dto.SecretResponse;
import com.streamvessel.be.webhook.dto.SetSecretRequest;
import com.streamvessel.be.webhook.dto.TestResult;
import com.streamvessel.be.webhook.dto.UpdateAutomationRequest;
import jakarta.validation.ConstraintViolation;
import jakarta.validation.Validator;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Function;
import java.util.stream.Collectors;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.ai.mcp.annotation.McpTool;
import org.springframework.ai.mcp.annotation.McpToolParam;
import org.springframework.dao.OptimisticLockingFailureException;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.json.JsonMapper;

/**
 * Automations as MCP tools, on the service {@code /api/webhooks} uses. VIEW reads, MANAGE changes;
 * the permission is independent of the file permissions. Always listed, so a refused agent learns what the
 * user can change. See {@code docs/design-notes/mcp-server.md}.
 */
@Slf4j
@Component
@ConditionalOnSwitch(FeatureSwitch.AUTOMATIONS)
@RequiredArgsConstructor
public class McpAutomationTools {

    private static final String AUTOMATION_ID = "Automation id from list_automations.";
    private static final int PAGE_SIZE = 25;
    private static final String CHANGED_MEANWHILE = "The automation changed while this call ran, so nothing was "
            + "saved. Call get_automation to see it as it is now, then try again.";
    /** Only to read an enum's {@code @JsonProperty} name; no customisation applies to that. */
    private static final JsonMapper JSON = JsonMapper.builder().build();

    private static final Map<Enum<?>, String> WIRE_NAMES = new ConcurrentHashMap<>();

    /**
     * Looked up by wire name, never parsed by Jackson, which reads a numeric string as an enum
     * index: "1" would become {@code 5m}.
     */
    private static final Map<String, CheckInterval> INTERVALS = Arrays.stream(CheckInterval.values())
            .collect(Collectors.toMap(McpAutomationTools::wireName, Function.identity()));

    private static final String INTERVAL_CHOICES = Arrays.stream(CheckInterval.values())
            .map(interval -> "'" + wireName(interval) + "'")
            .collect(Collectors.joining(", "));

    private final McpCallContext callContext;
    private final WebhookCallers callers;
    private final WebhookSubscriptionService service;
    private final WebhookTestService tests;
    private final Validator validator;

    // ---- VIEW -------------------------------------------------------------------------------

    @McpTool(
            name = "list_automations",
            description = "Lists the user's automations this token can see: each watches a folder and "
                    + "sends every new file to an app such as n8n. Those needing attention come first. "
                    + "Each carries its status and, when the user has to act, a note saying what to tell them.",
            annotations =
                    @McpTool.McpAnnotations(
                            title = "List automations",
                            readOnlyHint = true,
                            destructiveHint = false,
                            openWorldHint = false))
    public McpAutomationPage listAutomations(
            @McpToolParam(
                            description = "'all' (default), 'attention' (waiting for approval, failing or "
                                    + "folder too large) or 'inactive' (paused or disabled).",
                            required = false)
                    String filter,
            @McpToolParam(description = "Text to find in the name or folder.", required = false) String query,
            @McpToolParam(description = "Page from 0; 25 per page.", required = false) Integer page) {
        return whenPermitted(VIEW, caller -> {
            AutomationPage found = service.list(caller, filter, query, page == null ? 0 : page, PAGE_SIZE);
            return new McpAutomationPage(
                    found.items().stream().map(this::toMcp).toList(),
                    found.page(),
                    found.size(),
                    found.total(),
                    found.counts().attention(),
                    found.counts().inactive());
        });
    }

    @McpTool(
            name = "get_automation",
            description = "One automation: what it watches, where it sends, its status and last check.",
            annotations =
                    @McpTool.McpAnnotations(
                            title = "Get an automation",
                            readOnlyHint = true,
                            destructiveHint = false,
                            openWorldHint = false))
    public McpAutomation getAutomation(@McpToolParam(description = AUTOMATION_ID) UUID automationId) {
        return whenPermitted(VIEW, caller -> toMcp(service.get(caller, automationId)));
    }

    @McpTool(
            name = "list_automation_deliveries",
            description = "The latest 20 files an automation sent, newest first, with the target's answer "
                    + "to each: use it to find out why an app is not receiving files.",
            annotations =
                    @McpTool.McpAnnotations(
                            title = "List automation deliveries",
                            readOnlyHint = true,
                            destructiveHint = false,
                            openWorldHint = false))
    public List<McpAutomationDelivery> listAutomationDeliveries(
            @McpToolParam(description = AUTOMATION_ID) UUID automationId,
            @McpToolParam(description = "Only deliveries that failed (still retrying or given up).", required = false)
                    Boolean failedOnly) {
        return whenPermitted(
                VIEW,
                caller ->
                        service
                                .deliveries(caller, automationId, Boolean.TRUE.equals(failedOnly) ? "failed" : "all")
                                .items()
                                .stream()
                                .map(delivery -> new McpAutomationDelivery(
                                        delivery.id(),
                                        delivery.eventId(),
                                        delivery.createdAt(),
                                        delivery.key(),
                                        delivery.size(),
                                        delivery.test(),
                                        wireName(delivery.status()),
                                        delivery.statusCode(),
                                        delivery.reason(),
                                        delivery.durationMs(),
                                        delivery.attempt(),
                                        delivery.maxAttempts(),
                                        delivery.lastAttemptAt(),
                                        delivery.nextAttemptAt()))
                                .toList());
    }

    @McpTool(
            name = "list_automation_activity",
            description = "The latest 50 changes to an automation, newest first, and who made each: "
                    + "created, edited, paused, its secret revealed or rotated, and so on.",
            annotations =
                    @McpTool.McpAnnotations(
                            title = "List automation activity",
                            readOnlyHint = true,
                            destructiveHint = false,
                            openWorldHint = false))
    public List<McpAutomationActivity> listAutomationActivity(
            @McpToolParam(description = AUTOMATION_ID) UUID automationId) {
        return whenPermitted(
                VIEW,
                caller -> service.activity(caller, automationId).items().stream()
                        .map(entry -> {
                            var actor = entry.actor();
                            return new McpAutomationActivity(
                                    entry.at(),
                                    wireName(entry.action()),
                                    actor == null ? null : wireName(actor.type()),
                                    actor == null ? null : actor.name());
                        })
                        .toList());
    }

    @McpTool(
            name = "list_approved_addresses",
            description = "The hosts the user approved for automations to send to. An automation sending "
                    + "anywhere else waits until the user approves its host in the web app; this token "
                    + "cannot approve one.",
            annotations =
                    @McpTool.McpAnnotations(
                            title = "List approved addresses",
                            readOnlyHint = true,
                            destructiveHint = false,
                            openWorldHint = false))
    public McpApprovedAddresses listApprovedAddresses() {
        return whenPermitted(
                VIEW,
                caller -> new McpApprovedAddresses(
                        service.addresses(caller).items().stream()
                                .map(address -> new McpApprovedAddresses.Address(
                                        address.id(),
                                        address.host(),
                                        address.approvedAt(),
                                        address.automations(),
                                        address.inactiveAutomations()))
                                .toList(),
                        service.approvalUrl()));
    }

    // ---- MANAGE -----------------------------------------------------------------------------

    @McpTool(
            name = "create_automation",
            description = "Creates an automation: it lists the folder on a schedule and sends each new or "
                    + "replaced file's details and a download link to targetUrl as a signed HTTPS POST. "
                    + "The first check sends nothing; only files that appear after it are sent. When the "
                    + "user has not approved targetUrl's host yet, the automation waits until they do in "
                    + "the web app; the answer says so and gives the page to send them to. The answer's "
                    + "secret is what the target verifies requests with.",
            annotations =
                    @McpTool.McpAnnotations(
                            title = "Create an automation",
                            readOnlyHint = false,
                            destructiveHint = false,
                            openWorldHint = true))
    public McpCreatedAutomation createAutomation(
            @McpToolParam(description = "Connection id from list_connections.") UUID connectionId,
            @McpToolParam(description = "Bucket holding the folder.") String bucket,
            @McpToolParam(
                            description = "Folder to watch, e.g. 'inbox/'. Empty watches the whole bucket.",
                            required = false)
                    String prefix,
            @McpToolParam(description = "A name the user will recognise.") String name,
            @McpToolParam(description = "The target's https:// URL, e.g. an n8n webhook URL.") String targetUrl,
            @McpToolParam(description = "Also watch subfolders (default true).", required = false) Boolean recursive,
            @McpToolParam(description = "Only send files whose name matches, e.g. '*.pdf'.", required = false)
                    String glob,
            @McpToolParam(
                            description = "How often to check: '1m', '5m' (default), '15m', '1h' or '1d'.",
                            required = false)
                    String interval,
            @McpToolParam(
                            description = "Minutes the download link in each request lasts, 5 to 60 (default "
                                    + "60); 0 sends no link.",
                            required = false)
                    Integer linkMinutes,
            @McpToolParam(
                            description = "Sign each request (default true). Turning it off needs a header.",
                            required = false)
                    Boolean signatureEnabled,
            @McpToolParam(
                            description = "The target's own signing secret, 'whsec_' and base64; omit to "
                                    + "have one generated.",
                            required = false)
                    String secret,
            @McpToolParam(
                            description = "An extra header to send with every request, for targets that "
                                    + "check one; give headerValue too.",
                            required = false)
                    String headerName,
            @McpToolParam(description = "The extra header's value.", required = false) String headerValue) {
        return whenPermitted(MANAGE, caller -> {
            CreateAutomationRequest request = new CreateAutomationRequest(
                    name,
                    connectionId,
                    bucket,
                    prefix == null ? "" : prefix,
                    recursive,
                    glob,
                    interval == null ? null : intervalOf(interval),
                    targetUrl,
                    linkMinutes,
                    signatureEnabled,
                    secret,
                    headerOf(headerName, headerValue),
                    null,
                    null);
            requireValid(request);
            CreatedAutomationResponse created = service.create(caller, request);
            return new McpCreatedAutomation(toMcp(created.automation()), created.secret(), created.approvalUrl());
        });
    }

    @McpTool(
            name = "update_automation",
            description = "Changes a custom automation; every argument left out keeps its current value. "
                    + "Changing the connection, bucket, folder, subfolders or name filter starts the watch "
                    + "over, so the next check sends nothing. A targetUrl on a host the user has not "
                    + "approved makes the automation wait for their approval. An automation managed by "
                    + "n8n is changed in its workflow instead.",
            annotations =
                    @McpTool.McpAnnotations(
                            title = "Update an automation",
                            readOnlyHint = false,
                            destructiveHint = true,
                            openWorldHint = true))
    public McpAutomation updateAutomation(
            @McpToolParam(description = AUTOMATION_ID) UUID automationId,
            @McpToolParam(description = "New name.", required = false) String name,
            @McpToolParam(description = "Connection id from list_connections.", required = false) UUID connectionId,
            @McpToolParam(description = "Bucket holding the folder.", required = false) String bucket,
            @McpToolParam(description = "Folder to watch; empty watches the whole bucket.", required = false)
                    String prefix,
            @McpToolParam(description = "Also watch subfolders.", required = false) Boolean recursive,
            @McpToolParam(description = "Name filter, e.g. '*.pdf'; empty sends every file.", required = false)
                    String glob,
            @McpToolParam(description = "'1m', '5m', '15m', '1h' or '1d'.", required = false) String interval,
            @McpToolParam(description = "The target's https:// URL.", required = false) String targetUrl,
            @McpToolParam(description = "Download link minutes, 5 to 60; 0 sends no link.", required = false)
                    Integer linkMinutes,
            @McpToolParam(description = "Sign each request. Turning it off needs a header set first.", required = false)
                    Boolean signatureEnabled) {
        return whenPermitted(MANAGE, caller -> {
            UpdateAutomationRequest seen = service.form(caller, automationId);
            UpdateAutomationRequest request = new UpdateAutomationRequest(
                    name == null ? seen.name() : name,
                    connectionId == null ? seen.connectionId() : connectionId,
                    bucket == null ? seen.bucket() : bucket,
                    prefix == null ? seen.prefix() : prefix,
                    recursive == null ? seen.recursive() : recursive,
                    glob == null ? seen.glob() : glob,
                    interval == null ? seen.interval() : intervalOf(interval),
                    targetUrl == null ? seen.targetUrl() : targetUrl,
                    linkMinutes == null ? seen.linkMinutes() : linkMinutes,
                    signatureEnabled == null ? seen.signatureEnabled() : signatureEnabled);
            requireValid(request);
            // Saved only while the settings still match this read, so an edit made since isn't overwritten.
            return toMcp(service.update(caller, automationId, request, seen));
        });
    }

    @McpTool(
            name = "pause_automation",
            description = "Stops an automation's checks and sends until it is resumed. Files waiting to be "
                    + "retried wait too.",
            annotations =
                    @McpTool.McpAnnotations(
                            title = "Pause an automation",
                            readOnlyHint = false,
                            destructiveHint = false,
                            idempotentHint = true,
                            openWorldHint = false))
    public McpAutomation pauseAutomation(@McpToolParam(description = AUTOMATION_ID) UUID automationId) {
        return whenPermitted(MANAGE, caller -> toMcp(service.pause(caller, automationId)));
    }

    @McpTool(
            name = "resume_automation",
            description = "Turns a paused, disabled or too-large automation back on; its next check runs "
                    + "soon. Does not approve its destination: that is the user's to do.",
            annotations =
                    @McpTool.McpAnnotations(
                            title = "Resume an automation",
                            readOnlyHint = false,
                            destructiveHint = false,
                            idempotentHint = true,
                            openWorldHint = false))
    public McpAutomation resumeAutomation(@McpToolParam(description = AUTOMATION_ID) UUID automationId) {
        return whenPermitted(MANAGE, caller -> toMcp(service.resume(caller, automationId)));
    }

    @McpTool(
            name = "delete_automation",
            description = "Deletes an automation with its delivery history. Cannot be undone; one managed "
                    + "by n8n comes back when its workflow is turned on again.",
            annotations =
                    @McpTool.McpAnnotations(
                            title = "Delete an automation",
                            readOnlyHint = false,
                            destructiveHint = true,
                            openWorldHint = false))
    public String deleteAutomation(@McpToolParam(description = AUTOMATION_ID) UUID automationId) {
        return whenPermitted(MANAGE, caller -> {
            service.delete(caller, automationId);
            return "Deleted automation " + automationId + ".";
        });
    }

    @McpTool(
            name = "test_automation",
            description = "Sends the newest matching file to the target now, marked as a test, and "
                    + "reports its answer; with no matching file it sends a test event with no file. "
                    + "Only to an address the user has approved.",
            annotations =
                    @McpTool.McpAnnotations(
                            title = "Test an automation",
                            readOnlyHint = false,
                            destructiveHint = false,
                            openWorldHint = true))
    public McpAutomationTestResult testAutomation(@McpToolParam(description = AUTOMATION_ID) UUID automationId) {
        return whenPermitted(MANAGE, caller -> {
            TestResult result = tests.test(caller, automationId);
            return new McpAutomationTestResult(
                    result.key(), result.statusCode(), result.reason(), result.durationMs(), result.delivered());
        });
    }

    @McpTool(
            name = "reveal_automation_secret",
            description = "Shows a custom automation's signing secret, for setting up its target. "
                    + "Every reveal is recorded on the automation's activity, so reveal it only when the "
                    + "user needs it.",
            annotations =
                    @McpTool.McpAnnotations(
                            title = "Reveal an automation's signing secret",
                            readOnlyHint = false,
                            destructiveHint = false,
                            openWorldHint = false))
    public McpAutomationSecret revealAutomationSecret(@McpToolParam(description = AUTOMATION_ID) UUID automationId) {
        return whenPermitted(MANAGE, caller -> toMcp(service.revealSecret(caller, automationId)));
    }

    @McpTool(
            name = "rotate_automation_secret",
            description = "Replaces a custom automation's signing secret with a new one. The old one also "
                    + "signs for 24 hours, so the target can be switched over in that time.",
            annotations =
                    @McpTool.McpAnnotations(
                            title = "Rotate an automation's signing secret",
                            readOnlyHint = false,
                            destructiveHint = true,
                            openWorldHint = false))
    public McpAutomationSecret rotateAutomationSecret(@McpToolParam(description = AUTOMATION_ID) UUID automationId) {
        return whenPermitted(MANAGE, caller -> toMcp(service.rotateSecret(caller, automationId)));
    }

    @McpTool(
            name = "set_automation_secret",
            description = "Replaces a custom automation's signing secret at once with one the target "
                    + "already has, with no overlap: requests signed before then no longer verify.",
            annotations =
                    @McpTool.McpAnnotations(
                            title = "Set an automation's signing secret",
                            readOnlyHint = false,
                            destructiveHint = true,
                            idempotentHint = true,
                            openWorldHint = false))
    public String setAutomationSecret(
            @McpToolParam(description = AUTOMATION_ID) UUID automationId,
            @McpToolParam(description = "'whsec_' and the base64 of 24 to 64 bytes.") String secret) {
        return whenPermitted(MANAGE, caller -> {
            requireValid(new SetSecretRequest(secret));
            service.setSecret(caller, automationId, secret);
            return "The automation now signs with the new secret.";
        });
    }

    @McpTool(
            name = "set_automation_header",
            description = "Sets the extra header a custom automation sends with every request, replacing "
                    + "any it had, for targets that check a header instead of the signature.",
            annotations =
                    @McpTool.McpAnnotations(
                            title = "Set an automation's header",
                            readOnlyHint = false,
                            destructiveHint = true,
                            idempotentHint = true,
                            openWorldHint = false))
    public McpAutomation setAutomationHeader(
            @McpToolParam(description = AUTOMATION_ID) UUID automationId,
            @McpToolParam(description = "Header name, e.g. 'X-Api-Key'.") String headerName,
            @McpToolParam(description = "Header value; visible ASCII only.") String headerValue) {
        return whenPermitted(MANAGE, caller -> {
            HeaderRequest header = new HeaderRequest(headerName, headerValue);
            requireValid(header);
            return toMcp(service.setHeader(caller, automationId, header));
        });
    }

    @McpTool(
            name = "remove_automation_header",
            description = "Stops sending a custom automation's extra header. Refused while its signature "
                    + "is off, since the target could then not tell these requests from anyone's.",
            annotations =
                    @McpTool.McpAnnotations(
                            title = "Remove an automation's header",
                            readOnlyHint = false,
                            destructiveHint = true,
                            openWorldHint = false))
    public String removeAutomationHeader(@McpToolParam(description = AUTOMATION_ID) UUID automationId) {
        return whenPermitted(MANAGE, caller -> {
            service.clearHeader(caller, automationId);
            return "The automation no longer sends an extra header.";
        });
    }

    @McpTool(
            name = "reveal_automation_header",
            description = "Shows a custom automation's extra header and its value. Every reveal is "
                    + "recorded on the automation's activity.",
            annotations =
                    @McpTool.McpAnnotations(
                            title = "Reveal an automation's header",
                            readOnlyHint = false,
                            destructiveHint = false,
                            openWorldHint = false))
    public McpAutomationHeader revealAutomationHeader(@McpToolParam(description = AUTOMATION_ID) UUID automationId) {
        return whenPermitted(MANAGE, caller -> {
            var revealed = service.revealHeader(caller, automationId);
            return new McpAutomationHeader(revealed.name(), revealed.value());
        });
    }

    // ---- shared -----------------------------------------------------------------------------

    /** Permission first, then the caller as REST resolves it; every failure leaves as a sentence. */
    private <T> T whenPermitted(McpAutomationPermission needed, Function<WebhookCaller, T> body) {
        callContext.requireAutomations(needed);
        try {
            return body.apply(callers.require(needed));
        } catch (McpToolException e) {
            throw e;
        } catch (WebhookException e) {
            throw new McpToolException(agentMessage(e));
        } catch (OptimisticLockingFailureException e) {
            throw new McpToolException(CHANGED_MEANWHILE);
        } catch (ResponseStatusException e) {
            if (e.getStatusCode().value() == HttpStatus.NOT_FOUND.value()) {
                // The same words for a missing id and one outside this token's reach.
                throw new McpToolException((e.getReason() == null ? "Not found" : e.getReason())
                        + ". Call list_automations or list_connections for the ids this token can use. Automations "
                        + "watch S3 connections only, not Azure ones.");
            }
            log.warn("MCP automation call failed (tokenId={}, status={})", callContext.tokenId(), e.getStatusCode());
            throw new McpToolException(McpStorageErrors.UNEXPLAINED);
        } catch (StorageException e) {
            // test_automation lists the folder, the one call here that reaches storage.
            log.warn("MCP automation storage call failed (tokenId={}): {}", callContext.tokenId(), e.summary());
            throw new McpToolException(McpStorageErrors.describe(e));
        } catch (FederatedKeysUnavailableException e) {
            throw new McpToolException(McpStorageErrors.FEDERATED_KEYS_UNAVAILABLE);
        } catch (SecretDecryptionException e) {
            throw new McpToolException(
                    e.getConnectionId() != null
                            ? "The stored secret key of this automation's connection could not be read. The user "
                                    + "must re-enter it; retrying will not help."
                            : "A stored secret of this automation could not be read. The user can set a new one "
                                    + "in the web app; retrying will not help.");
        } catch (RuntimeException e) {
            log.warn("MCP automation call failed unexpectedly (tokenId={})", callContext.tokenId(), e);
            throw new McpToolException(McpStorageErrors.UNEXPLAINED);
        }
    }

    /** The service's message, plus what an agent needs to add. */
    private String agentMessage(WebhookException e) {
        return switch (e.getCode()) {
            case AddressNotApproved -> e.getMessage() + " " + onlyTheUserApproves();
            case AutomationLimit -> e.getMessage() + " Delete one before creating another.";
            default -> e.getMessage();
        };
    }

    private String onlyTheUserApproves() {
        return "Only the user can approve it, signed in to StreamVessel at " + service.approvalUrl()
                + "; this token cannot.";
    }

    /** Bean Validation, as {@code @Valid} runs it on the REST body, reported in one sentence. */
    private void requireValid(Object request) {
        Set<ConstraintViolation<Object>> violations = validator.validate(request);
        if (violations.isEmpty()) {
            return;
        }
        throw new McpToolException("Not valid: "
                + violations.stream()
                        .map(McpAutomationTools::violationMessage)
                        .sorted()
                        .collect(Collectors.joining("; "))
                + ".");
    }

    private static String violationMessage(ConstraintViolation<?> violation) {
        String path = violation.getPropertyPath().toString();
        // set_automation_header validates the header on its own, where the paths have no prefix.
        String field = violation.getRootBeanClass() == HeaderRequest.class ? "header." + path : path;
        return switch (field) {
            case "targetUrl" -> "targetUrl must be an https:// URL of at most " + Limits.URL_MAX + " characters";
            case "secret" -> "secret must be 'whsec_' and the padded base64 of 24 to 64 bytes";
            case "header.name" ->
                "headerName must be an HTTP header name of at most " + Limits.HEADER_NAME_MAX + " characters";
            case "header.value" ->
                "headerValue must be visible ASCII, at most " + Limits.HEADER_VALUE_MAX + " characters";
            case "linkMinutesValid" ->
                "linkMinutes must be 0, or " + Limits.LINK_MINUTES_MIN + " to " + Limits.LINK_MINUTES_MAX;
            case "receiverAuthenticated" -> "keep the signature on, or give headerName and headerValue";
            case "secretWithSignature" -> "a secret needs the signature on";
            default -> field + " " + violation.getMessage();
        };
    }

    private static HeaderRequest headerOf(String name, String value) {
        if (name == null && value == null) {
            return null;
        }
        if (name == null || value == null) {
            throw new McpToolException("Give headerName and headerValue together, or neither.");
        }
        return new HeaderRequest(name, value);
    }

    private static CheckInterval intervalOf(String interval) {
        CheckInterval found = INTERVALS.get(interval.trim());
        if (found == null) {
            throw new McpToolException("interval is one of " + INTERVAL_CHOICES + ".");
        }
        return found;
    }

    private McpAutomation toMcp(AutomationResponse automation) {
        return new McpAutomation(
                automation.id(),
                automation.name(),
                automation.connectionId(),
                automation.connectionName(),
                automation.bucket(),
                automation.prefix(),
                automation.recursive(),
                automation.glob(),
                wireName(automation.interval()),
                automation.targetUrl(),
                automation.targetHost(),
                automation.linkMinutes(),
                automation.signatureEnabled(),
                automation.headerName(),
                wireName(automation.kind()),
                automation.managedRef() == null ? null : automation.managedRef().workflowName(),
                wireName(automation.status()),
                automation.lastCheckedAt(),
                automation.nextCheckAt(),
                automation.lastSentAt(),
                automation.failingSince(),
                automation.lastStatusCode(),
                automation.missedEvents(),
                automation.previousSecretValidUntil(),
                automation.createdAt(),
                wireName(automation.createdBy().type()),
                automation.createdBy().name(),
                noteFor(automation));
    }

    /** What the status asks of the user or the agent, worded to be relayed. */
    private String noteFor(AutomationResponse automation) {
        String note =
                switch (automation.status()) {
                    case PENDING_APPROVAL ->
                        "Waiting for the user to approve sending to " + automation.targetHost() + ". "
                                + onlyTheUserApproves()
                                + " Once they do it carries on as it was, so a paused one stays paused.";
                    case TOO_LARGE ->
                        "The folder holds more than 10,000 files, so checks stopped. Watch a narrower folder "
                                + "with update_automation, or resume_automation to try again.";
                    case DISABLED ->
                        "Turned off: its target answered 410 Gone, its checks or deliveries failed for 3 days, "
                                + "or its connection or share no longer reaches the folder; list_automation_activity "
                                + "says which. Once the cause is fixed, resume_automation turns it back on.";
                    case FAILING -> "Deliveries are failing; list_automation_deliveries shows the target's answers.";
                    default -> null;
                };
        if (automation.kind() == AutomationKind.MANAGED) {
            String managed = "Managed by n8n: change its settings in the n8n workflow.";
            return note == null ? managed : note + " " + managed;
        }
        return note;
    }

    private static McpAutomationSecret toMcp(SecretResponse secret) {
        return new McpAutomationSecret(secret.secret(), secret.previousSecretValidUntil());
    }

    /** The value the REST API sends for an enum constant: Jackson's own answer, so the two agree. */
    static String wireName(Enum<?> value) {
        return WIRE_NAMES.computeIfAbsent(value, constant -> JSON.convertValue(constant, String.class));
    }
}
