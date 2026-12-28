package com.streamvessel.be.webhook.check;

import com.streamvessel.be.controller.dto.S3ObjectBrief;
import com.streamvessel.be.provider.federation.FederatedKeysException;
import com.streamvessel.be.security.SecretDecryptionException;
import com.streamvessel.be.service.storage.PrefixScan;
import com.streamvessel.be.service.storage.ScopeDeniedException;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StorageGateway;
import com.streamvessel.be.service.storage.changes.ChangeDetector;
import com.streamvessel.be.service.storage.changes.SeenCodec;
import com.streamvessel.be.webhook.AutomationFiles;
import com.streamvessel.be.webhook.AutomationNotifications;
import com.streamvessel.be.webhook.WebhookTokenCleanup;
import com.streamvessel.be.webhook.check.AutomationGatewayFactory.AccessLostException;
import com.streamvessel.be.webhook.check.AutomationGatewayFactory.TokenGoneException;
import com.streamvessel.be.webhook.check.WatchedFolderRepository.SaveResult;
import com.streamvessel.be.webhook.dto.ActivityAction;
import io.micrometer.core.instrument.DistributionSummary;
import io.micrometer.core.instrument.MeterRegistry;
import java.time.Clock;
import java.time.Instant;
import java.util.List;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Component;

/**
 * Runs one check of one watched folder. Only the worker runs it, never the API, so this is a
 * component, not a service (like {@code TransferRunner}).
 *
 * Logs name the automation, never a key: keys are customer data.
 */
@Slf4j
@Component
@FolderChecksEnabled
class FolderCheckRunner {

    /** Also the {@code result} tag of the {@code automations.checks} metric. */
    enum CheckResult {
        /** Listed the folder and queued its new files (possibly none). */
        NEW_FILES_SAVED,
        /** The first check: the folder was recorded and nothing was sent. */
        FIRST_CHECK,
        /** Over the object cap: checks stop until the user narrows the folder or resumes. */
        TOO_LARGE,
        /** Listing failed; the next check waits longer, and long enough failing turns it off. */
        STORAGE_FAILED,
        /** Its share or connection no longer reaches the folder; turned off. */
        ACCESS_LOST,
        /** The token that created it was revoked or expired, so the automation was deleted. */
        TOKEN_GONE,
        /** It was edited, paused or deleted, its address unapproved, or another check saved first; nothing was saved. */
        CHANGED_DURING_CHECK
    }

    private final AutomationGatewayFactory gatewayFactory;
    private final WatchedFolderRepository watchedFolders;
    private final WebhookTokenCleanup tokenCleanup;
    private final AutomationNotifications notifications;
    private final FolderCheckProperties properties;
    private final MeterRegistry meterRegistry;
    private final DistributionSummary objectsListedMetric;

    private final Clock clock;

    FolderCheckRunner(
            AutomationGatewayFactory gatewayFactory,
            WatchedFolderRepository watchedFolders,
            WebhookTokenCleanup tokenCleanup,
            AutomationNotifications notifications,
            FolderCheckProperties properties,
            MeterRegistry meterRegistry,
            Clock clock) {
        this.gatewayFactory = gatewayFactory;
        this.watchedFolders = watchedFolders;
        this.tokenCleanup = tokenCleanup;
        this.notifications = notifications;
        this.properties = properties;
        this.meterRegistry = meterRegistry;
        this.objectsListedMetric = DistributionSummary.builder("automations.check.objects")
                .description("Objects one folder check listed")
                .register(meterRegistry);
        this.clock = clock;
    }

    CheckResult run(WatchedFolder folder) {
        CheckResult result = runCheck(folder);
        countResultMetric(result);
        return result;
    }

    private void countResultMetric(CheckResult result) {
        meterRegistry
                .counter("automations.checks", "result", result.name().toLowerCase())
                .increment();
    }

    private CheckResult runCheck(WatchedFolder folder) {
        Instant now = clock.instant();
        ChangeDetector detector = newChangeDetector(folder, now);
        PrefixScan.Result listing;
        try {
            listing = listFolder(folder, detector);
        } catch (TokenGoneException e) {
            return deleteAutomation(folder);
        } catch (AccessLostException | ScopeDeniedException e) {
            return turnOffForLostAccess(folder);
        } catch (StorageException | SecretDecryptionException | FederatedKeysException e) {
            return recordFailure(folder, errorCodeOf(e));
        }
        objectsListedMetric.record(listing.scanned());
        if (listing.truncated()) {
            return stopAsTooLarge(folder);
        }
        return saveNewFiles(folder, detector);
    }

