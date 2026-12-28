import { Injectable } from '@angular/core';
import type { FilePermissionPresetId } from '../sv/common/service/mcp/mcp-file-permissions';
import { AnalyticsSink } from './analytics-sink';
import { ProviderId } from '@stream-vessel/s3-endpoint-kit';
import type { ConnectionType } from '../sv/storage-manager/service/dto/S3Connection';
import type { UploadError, UploadErrorCode } from '../sv/storage-manager/file-actions/file-upload/upload-error';
import { DEFAULT_CONNECTOR, type ConnectorId } from '../sv/storage-manager/connectors/connector-id';
import type { WebDavProviderId } from '../sv/storage-manager/connectors/webdav/webdav-providers';
import type { ConnectionTestDimensions } from '../sv/storage-manager/common/connection-test-dimensions';
import { targetName } from './target';
import { OnboardingStateService } from './onboarding-state.service';
import { daysSinceInstall, secsSinceInstall } from './install-age';
import type { LoginSource, SignInPromptSource } from './login-source';

/** Where on a public link's page an invite to sign up was. */
export type PublicLinkInvitePlace = 'topbar' | 'card' | 'after_download' | 'failed';

/**
 * `provider` is an S3 tile and `webdav` a WebDAV one, each with the provider it was for.
 */
export type WelcomeCta = 'secondary' | 'skip' | 'sign-in' | 'provider' | 'webdav';

/**
 * Why the welcome page stopped being on screen: `hidden` is another tab or window in front of
 * it, `closed` is the document unloading (the tab closed, or the browser sent it elsewhere),
 * and `navigated` is the app routing away from it.
 */
export type WelcomeLeaveReason = 'hidden' | 'closed' | 'navigated';

/** One stretch of the welcome page on screen, ended. */
export interface WelcomeLeft {
    reason: WelcomeLeaveReason;
    /** Total time visible since the page opened, across all its stretches on screen. */
    visibleMs: number;
    /** `document.visibilityState` when the page started: a tab opened behind another says `hidden`. */
    openedVisible: DocumentVisibilityState;
    /** Whether anything on the page was pressed before it left. */
    acted: boolean;
}
export type DialogSource = 'welcome' | 'empty_state' | 'device_tab' | 'connections_list' | 'app_menu';
export type AccountPanelState = 'signed_out' | 'terms' | 'unavailable' | 'listing_failed';

/** 'default' is the provider the dialog opened on; 'user' is a deliberate change; 'welcome' is
 *  a provider tile on the welcome page, which opened the dialog on it. */
export type ProviderSelectionSource = 'default' | 'user' | 'welcome';

/**
 * Which dialog a connection test ran in. Only 'create' attempts have a matching
 * `provider_selected`; opening a saved connection auto-tests it and would otherwise
 * inflate a provider's failures against a denominator that never counted them.
 */
export type ConnectionTestContext = 'create' | 'edit';

/** How a WebDAV connection got its password: minted by the server's sign-in flow, or typed. */
export type ConnectionAuth = 'login_flow' | 'password';

/**
 * What became of the WebDAV dialog's "Sign in at your server": `offered` is the server handing
 * out its sign-in page, `not_offered` a server without the flow, and `completed`, `timed_out`
 * and `failed` how a started one ended. Cancelling sends nothing.
 */
/** Where "Allow and try again" was offered. */
export type CorsFixPlace = 'viewer' | 'compare' | 'log_viewer' | 'archive' | 'multi_download' | 'bucket_created';
/** What the remedy found: CORS by both checks, by one, or not CORS at all. */
export type CorsFixDiagnosis = 'cors_sure' | 'cors_likely' | 'unreachable' | 'not_cors';
export type CorsFixResult = 'worked' | 'still_failing' | 'refused';

export type WebDavSignInOutcome = 'offered' | 'completed' | 'timed_out' | 'not_offered' | 'failed';

export interface UploadBatchOutcome {
    fileCount: number;
    failedCount: number;
    totalBytes: number;
    retried: boolean;
}

/** File sizes in five ranges, binary units (1 MB = 1 MiB), so no event carries a file's exact size. */
export type UploadSizeBucket = '<5MB' | '5-100MB' | '100MB-1GB' | '1-5GB' | '>5GB';

