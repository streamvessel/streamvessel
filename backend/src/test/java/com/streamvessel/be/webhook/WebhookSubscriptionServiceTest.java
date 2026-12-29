package com.streamvessel.be.webhook;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.mcp.token.FilePermission;
import com.streamvessel.be.mcp.token.FilePermissions;
import com.streamvessel.be.mcp.token.McpAccessTokenRepository;
import com.streamvessel.be.mcp.token.McpTokenService;
import com.streamvessel.be.mcp.token.TokenScopes;
import com.streamvessel.be.repository.S3ConnectionRepository;
import com.streamvessel.be.repository.UserRepository;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.security.EncryptorService;
import com.streamvessel.be.service.S3ClientProvider;
import com.streamvessel.be.service.share.ConnectionAccess;
import com.streamvessel.be.service.share.ConnectionShareService;
import com.streamvessel.be.webhook.dto.ActorType;
import com.streamvessel.be.webhook.dto.ApproveAddressRequest;
import com.streamvessel.be.webhook.dto.ApprovedAddressResult;
import com.streamvessel.be.webhook.dto.AutomationPage;
import com.streamvessel.be.webhook.dto.AutomationResponse;
import com.streamvessel.be.webhook.dto.AutomationStatus;
import com.streamvessel.be.webhook.dto.CheckInterval;
import com.streamvessel.be.webhook.dto.ManagedBy;
import com.streamvessel.be.webhook.dto.RemovedAddressResult;
import com.streamvessel.be.webhook.dto.UpdateAutomationRequest;
import com.streamvessel.be.webhook.dto.WebhookErrorCode;
import java.net.InetAddress;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.dao.OptimisticLockingFailureException;

/** Editing an automation: which changes start the watch over, and the rules that hold on every edit. */
class WebhookSubscriptionServiceTest {

    private static final Instant NOW = Instant.parse("2026-11-07T12:00:00Z");
    private static final Instant FLOOR = Instant.parse("2026-11-07T11:00:00Z");
    private static final UUID CONNECTION = UUID.randomUUID();
    private static final String HOST = "hooks.example.test";

    private final WebhookSubscriptionRepository subscriptions = mock(WebhookSubscriptionRepository.class);
    private final WebhookTrustedHostRepository trustedHosts = mock(WebhookTrustedHostRepository.class);
    private final AddressApprovals addressApprovals = mock(AddressApprovals.class);
    private final S3ConnectionRepository connections = mock(S3ConnectionRepository.class);
    private final ConnectionShareService shares = mock(ConnectionShareService.class);
    private final EncryptorService encryptor = mock(EncryptorService.class);

    private final WebhookSubscriptionService service = new WebhookSubscriptionService(
            subscriptions,
            trustedHosts,
            addressApprovals,
            mock(WebhookActivityRepository.class),
            mock(WebhookDeliveryRepository.class),
            mock(WebhookEventRepository.class),
            mock(WebhookTokenCleanup.class),
            connections,
            new AutomationGateways(
                    mock(UserRepository.class),
                    mock(McpAccessTokenRepository.class),
                    mock(McpTokenService.class),
                    shares,
                    mock(S3ClientProvider.class),
                    Clock.fixed(NOW, ZoneOffset.UTC)),
            new WebhookTargetPolicy(
                    host -> new InetAddress[] {InetAddress.getByAddress(host, new byte[] {8, 8, 8, 8})}, false),
            encryptor,
            Clock.fixed(NOW, ZoneOffset.UTC));

    private User user;
    private WebhookCaller caller;
    private WebhookSubscription watch;

