package com.streamvessel.be.webhook;

import com.streamvessel.be.repository.S3ConnectionRepository;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.security.EncryptorService;
import com.streamvessel.be.service.share.ConnectionAccess;
import com.streamvessel.be.util.KeyPrefixes;
import com.streamvessel.be.webhook.delivery.RetrySchedule;
import com.streamvessel.be.webhook.dto.ActivityAction;
import com.streamvessel.be.webhook.dto.ActivityResponse;
import com.streamvessel.be.webhook.dto.ActorDto;
import com.streamvessel.be.webhook.dto.ApproveAddressRequest;
import com.streamvessel.be.webhook.dto.ApprovedAddressList;
import com.streamvessel.be.webhook.dto.ApprovedAddressResponse;
import com.streamvessel.be.webhook.dto.ApprovedAddressResult;
import com.streamvessel.be.webhook.dto.AutomationCounts;
import com.streamvessel.be.webhook.dto.AutomationForm;
import com.streamvessel.be.webhook.dto.AutomationKind;
import com.streamvessel.be.webhook.dto.AutomationPage;
import com.streamvessel.be.webhook.dto.AutomationResponse;
import com.streamvessel.be.webhook.dto.AutomationStatus;
import com.streamvessel.be.webhook.dto.CheckInterval;
import com.streamvessel.be.webhook.dto.CreateAutomationRequest;
import com.streamvessel.be.webhook.dto.CreatedAutomationResponse;
import com.streamvessel.be.webhook.dto.DeliveryList;
import com.streamvessel.be.webhook.dto.DeliveryResponse;
import com.streamvessel.be.webhook.dto.DeliveryStatus;
import com.streamvessel.be.webhook.dto.HeaderRequest;
import com.streamvessel.be.webhook.dto.HeaderResponse;
import com.streamvessel.be.webhook.dto.Limits;
import com.streamvessel.be.webhook.dto.ManagedRefDto;
import com.streamvessel.be.webhook.dto.RemovedAddressResult;
import com.streamvessel.be.webhook.dto.SecretResponse;
import com.streamvessel.be.webhook.dto.UpdateAutomationRequest;
import com.streamvessel.be.webhook.dto.WebhookErrorCode;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Comparator;
import java.util.EnumSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.function.Function;
import java.util.function.Predicate;
import java.util.stream.Collectors;
import lombok.RequiredArgsConstructor;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.OptimisticLockingFailureException;
import org.springframework.data.domain.Limit;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

/**
 * Automations: create, edit, pause, resume and delete them, manage their secret and header, and
 * the user's approved addresses. The same rules apply to the web app, token REST calls and MCP.
 * See {@code docs/design-notes/webhook-api.md}.
 */
@Service
@RequiredArgsConstructor
public class WebhookSubscriptionService {

    static final int MAX_PER_USER = 25;
    static final Duration ROTATION_OVERLAP = Duration.ofHours(24);

    private static final int DELIVERIES_SHOWN = 20;
    private static final int ACTIVITY_SHOWN = 50;
    private static final int MAX_PAGE_SIZE = 100;

    private static final Set<AutomationStatus> ATTENTION =
            EnumSet.of(AutomationStatus.PENDING_APPROVAL, AutomationStatus.FAILING, AutomationStatus.TOO_LARGE);
    private static final Set<AutomationStatus> INACTIVE =
            EnumSet.of(AutomationStatus.PAUSED, AutomationStatus.DISABLED);

    private final WebhookSubscriptionRepository subscriptions;
    private final WebhookTrustedHostRepository trustedHosts;
    private final AddressApprovals addressApprovals;
    private final WebhookActivityRepository activities;
    private final WebhookDeliveryRepository deliveries;
    private final WebhookEventRepository events;
    private final WebhookTokenCleanup cleanup;
    private final S3ConnectionRepository connections;
    private final AutomationGateways gateways;
    private final WebhookTargetPolicy targetPolicy;
    private final EncryptorService encryptorService;
    private final Clock clock;

    @Value("${app.front-end.base-url}")
    private String frontEndBaseUrl;

