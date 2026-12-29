package com.streamvessel.be.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.controller.dto.settings.PermissionUpdate;
import com.streamvessel.be.controller.dto.settings.ShareRequest;
import com.streamvessel.be.repository.entity.ConnectionShareEntity;
import com.streamvessel.be.repository.entity.SharePermission;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.service.AuthService;
import com.streamvessel.be.service.share.ConnectionShareService;
import com.streamvessel.be.service.share.Grant;
import com.streamvessel.be.service.share.GrantedShare;
import com.streamvessel.be.service.share.InvitationMail;
import com.streamvessel.be.service.share.PermissionChange;
import com.streamvessel.be.service.share.Revocation;
import com.streamvessel.be.service.share.ShareChangeNotification;
import com.streamvessel.be.service.share.ShareNotificationService;
import com.streamvessel.be.service.share.upload.ShareUploadService;
import java.time.LocalDateTime;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.core.task.TaskRejectedException;
import org.springframework.dao.QueryTimeoutException;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

/**
 * The grant commits before its notification is described, so nothing about describing or queuing
 * one may turn a stored grant into a failure the client will retry.
 */
class ConnectionShareControllerTest {

    private final AuthService authService = mock(AuthService.class);
    private final ConnectionShareService connectionShareService = mock(ConnectionShareService.class);
    private final ShareNotificationService shareNotificationService = mock(ShareNotificationService.class);
    private final ConnectionShareController controller = new ConnectionShareController(
            authService, connectionShareService, shareNotificationService, mock(ShareUploadService.class));

    private final UUID connectionId = UUID.randomUUID();

    private ShareRequest request() {
        ShareRequest request = new ShareRequest();
        request.setConnectionId(connectionId);
        request.setRecipientEmail("r@test.com");
        request.setPermission(SharePermission.READ);
        return request;
    }

    private GrantedShare stubGrant() {
        User owner = new User();
        owner.setId(1L);
        owner.setEmail("o@test.com");
        when(authService.getUser()).thenReturn(owner);

        ConnectionShareEntity share = new ConnectionShareEntity();
        share.setId(UUID.randomUUID());
        share.setConnectionId(connectionId);
        share.setRecipientEmail("r@test.com");
        share.setPermission(SharePermission.READ);
        share.setCreatedAt(LocalDateTime.now());
        // A mail due, or the controller skips the notification call entirely and
        // both tests below would pass without exercising notifyQuietly at all.
        GrantedShare granted = new GrantedShare(share, null, InvitationMail.FIRST_INVITATION, null);
        when(connectionShareService.share(any(), any(), any(), any(), any(), any(), any()))
                .thenReturn(granted);
        return granted;
    }

    @Test
    void returnsTheGrantWhenTheConnectionVanishesBeforeTheNotificationIsDescribed() {
        GrantedShare granted = stubGrant();
        when(connectionShareService.describeNotification(any(), any()))
                .thenThrow(new ResponseStatusException(HttpStatus.NOT_FOUND, "S3 connection not found"));

        assertThat(controller.share(request()).shareId())
                .isEqualTo(granted.share().getId());
    }

    /**
     * {@code describeNotification} runs after the grant has committed and hits the database again
     * to re-read the connection; a transient failure there must not turn an already-successful
     * grant into a 500 the caller would retry.
     */
    @Test
    void returnsTheGrantWhenDescribingTheNotificationHitsATransientDatabaseFailure() {
        GrantedShare granted = stubGrant();
        when(connectionShareService.describeNotification(any(), any())).thenThrow(new QueryTimeoutException("db blip"));

        assertThat(controller.share(request()).shareId())
                .isEqualTo(granted.share().getId());
    }

    @Test
    void returnsTheGrantWhenTheNotificationQueueIsFull() {
        GrantedShare granted = stubGrant();
        org.mockito.Mockito.doThrow(new TaskRejectedException("full"))
                .when(shareNotificationService)
                .notifyOnGrant(any());

        assertThat(controller.share(request()).shareId())
                .isEqualTo(granted.share().getId());
    }