    @BeforeEach
    void setUp() {
        user = new User();
        user.setId(7L);
        caller = WebhookCaller.webSession(user);

        S3ConnectionEntity connection = new S3ConnectionEntity();
        connection.setId(CONNECTION);
        connection.setConnectionName("MinIO lab");
        when(shares.findAccess(user, CONNECTION)).thenReturn(Optional.of(ConnectionAccess.asOwner(connection)));
        when(connections.findAllById(any())).thenReturn(List.of(connection));
        when(trustedHosts.existsByUserIdAndHost(7L, HOST)).thenReturn(true);
        when(encryptor.encrypt(anyString(), any())).thenReturn("sealed");

        watch = new WebhookSubscription();
        watch.setId(UUID.randomUUID());
        watch.setUserId(7L);
        watch.setName("Thumbnails");
        watch.setConnectionId(CONNECTION);
        watch.setBucket("photos");
        watch.setPrefix("raw/");
        watch.setRecursive(true);
        watch.setGlob("*.jpg");
        watch.setIntervalSeconds(300);
        watch.setTargetUrl("https://" + HOST + "/thumbs");
        watch.setTargetHost(HOST);
        watch.setLinkMinutes(60);
        watch.setSignatureEnabled(true);
        watch.setSecretEncrypted("sealed");
        watch.setSalt("salt");
        watch.setStatus(AutomationStatus.ACTIVE);
        watch.setScanFloor(FLOOR);
        watch.setScanSeen(new byte[] {1, 2, 3});
        watch.setLastCheckedAt(FLOOR);
        watch.setNextCheckAt(NOW.plusSeconds(120));
        watch.setTakenUntil(NOW.plusSeconds(60));
        watch.setCreatedAt(FLOOR);
        watch.setCreatedByType(ActorType.WEB);
        when(subscriptions.findByIdAndUserId(eq(watch.getId()), eq(7L))).thenReturn(Optional.of(watch));
        when(subscriptions.findByIdAndUserIdAndLock(eq(watch.getId()), eq(7L))).thenReturn(Optional.of(watch));
    }

    private UpdateAutomationRequest edit(String name, String bucket, String prefix, String glob, String url) {
        return new UpdateAutomationRequest(
                name, CONNECTION, bucket, prefix, true, glob, CheckInterval.FIVE_MINUTES, url, 60, true);
    }

    private UpdateAutomationRequest unchanged() {
        return edit("Thumbnails", "photos", "raw/", "*.jpg", "https://" + HOST + "/thumbs");
    }

    /** What the MCP tool sends: the fields it names, filled in from the settings it read. */
    @Test
    void anEditCheckedAgainstTheSettingsItWasBuiltFromSavesWhileTheyAreUnchanged() {
        service.update(
                caller,
                watch.getId(),
                edit("Renamed", "photos", "raw/", "*.jpg", "https://" + HOST + "/thumbs"),
                unchanged());

        assertThat(watch.getName()).isEqualTo("Renamed");
        assertThat(watch.getScanFloor()).as("the place is untouched").isEqualTo(FLOOR);
    }

    /** Someone renamed it after the tool read it: saving the tool's copy would undo that rename. */
    @Test
    void anEditBuiltFromSettingsChangedSinceIsRefusedAndChangesNothing() {
        watch.setName("Renamed by the web app");
        UpdateAutomationRequest fromTheToolsRead = unchanged();

        assertThatThrownBy(() -> service.update(
                        caller,
                        watch.getId(),
                        edit("Thumbnails", "photos", "raw/", "*.jpg", "https://" + HOST + "/v2"),
                        fromTheToolsRead))
                .isInstanceOf(OptimisticLockingFailureException.class);
        assertThat(watch.getName()).isEqualTo("Renamed by the web app");
        assertThat(watch.getTargetUrl()).isEqualTo("https://" + HOST + "/thumbs");
    }

    /** A folder check's save moves the watch on but changes no setting, so it never trips the check. */
    @Test
    void aFolderCheckSinceTheReadDoesNotRefuseTheEdit() {
        watch.setLastCheckedAt(NOW);
        watch.setScanFloor(NOW);

        service.update(
                caller,
                watch.getId(),
                edit("Renamed", "photos", "raw/", "*.jpg", "https://" + HOST + "/thumbs"),
                unchanged());

        assertThat(watch.getName()).isEqualTo("Renamed");
    }