    // ---- automations ------------------------------------------------------------------------

    @Transactional(readOnly = true)
    public AutomationPage list(WebhookCaller caller, String filter, String q, int page, int size) {
        if (page < 0 || size < 1 || size > MAX_PAGE_SIZE) {
            throw new WebhookException(
                    WebhookErrorCode.ValidationFailed, "page is from 0 and size from 1 to " + MAX_PAGE_SIZE + ".");
        }
        Predicate<AutomationStatus> wanted = filterOf(filter);
        // At most MAX_PER_USER rows; page, total and counts all come from this one load.
        List<WebhookSubscription> visible = subscriptions.findAllByUserId(caller.userId()).stream()
                .filter(s -> visibleTo(caller, s))
                .toList();
        Set<String> approvedHosts = approvedHosts(caller.userId());
        Function<WebhookSubscription, AutomationStatus> shown = s -> shownStatus(s, approvedHosts);
        AutomationCounts counts = new AutomationCounts(
                visible.size(),
                visible.stream().filter(s -> ATTENTION.contains(shown.apply(s))).count(),
                visible.stream().filter(s -> INACTIVE.contains(shown.apply(s))).count());
        String needle = q == null || q.isBlank() ? null : q.toLowerCase(Locale.ROOT);
        List<WebhookSubscription> matching = visible.stream()
                .filter(s -> wanted.test(shown.apply(s)))
                .filter(s -> needle == null
                        || s.getName().toLowerCase(Locale.ROOT).contains(needle)
                        || s.getPrefix().toLowerCase(Locale.ROOT).contains(needle))
                .sorted(Comparator.comparing((WebhookSubscription s) -> !ATTENTION.contains(shown.apply(s)))
                        .thenComparing(s -> s.getName().toLowerCase(Locale.ROOT)))
                .toList();
        List<WebhookSubscription> pageRows =
                matching.stream().skip((long) page * size).limit(size).toList();
        return new AutomationPage(toResponses(pageRows), page, size, matching.size(), counts);
    }

    /** Rejects an unknown filter up front, so it is a 400 even when there is nothing to filter. */
    private static Predicate<AutomationStatus> filterOf(String filter) {
        return switch (filter == null ? "all" : filter) {
            case "all" -> status -> true;
            case "attention" -> ATTENTION::contains;
            case "inactive" -> INACTIVE::contains;
            default ->
                throw new WebhookException(WebhookErrorCode.ValidationFailed, "filter is all, attention or inactive.");
        };
    }

    @Transactional(readOnly = true)
    public AutomationResponse get(WebhookCaller caller, UUID id) {
        return toResponse(findToRead(caller, id));
    }

    /** The automation's settings as the edit form holds them; the {@code expected} of a later update. */
    @Transactional(readOnly = true)
    public UpdateAutomationRequest form(WebhookCaller caller, UUID id) {
        return formOf(findToRead(caller, id));
    }