const MIB = 1024 ** 2;
const GIB = 1024 ** 3;

export function uploadSizeBucket(bytes: number): UploadSizeBucket {
    if (bytes < 5 * MIB) return '<5MB';
    if (bytes < 100 * MIB) return '5-100MB';
    if (bytes < GIB) return '100MB-1GB';
    if (bytes <= 5 * GIB) return '1-5GB';
    return '>5GB';
}

/** One file's upload, as `upload_completed` reports it: the shape of the transfer, never the file. */
export interface UploadShape {
    sizeBytes: number;
    multipart: boolean;
    /** Absent when the connection's type could not be read. */
    connectionType?: ConnectionType;
    /** An S3 connection's provider, inferred from its endpoint; absent for other connectors. */
    provider?: ProviderId;
}

/** What `file_upload_failed` adds to the reason: how far the transfer got, and against what. */
export interface UploadFailureContext extends UploadShape {
    /** Parts the store accepted. A single PUT is one part, never done when it failed. */
    partsDone: number;
    partsTotal: number;
    /** From the start of the attempt, so it includes any prompt (a host grant) the user sat on. */
    elapsedMs: number;
}

// Types, not interfaces: only a type alias is assignable to the sink's Record<string, unknown>.
type UploadShapeParams = {
    size_bucket: UploadSizeBucket;
    multipart: boolean;
    connection_type?: ConnectionType;
    provider?: ProviderId;
};

type FileUploadFailedParams = Partial<UploadShapeParams> & {
    reason: UploadErrorCode;
    s3_code?: string;
    http_status?: number;
    parts_done?: number;
    parts_total?: number;
    elapsed_s?: number;
};

export interface MaintenanceCheckOutcome {
    connectionKind: 'cloud' | 'device';
    uploads: number;
    stale: number;
    bucketsChecked: number;
    bucketsFailed: number;
}

export interface MaintenanceAbortOutcome {
    aborted: number;
    refused: number;
    failed: number;
    /** Measured bytes only; unmeasured uploads add nothing. */
    bytes: number;
}

/** Counts and flags only — never a bucket name, an endpoint or a key. */
export interface ExposureCheckOutcome {
    connectionKind: 'cloud' | 'device';
    /** Buckets the run actually read a verdict for, checked or unknown. */
    buckets: number;
    /** Buckets where either reading came back `public`. */
    publicBuckets: number;
    /** Buckets whose reading could not be taken. */
    unknown: number;
    trigger: 'save' | 'page';
}

/** Counts and flags only — never a bucket name or a prefix. */
export interface BucketMeasureOutcome {
    connectionKind: 'cloud' | 'device';
    /** Matches `BucketSize.source`. */
    source: 'walk' | 'metrics';
    /** Objects the reading now covers. */
    objects: number;
    /** Presses of Measure/Continue behind those numbers; 1 for a metrics reading. */
    passes: number;
    /** False for a press that stopped at the ceiling or by Stop; true once the position cleared. */
    completed: boolean;
}

export type ShareChannel = 'x' | 'linkedin' | 'email' | 'whatsapp';
export type RatePromptStep = 'initial' | 'rate' | 'feedback';
export type RatePromptResponse =
    | 'positive'
    | 'negative'
    | 'snooze'
    | 'rated_clicked'
    | 'feedback_clicked'
    | 'dismissed_forever';

/** Where a key was created: the share dialog's AI apps panel, as against the AI apps page. */
export type McpTokenSource = 'share_dialog';

@Injectable({ providedIn: 'root' })
export class AnalyticsService {
    constructor(private sink: AnalyticsSink, private onboarding: OnboardingStateService) {}

    trackLogin(method: 'google' | 'github' | 'email', source: LoginSource): void {
        this.sink.trackEvent('login', { method, source, target: targetName() });
    }

    trackLogout(): void {
        this.sink.trackEvent('logout');
    }

    trackSignUp(): void {
        this.sink.trackEvent('sign_up', { target: targetName() });
    }

    /** Denominator for a prompt's conversion: it became visible to the user. */
    trackSignInPromptShown(source: SignInPromptSource): void {
        this.sink.trackEvent('sign_in_prompt_shown', { source });
    }