    @Test
    void renamingKeepsTheWatchsPlace() {
        service.update(caller, watch.getId(), edit("Renamed", "photos", "raw", "*.jpg", "https://" + HOST + "/v2"));

        assertThat(watch.getName()).isEqualTo("Renamed");
        assertThat(watch.getScanFloor()).isEqualTo(FLOOR);
        assertThat(watch.getScanSeen()).containsExactly(1, 2, 3);
        assertThat(watch.getNextCheckAt()).isEqualTo(NOW.plusSeconds(120));
        assertThat(watch.getTakenUntil()).isEqualTo(NOW.plusSeconds(60));
        assertThat(watch.getWatchRevision()).isZero();
    }

    @Test
    void changingTheFolderStartsTheWatchOver() {
        service.update(caller, watch.getId(), edit("Thumbnails", "photos", "raw/2026/", "*.jpg", watch.getTargetUrl()));

        assertThat(watch.getPrefix()).isEqualTo("raw/2026/");
        // A check in flight finds the revision moved on and discards what it found.
        assertThat(watch.getWatchRevision()).isEqualTo(1);
        assertThat(watch.getTakenUntil()).isNull();
        assertThat(watch.getScanFloor()).isNull();
        assertThat(watch.getScanSeen()).isNull();
        assertThat(watch.getLastCheckedAt()).isNull();
        assertThat(watch.getNextCheckAt()).isEqualTo(NOW);
    }

    @Test
    void changingTheBucketOrThePatternStartsItOverToo() {
        service.update(caller, watch.getId(), edit("Thumbnails", "archive", "raw/", "*.jpg", watch.getTargetUrl()));
        assertThat(watch.getScanFloor()).isNull();

        watch.setScanFloor(FLOOR);
        service.update(caller, watch.getId(), edit("Thumbnails", "archive", "raw/", "*.png", watch.getTargetUrl()));
        assertThat(watch.getScanFloor()).isNull();
    }

    @Test
    void aFolderThatWasTooLargeIsCheckedAgainOnceItChanges() {
        watch.setStatus(AutomationStatus.TOO_LARGE);
        watch.setNextCheckAt(null);

        service.update(
                caller, watch.getId(), edit("Thumbnails", "photos", "raw/small/", "*.jpg", watch.getTargetUrl()));

        assertThat(watch.getStatus()).isEqualTo(AutomationStatus.ACTIVE);
        assertThat(watch.getNextCheckAt()).isEqualTo(NOW);
    }

    @Test
    void aPausedWatchStaysPausedThoughItsFolderChanged() {
        watch.setStatus(AutomationStatus.PAUSED);
        watch.setNextCheckAt(null);

        service.update(
                caller, watch.getId(), edit("Thumbnails", "photos", "raw/other/", "*.jpg", watch.getTargetUrl()));

        assertThat(watch.getStatus()).isEqualTo(AutomationStatus.PAUSED);
        assertThat(watch.getScanFloor()).isNull();
    }

    /** An automation lists and links files, so a key that may not list and open cannot set one up. */
    @Test
    void aWriteOnlyTokenCannotPointAnAutomationAtAFolder() {
        WebhookCaller writeOnly = new WebhookCaller(
                user,
                ActorType.TOKEN,
                UUID.randomUUID(),
                "uploader",
                TokenScopes.UNRESTRICTED,
                FilePermissions.of(FilePermission.WRITE));

        assertThatThrownBy(() -> service.update(
                        writeOnly, watch.getId(), edit("Thumbnails", "photos", "raw/", "*.jpg", watch.getTargetUrl())))
                .isInstanceOf(WebhookException.class)
                .hasMessageContaining("\"List files\" and \"Open files\"");
    }

