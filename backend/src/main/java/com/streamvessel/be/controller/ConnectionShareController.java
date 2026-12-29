package com.streamvessel.be.controller;

import com.streamvessel.be.controller.dto.settings.ConnectionShareDto;
import com.streamvessel.be.controller.dto.settings.PendingShareDto;
import com.streamvessel.be.controller.dto.settings.PermissionUpdate;
import com.streamvessel.be.controller.dto.settings.ShareRequest;
import com.streamvessel.be.controller.dto.settings.ShareUploadsDto;
import com.streamvessel.be.service.AuthService;
import com.streamvessel.be.service.share.ConnectionShareService;
import com.streamvessel.be.service.share.GrantedShare;
import com.streamvessel.be.service.share.InvitationMail;
import com.streamvessel.be.service.share.PermissionChange;
import com.streamvessel.be.service.share.Revocation;
import com.streamvessel.be.service.share.ShareNotificationService;
import com.streamvessel.be.service.share.upload.ShareUploadService;
import jakarta.validation.Valid;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.core.task.TaskRejectedException;
import org.springframework.dao.DataAccessException;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

/**
 * Sharing has its own surface rather than hanging off the connection endpoints: a share outlives
 * the connection it points at, and only the owner ever manages one.
 *
 * <p>The recipient's *browse* view is not here — {@code GET /api/s3/connections?include=shared}
 * already returns what they hold, and only once accepted. Their accept/decline verbs and the
 * pending listing are, because those are operations on an invitation rather than a way of listing
 * connections.
 */
@RestController
@Slf4j
@RequestMapping("/api/s3/shares")
@RequiredArgsConstructor
public class ConnectionShareController {

    private final AuthService authService;
    private final ConnectionShareService connectionShareService;
    private final ShareNotificationService shareNotificationService;
    private final ShareUploadService shareUploadService;

    /** Grants one scope. Re-sharing a scope the recipient already holds updates its level. */
    @PostMapping
    public ConnectionShareDto share(@RequestBody @Valid ShareRequest request) {
        var owner = authService.getUser();
        GrantedShare granted = connectionShareService.share(
                owner,
                request.getConnectionId(),
                request.getRecipientEmail(),
                request.getBucket(),
                request.getKeyPrefix(),
                request.getPermission(),
                request.getHistory());
        boolean withheld = connectionShareService.invitationEmailWithheld(granted);
        // See ConnectionShareService#invitationMail: a pending invitation that is news to the
        // recipient. A further scope on an invitation already mailed, or an accepted pair, is silent.
        if (granted.invitationMail() != InvitationMail.NOT_DUE && !withheld) {
            // After share() returns, so nothing holds a pooled connection across the provider
            // call. The dispatch itself is async, so the response time does not depend on it.
            notifyQuietly(() -> shareNotificationService.notifyOnGrant(
                    connectionShareService.describeNotification(owner, granted)));
        }
        return ConnectionShareDto.fromGranted(
                granted, connectionShareService.invitationResendAvailableAt(granted), withheld);
    }

    /**
     * The remedy for a notification that landed in spam, a typo, a share older than the notification, or an
     * invitation the recipient declined by mistake (re-offered first). 202 rather than 200: the
     * send has not happened when this returns. 429 when the pair's resends for today are used up
     * ({@code RefusalAdvice}); the share stays valid.
     */
    @PostMapping("/{shareId}/notify")
    @ResponseStatus(HttpStatus.ACCEPTED)
    public void notifyRecipient(@PathVariable UUID shareId) {
        var owner = authService.getUser();
        GrantedShare granted = connectionShareService.prepareResend(owner, shareId);
        // Not quiet: a missing share or connection is the caller's answer.
        shareNotificationService.resend(connectionShareService.describeNotification(owner, granted));
    }

    /**
     * The write behind {@code notification} — a grant, a downgrade or a revoke — is already
     * committed, so nothing about describing or queuing the mail may fail the response: neither a
     * full queue, a connection deleted between the commit and the description, nor a transient
     * database failure while {@code describeNotification}/{@code describeChangeNotification}
     * re-reads it — both now run after the commit, on their own read against the database. For a
     * grant, a mail dropped here leaves {@code notifiedAt} null, so the next grant to the pair or an
     * explicit resend retries it. A downgrade or a revoke has no equivalent resend.
     *
     * <p>{@link DataAccessException} is the line: it covers the infrastructure noise a re-read can
     * hit (a dropped connection, a lock timeout, a query that timed out) without covering a bug
     * elsewhere in the request — a {@code NullPointerException} or any other unchecked exception
     * still propagates and still 500s, because that failure has nothing to do with the write having
     * already committed.
     */
    private void notifyQuietly(Runnable notification) {
        try {
            notification.run();
        } catch (TaskRejectedException | ResponseStatusException | DataAccessException e) {
            log.warn("Share notification was not dispatched; the committed write is unaffected", e);
        }
    }

