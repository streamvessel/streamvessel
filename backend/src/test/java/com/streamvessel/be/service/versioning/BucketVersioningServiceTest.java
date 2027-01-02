package com.streamvessel.be.service.versioning;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.streamvessel.be.activity.ConnectionActivityRecorder;
import com.streamvessel.be.controller.dto.BucketVersioningChangeDto;
import com.streamvessel.be.controller.dto.BucketVersioningRequest;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.service.S3ClientProvider;
import com.streamvessel.be.service.account.S3ConnectionService;
import com.streamvessel.be.service.share.ConnectionAccess;
import com.streamvessel.be.service.share.Grant;
import com.streamvessel.be.service.storage.BucketVersioning;
import com.streamvessel.be.service.storage.ScopeDeniedException;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StorageGateway;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

class BucketVersioningServiceTest {

    private static final UUID CONNECTION = UUID.fromString("11111111-2222-3333-4444-555555555555");
    private static final String BUCKET = "photos";
    private static final String RULE = BucketVersioningService.EXPIRY_RULE_ID;

    private final S3ConnectionService connections = mock(S3ConnectionService.class);
    private final S3ClientProvider clients = mock(S3ClientProvider.class);
    private final StorageGateway gateway = mock(StorageGateway.class);
    private final ApplicationEventPublisher events = mock(ApplicationEventPublisher.class);
    private final ConnectionActivityRecorder activity = mock(ConnectionActivityRecorder.class);
    private final BucketVersioningService service = new BucketVersioningService(connections, clients, events, activity);

    @Test
    void turningVersioningOnAddsTheExpiryRule() {
        owns(connection(null));

        BucketVersioningChangeDto change =
                service.change(42L, CONNECTION, BUCKET, new BucketVersioningRequest(true, 30));

        verify(gateway).setBucketVersioning(BUCKET, true);
        verify(gateway).expireNoncurrentVersions(BUCKET, RULE, 30);
        assertThat(change.status()).isEqualTo(BucketVersioning.ON);
        assertThat(change.oldVersionExpiry()).isEqualTo(OldVersionExpiry.EXPIRES);
        assertThat(change.expireOldVersionsAfterDays()).isEqualTo(30);
    }

    /**
     * The card's "Expire old versions" on a bucket already on: the rule changes and nothing is turned on,
     * but the bucket keeps versions, so the open requests for it are still answered.
     */
    @Test
    void onABucketAlreadyOnOnlyTheExpiryRuleChanges() {
        owns(connection(null));
        when(gateway.getBucketVersioning(BUCKET)).thenReturn(BucketVersioning.ON);

        BucketVersioningChangeDto change =
                service.change(42L, CONNECTION, BUCKET, new BucketVersioningRequest(true, 90));

        verify(gateway, never()).setBucketVersioning(anyString(), anyBoolean());
        verify(gateway).expireNoncurrentVersions(BUCKET, RULE, 90);
        verifyNoInteractions(activity);
        verify(events).publishEvent(new BucketVersioningTurnedOn(42L, CONNECTION, BUCKET));
        assertThat(change.oldVersionExpiry()).isEqualTo(OldVersionExpiry.EXPIRES);
        assertThat(change.expireOldVersionsAfterDays()).isEqualTo(90);
    }

    @Test
    void noExpiryKeepsOldVersionsAndRemovesTheRule() {
        owns(connection(null));

        BucketVersioningChangeDto change =
                service.change(42L, CONNECTION, BUCKET, new BucketVersioningRequest(true, null));

        verify(gateway).expireNoncurrentVersions(BUCKET, RULE, null);
        assertThat(change.oldVersionExpiry()).isEqualTo(OldVersionExpiry.KEPT_UNTIL_DELETED);
    }

    @Test
    void suspendingLeavesTheLifecycleAlone() {
        owns(connection(null));

        BucketVersioningChangeDto change =
                service.change(42L, CONNECTION, BUCKET, new BucketVersioningRequest(false, 30));

        verify(gateway).setBucketVersioning(BUCKET, false);
        verify(gateway, never()).expireNoncurrentVersions(anyString(), anyString(), any());
        assertThat(change.status()).isEqualTo(BucketVersioning.SUSPENDED);
        assertThat(change.oldVersionExpiry()).isEqualTo(OldVersionExpiry.UNCHANGED);
    }