    @Test
    void aTokenMovingItToAnUnapprovedHostLeavesItWaitingForTheUser() {
        WebhookCaller token = new WebhookCaller(
                user,
                ActorType.TOKEN,
                UUID.randomUUID(),
                "n8n",
                TokenScopes.UNRESTRICTED,
                FilePermissions.ON_CURRENT_FILE);

        AutomationResponse shown = service.update(
                token, watch.getId(), edit("Thumbnails", "photos", "raw/", "*.jpg", "https://new.example.test/x"));

        verify(addressApprovals, never()).approve(any(), any(), any());
        assertThat(shown.status()).isEqualTo(AutomationStatus.PENDING_APPROVAL);
        // Approval is read from the address, so the automation keeps its own state for when it is approved.
        assertThat(watch.getStatus()).isEqualTo(AutomationStatus.ACTIVE);
        assertThat(watch.getScanFloor()).isEqualTo(FLOOR);
    }

    @Test
    void aManagedAutomationIsNotEditedHere() {
        watch.setManagedBy(ManagedBy.N8N);

        assertThatThrownBy(() -> service.update(caller, watch.getId(), unchanged()))
                .isInstanceOf(WebhookException.class)
                .extracting(e -> ((WebhookException) e).getCode())
                .isEqualTo(WebhookErrorCode.AutomationManaged);
    }

    @Test
    void turningTheSignatureOffNeedsAHeader() {
        UpdateAutomationRequest off = new UpdateAutomationRequest(
                "Thumbnails",
                CONNECTION,
                "photos",
                "raw/",
                true,
                "*.jpg",
                CheckInterval.FIVE_MINUTES,
                watch.getTargetUrl(),
                60,
                false);

        assertThatThrownBy(() -> service.update(caller, watch.getId(), off))
                .extracting(e -> ((WebhookException) e).getCode())
                .isEqualTo(WebhookErrorCode.ReceiverAuthRequired);

        watch.setHeaderName("X-Api-Key");
        service.update(caller, watch.getId(), off);
        assertThat(watch.isSignatureEnabled()).isFalse();
    }

    /** Removing an address and then renaming one of its automations must not trust the address again. */
    @Test
    void savingTheSameUrlNeverReapprovesARemovedAddress() {
        watch.setStatus(AutomationStatus.DISABLED);
        watch.setNextCheckAt(null);
        when(trustedHosts.existsByUserIdAndHost(7L, HOST)).thenReturn(false);

        service.update(caller, watch.getId(), edit("Renamed", "photos", "raw/", "*.jpg", watch.getTargetUrl()));

        verify(addressApprovals, never()).approve(any(), any(), any());
        assertThat(watch.getStatus()).isEqualTo(AutomationStatus.DISABLED);
    }

    @Test
    void aNewHostTypedIntoTheWebFormIsApproved() {
        service.update(
                caller, watch.getId(), edit("Thumbnails", "photos", "raw/", "*.jpg", "https://new.example.test/x"));

        verify(addressApprovals).approve(7L, "new.example.test", NOW);
        assertThat(watch.getStatus()).isEqualTo(AutomationStatus.ACTIVE);
    }

    @Test
    void theListFiltersAndCountsByTheShownStatus() {
        // Paused, but its address isn't approved: it needs the user's attention, not a resume.
        watch.setStatus(AutomationStatus.PAUSED);
        when(subscriptions.findAllByUserId(7L)).thenReturn(List.of(watch));

        AutomationPage attention = service.list(caller, "attention", null, 0, 25);

        assertThat(attention.counts().attention()).isEqualTo(1);
        assertThat(attention.counts().inactive()).isZero();
        assertThat(attention.items()).singleElement().satisfies(shown -> {
            assertThat(shown.status()).isEqualTo(AutomationStatus.PENDING_APPROVAL);
            assertThat(shown.nextCheckAt()).isNull();
        });
        assertThat(service.list(caller, "inactive", null, 0, 25).items()).isEmpty();
    }