    trackSignInPromptClicked(source: SignInPromptSource): void {
        this.sink.trackEvent('sign_in_prompt_clicked', { source });
    }

    /** An invite on a public link's page, by where it was: what the share-to-sign-up funnel counts. */
    trackPublicLinkInvite(action: 'shown' | 'clicked', place: PublicLinkInvitePlace): void {
        this.sink.trackEvent(`public_link_invite_${action}`, { place });
    }

    /** `forever` separates "not now" from "stop asking", which pace a prompt differently. */
    trackSignInPromptDismissed(source: SignInPromptSource, forever: boolean): void {
        this.sink.trackEvent('sign_in_prompt_dismissed', { source, forever });
    }

    /**
     * `connector` keeps the `s3_` event names over every connector, because renaming them would
     * break every query over past data; a row without it is S3.
     */
    trackConnectionCreate(type: ConnectionType, provider?: ProviderId | WebDavProviderId, scoped?: boolean,
                          assumeRole?: boolean, connector: ConnectorId = DEFAULT_CONNECTOR, auth?: ConnectionAuth): void {
        const params: {
            connection_type: ConnectionType; connector: ConnectorId; provider?: ProviderId | WebDavProviderId;
            scoped?: boolean; assume_role?: boolean; auth?: ConnectionAuth;
        } = { connection_type: type, connector };
        if (provider) params.provider = provider;
        if (typeof scoped === 'boolean') params.scoped = scoped;
        if (typeof assumeRole === 'boolean') params.assume_role = assumeRole;
        if (auth) params.auth = auth;
        void this.firstConnectionAge().then(age => this.sink.trackEvent('s3_connection_create', { ...params, ...age }));
    }

    trackGithubConnected(): void {
        this.sink.trackEvent('github_connected');
    }

    trackConnectionUpdate(type: ConnectionType, scoped?: boolean, assumeRole?: boolean,
                          connector: ConnectorId = DEFAULT_CONNECTOR): void {
        const params: { connection_type: ConnectionType; connector: ConnectorId; scoped?: boolean; assume_role?: boolean } =
            { connection_type: type, connector };
        if (typeof scoped === 'boolean') params.scoped = scoped;
        if (typeof assumeRole === 'boolean') params.assume_role = assumeRole;
        this.sink.trackEvent('connection_update', params);
    }

    /**
     * `dimensions` are classifications only (see `connectionTestDimensions`): never a host,
     * a bucket name or a key id.
     */
    trackConnectionTestFailed(type: ConnectionType, errorName: string,
                              provider?: ProviderId | WebDavProviderId, context?: ConnectionTestContext,
                              dimensions?: ConnectionTestDimensions, connector: ConnectorId = DEFAULT_CONNECTOR): void {
        this.sink.trackEvent('s3_connection_test_failed',
            { ...this.connectionTestParams(type, connector, provider, context, dimensions), error_name: errorName });
    }

    /** The denominator of the failure rate: same dimensions as `s3_connection_test_failed`. */
    trackConnectionTestSucceeded(type: ConnectionType, provider?: ProviderId | WebDavProviderId,
                                 context?: ConnectionTestContext, dimensions?: ConnectionTestDimensions,
                                 connector: ConnectorId = DEFAULT_CONNECTOR): void {
        this.sink.trackEvent('s3_connection_test_succeeded',
            this.connectionTestParams(type, connector, provider, context, dimensions));
    }

    private connectionTestParams(type: ConnectionType, connector: ConnectorId, provider?: ProviderId | WebDavProviderId,
                                 context?: ConnectionTestContext,
                                 dimensions?: ConnectionTestDimensions): Record<string, unknown> {
        const params: Record<string, unknown> = { connection_type: type, connector };
        if (provider) params['provider'] = provider;
        if (context) params['context'] = context;
        return dimensions ? { ...params, ...dimensions } : params;
    }

    trackConnectionPromote(): void {
        this.sink.trackEvent('s3_connection_promote');
    }

    trackConnectionDelete(type: ConnectionType, connector: ConnectorId = DEFAULT_CONNECTOR): void {
        this.sink.trackEvent('s3_connection_delete', { connection_type: type, connector });
    }

