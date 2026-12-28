package com.streamvessel.be.webhook.check;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.streamvessel.be.controller.dto.S3ObjectBrief;
import com.streamvessel.be.provider.federation.FederatedKeysException;
import com.streamvessel.be.security.SecretDecryptionException;
import com.streamvessel.be.service.storage.ObjectPage;
import com.streamvessel.be.service.storage.ScopeDeniedException;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StorageGateway;
import com.streamvessel.be.service.storage.changes.ChangeDetector;
import com.streamvessel.be.webhook.AutomationNotifications;
import com.streamvessel.be.webhook.WebhookTokenCleanup;
import com.streamvessel.be.webhook.check.AutomationGatewayFactory.AccessLostException;
import com.streamvessel.be.webhook.check.AutomationGatewayFactory.TokenGoneException;
import com.streamvessel.be.webhook.check.FolderCheckRunner.CheckResult;
import com.streamvessel.be.webhook.check.WatchedFolderRepository.SaveResult;
import com.streamvessel.be.webhook.dto.ActivityAction;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Date;
import java.util.List;
import java.util.UUID;
import java.util.stream.Stream;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.EnumSource;
import org.junit.jupiter.params.provider.MethodSource;
import org.mockito.ArgumentCaptor;

class FolderCheckRunnerTest {

    private static final Instant NOW = Instant.parse("2026-11-08T12:00:00Z");

    private final AutomationGatewayFactory gatewayFactory = mock(AutomationGatewayFactory.class);
    private final WatchedFolderRepository watchedFolders = mock(WatchedFolderRepository.class);
    private final WebhookTokenCleanup tokenCleanup = mock(WebhookTokenCleanup.class);
    private final AutomationNotifications notifications = mock(AutomationNotifications.class);
    private final StorageGateway gateway = mock(StorageGateway.class);
    private final FolderCheckProperties properties = new FolderCheckProperties();
    private final SimpleMeterRegistry meterRegistry = new SimpleMeterRegistry();
    private FolderCheckRunner folderCheckRunner;

    @BeforeEach
    void setUp() {
        properties.setMaxObjects(3);
        folderCheckRunner = new FolderCheckRunner(
                gatewayFactory,
                watchedFolders,
                tokenCleanup,
                notifications,
                properties,
                meterRegistry,
                Clock.fixed(NOW, ZoneOffset.UTC));
        when(gatewayFactory.gatewayFor(any())).thenReturn(gateway);
        when(watchedFolders.saveNewFiles(any(), any(), any())).thenReturn(SaveResult.SAVED);
    }

    @Test
    void aFirstCheckSendsNothing() {
        listing(file("in/a.pdf", 10), file("in/b.pdf", 5));

        assertThat(folderCheckRunner.run(firstCheck())).isEqualTo(CheckResult.FIRST_CHECK);

        assertThat(savedResult().newFiles()).isEmpty();
        assertThat(meterRegistry
                        .counter("automations.checks", "result", "first_check")
                        .count())
                .isEqualTo(1);
    }

    @Test
    void aLaterCheckSendsOnlyFilesAboveTheStoredFloor() {
        listing(file("in/old.pdf", 120), file("in/new.pdf", 2));

        assertThat(folderCheckRunner.run(laterCheck(true, null))).isEqualTo(CheckResult.NEW_FILES_SAVED);

        assertThat(savedResult().newFiles()).extracting(S3ObjectBrief::getKey).containsExactly("in/new.pdf");
    }

    @Test
    void withoutSubfoldersOnlyTheFoldersOwnLevelIsListed() {
        when(gateway.listPage(eq("media"), eq("in/"), eq("/"), anyInt(), isNull()))
                .thenReturn(new ObjectPage(List.of(file("in/top.pdf", 2)), List.of("in/sub/"), null));

        folderCheckRunner.run(laterCheck(false, null));

        assertThat(savedResult().newFiles()).extracting(S3ObjectBrief::getKey).containsExactly("in/top.pdf");
    }

    @Test
    void thePatternMatchesTheNameAtAnyDepth() {
        listing(file("in/a.pdf", 2), file("in/sub/b.pdf", 2), file("in/c.txt", 2), file("in/pdf/d.csv", 2));

        folderCheckRunner.run(laterCheck(true, "*.pdf"));

        assertThat(savedResult().newFiles())
                .extracting(S3ObjectBrief::getKey)
                .containsExactlyInAnyOrder("in/a.pdf", "in/sub/b.pdf");
    }

    @Test
    void aKeyEndingInSlashIsNeverAFileWhateverItsSize() {
        listing(file("in/a.pdf", 2), file("in/report/", 2));

        folderCheckRunner.run(laterCheck(true, null));

        assertThat(savedResult().newFiles()).extracting(S3ObjectBrief::getKey).containsExactly("in/a.pdf");
    }

    /** The ways a check can end; each calls one save. */
    enum Ending {
        NEW_FILES,
        TOO_LARGE,
        STORAGE_FAILED,
        ACCESS_LOST,
        SCOPE_REFUSED
    }

    @ParameterizedTest
    @CsvSource({
        "TOO_LARGE, TOO_LARGE, TOO_LARGE",
        "STORAGE_FAILED, STORAGE_FAILED, CHECKS_FAILED",
        "ACCESS_LOST, ACCESS_LOST, ACCESS_LOST",
        "SCOPE_REFUSED, ACCESS_LOST, ACCESS_LOST"
    })
    void aTurnOffTellsTheOwner(Ending ending, CheckResult expected, ActivityAction reason) {
        arrange(ending, SaveResult.TURNED_OFF);

        assertThat(folderCheckRunner.run(laterCheck(true, null))).isEqualTo(expected);

        verify(notifications).turnedOff(any(), eq(1L), eq("Invoices"), eq(reason));
    }