    @Transactional
    public CreatedAutomationResponse create(WebhookCaller caller, CreateAutomationRequest request) {
        if (request.managedBy() != null && !caller.isToken()) {
            throw new WebhookException(
                    WebhookErrorCode.ManagedNeedsToken,
                    "Only the n8n node, signed in with a token, can set managedBy.");
        }
        if (subscriptions.countByUserId(caller.userId()) >= MAX_PER_USER) {
            throw new WebhookException(
                    WebhookErrorCode.AutomationLimit, "You can have at most " + MAX_PER_USER + " automations.");
        }
        WebhookTarget target = targetPolicy.check(request.targetUrl());
        if (request.header() != null) {
            WebhookSecrets.requireAllowedHeader(request.header().name());
        }
        String prefix = requirePlace(caller, request);
        Instant now = clock.instant();
        boolean approved = approveIfWebSession(caller, target.host(), now);

        WebhookSubscription s = new WebhookSubscription();
        s.setUserId(caller.userId());
        s.setTokenId(caller.tokenId());
        applyForm(s, request, prefix, target);
        s.setSalt(encryptorService.createSalt());
        String generated = null;
        if (request.signatureEnabled()) {
            generated = request.secret() == null ? WebhookSecrets.generate() : null;
            s.setSecretEncrypted(encrypt(s, request.secret() == null ? generated : request.secret()));
        }
        if (request.header() != null) {
            s.setHeaderName(request.header().name());
            s.setHeaderValueEncrypted(encrypt(s, request.header().value()));
        }
        if (request.managedBy() != null) {
            ManagedRefDto ref = request.managedRef();
            s.setManagedBy(request.managedBy());
            s.setManagedWorkflowId(ref.workflowId());
            s.setManagedWorkflowName(ref.workflowName());
            s.setManagedEditorUrl(ref.editorUrl());
        }
        s.setStatus(AutomationStatus.ACTIVE);
        s.setNextCheckAt(now);
        s.setCreatedAt(now);
        s.setCreatedByType(caller.type());
        s.setCreatedByName(caller.name());
        WebhookSubscription saved = subscriptions.save(s);
        record(saved, ActivityAction.CREATED, caller, now);
        return new CreatedAutomationResponse(toResponse(saved), generated, approved ? null : approvalUrl());
    }

    @Transactional
    public AutomationResponse update(WebhookCaller caller, UUID id, UpdateAutomationRequest request) {
        return update(caller, id, request, null);
    }

    /**
     * As {@link #update(WebhookCaller, UUID, UpdateAutomationRequest)}, but saves only while the
     * stored settings equal {@code expected}, the read {@code request} was built from; otherwise
     * {@link OptimisticLockingFailureException}. A folder check changes no setting, so never trips it.
     */
    @Transactional
    public AutomationResponse update(
            WebhookCaller caller, UUID id, UpdateAutomationRequest request, UpdateAutomationRequest expected) {
        // Checked before the row is locked, so a folder check saving it never waits on a DNS lookup.
        WebhookTarget target = targetPolicy.check(request.targetUrl());
        String prefix = requirePlace(caller, request);
        WebhookSubscription s = requireCustom(findToChange(caller, id));
        if (expected != null && !formOf(s).equals(expected)) {
            throw new OptimisticLockingFailureException("Automation " + id + " changed since it was read");
        }
        if (!request.signatureEnabled() && s.getHeaderName() == null) {
            throw receiverAuthRequired();
        }
        Instant now = clock.instant();
        boolean placeChanged = !s.getConnectionId().equals(request.connectionId())
                || !s.getBucket().equals(request.bucket())
                || !s.getPrefix().equals(prefix)
                || s.isRecursive() != request.recursive()
                || !Objects.equals(s.getGlob(), request.glob());
        boolean intervalChanged = s.getIntervalSeconds() != request.interval().seconds();
        boolean hostChanged = !target.host().equals(s.getTargetHost());

        applyForm(s, request, prefix, target);
        if (request.signatureEnabled() && s.getSecretEncrypted() == null) {
            // Signature turned on for the first time: generate a secret; the user can reveal it later.
            s.setSecretEncrypted(encrypt(s, WebhookSecrets.generate()));
        }

        // Saving the form approves only a new host, so an edit never re-trusts an address the user removed.
        if (hostChanged) {
            approveIfWebSession(caller, target.host(), now);
        }
        if (placeChanged && s.getStatus() == AutomationStatus.TOO_LARGE) {
            s.setStatus(AutomationStatus.ACTIVE);
        }
        if (placeChanged) {
            s.restartWatch(now);
        } else if (intervalChanged) {
            s.setNextCheckAt(now);
        }
        record(s, ActivityAction.UPDATED, caller, now);
        return toResponse(s);
    }

    @Transactional
    public void delete(WebhookCaller caller, UUID id) {
        cleanup.deleteAll(List.of(findToChange(caller, id).getId()));
    }

    @Transactional
    public AutomationResponse pause(WebhookCaller caller, UUID id) {
        WebhookSubscription s = findToChange(caller, id);
        requireApprovedHost(s);
        if (s.getStatus() != AutomationStatus.PAUSED) {
            s.setStatus(AutomationStatus.PAUSED);
            record(s, ActivityAction.PAUSED, caller, clock.instant());
        }
        return toResponse(s);
    }