    /** A grant the daily limit holds back says so and dispatches nothing. */
    @Test
    void aWithheldInvitationEmailIsReportedAndNotDispatched() {
        User owner = new User();
        owner.setId(1L);
        when(authService.getUser()).thenReturn(owner);
        ConnectionShareEntity share = new ConnectionShareEntity();
        share.setId(UUID.randomUUID());
        share.setConnectionId(connectionId);
        share.setRecipientEmail("r@test.com");
        share.setPermission(SharePermission.READ);
        share.setCreatedAt(LocalDateTime.now());
        java.time.Instant availableAt = java.time.Instant.parse("2026-12-16T10:00:00Z");
        when(connectionShareService.share(any(), any(), any(), any(), any(), any(), any()))
                .thenReturn(new GrantedShare(share, null, InvitationMail.REPEAT_INVITATION, null));
        when(connectionShareService.invitationEmailWithheld(any())).thenReturn(true);
        when(connectionShareService.invitationResendAvailableAt(any())).thenReturn(java.util.Optional.of(availableAt));

        var answer = controller.share(request());

        assertThat(answer.invitationEmailWithheld()).isTrue();
        assertThat(answer.invitationResendAvailableAt()).isEqualTo(availableAt);
        org.mockito.Mockito.verify(shareNotificationService, org.mockito.Mockito.never())
                .notifyOnGrant(any());
    }

    @Test
    void doesNotNotifyWhenTheInvitationWasNotInserted() {
        User owner = new User();
        owner.setId(1L);
        owner.setEmail("o@test.com");
        when(authService.getUser()).thenReturn(owner);

        ConnectionShareEntity share = new ConnectionShareEntity();
        share.setId(UUID.randomUUID());
        share.setConnectionId(connectionId);
        share.setRecipientEmail("r@test.com");
        share.setPermission(SharePermission.READ);
        share.setCreatedAt(LocalDateTime.now());
        // A re-grant to an already-invited pair: nothing to mail, so nothing should be described
        // either — describing costs a read, and this path must stay as cheap as possible.
        GrantedShare granted = new GrantedShare(share, null, InvitationMail.NOT_DUE, null);
        when(connectionShareService.share(any(), any(), any(), any(), any(), any(), any()))
                .thenReturn(granted);

        controller.share(request());

        verify(shareNotificationService, never()).notifyOnGrant(any());
        verify(connectionShareService, never()).describeNotification(any(), any());
    }

    @Test
    void aResendStillSurfacesAMissingShare() {
        User owner = new User();
        owner.setId(1L);
        when(authService.getUser()).thenReturn(owner);
        UUID shareId = UUID.randomUUID();
        when(connectionShareService.prepareResend(owner, shareId))
                .thenThrow(new ResponseStatusException(HttpStatus.NOT_FOUND, "Share not found"));

        // Nothing about the share itself changes on a resend, so its failures are the caller's answer.
        org.assertj.core.api.Assertions.assertThatThrownBy(() -> controller.notifyRecipient(shareId))
                .isInstanceOf(ResponseStatusException.class);
        verify(shareNotificationService, never()).resend(any());
    }

    // --- updatePermission --------------------------------------------------------------------------

    private User owner() {
        User owner = new User();
        owner.setId(1L);
        owner.setEmail("o@test.com");
        when(authService.getUser()).thenReturn(owner);
        return owner;
    }

    private ConnectionShareEntity shareAt(SharePermission permission) {
        ConnectionShareEntity share = new ConnectionShareEntity();
        share.setId(UUID.randomUUID());
        share.setConnectionId(connectionId);
        share.setRecipientEmail("r@test.com");
        share.setPermission(permission);
        share.setCreatedAt(LocalDateTime.now());
        return share;
    }

    private PermissionUpdate updateTo(SharePermission permission) {
        return new PermissionUpdate(permission);
    }