    /** `provider` is the server kind the dialog had settled on, never its address. */
    trackWebDavSignIn(outcome: WebDavSignInOutcome, provider: WebDavProviderId): void {
        this.sink.trackEvent('webdav_sign_in', { outcome, provider });
    }

    trackCorsApply(failedCount: number): void {
        this.sink.trackEvent('s3_connection_cors_apply', { failed_count: failedCount });
    }

    /** The CORS remedy: what it offered, applied, and the result. Never a bucket or file name. */
    trackCorsFixOffered(place: CorsFixPlace, diagnosis: CorsFixDiagnosis, fix: 'apply' | 'confirm' | 'ask_owner' | 'none'): void {
        this.sink.trackEvent('cors_fix_offered', { place, diagnosis, fix });
    }

    trackCorsFixApplied(place: CorsFixPlace): void {
        this.sink.trackEvent('cors_fix_applied', { place });
    }

    trackCorsFixResult(place: CorsFixPlace, result: CorsFixResult): void {
        this.sink.trackEvent('cors_fix_result', { place, result });
    }

    trackExplorerConnectionSelected(): void {
        this.sink.trackEvent('explorer_connection_selected');
    }

    trackExplorerBucketSelected(): void {
        this.sink.trackEvent('explorer_bucket_selected');
    }

    trackExplorerViewSelected(view: string): void {
        this.sink.trackEvent('explorer_view_selected', { view });
    }

    trackPaneAdded(count: number): void {
        this.sink.trackEvent('explorer_pane_added', { pane_count: count });
    }

    trackPaneRemoved(count: number): void {
        this.sink.trackEvent('explorer_pane_removed', { pane_count: count });
    }

    trackSort(field: string): void {
        this.sink.trackEvent('sort', { field });
    }

    // The file events carry `connector`: "used storage" in the retention reports counts them,
    // and a WebDAV user would otherwise read as active but never as using storage.
    trackFolderExpand(connector: ConnectorId = DEFAULT_CONNECTOR): void {
        this.sink.trackEvent('folder_expand', { connector });
    }

    trackFolderCollapse(connector: ConnectorId = DEFAULT_CONNECTOR): void {
        this.sink.trackEvent('folder_collapse', { connector });
    }

    trackCreateFolder(connector: ConnectorId = DEFAULT_CONNECTOR): void {
        this.sink.trackEvent('create_folder', { connector });
    }

    /** Where the connection lives, never the bucket's name or region. */
    trackCreateBucket(type: ConnectionType): void {
        this.sink.trackEvent('create_bucket', { connection_type: type });
    }

    trackViewFile(fileType: string, connector: ConnectorId = DEFAULT_CONNECTOR): void {
        this.sink.trackEvent('view_file', { file_type: fileType.toLowerCase(), connector });
    }

    trackFileDownload(connector: ConnectorId = DEFAULT_CONNECTOR): void {
        this.sink.trackEvent('file_download', { connector });
    }

    /** Once per settle of a batch — a retry settles it again — with what that settle completed. */
    trackUploadBatch(outcome: UploadBatchOutcome, connector: ConnectorId = DEFAULT_CONNECTOR): void {
        this.sink.trackEvent('upload_batch', {
            connector,
            file_count: outcome.fileCount,
            failed_count: outcome.failedCount,
            total_bytes: outcome.totalBytes,
            retried: outcome.retried,
        });
    }

    /** No key, bucket or connection name: only counts and the kind of connection. */
    trackMaintenanceCheck(outcome: MaintenanceCheckOutcome): void {
        this.sink.trackEvent('maintenance_check', {
            connection_kind: outcome.connectionKind,
            uploads: outcome.uploads,
            stale: outcome.stale,
            buckets_checked: outcome.bucketsChecked,
            buckets_failed: outcome.bucketsFailed,
        });
    }

    trackMaintenanceAbort(outcome: MaintenanceAbortOutcome): void {
        this.sink.trackEvent('maintenance_abort', {
            aborted: outcome.aborted,
            refused: outcome.refused,
            failed: outcome.failed,
            bytes: outcome.bytes,
        });
    }