    @Transactional
    public AutomationResponse resume(WebhookCaller caller, UUID id) {
        WebhookSubscription s = findToChange(caller, id);
        requireApprovedHost(s);
        if (!s.getStatus().isChecked()) {
            Instant now = clock.instant();
            s.setStatus(AutomationStatus.ACTIVE);
            s.setFailingSince(null);
            // A fresh start, so an automation turned off after 3 days of failed checks is not
            // turned off again by the first failure after resuming.
            s.clearCheckFailures();
            s.setNextCheckAt(now);
            // A check dropped by the pause left its mark; without this the next check waits it out.
            s.setTakenUntil(null);
            record(s, ActivityAction.RESUMED, caller, now);
        }
        return toResponse(s);
    }

    /** From a web session this approves the host; a token's test needs it approved already. */
    @Transactional
    public WebhookSubscription prepareTest(WebhookCaller caller, UUID id) {
        WebhookSubscription automation = findToRead(caller, id);
        // Before approving, so a refused address is never approved.
        targetPolicy.check(automation.getTargetUrl());
        if (!approveIfWebSession(caller, automation.getTargetHost(), clock.instant())) {
            throw addressNotApproved(automation.getTargetHost());
        }
        return automation;
    }

    record CheckedDraft(String url, String folder, ConnectionAccess access) {}

    /**
     * Checks the address and folder as a create does. From a web session this approves the host; a
     * token's test needs it approved already.
     */
    @Transactional
    public CheckedDraft prepareDraftTest(WebhookCaller caller, CreateAutomationRequest request) {
        WebhookTarget target = targetPolicy.check(request.targetUrl());
        if (request.header() != null) {
            WebhookSecrets.requireAllowedHeader(request.header().name());
        }
        String folder = folderOf(request);
        requireMayWatchFolders(caller);
        ConnectionAccess access = gateways.requireFolder(
                caller.user(), caller.scopes(), request.connectionId(), request.bucket(), folder);
        if (!approveIfWebSession(caller, target.host(), clock.instant())) {
            throw addressNotApproved(target.host());
        }
        return new CheckedDraft(target.url(), folder, access);
    }

    @Transactional(readOnly = true)
    public DeliveryList deliveries(WebhookCaller caller, UUID id, String status) {
        WebhookSubscription s = findToRead(caller, id);
        List<WebhookDelivery> rows =
                switch (status == null ? "all" : status) {
                    case "all" ->
                        deliveries.findAllBySubscriptionIdOrderByCreatedAtDesc(s.getId(), Limit.of(DELIVERIES_SHOWN));
                    case "failed" ->
                        deliveries.findFailed(
                                s.getId(), DeliveryStatus.DEAD, DeliveryStatus.PENDING, Limit.of(DELIVERIES_SHOWN));
                    default ->
                        throw new WebhookException(WebhookErrorCode.ValidationFailed, "status is all or failed.");
                };
        Map<String, WebhookEvent> byId =
                events
                        .findAllById(
                                rows.stream().map(WebhookDelivery::getEventId).toList())
                        .stream()
                        .collect(Collectors.toMap(WebhookEvent::getId, Function.identity()));
        return new DeliveryList(rows.stream()
                .map(d -> {
                    WebhookEvent event = byId.get(d.getEventId());
                    return new DeliveryResponse(
                            d.getId(),
                            d.getEventId(),
                            d.getCreatedAt(),
                            event == null ? null : event.getObjectKey(),
                            event == null ? null : event.getSize(),
                            d.isTest(),
                            d.getStatus(),
                            d.getLastStatusCode(),
                            d.getLastError(),
                            d.getLastDurationMs(),
                            d.getAttempt(),
                            RetrySchedule.MAX_ATTEMPTS,
                            d.getLastAttemptAt(),
                            d.getStatus() == DeliveryStatus.PENDING ? d.getNextAttemptAt() : null);
                })
                .toList());
    }

