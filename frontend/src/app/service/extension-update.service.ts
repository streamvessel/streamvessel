import { Injectable } from '@angular/core';
import { BehaviorSubject, Observable, combineLatest } from 'rxjs';
import { distinctUntilChanged, filter, map } from 'rxjs/operators';
import { AnalyticsService } from './analytics.service';
import { RuntimeInfo } from './runtime/runtime-info';
import { UpdateChannel, UpdateState } from './runtime/update-channel';
import { KeyValueStorage } from './runtime/key-value-storage';
import { AppMessagesService } from './app-messages.service';

const REPORTED_VERSION_KEY = 'extension_update_reported_version';

@Injectable({ providedIn: 'root' })
export class ExtensionUpdateService {
    private readonly state$ = new BehaviorSubject<UpdateState | null>(null);
    private readonly dismissed$ = new BehaviorSubject<boolean>(false);
    readonly updateAvailable$: Observable<UpdateState | null>;

    constructor(
        private channel: UpdateChannel,
        private runtimeInfo: RuntimeInfo,
        private analytics: AnalyticsService,
        private appMessages: AppMessagesService,
        private storage: KeyValueStorage,
    ) {
        this.updateAvailable$ = combineLatest([this.state$, this.dismissed$]).pipe(
            map(([state, dismissed]) => (state && !dismissed ? state : null)),
            distinctUntilChanged((a, b) => a?.version === b?.version)
        );

        if (!this.channel.isAvailable()) return;

        this.updateAvailable$
            .pipe(filter((s): s is UpdateState => s !== null))
            .subscribe(s => void this.reportAvailableOnce(s.version));

        // The stored read can land after a live change: on desktop an update downloaded while the
        // app started arrives over IPC first, and the read, sent before it was stored, answers
        // null. The live state wins.
        let live = false;
        this.channel.getStoredUpdate().subscribe(s => { if (!live) this.state$.next(s); });
        this.channel.storageChanges$().subscribe(s => { live = true; this.state$.next(s); });
        this.channel.requestUpdateCheck();

        this.channel.checkRequests$().subscribe(() => void this.checkNow());
        this.channel.downloadFailures$().subscribe(message => this.appMessages.showWarn(
            `The update could not be downloaded: ${message}. Help › Check for Updates tries again.`, 15_000));

        // Post-update toast: read + clear the flag the SW left behind, if any.
        this.channel.consumePostUpdateToast(60_000).subscribe(entry => {
            if (!entry) return;
            this.appMessages.showSuccess(`Stream Vessel updated to v${entry.version}`);
            this.analytics.trackExtensionUpdateReopened(entry.version);
        });
    }

    // Dedupe on the version, not in memory: this service is rebuilt on every
    // bootstrap and the toolbar icon bootstraps a new tab per click, so an
    // in-memory guard emits once per tab open rather than once per update.
    private async reportAvailableOnce(version: string): Promise<void> {
        const reported = await this.storage.get<unknown>(REPORTED_VERSION_KEY).catch(() => undefined);
        if (reported === version) return;
        await this.storage.set(REPORTED_VERSION_KEY, version).catch(() => undefined);
        this.analytics.trackExtensionUpdateAvailable(version);
    }

    async applyUpdate(): Promise<void> {
        const state = this.state$.value;
        if (!state) return;
        // Only the download page opens, and the app keeps running: nothing is applied yet, and the
        // flag below would have the next launch announce an update that never happened.
        if (state.manual) {
            this.runtimeInfo.applyUpdate();
            return;
        }
        this.analytics.trackExtensionUpdateApplied(state.version);
        // Write the reopen flag first; markReopenAfterUpdate swallows its own
        // errors so we only need to await, not try/catch.
        await this.channel.markReopenAfterUpdate(window.location.href);
        this.runtimeInfo.applyUpdate();
    }

    /** The user's own check: every outcome is reported, including "already up to date". */
    async checkNow(): Promise<void> {
        const outcome = await this.channel.checkNow();
        switch (outcome.state) {
        case 'current':
            this.appMessages.showSuccess(`Stream Vessel is up to date (v${outcome.version}).`);
            break;
        case 'available':
            // Asked for, so a banner dismissed earlier comes back once the download lands.
            this.dismissed$.next(false);
            this.appMessages.showInfo(outcome.manual
                ? `Stream Vessel v${outcome.version} is ready to download.`
                : `Downloading Stream Vessel v${outcome.version}. You can restart into it when it is ready.`);
            break;
        case 'unsupported':
            this.appMessages.showInfo('Only the installed app checks for updates.');
            break;
        case 'error':
            this.appMessages.showWarn(`Could not check for updates: ${outcome.message}`, 10_000);
            break;
        }
    }

    dismissForSession(): void {
        const v = this.state$.value?.version;
        if (v) this.analytics.trackExtensionUpdateDismissed(v);
        this.dismissed$.next(true);
    }
}