    @Test
    void aProviderWithoutLifecycleRulesStillGetsVersioning() {
        owns(connection(null));
        doThrow(StorageException.service("NotImplemented", 501, "Not implemented", null))
                .when(gateway)
                .expireNoncurrentVersions(BUCKET, RULE, 30);

        BucketVersioningChangeDto change =
                service.change(42L, CONNECTION, BUCKET, new BucketVersioningRequest(true, 30));

        assertThat(change.status()).isEqualTo(BucketVersioning.ON);
        assertThat(change.oldVersionExpiry()).isEqualTo(OldVersionExpiry.NOT_SUPPORTED);
    }

    @Test
    void aRefusedLifecycleRuleIsReportedWithVersioningOn() {
        owns(connection(null));
        doThrow(StorageException.service("AccessDenied", 403, "Access Denied", null))
                .when(gateway)
                .expireNoncurrentVersions(BUCKET, RULE, 30);

        BucketVersioningChangeDto change =
                service.change(42L, CONNECTION, BUCKET, new BucketVersioningRequest(true, 30));

        assertThat(change.status()).isEqualTo(BucketVersioning.ON);
        assertThat(change.oldVersionExpiry()).isEqualTo(OldVersionExpiry.FAILED);
        assertThat(change.provider().status()).isEqualTo(403);
    }

    @Test
    void aRefusedVersioningCallReachesTheAdvice() {
        owns(connection(null));
        doThrow(StorageException.service("AccessDenied", 403, "Access Denied", null))
                .when(gateway)
                .setBucketVersioning(BUCKET, true);

        assertThatThrownBy(() -> service.change(42L, CONNECTION, BUCKET, new BucketVersioningRequest(true, 30)))
                .isInstanceOf(StorageException.class);
        verify(gateway, never()).expireNoncurrentVersions(anyString(), anyString(), any());
    }

    @Test
    void aStorageAnswering501ToTurningOnHasNoVersioning() {
        owns(connection(null));
        doThrow(StorageException.service("NotImplemented", 501, "PutBucketVersioning not implemented", null))
                .when(gateway)
                .setBucketVersioning(BUCKET, true);

        assertThatThrownBy(() -> service.change(42L, CONNECTION, BUCKET, new BucketVersioningRequest(true, 30)))
                .isInstanceOf(VersioningNotSupportedException.class);
        verify(gateway, never()).expireNoncurrentVersions(anyString(), anyString(), any());
        verifyNoInteractions(events);
    }

    @Test
    void aConnectionScopedToAnotherBucketIsOutOfScope() {
        owns(connection("other/"));

        assertThatThrownBy(() -> service.change(42L, CONNECTION, BUCKET, new BucketVersioningRequest(true, 30)))
                .isInstanceOf(ScopeDeniedException.class);
        verifyNoInteractions(gateway);
    }

    @Test
    void aConnectionScopedToAFolderCannotChangeTheWholeBucket() {
        owns(connection(BUCKET + "/team/"));

        assertThatThrownBy(() -> service.change(42L, CONNECTION, BUCKET, new BucketVersioningRequest(true, 30)))
                .isInstanceOf(ScopedConnectionException.class);
        verify(gateway, never()).setBucketVersioning(anyString(), anyBoolean());
    }

    @Test
    void aConnectionScopedToTheWholeBucketMayChangeIt() {
        owns(connection(BUCKET + "/"));

        service.change(42L, CONNECTION, BUCKET, new BucketVersioningRequest(true, 30));

        verify(gateway).setBucketVersioning(BUCKET, true);
    }

    @Test
    void someoneElsesConnectionIsNotFound() {
        when(connections.getConnection(42L, CONNECTION)).thenThrow(new ResponseStatusException(HttpStatus.NOT_FOUND));

        assertThatThrownBy(() -> service.change(42L, CONNECTION, BUCKET, new BucketVersioningRequest(true, 30)))
                .isInstanceOf(ResponseStatusException.class)
                .extracting(e -> ((ResponseStatusException) e).getStatusCode())
                .isEqualTo(HttpStatus.NOT_FOUND);
    }