    @Transactional(readOnly = true)
    public ActivityResponse activity(WebhookCaller caller, UUID id) {
        WebhookSubscription s = findToRead(caller, id);
        return new ActivityResponse(
                activities.findAllBySubscriptionIdOrderByAtDesc(s.getId(), Limit.of(ACTIVITY_SHOWN)).stream()
                        .map(a -> new ActivityResponse.ActivityEntry(
                                a.getAt(),
                                a.getAction(),
                                a.getActorType() == null
                                        ? null
                                        : new ActorDto(a.getActorType(), a.getTokenId(), a.getActorName())))
                        .toList());
    }

    // ---- secret and header ------------------------------------------------------------------

    @Transactional
    public SecretResponse revealSecret(WebhookCaller caller, UUID id) {
        WebhookSubscription s = requireSignature(requireCustom(findToChange(caller, id)));
        Instant now = clock.instant();
        record(s, ActivityAction.SECRET_REVEALED, caller, now);
        return new SecretResponse(decrypt(s, s.getSecretEncrypted()), overlapUntil(s, now));
    }

    /** Custom automations only, except that the token that created a managed one (the n8n node) may rotate it. */
    @Transactional
    public SecretResponse rotateSecret(WebhookCaller caller, UUID id) {
        WebhookSubscription s = findToChange(caller, id);
        if (s.isManaged() && !Objects.equals(caller.tokenId(), s.getTokenId())) {
            throw managed();
        }
        requireSignature(s);
        Instant now = clock.instant();
        String secret = WebhookSecrets.generate();
        s.setPreviousSecretEncrypted(s.getSecretEncrypted());
        s.setPreviousSecretUntil(now.plus(ROTATION_OVERLAP));
        s.setSecretEncrypted(encrypt(s, secret));
        record(s, ActivityAction.SECRET_ROTATED, caller, now);
        return new SecretResponse(secret, s.getPreviousSecretUntil());
    }

    /** Replaces the secret immediately, with no overlap: the user is changing both ends. */
    @Transactional
    public void setSecret(WebhookCaller caller, UUID id, String secret) {
        WebhookSubscription s = requireSignature(requireCustom(findToChange(caller, id)));
        s.setSecretEncrypted(encrypt(s, secret));
        s.setPreviousSecretEncrypted(null);
        s.setPreviousSecretUntil(null);
        record(s, ActivityAction.SECRET_SET, caller, clock.instant());
    }

    @Transactional
    public AutomationResponse setHeader(WebhookCaller caller, UUID id, HeaderRequest header) {
        WebhookSubscription s = requireCustom(findToChange(caller, id));
        WebhookSecrets.requireAllowedHeader(header.name());
        s.setHeaderName(header.name());
        s.setHeaderValueEncrypted(encrypt(s, header.value()));
        record(s, ActivityAction.HEADER_SET, caller, clock.instant());
        return toResponse(s);
    }

    @Transactional
    public void clearHeader(WebhookCaller caller, UUID id) {
        WebhookSubscription s = requireHeader(requireCustom(findToChange(caller, id)));
        if (!s.isSignatureEnabled()) {
            throw receiverAuthRequired();
        }
        s.setHeaderName(null);
        s.setHeaderValueEncrypted(null);
        record(s, ActivityAction.HEADER_CLEARED, caller, clock.instant());
    }

    @Transactional
    public HeaderResponse revealHeader(WebhookCaller caller, UUID id) {
        WebhookSubscription s = requireHeader(requireCustom(findToChange(caller, id)));
        record(s, ActivityAction.HEADER_REVEALED, caller, clock.instant());
        return new HeaderResponse(s.getHeaderName(), decrypt(s, s.getHeaderValueEncrypted()));
    }

    // ---- approved addresses -----------------------------------------------------------------