    @ParameterizedTest
    @EnumSource(Ending.class)
    void aResultForAnAutomationChangedMeanwhileIsDiscarded(Ending ending) {
        arrange(ending, SaveResult.DISCARDED);

        assertThat(folderCheckRunner.run(laterCheck(true, null))).isEqualTo(CheckResult.CHANGED_DURING_CHECK);

        verifyNoInteractions(notifications);
    }

    static Stream<Arguments> storageFailures() {
        return Stream.of(
                Arguments.of(
                        StorageException.service("AccessDenied", 403, "denied for in/secret.pdf", null),
                        "AccessDenied"),
                Arguments.of(StorageException.service(null, 500, "boom", null), "HTTP 500"),
                Arguments.of(StorageException.client(true, "no such host", null), "UnknownHost"),
                Arguments.of(StorageException.client(false, "refused", null), "StorageUnreachable"),
                Arguments.of(
                        SecretDecryptionException.forConnection(UUID.randomUUID()),
                        SecretDecryptionException.ERROR_CODE),
                Arguments.of(
                        new FederatedKeysException("the provider said: denied") {
                            @Override
                            public String errorCode() {
                                return "ProviderLookupRefused";
                            }
                        },
                        "ProviderLookupRefused"));
    }

    @ParameterizedTest
    @MethodSource("storageFailures")
    void aStorageFailureIsRecordedByItsCodeNeverItsMessage(RuntimeException failure, String code) {
        when(gateway.listPage(any(), any(), any(), anyInt(), any())).thenThrow(failure);
        when(watchedFolders.saveFailure(any(), any(), any())).thenReturn(SaveResult.SAVED);

        assertThat(folderCheckRunner.run(laterCheck(true, null))).isEqualTo(CheckResult.STORAGE_FAILED);

        verify(watchedFolders).saveFailure(any(), eq(code), eq(NOW));
        verifyNoInteractions(notifications);
    }

    @Test
    void aBugOfOursIsNotCountedAsTheUsersStorageFailure() {
        when(gateway.listPage(any(), any(), any(), anyInt(), any())).thenThrow(new IllegalStateException("bug"));

        assertThatThrownBy(() -> folderCheckRunner.run(laterCheck(true, null)))
                .isInstanceOf(IllegalStateException.class);

        verify(watchedFolders, never()).saveFailure(any(), any(), any());
    }

    @Test
    void anAutomationWhoseTokenIsGoneIsDeletedWithIt() {
        WatchedFolder folder = firstCheck();
        when(gatewayFactory.gatewayFor(any())).thenThrow(new TokenGoneException());

        assertThat(folderCheckRunner.run(folder)).isEqualTo(CheckResult.TOKEN_GONE);

        verify(tokenCleanup).deleteAll(List.of(folder.automationId()));
        verifyNoInteractions(notifications);
    }

    private void arrange(Ending ending, SaveResult result) {
        switch (ending) {
            case NEW_FILES -> {
                listing(file("in/new.pdf", 2));
                when(watchedFolders.saveNewFiles(any(), any(), any())).thenReturn(result);
            }
            case TOO_LARGE -> {
                when(gateway.listPage(any(), any(), any(), anyInt(), any()))
                        .thenReturn(new ObjectPage(
                                List.of(file("in/1", 1), file("in/2", 1), file("in/3", 1)), List.of(), "more"));
                when(watchedFolders.saveTooLarge(any(), any())).thenReturn(result);
            }
            case STORAGE_FAILED -> {
                when(gateway.listPage(any(), any(), any(), anyInt(), any()))
                        .thenThrow(StorageException.client(false, "refused", null));
                when(watchedFolders.saveFailure(any(), any(), any())).thenReturn(result);
            }
            case ACCESS_LOST -> {
                when(gatewayFactory.gatewayFor(any())).thenThrow(new AccessLostException());
                when(watchedFolders.saveAccessLost(any(), any())).thenReturn(result);
            }
            case SCOPE_REFUSED -> {
                when(gateway.listPage(any(), any(), any(), anyInt(), any())).thenThrow(ScopeDeniedException.share());
                when(watchedFolders.saveAccessLost(any(), any())).thenReturn(result);
            }
        }
    }

    private void listing(S3ObjectBrief... objects) {
        when(gateway.listPage(eq("media"), eq("in/"), isNull(), anyInt(), isNull()))
                .thenReturn(new ObjectPage(List.of(objects), List.of(), null));
    }

    private ChangeDetector.Result savedResult() {
        ArgumentCaptor<ChangeDetector.Result> result = ArgumentCaptor.forClass(ChangeDetector.Result.class);
        verify(watchedFolders).saveNewFiles(any(), result.capture(), eq(NOW));
        return result.getValue();
    }

    private static WatchedFolder firstCheck() {
        return watchedFolder(true, null, null, null);
    }

    /** The last check left the floor 10 minutes back. */
    private static WatchedFolder laterCheck(boolean includeSubfolders, String namePattern) {
        return watchedFolder(includeSubfolders, namePattern, NOW.minus(Duration.ofMinutes(10)), new byte[0]);
    }

    private static WatchedFolder watchedFolder(
            boolean includeSubfolders, String namePattern, Instant floor, byte[] recentFiles) {
        return new WatchedFolder(
                UUID.randomUUID(),
                "Invoices",
                1L,
                null,
                UUID.randomUUID(),
                "media",
                "in/",
                includeSubfolders,
                namePattern,
                floor,
                recentFiles,
                0);
    }

    private static S3ObjectBrief file(String key, long minutesAgo) {
        return new S3ObjectBrief("media", key, 100L, Date.from(NOW.minus(Duration.ofMinutes(minutesAgo))));
    }
}