    /** Everything the caller has shared; narrow to one connection with {@code ?connectionId=}. */
    @GetMapping
    public List<ConnectionShareDto> granted(@RequestParam(required = false) UUID connectionId) {
        var owner = authService.getUser();
        List<GrantedShare> granted = connectionShareService.findGranted(owner, connectionId);
        Map<UUID, Instant> lastUploads = shareUploadService.lastUploads(
                granted.stream().map(GrantedShare::share).toList());
        return granted.stream()
                .map(share -> ConnectionShareDto.fromGranted(
                        share,
                        connectionShareService.invitationResendAvailableAt(share),
                        false,
                        lastUploads.get(share.share().getId())))
                .toList();
    }

    /**
     * What an Upload only person sent through this share: the newest files and when the last one
     * arrived. Owner-only; 404 for anyone else, as for every other owner-only share call.
     */
    @GetMapping("/{shareId}/uploads")
    public ShareUploadsDto uploads(@PathVariable UUID shareId) {
        return ShareUploadsDto.of(shareUploadService.uploadsFor(authService.getUser(), shareId));
    }

    /**
     * Upgrades and no-op re-sets stay silent, cheaply — {@code isDowngrade()} needs no extra read.
     * A downgrade that leaves the recipient's effective access at the touched scope's own path
     * unaffected — a wider scope already covers as much there — also stays silent, but only
     * {@code describeChangeNotification} can tell the two apart, so it always runs once a downgrade
     * is detected. Mail goes out only to a recipient whose invitation is currently accepted —
     * {@code notifyOnChange}'s own claim is what enforces that, not this method.
     */
    @PutMapping("/{shareId}")
    public ConnectionShareDto updatePermission(
            @PathVariable UUID shareId, @RequestBody @Valid PermissionUpdate update) {
        var owner = authService.getUser();
        PermissionChange change =
                connectionShareService.updatePermission(owner, shareId, update.permission(), update.history());
        if (change.isDowngrade()) {
            notifyQuietly(() -> connectionShareService
                    .describeChangeNotification(owner, change.granted(), change.before())
                    .ifPresent(shareNotificationService::notifyOnChange));
        }
        return ConnectionShareDto.fromGranted(
                change.granted(),
                connectionShareService.invitationResendAvailableAt(change.granted()),
                false,
                shareUploadService
                        .lastUploads(List.of(change.granted().share()))
                        .get(change.granted().share().getId()));
    }

    @DeleteMapping("/{shareId}")
    public void revoke(@PathVariable UUID shareId) {
        var owner = authService.getUser();
        Revocation revocation = connectionShareService.revoke(owner, shareId);
        notifyQuietly(() -> connectionShareService
                .describeChangeNotification(owner, revocation.granted(), revocation.before())
                .ifPresent(shareNotificationService::notifyOnChange));
    }

    /** Recipient-side. 204 on success; 404 exactly when the caller holds no invitation for this
     *  connection — otherwise this becomes a share-existence probe. */
    @PostMapping("/received/{connectionId}/accept")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void accept(@PathVariable UUID connectionId) {
        connectionShareService.accept(authService.getUser(), connectionId);
    }

    /**
     * Recipient-side. Idempotent, and resolved through the invitation rather than the share
     * queries — declining is exactly what makes those return nothing, so a decline routed through
     * them could never be repeated.
     */
    @DeleteMapping("/received/{connectionId}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void decline(@PathVariable UUID connectionId) {
        connectionShareService.decline(authService.getUser(), connectionId);
    }

    /** Invitations awaiting an answer, so accept/decline is reachable. Accepted connections stay
     *  on {@code GET /api/s3/connections?include=shared}. */
    @GetMapping("/received/pending")
    public List<PendingShareDto> pending() {
        return connectionShareService.findPending(authService.getUser()).stream()
                .map(PendingShareDto::fromPendingShare)
                .toList();
    }
}