    trackBucketMeasure(outcome: BucketMeasureOutcome): void {
        this.sink.trackEvent('bucket_measure', {
            connection_kind: outcome.connectionKind,
            source: outcome.source,
            objects: outcome.objects,
            passes: outcome.passes,
            completed: outcome.completed,
        });
    }

    trackExposureCheck(outcome: ExposureCheckOutcome): void {
        this.sink.trackEvent('exposure_check', {
            connection_kind: outcome.connectionKind,
            buckets: outcome.buckets,
            public_buckets: outcome.publicBuckets,
            unknown: outcome.unknown,
            trigger: outcome.trigger,
        });
    }

    trackFileUploadFailed(error?: UploadError, context?: UploadFailureContext): void {
        const params: FileUploadFailedParams = {
            reason: error?.code ?? 'UNKNOWN',
            ...(context && {
                ...this.uploadShapeParams(context),
                parts_done: context.partsDone,
                parts_total: context.partsTotal,
                elapsed_s: Math.round(context.elapsedMs / 1000),
            }),
        };
        if (error?.s3Code) params.s3_code = error.s3Code;
        if (error?.httpStatus) params.http_status = error.httpStatus;
        this.sink.trackEvent('file_upload_failed', params);
    }

    /** Once per file that finished uploading: with `file_upload_failed`, the failure rate per shape. */
    trackUploadCompleted(shape: UploadShape): void {
        this.sink.trackEvent('upload_completed', this.uploadShapeParams(shape));
    }

    private uploadShapeParams(shape: UploadShape): UploadShapeParams {
        const params: UploadShapeParams = {
            size_bucket: uploadSizeBucket(shape.sizeBytes),
            multipart: shape.multipart,
        };
        if (shape.connectionType) params.connection_type = shape.connectionType;
        if (shape.provider) params.provider = shape.provider;
        return params;
    }

    trackMultipartFallback(via: 'detour' | 'memo'): void {
        this.sink.trackEvent('multipart_fallback', { via });
    }

    trackFileCopyMove(connector: ConnectorId = DEFAULT_CONNECTOR): void {
        this.sink.trackEvent('file_copy_move', { connector });
    }

    trackRename(isFolder: boolean, connector: ConnectorId = DEFAULT_CONNECTOR): void {
        this.sink.trackEvent('rename', { kind: isFolder ? 'folder' : 'file', connector });
    }

    trackClipboardPaste(action: 'copy' | 'move', crossConnection: boolean): void {
        this.sink.trackEvent('clipboard_paste', { action, cross_connection: crossConnection });
    }

    trackFileDelete(connector: ConnectorId = DEFAULT_CONNECTOR): void {
        this.sink.trackEvent('file_delete', { connector });
    }

    trackTextFileSaved(connector: ConnectorId = DEFAULT_CONNECTOR): void {
        this.sink.trackEvent('text_file_saved', { connector });
    }

    trackPresignedLinkGenerated(connectionType: ConnectionType): void {
        this.sink.trackEvent('presigned_link_generated', { connection_type: connectionType });
    }

    trackPresignedLinkBatchGenerated(count: number, connectionType: ConnectionType): void {
        this.sink.trackEvent('presigned_link_batch_generated', { count, connection_type: connectionType });
    }

    trackAudioPlay(): void {
        this.sink.trackEvent('audio_play');
    }

    trackAudioPause(): void {
        this.sink.trackEvent('audio_pause');
    }

    trackVideoPlay(): void {
        this.sink.trackEvent('video_play');
    }

    trackVideoPause(): void {
        this.sink.trackEvent('video_pause');
    }

    trackExtensionUpdateAvailable(version: string): void {
        this.withInstallAge('extension_update_available', { version }, 'days');
    }

    trackExtensionUpdateApplied(version: string): void {
        this.sink.trackEvent('extension_update_applied', { version });
    }

    trackExtensionUpdateDismissed(version: string): void {
        this.sink.trackEvent('extension_update_dismissed', { version });
    }

    trackExtensionUpdateReopened(version: string): void {
        this.sink.trackEvent('extension_update_reopened', { version });
    }

    trackExtensionInstalled(version: string): void {
        this.sink.trackEvent('extension_installed', { version });
    }