    @Transactional(readOnly = true)
    public ApprovedAddressList addresses(WebhookCaller caller) {
        // At most MAX_PER_USER rows, grouped here; a token counts only the automations it can see.
        Map<String, List<WebhookSubscription>> byHost = subscriptions.findAllByUserId(caller.userId()).stream()
                .filter(s -> visibleTo(caller, s))
                .collect(Collectors.groupingBy(WebhookSubscription::getTargetHost));
        return new ApprovedAddressList(trustedHosts.findAllByUserIdOrderByHost(caller.userId()).stream()
                .map(h -> toResponse(h, byHost.getOrDefault(h.getHost(), List.of())))
                .toList());
    }

    /**
     * Web session only. The automations sending there start with their next check; approval is read
     * from the address, never stored on them, so this changes no automation.
     */
    @Transactional
    public ApprovedAddressResult approve(WebhookCaller caller, ApproveAddressRequest request) {
        String host = WebhookTargetPolicy.normalizeHost(request.host());
        if (!host.equals(WebhookTargetPolicy.normalizeHost(request.confirmation()))) {
            throw new WebhookException(
                    WebhookErrorCode.ConfirmationMismatch, "Type " + host + " exactly to approve it.");
        }
        Optional<WebhookTrustedHost> existing = trustedHosts.findByUserIdAndHost(caller.userId(), host);
        WebhookTrustedHost row =
                existing.orElseGet(() -> addressApprovals.approve(caller.userId(), host, clock.instant()));
        List<WebhookSubscription> onHost = automationsOnHost(caller.userId(), host);
        long started = existing.isPresent() ? 0 : countChecked(onHost);
        return new ApprovedAddressResult(toResponse(row, onHost), started);
    }