    private static ShareChangeNotification notification() {
        return new ShareChangeNotification(
                UUID.randomUUID(),
                "r@test.com",
                "o@test.com",
                "conn",
                "s3://bucket/prefix/",
                SharePermission.READ,
                false);
    }

    @Test
    void aDowngradeNotifiesTheRecipient() {
        User owner = owner();
        UUID shareId = UUID.randomUUID();
        GrantedShare granted = new GrantedShare(shareAt(SharePermission.READ), null, InvitationMail.NOT_DUE, null);
        PermissionChange change = new PermissionChange(granted, SharePermission.FULL, Grant.NONE);
        when(connectionShareService.updatePermission(owner, shareId, SharePermission.READ, null))
                .thenReturn(change);
        ShareChangeNotification notification = notification();
        when(connectionShareService.describeChangeNotification(owner, granted, Grant.NONE))
                .thenReturn(Optional.of(notification));

        controller.updatePermission(shareId, updateTo(SharePermission.READ));

        verify(connectionShareService).describeChangeNotification(owner, granted, Grant.NONE);
        verify(shareNotificationService).notifyOnChange(notification);
    }

    @Test
    void anUpgradeDoesNotNotifyTheRecipient() {
        User owner = owner();
        UUID shareId = UUID.randomUUID();
        GrantedShare granted = new GrantedShare(shareAt(SharePermission.FULL), null, InvitationMail.NOT_DUE, null);
        PermissionChange change = new PermissionChange(granted, SharePermission.READ, Grant.NONE);
        when(connectionShareService.updatePermission(owner, shareId, SharePermission.FULL, null))
                .thenReturn(change);

        controller.updatePermission(shareId, updateTo(SharePermission.FULL));

        verify(shareNotificationService, never()).notifyOnChange(any());
        verify(connectionShareService, never()).describeChangeNotification(any(), any(), any());
    }

    /** A downgrade the service decides is a no-op for the recipient's actual access — whatever the
     *  reason — must not notify, even though {@code isDowngrade()} is true for the touched row
     *  alone; the controller does not evaluate that decision itself. */
    @Test
    void aDowngradeThatChangesNothingEffectivelyDoesNotNotify() {
        User owner = owner();
        UUID shareId = UUID.randomUUID();
        GrantedShare granted = new GrantedShare(shareAt(SharePermission.READ), null, InvitationMail.NOT_DUE, null);
        PermissionChange change = new PermissionChange(granted, SharePermission.FULL, Grant.NONE);
        when(connectionShareService.updatePermission(owner, shareId, SharePermission.READ, null))
                .thenReturn(change);
        when(connectionShareService.describeChangeNotification(owner, granted, Grant.NONE))
                .thenReturn(Optional.empty());

        controller.updatePermission(shareId, updateTo(SharePermission.READ));

        verify(shareNotificationService, never()).notifyOnChange(any());
    }

    @Test
    void aDowngradeReturnsTheGrantEvenWhenTheConnectionVanishesBeforeItIsDescribed() {
        User owner = owner();
        UUID shareId = UUID.randomUUID();
        GrantedShare granted = new GrantedShare(shareAt(SharePermission.READ), null, InvitationMail.NOT_DUE, null);
        PermissionChange change = new PermissionChange(granted, SharePermission.FULL, Grant.NONE);
        when(connectionShareService.updatePermission(owner, shareId, SharePermission.READ, null))
                .thenReturn(change);
        when(connectionShareService.describeChangeNotification(owner, granted, Grant.NONE))
                .thenThrow(new ResponseStatusException(HttpStatus.NOT_FOUND, "S3 connection not found"));

        assertThat(controller
                        .updatePermission(shareId, updateTo(SharePermission.READ))
                        .shareId())
                .isEqualTo(granted.share().getId());
    }