    /** An extension update, background or "Update now", reported on the first app start after it. */
    trackExtensionUpdated(fromVersion: string, toVersion: string): void {
        this.sink.trackEvent('extension_updated', { from_version: fromVersion, to_version: toVersion });
    }

    trackWelcomeShown(): void {
        this.sink.trackEvent('welcome_shown');
    }

    trackWelcomeCtaClicked(cta: WelcomeCta, provider?: ProviderId | WebDavProviderId): void {
        this.withInstallAge('welcome_cta_clicked', provider ? { cta, provider } : { cta }, 'secs');
    }

    /**
     * A guide opened from the welcome page: the key guide for the S3 provider picked (none: the
     * flow has no guides per provider), or `webdav`, the WebDAV servers' page.
     */
    trackWelcomeGuideOpened(provider?: ProviderId | 'webdav'): void {
        this.sink.trackEvent('welcome_guide_opened', provider ? { provider } : {});
    }

    /** Sent as the page goes away: see `AnalyticsSink.trackEvent` on surviving an unload. */
    trackWelcomeLeft(left: WelcomeLeft): void {
        this.sink.trackEvent('welcome_left', {
            reason: left.reason,
            visible_ms: Math.round(left.visibleMs),
            opened_visible: left.openedVisible,
            acted: left.acted,
        });
    }

    trackAccountPanelShown(state: AccountPanelState): void {
        this.sink.trackEvent('account_panel_shown', { state });
    }

    trackAccountPanelCtaClicked(state: AccountPanelState): void {
        this.sink.trackEvent('account_panel_cta_clicked', { state });
    }

    trackConnectionPickerOpened(source: DialogSource): void {
        this.sink.trackEvent('connection_picker_opened', { source });
    }

    trackConnectionDialogOpened(source: DialogSource, connector: ConnectorId): void {
        this.sink.trackEvent('connection_dialog_opened', { source, connector });
    }

    trackProviderSelected(provider: ProviderId, source: ProviderSelectionSource): void {
        this.sink.trackEvent('provider_selected', { provider, source });
    }

    /**
     * Denominator for the bucket-split accept rate: an offer became visible to the user.
     *
     * Deliberately carries no surface (hint vs banner). The two surfaces are mutually exclusive
     * on screen and a single offer can move between them — the inline hint is replaced by the
     * banner once a test confirms the endpoint — so counting them separately would report two
     * offers where the user saw one, against a `bucket_split_applied` that fires once. A
     * `source` parameter could not fix that downstream either, since GA4 does not expose custom
     * parameters without registering custom dimensions.
     */
    trackBucketSplitSuggested(connectionType: ConnectionType): void {
        this.sink.trackEvent('bucket_split_suggested', { connection_type: connectionType });
    }

    trackBucketSplitApplied(source: 'hint' | 'banner', connectionType: ConnectionType): void {
        this.sink.trackEvent('bucket_split_applied', { source, connection_type: connectionType });
    }

    /** Separates an active rejection from silence; `ignored` is suggested − applied − dismissed. */
    trackBucketSplitDismissed(connectionType: ConnectionType): void {
        this.sink.trackEvent('bucket_split_dismissed', { connection_type: connectionType });
    }

    trackFirstBucketListed(): void {
        this.withInstallAge('first_bucket_listed', {}, 'secs');
    }

    trackShareOpened(): void {
        this.sink.trackEvent('share_opened');
    }

    trackShareLinkCopied(): void {
        this.sink.trackEvent('share_link_copied');
    }

    trackShareChannelClicked(channel: ShareChannel): void {
        this.sink.trackEvent('share_channel_clicked', { channel });
    }

    trackRatePromptShown(step: RatePromptStep): void {
        this.withInstallAge('rate_prompt_shown', { step }, 'days');
    }

    trackRatePromptResponse(response: RatePromptResponse): void {
        this.sink.trackEvent('rate_prompt_response', { response });
    }

    trackBucketSearch(
        scope: 'current' | 'entire',
        matchCount: number,
        wildcards: boolean,
        matchFullPath: boolean,
        scanStatus: string,
        connectionType: ConnectionType,
    ): void {
        this.sink.trackEvent('bucket_search', {
            scope,
            match_count: matchCount,
            wildcards,
            match_full_path: matchFullPath,
            scan_status: scanStatus,
            connection_type: connectionType,
        });
    }