    @Test
    void aBlankBucketIsABadRequestBeforeAnyCall() {
        assertThatThrownBy(() -> service.change(42L, CONNECTION, " ", new BucketVersioningRequest(true, 30)))
                .extracting(e -> ((ResponseStatusException) e).getStatusCode())
                .isEqualTo(HttpStatus.BAD_REQUEST);
        verifyNoInteractions(connections, clients);
    }

    @Test
    void readingAnswersTheStatus() {
        ConnectionAccess access = ConnectionAccess.asOwner(connection(null));
        when(clients.getStorageGateway(access, Grant.UNRESTRICTED, BUCKET)).thenReturn(gateway);
        when(gateway.getBucketVersioning(BUCKET)).thenReturn(BucketVersioning.SUSPENDED);

        assertThat(service.read(access, BUCKET).status()).isEqualTo(BucketVersioning.SUSPENDED);
    }

    @Test
    void readingFromAProviderWithoutVersioningAnswersNotSupported() {
        ConnectionAccess access = ConnectionAccess.asOwner(connection(null));
        when(clients.getStorageGateway(access, Grant.UNRESTRICTED, BUCKET)).thenReturn(gateway);
        when(gateway.getBucketVersioning(BUCKET))
                .thenThrow(StorageException.service("NotImplemented", 501, "Not implemented", null));

        assertThat(service.read(access, BUCKET).status()).isEqualTo(BucketVersioning.NOT_SUPPORTED);
    }

    // --- the facts beside the status ----------------------------------------------------------

    private ConnectionAccess ownerReading(S3ConnectionEntity connection, BucketVersioning status) {
        ConnectionAccess access = ConnectionAccess.asOwner(connection);
        when(clients.getStorageGateway(access, Grant.UNRESTRICTED, BUCKET)).thenReturn(gateway);
        when(gateway.getBucketVersioning(BUCKET)).thenReturn(status);
        when(gateway.readNoncurrentVersionExpiry(BUCKET))
                .thenReturn(com.streamvessel.be.service.storage.NoncurrentVersionExpiry.NEVER);
        return access;
    }

    @Test
    void anOwnerOfTheWholeBucketMayChangeItAndReadsTheLifecycle() {
        ConnectionAccess access = ownerReading(connection(null), BucketVersioning.ON);
        when(gateway.readNoncurrentVersionExpiry(BUCKET))
                .thenReturn(new com.streamvessel.be.service.storage.NoncurrentVersionExpiry(30));

        var facts = service.describe(access, BUCKET);

        assertThat(facts.canChange()).isTrue();
        assertThat(facts.managedByProvider()).isFalse();
        assertThat(facts.mfaDelete()).isFalse();
        assertThat(facts.objectLock()).isFalse();
        assertThat(facts.oldVersionExpiry()).isEqualTo(OldVersionExpiry.EXPIRES);
        assertThat(facts.expireOldVersionsAfterDays()).isEqualTo(30);
    }

    @Test
    void objectLockOrMfaDeleteKeepTheToggleFromBeingOffered() {
        ConnectionAccess access = ownerReading(connection(null), BucketVersioning.ON);
        when(gateway.isObjectLockOn(BUCKET)).thenReturn(true);
        assertThat(service.describe(access, BUCKET).canChange()).isFalse();

        when(gateway.isObjectLockOn(BUCKET)).thenReturn(false);
        when(gateway.isMfaDeleteOn(BUCKET)).thenReturn(true);
        assertThat(service.describe(access, BUCKET).canChange()).isFalse();
    }

    @Test
    void aConnectionScopedToAFolderIsNotOfferedTheToggle() {
        ConnectionAccess access = ownerReading(connection(BUCKET + "/team/"), BucketVersioning.NEVER_ON);

        assertThat(service.describe(access, BUCKET).canChange()).isFalse();
    }