    private static ChangeDetector newChangeDetector(WatchedFolder folder, Instant now) {
        if (folder.isFirstCheck()) {
            return ChangeDetector.baseline(now);
        }
        return ChangeDetector.start(folder.floor(), SeenCodec.unpack(folder.recentFiles()), now);
    }

    /** Without subfolders only the folder's own level is listed, so a deep subtree never makes it too large. */
    private PrefixScan.Result listFolder(WatchedFolder folder, ChangeDetector detector) {
        StorageGateway gateway = gatewayFactory.gatewayFor(folder);
        PrefixScan.PageVisitor visitor = page -> {
            detector.accept(filesMatchingPattern(folder, page));
            return true;
        };
        int max = properties.getMaxObjects();
        return folder.includeSubfolders()
                ? PrefixScan.scan(gateway, folder.bucket(), folder.path(), max, visitor)
                : PrefixScan.scanOneLevel(gateway, folder.bucket(), folder.path(), max, visitor);
    }

    /** Its token's sweep would delete it within minutes anyway; this ends it now, the same way. */
    private CheckResult deleteAutomation(WatchedFolder folder) {
        tokenCleanup.deleteAll(List.of(folder.automationId()));
        return CheckResult.TOKEN_GONE;
    }

    private CheckResult turnOffForLostAccess(WatchedFolder folder) {
        SaveResult saved = watchedFolders.saveAccessLost(folder, clock.instant());
        return saved == SaveResult.DISCARDED
                ? CheckResult.CHANGED_DURING_CHECK
                : turnedOff(folder, ActivityAction.ACCESS_LOST, CheckResult.ACCESS_LOST);
    }

    private CheckResult stopAsTooLarge(WatchedFolder folder) {
        SaveResult saved = watchedFolders.saveTooLarge(folder, clock.instant());
        return saved == SaveResult.DISCARDED
                ? CheckResult.CHANGED_DURING_CHECK
                : turnedOff(folder, ActivityAction.TOO_LARGE, CheckResult.TOO_LARGE);
    }

    private CheckResult saveNewFiles(WatchedFolder folder, ChangeDetector detector) {
        if (watchedFolders.saveNewFiles(folder, detector.result(), clock.instant()) == SaveResult.DISCARDED) {
            return CheckResult.CHANGED_DURING_CHECK;
        }
        return folder.isFirstCheck() ? CheckResult.FIRST_CHECK : CheckResult.NEW_FILES_SAVED;
    }

    private CheckResult recordFailure(WatchedFolder folder, String code) {
        log.info("Automation {} check failed: {}", folder.automationId(), code);
        return switch (watchedFolders.saveFailure(folder, code, clock.instant())) {
            case DISCARDED -> CheckResult.CHANGED_DURING_CHECK;
            case SAVED -> CheckResult.STORAGE_FAILED;
            case TURNED_OFF -> turnedOff(folder, ActivityAction.CHECKS_FAILED, CheckResult.STORAGE_FAILED);
        };
    }

    /** The save turned the automation off and has committed: tell the owner. */
    private CheckResult turnedOff(WatchedFolder folder, ActivityAction reason, CheckResult result) {
        log.info("Automation {} turned off: {}", folder.automationId(), reason);
        notifications.turnedOff(folder.automationId(), folder.ownerId(), folder.automationName(), reason);
        return result;
    }

    /**
     * The code stored for the user to see: the provider's error code (or its HTTP status), why the
     * provider never answered, or a generic code. Never the message, which can quote a key.
     */
    private static String errorCodeOf(RuntimeException e) {
        if (e instanceof StorageException storage) {
            if (storage.getKind() == StorageException.Kind.CLIENT) {
                return storage.noAnswerCode();
            }
            return storage.getErrorCode() != null ? storage.getErrorCode() : "HTTP " + storage.getStatusCode();
        }
        if (e instanceof FederatedKeysException noKeys) {
            return noKeys.errorCode();
        }
        return SecretDecryptionException.ERROR_CODE;
    }

    private static List<S3ObjectBrief> filesMatchingPattern(WatchedFolder folder, List<S3ObjectBrief> page) {
        AutomationFiles files = new AutomationFiles(folder.path(), folder.includeSubfolders(), folder.namePattern());
        return page.stream().filter(object -> files.matches(object.getKey())).toList();
    }
}