    /** Web session only. The automations sending there wait for approval again, each keeping its own state. */
    @Transactional
    public RemovedAddressResult remove(WebhookCaller caller, UUID addressId) {
        WebhookTrustedHost row = trustedHosts
                .findByIdAndUserId(addressId, caller.userId())
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "Address not found"));
        trustedHosts.delete(row);
        return new RemovedAddressResult(countChecked(automationsOnHost(caller.userId(), row.getHost())));
    }

    private List<WebhookSubscription> automationsOnHost(Long userId, String host) {
        return subscriptions.findAllByUserId(userId).stream()
                .filter(s -> host.equals(s.getTargetHost()))
                .toList();
    }

    private static long countChecked(List<WebhookSubscription> automations) {
        return automations.stream().filter(s -> s.getStatus().isChecked()).count();
    }

    // ---- rules ------------------------------------------------------------------------------

    /**
     * The caller's own automation; for a token, only one whose folder its places reach. Anything
     * else gets the same 404 as an unknown id.
     */
    private WebhookSubscription findToRead(WebhookCaller caller, UUID id) {
        return subscriptions
                .findByIdAndUserId(id, caller.userId())
                .filter(s -> visibleTo(caller, s))
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "Automation not found"));
    }

    /**
     * As {@link #findToRead}, locked until the transaction ends, for every call that changes the
     * automation: it waits for a folder check's save to commit (a few seconds at most) rather than
     * failing at commit as stale.
     */
    private WebhookSubscription findToChange(WebhookCaller caller, UUID id) {
        return subscriptions
                .findByIdAndUserIdAndLock(id, caller.userId())
                .filter(automation -> visibleTo(caller, automation))
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "Automation not found"));
    }

    private static boolean visibleTo(WebhookCaller caller, WebhookSubscription s) {
        return !caller.isToken()
                || (caller.scopes().covers(s.getConnectionId())
                        && caller.scopes()
                                .grantFor(s.getConnectionId())
                                .listablePrefix(s.getBucket(), s.getPrefix())
                                .isPresent());
    }

    /** Refused before anything else is checked, in words the user can act on. */
    private static void requireMayWatchFolders(WebhookCaller caller) {
        if (!WebhookCaller.mayWatchFolders(caller.filePermissions())) {
            throw new WebhookException(
                    WebhookErrorCode.AutomationsNotAllowed,
                    "An automation lists a folder and sends a link to each new file, so this needs a token "
                            + "with \"List files\" and \"Open files\". The user can make one on the MCP access page.");
        }
    }

    /**
     * The watched folder, normalized, once the caller can list it: through their own connection or
     * a share, and for a token, inside its places. Anything else gets the same 404 as an unknown
     * connection, so a scoped token cannot probe for what it was not given.
     */
    private String requirePlace(WebhookCaller caller, AutomationForm form) {
        requireMayWatchFolders(caller);
        String folder = folderOf(form);
        gateways.requireFolder(caller.user(), caller.scopes(), form.connectionId(), form.bucket(), folder);
        return folder;
    }

    private static String folderOf(AutomationForm form) {
        String folder = KeyPrefixes.toFolderPrefix(form.prefix());
        if (folder.length() > Limits.PREFIX_MAX) {
            throw new WebhookException(WebhookErrorCode.ValidationFailed, "The folder path is too long.");
        }
        return folder;
    }

    private static UpdateAutomationRequest formOf(WebhookSubscription automation) {
        return new UpdateAutomationRequest(
                automation.getName(),
                automation.getConnectionId(),
                automation.getBucket(),
                automation.getPrefix(),
                automation.isRecursive(),
                automation.getGlob(),
                CheckInterval.ofSeconds(automation.getIntervalSeconds()),
                automation.getTargetUrl(),
                automation.getLinkMinutes(),
                automation.isSignatureEnabled());
    }

    private static void applyForm(WebhookSubscription s, AutomationForm form, String prefix, WebhookTarget target) {
        s.setName(form.name().trim());
        s.setConnectionId(form.connectionId());
        s.setBucket(form.bucket());
        s.setPrefix(prefix);
        s.setRecursive(form.recursive());
        s.setGlob(form.glob());
        s.setIntervalSeconds(form.interval().seconds());
        s.setTargetUrl(target.url());
        s.setTargetHost(target.host());
        s.setLinkMinutes(form.linkMinutes());
        s.setSignatureEnabled(form.signatureEnabled());
    }

    /**
     * A web session approves the host it types, which also starts the automations a token set up
     * there earlier; a token's automation waits for the user. True when the host is approved.
     */
    private boolean approveIfWebSession(WebhookCaller caller, String host, Instant now) {
        if (trustedHosts.existsByUserIdAndHost(caller.userId(), host)) {
            return true;
        }
        if (!caller.webSession()) {
            return false;
        }
        addressApprovals.approve(caller.userId(), host, now);
        return true;
    }

    private void requireApprovedHost(WebhookSubscription automation) {
        if (!trustedHosts.existsByUserIdAndHost(automation.getUserId(), automation.getTargetHost())) {
            throw addressNotApproved(automation.getTargetHost());
        }
    }

    private static WebhookException addressNotApproved(String host) {
        return new WebhookException(
                WebhookErrorCode.AddressNotApproved, "Approve sending to " + host + " on the Automations page first.");
    }

    private static WebhookSubscription requireCustom(WebhookSubscription s) {
        if (s.isManaged()) {
            throw managed();
        }
        return s;
    }

    private static WebhookException managed() {
        return new WebhookException(
                WebhookErrorCode.AutomationManaged, "This automation is managed by n8n; change it in the workflow.");
    }

    private static WebhookSubscription requireSignature(WebhookSubscription s) {
        if (!s.isSignatureEnabled()) {
            throw new WebhookException(
                    WebhookErrorCode.SignatureDisabled, "This automation's signature is turned off.");
        }
        return s;
    }

    private static WebhookSubscription requireHeader(WebhookSubscription s) {
        if (s.getHeaderName() == null) {
            throw new WebhookException(WebhookErrorCode.NoHeader, "This automation has no extra header.");
        }
        return s;
    }

    private static WebhookException receiverAuthRequired() {
        return new WebhookException(
                WebhookErrorCode.ReceiverAuthRequired,
                "Keep the signature or an extra header, so your app can tell these requests are from StreamVessel.");
    }

    private String encrypt(WebhookSubscription s, String value) {
        return encryptorService.encrypt(value, s.getSalt());
    }

    private String decrypt(WebhookSubscription s, String value) {
        return encryptorService.decrypt(value, s.getSalt());
    }

    private static Instant overlapUntil(WebhookSubscription s, Instant now) {
        Instant until = s.getPreviousSecretUntil();
        return until != null && until.isAfter(now) ? until : null;
    }

    /** The web app's Automations page, where the user approves a waiting host. */
    public static String approvalUrl(String frontEndBaseUrl) {
        return frontEndBaseUrl.replaceAll("/+$", "") + "/automations";
    }

    /** The Automations page, for a caller that has to send the user there (the MCP tools). */
    public String approvalUrl() {
        return approvalUrl(frontEndBaseUrl);
    }

    private void record(WebhookSubscription s, ActivityAction action, WebhookCaller caller, Instant at) {
        activities.save(WebhookActivity.of(s.getId(), action, caller.type(), caller.tokenId(), caller.name(), at));
    }

    // ---- responses --------------------------------------------------------------------------

    private AutomationResponse toResponse(WebhookSubscription s) {
        return toResponses(List.of(s)).getFirst();
    }

    /** Every row is one user's, so their approved hosts are read once. */
    private List<AutomationResponse> toResponses(List<WebhookSubscription> rows) {
        if (rows.isEmpty()) {
            return List.of();
        }
        Set<String> approvedHosts = approvedHosts(rows.getFirst().getUserId());
        Set<UUID> ids = rows.stream().map(WebhookSubscription::getConnectionId).collect(Collectors.toSet());
        Map<UUID, String> names = connections.findAllById(ids).stream()
                .collect(Collectors.toMap(S3ConnectionEntity::getId, S3ConnectionEntity::getConnectionName));
        Instant now = clock.instant();
        return rows.stream()
                .map(s -> toResponse(s, shownStatus(s, approvedHosts), names, now))
                .toList();
    }

    private static AutomationResponse toResponse(
            WebhookSubscription s, AutomationStatus status, Map<UUID, String> connectionNames, Instant now) {
        return new AutomationResponse(
                s.getId(),
                s.getName(),
                s.getConnectionId(),
                connectionNames.get(s.getConnectionId()),
                s.getBucket(),
                s.getPrefix(),
                s.isRecursive(),
                s.getGlob(),
                CheckInterval.ofSeconds(s.getIntervalSeconds()),
                s.getTargetUrl(),
                s.getTargetHost(),
                s.getLinkMinutes(),
                s.isSignatureEnabled(),
                s.getHeaderName(),
                s.isManaged() ? AutomationKind.MANAGED : AutomationKind.CUSTOM,
                s.isManaged()
                        ? new ManagedRefDto(
                                s.getManagedWorkflowId(), s.getManagedWorkflowName(), s.getManagedEditorUrl())
                        : null,
                status,
                s.getLastCheckedAt(),
                status.isChecked() ? s.getNextCheckAt() : null,
                s.getLastSentAt(),
                s.getFailingSince(),
                s.getLastStatusCode(),
                s.getMissedEvents(),
                overlapUntil(s, now),
                s.getCreatedAt(),
                new ActorDto(s.getCreatedByType(), s.getTokenId(), s.getCreatedByName()));
    }

    private Set<String> approvedHosts(Long userId) {
        return trustedHosts.findAllByUserIdOrderByHost(userId).stream()
                .map(WebhookTrustedHost::getHost)
                .collect(Collectors.toSet());
    }

    /** Waiting for approval whenever its address isn't approved; otherwise its own status. */
    private static AutomationStatus shownStatus(WebhookSubscription s, Set<String> approvedHosts) {
        return approvedHosts.contains(s.getTargetHost()) ? s.getStatus() : AutomationStatus.PENDING_APPROVAL;
    }

    private static ApprovedAddressResponse toResponse(WebhookTrustedHost h, List<WebhookSubscription> onHost) {
        return new ApprovedAddressResponse(
                h.getId(),
                h.getHost(),
                h.getApprovedAt(),
                onHost.size(),
                onHost.stream().filter(s -> INACTIVE.contains(s.getStatus())).count());
    }
}