    @Test
    void anUnknownFilterIsRefusedEvenWithNothingToFilter() {
        when(subscriptions.findAllByUserId(7L)).thenReturn(List.of());

        assertThatThrownBy(() -> service.list(caller, "attnetion", null, 0, 25))
                .extracting(e -> ((WebhookException) e).getCode())
                .isEqualTo(WebhookErrorCode.ValidationFailed);
    }

    @Test
    void anAutomationShowsWaitingForApprovalWhileItsAddressIsNot() {
        assertThat(service.get(caller, watch.getId()).status()).isEqualTo(AutomationStatus.PENDING_APPROVAL);

        when(trustedHosts.findAllByUserIdOrderByHost(7L)).thenReturn(List.of(trusted(HOST)));
        assertThat(service.get(caller, watch.getId()).status()).isEqualTo(AutomationStatus.ACTIVE);
    }

    @Test
    void approvingAnAddressStartsItsAutomationsWithoutChangingThem() {
        WebhookSubscription paused = copyOfWatch(AutomationStatus.PAUSED);
        when(subscriptions.findAllByUserId(7L)).thenReturn(List.of(watch, paused));
        when(trustedHosts.findByUserIdAndHost(7L, HOST)).thenReturn(Optional.empty());
        when(addressApprovals.approve(7L, HOST, NOW)).thenReturn(trusted(HOST));

        ApprovedAddressResult result = service.approve(caller, new ApproveAddressRequest(HOST, HOST.toUpperCase()));

        assertThat(result.automationsStarted()).isEqualTo(1);
        assertThat(watch.getStatus()).isEqualTo(AutomationStatus.ACTIVE);
        assertThat(paused.getStatus()).isEqualTo(AutomationStatus.PAUSED);
    }

    @Test
    void removingAnAddressLeavesItsAutomationsAsTheyWere() {
        WebhookTrustedHost address = trusted(HOST);
        when(trustedHosts.findByIdAndUserId(address.getId(), 7L)).thenReturn(Optional.of(address));
        when(subscriptions.findAllByUserId(7L)).thenReturn(List.of(watch));

        RemovedAddressResult result = service.remove(caller, address.getId());

        verify(trustedHosts).delete(address);
        assertThat(result.automationsWaitingForApproval()).isEqualTo(1);
        assertThat(watch.getStatus()).isEqualTo(AutomationStatus.ACTIVE);
    }

    @Test
    void resumingClearsTheMarkOfADroppedCheck() {
        watch.setStatus(AutomationStatus.PAUSED);

        service.resume(caller, watch.getId());

        assertThat(watch.getStatus()).isEqualTo(AutomationStatus.ACTIVE);
        assertThat(watch.getTakenUntil()).isNull();
        assertThat(watch.getNextCheckAt()).isEqualTo(NOW);
    }

    private static WebhookTrustedHost trusted(String host) {
        WebhookTrustedHost row = new WebhookTrustedHost();
        row.setId(UUID.randomUUID());
        row.setUserId(7L);
        row.setHost(host);
        row.setApprovedAt(FLOOR);
        return row;
    }

    private WebhookSubscription copyOfWatch(AutomationStatus status) {
        WebhookSubscription copy = new WebhookSubscription();
        copy.setId(UUID.randomUUID());
        copy.setUserId(7L);
        copy.setTargetHost(HOST);
        copy.setStatus(status);
        return copy;
    }

    /** Built from the base URL alone: prod's app path (/after-login) is a login redirect, not a page. */
    @Test
    void theApprovalLinkIsTheAutomationsPageOfTheWebApp() {
        assertThat(WebhookSubscriptionService.approvalUrl("https://app.streamvessel.test"))
                .isEqualTo("https://app.streamvessel.test/automations");
        assertThat(WebhookSubscriptionService.approvalUrl("https://app.streamvessel.test/"))
                .isEqualTo("https://app.streamvessel.test/automations");
    }
}