    trackBucketSearchLocate(scope: 'current' | 'entire', connectionType: ConnectionType): void {
        this.sink.trackEvent('bucket_search_locate', { scope, connection_type: connectionType });
    }

    trackBucketSearchCostPrompt(
        action: 'continue' | 'continue-always' | 'stop',
        promptIndex: number,
        scannedCount: number,
        connectionType: ConnectionType,
    ): void {
        this.sink.trackEvent('bucket_search_cost_prompt', {
            action,
            prompt_index: promptIndex,
            scanned_count: scannedCount,
            connection_type: connectionType,
        });
    }

    /** @param filePermissions the preset the set matches, or 'custom': never anything the user typed */
    /** `source` names where the key was made, when not the AI apps page. Never a bucket or folder. */
    trackMcpTokenCreate(filePermissions: FilePermissionPresetId | 'custom', scoped: boolean, source?: McpTokenSource): void {
        this.sink.trackEvent('mcp_token_create', { file_permissions: filePermissions, scoped, ...(source ? { source } : {}) });
    }

    trackMcpTokenRevoke(): void {
        this.sink.trackEvent('mcp_token_revoke');
    }

    trackShareGranted(permission: string, scoped: boolean): void {
        this.sink.trackEvent('share_granted', { permission, scoped });
    }

    trackSharePermissionChanged(permission: string): void {
        this.sink.trackEvent('share_permission_changed', { permission });
    }

    trackShareRevoked(): void {
        this.sink.trackEvent('share_revoked');
    }

    trackInvitationAccepted(): void {
        this.sink.trackEvent('invitation_accepted');
    }

    trackInvitationDeclined(source: 'invitation' | 'accepted_connection'): void {
        this.sink.trackEvent('invitation_declined', { source });
    }

    trackManageAccessOpened(source: 'connections_list' | 'explorer_menu' | 'sharing_page'): void {
        this.sink.trackEvent('manage_access_opened', { source });
    }

    trackConnectionReportOffered(): void {
        this.sink.trackEvent('connection_report_offered');
    }

    trackConnectionReportOpened(): void {
        this.sink.trackEvent('connection_report_opened');
    }

    // error_name / attempt_count / reason need registered GA4 custom dimensions before
    // they appear in reports — see the note above on custom parameters.
    trackConnectionReportSent(errorName: string, attemptCount: number): void {
        this.sink.trackEvent('connection_report_sent', { error_name: errorName, attempt_count: attemptCount });
    }

    trackConnectionReportFailed(reason: string): void {
        this.sink.trackEvent('connection_report_failed', { reason });
    }

    /**
     * Sends `event` with the install's age, in `secs_since_install` or bucketed in
     * `days_since_install`. The install time is seeded on a packaged app's first launch
     * (`startRatePrompt`), so web has none and sends the event without it. Seeding leaves it in
     * memory, so a packaged app sends at once; only a time not yet known waits on storage,
     * and an event sent behind a read can land after one sent synchronously.
     */
    private withInstallAge(event: string, params: Record<string, unknown>, unit: 'secs' | 'days'): void {
        const send = (installAt: number | null) => this.sink.trackEvent(event, { ...params, ...installAge(installAt, unit) });
        const known = this.onboarding.knownInstallAt();
        if (known !== null) {
            send(known);
        } else {
            void this.onboarding.getInstallAt().then(send);
        }
    }

    /** The install's age if this create is its first connection. With no install time the claim is not spent. */
    private async firstConnectionAge(): Promise<Record<string, unknown>> {
        const installAt = this.onboarding.knownInstallAt() ?? await this.onboarding.getInstallAt();
        if (installAt === null) return {};
        return await this.onboarding.claimFirstConnection() ? installAge(installAt, 'secs') : {};
    }
}

function installAge(installAt: number | null, unit: 'secs' | 'days'): Record<string, unknown> {
    if (installAt === null) return {};
    return unit === 'secs'
        ? { secs_since_install: secsSinceInstall(installAt) }
        : { days_since_install: daysSinceInstall(installAt) };
}