    @Test
    void backblazeAndAProvidersOwnConnectionAreManagedByTheProvider() {
        S3ConnectionEntity b2 = connection(null);
        b2.setServiceEndpoint("https://s3.us-west-004.backblazeb2.com");
        var facts = service.describe(ownerReading(b2, BucketVersioning.ON), BUCKET);
        assertThat(facts.managedByProvider()).isTrue();
        assertThat(facts.canChange()).isFalse();

        S3ConnectionEntity federated = connection(null);
        federated.setCredentialMode(com.streamvessel.be.repository.entity.CredentialMode.FEDERATED);
        assertThat(service.describe(ownerReading(federated, BucketVersioning.ON), BUCKET)
                        .canChange())
                .isFalse();
    }

    @Test
    void aMalformedEndpointIsNotTheProvidersAndDoesNotFailTheStatus() {
        S3ConnectionEntity odd = connection(null);
        odd.setServiceEndpoint("https://bad host^name");
        var facts = service.describe(ownerReading(odd, BucketVersioning.ON), BUCKET);
        assertThat(facts.managedByProvider()).isFalse();
    }

    @Test
    void aFactTheStorageRefusesReadsAsUnknownWithoutFailingTheStatus() {
        ConnectionAccess access = ownerReading(connection(null), BucketVersioning.ON);
        StorageException denied = StorageException.service("AccessDenied", 403, "Access Denied", null);
        when(gateway.isObjectLockOn(BUCKET)).thenThrow(denied);
        when(gateway.readNoncurrentVersionExpiry(BUCKET)).thenThrow(denied);

        var facts = service.describe(access, BUCKET);

        assertThat(facts.status()).isEqualTo(BucketVersioning.ON);
        assertThat(facts.objectLock()).isNull();
        assertThat(facts.oldVersionExpiry()).isEqualTo(OldVersionExpiry.FAILED);
    }

    @Test
    void anAzureConnectionSaysWhatItCannotTellAndChangesNothing() {
        S3ConnectionEntity azure = connection(null);
        azure.setConnector(com.streamvessel.be.repository.entity.Connector.AZURE);
        owns(azure);

        var facts = service.describe(ownerReading(azure, BucketVersioning.NOT_REPORTED), BUCKET);

        assertThat(facts.status()).isEqualTo(BucketVersioning.NOT_REPORTED);
        assertThat(facts.canChange()).isFalse();
        assertThat(facts.oldVersionExpiry()).isNull();
        assertThatThrownBy(() -> service.change(42L, CONNECTION, BUCKET, new BucketVersioningRequest(true, null)))
                .isInstanceOf(org.springframework.web.server.ResponseStatusException.class);
        verify(gateway, never()).setBucketVersioning(anyString(), org.mockito.ArgumentMatchers.anyBoolean());
    }

    @Test
    void aRecipientReadsTheStatusAlone() {
        ConnectionAccess access =
                ConnectionAccess.asRecipient(connection(null), Grant.UNRESTRICTED, java.util.List.of());
        when(clients.getStorageGateway(access, Grant.UNRESTRICTED, BUCKET)).thenReturn(gateway);
        when(gateway.getBucketVersioning(BUCKET)).thenReturn(BucketVersioning.ON);

        var facts = service.describe(access, BUCKET);

        assertThat(facts.canChange()).isFalse();
        assertThat(facts.mfaDelete()).isNull();
        verify(gateway, never()).isObjectLockOn(anyString());
    }

    @Test
    void aProvidersOwnConnectionCannotChangeVersioning() {
        S3ConnectionEntity federated = connection(null);
        federated.setCredentialMode(com.streamvessel.be.repository.entity.CredentialMode.FEDERATED);
        owns(federated);

        assertThatThrownBy(() -> service.change(42L, CONNECTION, BUCKET, new BucketVersioningRequest(true, null)))
                .isInstanceOf(com.streamvessel.be.provider.federation.FederatedConnectionLockedException.class);
        verify(gateway, never()).setBucketVersioning(anyString(), anyBoolean());
    }

    private void owns(S3ConnectionEntity connection) {
        when(connections.getConnection(42L, CONNECTION)).thenReturn(connection);
        when(clients.getStorageGateway(connection, BUCKET)).thenReturn(gateway);
    }

    private static S3ConnectionEntity connection(String bucketPath) {
        S3ConnectionEntity entity = new S3ConnectionEntity();
        entity.setId(CONNECTION);
        entity.setUserId(42L);
        entity.setBucketPath(bucketPath);
        return entity;
    }
}