    /** The permission change already committed; a transient failure re-reading the connection to
     *  describe its mail must not turn that success into a 500. */
    @Test
    void aDowngradeReturnsTheGrantWhenDescribingItHitsATransientDatabaseFailure() {
        User owner = owner();
        UUID shareId = UUID.randomUUID();
        GrantedShare granted = new GrantedShare(shareAt(SharePermission.READ), null, InvitationMail.NOT_DUE, null);
        PermissionChange change = new PermissionChange(granted, SharePermission.FULL, Grant.NONE);
        when(connectionShareService.updatePermission(owner, shareId, SharePermission.READ, null))
                .thenReturn(change);
        when(connectionShareService.describeChangeNotification(owner, granted, Grant.NONE))
                .thenThrow(new QueryTimeoutException("db blip"));

        assertThat(controller
                        .updatePermission(shareId, updateTo(SharePermission.READ))
                        .shareId())
                .isEqualTo(granted.share().getId());
    }

    // --- revoke --------------------------------------------------------------------------------------

    @Test
    void revokingNotifiesTheRecipient() {
        User owner = owner();
        UUID shareId = UUID.randomUUID();
        GrantedShare granted = new GrantedShare(shareAt(SharePermission.READ), null, InvitationMail.NOT_DUE, null);
        Revocation revocation = new Revocation(granted, Grant.NONE);
        when(connectionShareService.revoke(owner, shareId)).thenReturn(revocation);
        ShareChangeNotification notification = notification();
        when(connectionShareService.describeChangeNotification(owner, granted, Grant.NONE))
                .thenReturn(Optional.of(notification));

        controller.revoke(shareId);

        verify(connectionShareService).describeChangeNotification(owner, granted, Grant.NONE);
        verify(shareNotificationService).notifyOnChange(notification);
    }

    /** A revoke the service decides is a no-op for the recipient's actual access — whatever the
     *  reason — must not notify; the controller does not evaluate that decision itself. */
    @Test
    void revokingAShareThatChangesNothingEffectivelyDoesNotNotify() {
        User owner = owner();
        UUID shareId = UUID.randomUUID();
        GrantedShare granted = new GrantedShare(shareAt(SharePermission.READ), null, InvitationMail.NOT_DUE, null);
        Revocation revocation = new Revocation(granted, Grant.NONE);
        when(connectionShareService.revoke(owner, shareId)).thenReturn(revocation);
        when(connectionShareService.describeChangeNotification(owner, granted, Grant.NONE))
                .thenReturn(Optional.empty());

        controller.revoke(shareId);

        verify(shareNotificationService, never()).notifyOnChange(any());
    }

    @Test
    void revokingSurvivesAFullNotificationQueue() {
        User owner = owner();
        UUID shareId = UUID.randomUUID();
        GrantedShare granted = new GrantedShare(shareAt(SharePermission.READ), null, InvitationMail.NOT_DUE, null);
        Revocation revocation = new Revocation(granted, Grant.NONE);
        when(connectionShareService.revoke(owner, shareId)).thenReturn(revocation);
        when(connectionShareService.describeChangeNotification(owner, granted, Grant.NONE))
                .thenReturn(Optional.of(notification()));
        org.mockito.Mockito.doThrow(new TaskRejectedException("full"))
                .when(shareNotificationService)
                .notifyOnChange(any());

        // The revoke itself must not fail even though queueing its notification did.
        controller.revoke(shareId);
    }

    /** The delete already committed; a transient failure describing its mail must not turn that
     *  success into a 500 inviting a retry of a revoke that already happened. */
    @Test
    void revokingSurvivesATransientDatabaseFailureWhileDescribingTheNotification() {
        User owner = owner();
        UUID shareId = UUID.randomUUID();
        GrantedShare granted = new GrantedShare(shareAt(SharePermission.READ), null, InvitationMail.NOT_DUE, null);
        Revocation revocation = new Revocation(granted, Grant.NONE);
        when(connectionShareService.revoke(owner, shareId)).thenReturn(revocation);
        when(connectionShareService.describeChangeNotification(owner, granted, Grant.NONE))
                .thenThrow(new QueryTimeoutException("db blip"));

        // The revoke itself must not fail even though describing its notification did.
        controller.revoke(shareId);
    }
}
