import type { MockedObject } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { AnalyticsSink } from './analytics-sink';
import { AnalyticsService, uploadSizeBucket } from './analytics.service';
import { OnboardingStateService } from './onboarding-state.service';
import { ConnectionTypeEnum } from '../sv/storage-manager/service/dto/S3Connection';
import { environment } from '../../environments/environment';
import { spyObj } from '../../testing/spy-obj';

/** The install-age events read storage first, so they send a few microtasks later. */
const settle = () => new Promise<void>(resolve => setTimeout(resolve));

describe('AnalyticsService', () => {
    let service: AnalyticsService;
    let sink: MockedObject<AnalyticsSink>;
    let onboarding: MockedObject<OnboardingStateService>;
    const wasTarget = environment.target;

    beforeEach(() => {
        sink = spyObj<AnalyticsSink>('AnalyticsSink', ['trackEvent']);
        onboarding = spyObj<OnboardingStateService>('OnboardingStateService', ['getInstallAt', 'knownInstallAt', 'claimFirstConnection']);
        // Web: never seeded.
        onboarding.getInstallAt.mockResolvedValue(null);
        onboarding.knownInstallAt.mockReturnValue(null);
        onboarding.claimFirstConnection.mockResolvedValue(true);
        TestBed.configureTestingModule({
            providers: [
                AnalyticsService,
                { provide: AnalyticsSink, useValue: sink },
                { provide: OnboardingStateService, useValue: onboarding },
            ]
        });
        service = TestBed.inject(AnalyticsService);
    });

    afterEach(() => {
        environment.target = wasTarget;
    });

    it('trackLogin forwards to GA with method=google, the source and the target', () => {
        service.trackLogin('google', 'welcome');
        expect(sink.trackEvent).toHaveBeenCalledWith('login', { method: 'google', source: 'welcome', target: 'web' });
    });

    it('trackLogin forwards to GA with method=github', () => {
        service.trackLogin('github', 'menu');
        expect(sink.trackEvent).toHaveBeenCalledWith('login', { method: 'github', source: 'menu', target: 'web' });
    });

    it('trackLogin reports the forced source for app-initiated sign-ins', () => {
        service.trackLogin('email', 'forced');
        expect(sink.trackEvent).toHaveBeenCalledWith('login', { method: 'email', source: 'forced', target: 'web' });
    });

    it('trackLogin reports whichever target the app is currently running as', () => {
        environment.target = 'extension';
        service.trackLogin('google', 'mcp');
        expect(sink.trackEvent).toHaveBeenCalledWith('login', { method: 'google', source: 'mcp', target: 'extension' });
    });

    it('trackLogout forwards to GA', () => {
        service.trackLogout();
        expect(sink.trackEvent).toHaveBeenCalledWith('logout');
    });

    it('trackSignUp forwards to GA with the current target', () => {
        service.trackSignUp();
        expect(sink.trackEvent).toHaveBeenCalledWith('sign_up', { target: 'web' });
    });

    it('trackSignUp reports the extension target there', () => {
        environment.target = 'extension';
        service.trackSignUp();
        expect(sink.trackEvent).toHaveBeenCalledWith('sign_up', { target: 'extension' });
    });

    it('trackSignInPromptShown forwards the prompt source', () => {
        service.trackSignInPromptShown('connections_banner');
        expect(sink.trackEvent).toHaveBeenCalledWith('sign_in_prompt_shown', { source: 'connections_banner' });
    });

    it('trackSignInPromptClicked forwards the prompt source', () => {
        service.trackSignInPromptClicked('mcp');
        expect(sink.trackEvent).toHaveBeenCalledWith('sign_in_prompt_clicked', { source: 'mcp' });
    });

    it('trackConnectionCreate forwards s3_connection_create with connection_type', async () => {
        service.trackConnectionCreate(ConnectionTypeEnum.local);
        await settle();
        expect(sink.trackEvent).toHaveBeenCalledWith('s3_connection_create', { connection_type: ConnectionTypeEnum.local, connector: 's3' });
    });

    it('trackGithubConnected forwards github_connected', () => {
        service.trackGithubConnected();
        expect(sink.trackEvent).toHaveBeenCalledWith('github_connected');
    });

    it('trackConnectionUpdate forwards connection_update with connection_type', () => {
        service.trackConnectionUpdate(ConnectionTypeEnum.cloud);
        expect(sink.trackEvent).toHaveBeenCalledWith('connection_update', { connection_type: ConnectionTypeEnum.cloud, connector: 's3' });
    });

    it('trackConnectionTestFailed forwards s3_connection_test_failed with connection_type, error_name, provider and context', () => {
        service.trackConnectionTestFailed(ConnectionTypeEnum.local, 'NoSuchBucket', 'minio', 'create');
        expect(sink.trackEvent).toHaveBeenCalledWith('s3_connection_test_failed', { connection_type: ConnectionTypeEnum.local, connector: 's3', error_name: 'NoSuchBucket', provider: 'minio', context: 'create' });
    });

    // Re-opening a saved connection auto-tests it, so without a context the numerator
    // counts attempts the provider_selected denominator never saw.
    it('trackConnectionTestFailed marks a re-test of a saved connection as an edit', () => {
        service.trackConnectionTestFailed(ConnectionTypeEnum.local, 'HostNameError', 'wasabi', 'edit');
        expect(sink.trackEvent).toHaveBeenCalledWith('s3_connection_test_failed', { connection_type: ConnectionTypeEnum.local, connector: 's3', error_name: 'HostNameError', provider: 'wasabi', context: 'edit' });
    });

    // The web dialog has no provider control, so it must not report one rather than guess:
    // a provider on every failure and on no create reads as a 0% conversion that never happened.
    it('trackConnectionTestFailed omits provider and context when the caller has neither', () => {
        service.trackConnectionTestFailed(ConnectionTypeEnum.cloud, 'AccessDenied');
        expect(sink.trackEvent).toHaveBeenCalledWith('s3_connection_test_failed', { connection_type: ConnectionTypeEnum.cloud, connector: 's3', error_name: 'AccessDenied' });
    });

    it('trackConnectionDelete forwards s3_connection_delete with connection_type', () => {
        service.trackConnectionDelete(ConnectionTypeEnum.cloud);
        expect(sink.trackEvent).toHaveBeenCalledWith('s3_connection_delete', { connection_type: ConnectionTypeEnum.cloud, connector: 's3' });
    });

    describe('another connector', () => {
        it('trackConnectionCreate sends the connector, its provider and how it signed in', async () => {
            service.trackConnectionCreate(ConnectionTypeEnum.local, 'nextcloud', undefined, undefined, 'webdav', 'login_flow');
            await settle();
            expect(sink.trackEvent).toHaveBeenCalledWith('s3_connection_create', { connection_type: ConnectionTypeEnum.local, connector: 'webdav', provider: 'nextcloud', auth: 'login_flow' });
        });

        it('trackConnectionUpdate sends the connector', () => {
            service.trackConnectionUpdate(ConnectionTypeEnum.local, undefined, undefined, 'webdav');
            expect(sink.trackEvent).toHaveBeenCalledWith('connection_update', { connection_type: ConnectionTypeEnum.local, connector: 'webdav' });
        });

        it('trackConnectionDelete sends the connector', () => {
            service.trackConnectionDelete(ConnectionTypeEnum.local, 'webdav');
            expect(sink.trackEvent).toHaveBeenCalledWith('s3_connection_delete', { connection_type: ConnectionTypeEnum.local, connector: 'webdav' });
        });

        it('the connection tests send the connector', () => {
            service.trackConnectionTestFailed(ConnectionTypeEnum.local, 'Unauthorized', 'synology', 'create', undefined, 'webdav');
            expect(sink.trackEvent).toHaveBeenCalledWith('s3_connection_test_failed', {
                connection_type: ConnectionTypeEnum.local, connector: 'webdav', provider: 'synology',
                context: 'create', error_name: 'Unauthorized',
            });
            service.trackConnectionTestSucceeded(ConnectionTypeEnum.local, 'generic', 'edit', undefined, 'webdav');
            expect(sink.trackEvent).toHaveBeenCalledWith('s3_connection_test_succeeded', { connection_type: ConnectionTypeEnum.local, connector: 'webdav', provider: 'generic', context: 'edit' });
        });

        it('the file events send the connector', () => {
            service.trackFolderExpand('webdav');
            service.trackFolderCollapse('webdav');
            service.trackCreateFolder('webdav');
            service.trackFileDownload('webdav');
            service.trackFileCopyMove('webdav');
            service.trackFileDelete('webdav');
            service.trackTextFileSaved('webdav');
            for (const event of ['folder_expand', 'folder_collapse', 'create_folder', 'file_download',
                'file_copy_move', 'file_delete', 'text_file_saved']) {
                expect(sink.trackEvent).toHaveBeenCalledWith(event, { connector: 'webdav' });
            }
            service.trackViewFile('txt', 'webdav');
            expect(sink.trackEvent).toHaveBeenCalledWith('view_file', { file_type: 'txt', connector: 'webdav' });
            service.trackRename(false, 'webdav');
            expect(sink.trackEvent).toHaveBeenCalledWith('rename', { kind: 'file', connector: 'webdav' });
            service.trackUploadBatch({ fileCount: 1, failedCount: 0, totalBytes: 5, retried: false }, 'webdav');
            expect(sink.trackEvent).toHaveBeenCalledWith('upload_batch', { connector: 'webdav', file_count: 1, failed_count: 0, total_bytes: 5, retried: false });
        });

        it('trackWebDavSignIn sends the outcome and the server kind', () => {
            service.trackWebDavSignIn('timed_out', 'nextcloud');
            expect(sink.trackEvent).toHaveBeenCalledWith('webdav_sign_in', { outcome: 'timed_out', provider: 'nextcloud' });
        });
    });

    it('trackExplorerConnectionSelected forwards to GA', () => {
        service.trackExplorerConnectionSelected();
        expect(sink.trackEvent).toHaveBeenCalledWith('explorer_connection_selected');
    });

    it('trackExplorerBucketSelected forwards to GA', () => {
        service.trackExplorerBucketSelected();
        expect(sink.trackEvent).toHaveBeenCalledWith('explorer_bucket_selected');
    });

    it('trackExplorerViewSelected forwards explorer_view_selected with view param', () => {
        service.trackExplorerViewSelected('explorer');
        expect(sink.trackEvent).toHaveBeenCalledWith('explorer_view_selected', { view: 'explorer' });
    });

    it('trackSort forwards sort with field param', () => {
        service.trackSort('name');
        expect(sink.trackEvent).toHaveBeenCalledWith('sort', { field: 'name' });
    });

    it('trackFolderExpand forwards to GA', () => {
        service.trackFolderExpand();
        expect(sink.trackEvent).toHaveBeenCalledWith('folder_expand', { connector: 's3' });
    });

    it('trackFolderCollapse forwards to GA', () => {
        service.trackFolderCollapse();
        expect(sink.trackEvent).toHaveBeenCalledWith('folder_collapse', { connector: 's3' });
    });

    it('trackCreateFolder forwards to GA', () => {
        service.trackCreateFolder();
        expect(sink.trackEvent).toHaveBeenCalledWith('create_folder', { connector: 's3' });
    });

    it('trackCreateBucket sends where the connection lives, and nothing about the bucket', () => {
        service.trackCreateBucket(ConnectionTypeEnum.local);
        expect(sink.trackEvent).toHaveBeenCalledWith('create_bucket', { connection_type: ConnectionTypeEnum.local });
    });

    it('trackViewFile forwards view_file with file_type param', () => {
        service.trackViewFile('jpg');
        expect(sink.trackEvent).toHaveBeenCalledWith('view_file', { file_type: 'jpg', connector: 's3' });
    });

    it('trackViewFile lower-cases the file type', () => {
        service.trackViewFile('PDF');
        expect(sink.trackEvent).toHaveBeenCalledWith('view_file', { file_type: 'pdf', connector: 's3' });
    });

    it('trackFileDownload forwards to GA', () => {
        service.trackFileDownload();
        expect(sink.trackEvent).toHaveBeenCalledWith('file_download', { connector: 's3' });
    });

    it('trackUploadBatch forwards upload_batch with counts, bytes and the retry flag', () => {
        service.trackUploadBatch({ fileCount: 2, failedCount: 1, totalBytes: 30, retried: false });
        expect(sink.trackEvent).toHaveBeenCalledWith('upload_batch', { connector: 's3', file_count: 2, failed_count: 1, total_bytes: 30, retried: false });
    });

    it('trackMaintenanceCheck forwards counts and the connection kind, never a name', () => {
        service.trackMaintenanceCheck({ connectionKind: 'device', uploads: 4, stale: 1, bucketsChecked: 3, bucketsFailed: 1 });
        expect(sink.trackEvent).toHaveBeenCalledWith('maintenance_check', { connection_kind: 'device', uploads: 4, stale: 1, buckets_checked: 3, buckets_failed: 1 });
    });

    it('trackMaintenanceAbort forwards the batch outcome', () => {
        service.trackMaintenanceAbort({ aborted: 2, refused: 1, failed: 0, bytes: 4096 });
        expect(sink.trackEvent).toHaveBeenCalledWith('maintenance_abort', { aborted: 2, refused: 1, failed: 0, bytes: 4096 });
    });

    it('trackExposureCheck forwards counts and the trigger, never a bucket name', () => {
        service.trackExposureCheck({ connectionKind: 'cloud', buckets: 5, publicBuckets: 1, unknown: 2, trigger: 'save' });
        expect(sink.trackEvent).toHaveBeenCalledWith('exposure_check', { connection_kind: 'cloud', buckets: 5, public_buckets: 1, unknown: 2, trigger: 'save' });
    });

    it('trackFileUploadFailed forwards the reason to GA', () => {
        service.trackFileUploadFailed({ code: 'TOO_LARGE', message: 'too big', retryable: false });
        expect(sink.trackEvent).toHaveBeenCalledWith('file_upload_failed', { reason: 'TOO_LARGE' });
    });

    it('trackFileUploadFailed forwards the S3 code and status when the failure carried them', () => {
        service.trackFileUploadFailed({
            code: 'ACCESS_DENIED', message: 'denied', retryable: false,
            s3Code: 'AccessDenied', httpStatus: 403,
        });
        expect(sink.trackEvent).toHaveBeenCalledWith('file_upload_failed', { reason: 'ACCESS_DENIED', s3_code: 'AccessDenied', http_status: 403 });
    });

    // The message can hold a bucket name, an object key or a whole presigned URL. Asserting
    // the whole param set is what makes a new parameter a deliberate decision.
    it('trackFileUploadFailed never forwards the message', () => {
        service.trackFileUploadFailed({
            code: 'UNKNOWN', message: 'failed for s3://private-bucket/secret.txt', retryable: true,
        });
        expect(sink.trackEvent).toHaveBeenCalledWith('file_upload_failed', { reason: 'UNKNOWN' });
    });

    it('trackFileUploadFailed reports UNKNOWN when the failure produced no error', () => {
        service.trackFileUploadFailed(undefined);
        expect(sink.trackEvent).toHaveBeenCalledWith('file_upload_failed', { reason: 'UNKNOWN' });
    });

    it('trackFileUploadFailed adds the transfer\'s shape, never its size or names', () => {
        service.trackFileUploadFailed({ code: 'NETWORK', message: 'Network error', retryable: true }, {
            sizeBytes: 300 * 1024 ** 2, multipart: true, connectionType: ConnectionTypeEnum.local,
            partsDone: 4, partsTotal: 10, provider: 'r2', elapsedMs: 61_499,
        });
        expect(sink.trackEvent).toHaveBeenCalledWith('file_upload_failed', {
            reason: 'NETWORK', size_bucket: '100MB-1GB', multipart: true, connection_type: ConnectionTypeEnum.local,
            parts_done: 4, parts_total: 10, provider: 'r2', elapsed_s: 61,
        });
    });

    it('trackFileUploadFailed leaves out a provider and connection type it does not know', () => {
        service.trackFileUploadFailed({ code: 'NETWORK', message: 'x', retryable: true }, { sizeBytes: 10, multipart: false, partsDone: 0, partsTotal: 1, elapsedMs: 500 });
        expect(sink.trackEvent).toHaveBeenCalledWith('file_upload_failed', {
            reason: 'NETWORK', size_bucket: '<5MB', multipart: false, parts_done: 0, parts_total: 1, elapsed_s: 1,
        });
    });

    it('trackUploadCompleted sends the size bucket, multipart and connection type', () => {
        service.trackUploadCompleted({ sizeBytes: 6 * 1024 ** 3, multipart: true, connectionType: ConnectionTypeEnum.cloud });
        expect(sink.trackEvent).toHaveBeenCalledWith('upload_completed', { size_bucket: '>5GB', multipart: true, connection_type: ConnectionTypeEnum.cloud });
    });

    it('trackUploadCompleted sends the provider when it is known', () => {
        service.trackUploadCompleted({ sizeBytes: 10, multipart: false, provider: 'aws' });
        expect(sink.trackEvent).toHaveBeenCalledWith('upload_completed', { size_bucket: '<5MB', multipart: false, provider: 'aws' });
    });

    it('uploadSizeBucket splits at 5 MB, 100 MB, 1 GB and 5 GB', () => {
        const MB = 1024 ** 2;
        const GB = 1024 ** 3;
        expect([0, 5 * MB - 1, 5 * MB, 100 * MB - 1, 100 * MB, GB - 1, GB, 5 * GB, 5 * GB + 1].map(uploadSizeBucket))
            .toEqual(['<5MB', '<5MB', '5-100MB', '5-100MB', '100MB-1GB', '100MB-1GB', '1-5GB', '1-5GB', '>5GB']);
    });

    it('trackFileCopyMove forwards to GA', () => {
        service.trackFileCopyMove();
        expect(sink.trackEvent).toHaveBeenCalledWith('file_copy_move', { connector: 's3' });
    });

    it('trackRename forwards one rename with what was renamed', () => {
        service.trackRename(true);
        expect(sink.trackEvent).toHaveBeenCalledWith('rename', { kind: 'folder', connector: 's3' });
        service.trackRename(false);
        expect(sink.trackEvent).toHaveBeenCalledWith('rename', { kind: 'file', connector: 's3' });
    });

    it('trackClipboardPaste forwards the action and cross_connection params', () => {
        service.trackClipboardPaste('copy', true);
        expect(sink.trackEvent).toHaveBeenCalledWith('clipboard_paste', { action: 'copy', cross_connection: true });
    });

    it('trackFileDelete forwards to GA', () => {
        service.trackFileDelete();
        expect(sink.trackEvent).toHaveBeenCalledWith('file_delete', { connector: 's3' });
    });

    it('trackTextFileSaved forwards to GA', () => {
        service.trackTextFileSaved();
        expect(sink.trackEvent).toHaveBeenCalledWith('text_file_saved', { connector: 's3' });
    });

    it('trackPresignedLinkGenerated forwards connection_type param to GA4', () => {
        service.trackPresignedLinkGenerated(ConnectionTypeEnum.local);
        expect(sink.trackEvent).toHaveBeenCalledWith('presigned_link_generated', { connection_type: ConnectionTypeEnum.local });
    });

    it('trackPresignedLinkBatchGenerated forwards count and connection_type to GA4', () => {
        service.trackPresignedLinkBatchGenerated(3, ConnectionTypeEnum.cloud);
        expect(sink.trackEvent).toHaveBeenCalledWith('presigned_link_batch_generated', {
            count: 3,
            connection_type: ConnectionTypeEnum.cloud,
        });
    });

    it('trackAudioPlay forwards to GA', () => {
        service.trackAudioPlay();
        expect(sink.trackEvent).toHaveBeenCalledWith('audio_play');
    });

    it('trackAudioPause forwards to GA', () => {
        service.trackAudioPause();
        expect(sink.trackEvent).toHaveBeenCalledWith('audio_pause');
    });

    it('trackVideoPlay forwards to GA', () => {
        service.trackVideoPlay();
        expect(sink.trackEvent).toHaveBeenCalledWith('video_play');
    });

    it('trackVideoPause forwards to GA', () => {
        service.trackVideoPause();
        expect(sink.trackEvent).toHaveBeenCalledWith('video_pause');
    });

    it('trackExtensionUpdateAvailable forwards extension_update_available with version', async () => {
        service.trackExtensionUpdateAvailable('1.2.3');
        await settle();
        expect(sink.trackEvent).toHaveBeenCalledWith('extension_update_available', { version: '1.2.3' });
    });

    it('trackExtensionUpdateApplied forwards extension_update_applied with version', () => {
        service.trackExtensionUpdateApplied('1.2.3');
        expect(sink.trackEvent).toHaveBeenCalledWith('extension_update_applied', { version: '1.2.3' });
    });

    it('trackExtensionUpdateDismissed forwards extension_update_dismissed with version', () => {
        service.trackExtensionUpdateDismissed('1.2.3');
        expect(sink.trackEvent).toHaveBeenCalledWith('extension_update_dismissed', { version: '1.2.3' });
    });

    it('trackExtensionUpdateReopened forwards event + version to the sink', () => {
        service.trackExtensionUpdateReopened('1.3.0');

        expect(sink.trackEvent).toHaveBeenCalledWith('extension_update_reopened', { version: '1.3.0' });
    });

    it('trackExtensionInstalled forwards extension_installed with version', () => {
        service.trackExtensionInstalled('1.4.0');
        expect(sink.trackEvent).toHaveBeenCalledWith('extension_installed', { version: '1.4.0' });
    });

    it('trackExtensionUpdated forwards extension_updated with both versions', () => {
        service.trackExtensionUpdated('1.7.0', '1.8.0');
        expect(sink.trackEvent).toHaveBeenCalledWith('extension_updated', { from_version: '1.7.0', to_version: '1.8.0' });
    });

    it('trackWelcomeShown forwards welcome_shown', () => {
        service.trackWelcomeShown();
        expect(sink.trackEvent).toHaveBeenCalledWith('welcome_shown');
    });

    it('trackWelcomeCtaClicked forwards welcome_cta_clicked with cta=secondary', async () => {
        service.trackWelcomeCtaClicked('secondary');
        await settle();
        expect(sink.trackEvent).toHaveBeenCalledWith('welcome_cta_clicked', { cta: 'secondary' });
    });

    it('trackWelcomeCtaClicked forwards welcome_cta_clicked with cta=skip', async () => {
        service.trackWelcomeCtaClicked('skip');
        await settle();
        expect(sink.trackEvent).toHaveBeenCalledWith('welcome_cta_clicked', { cta: 'skip' });
    });

    it('trackWelcomeGuideOpened names the provider when there is one', () => {
        service.trackWelcomeGuideOpened('minio');
        service.trackWelcomeGuideOpened();
        expect(sink.trackEvent).toHaveBeenCalledWith('welcome_guide_opened', { provider: 'minio' });
        expect(sink.trackEvent).toHaveBeenCalledWith('welcome_guide_opened', {});
    });

    it('trackWelcomeCtaClicked names the provider a tile was for', async () => {
        service.trackWelcomeCtaClicked('provider', 'r2');
        await settle();
        expect(sink.trackEvent).toHaveBeenCalledWith('welcome_cta_clicked', { cta: 'provider', provider: 'r2' });
    });

    it('trackWelcomeLeft forwards welcome_left with whole milliseconds', () => {
        service.trackWelcomeLeft({ reason: 'hidden', visibleMs: 1234.6, openedVisible: 'visible', acted: false });
        expect(sink.trackEvent).toHaveBeenCalledWith('welcome_left', {
            reason: 'hidden', visible_ms: 1235, opened_visible: 'visible', acted: false
        });
    });

    it('trackConnectionPickerOpened forwards connection_picker_opened with its source', () => {
        service.trackConnectionPickerOpened('welcome');
        expect(sink.trackEvent).toHaveBeenCalledWith('connection_picker_opened', { source: 'welcome' });
    });

    it('trackConnectionDialogOpened forwards connection_dialog_opened with source and connection type', () => {
        service.trackConnectionDialogOpened('empty_state', 's3');
        expect(sink.trackEvent).toHaveBeenCalledWith('connection_dialog_opened', { source: 'empty_state', connector: 's3' });

        service.trackConnectionDialogOpened('connections_list', 'webdav');
        expect(sink.trackEvent).toHaveBeenCalledWith('connection_dialog_opened', { source: 'connections_list', connector: 'webdav' });
    });

    it('trackProviderSelected forwards provider_selected with provider and source', () => {
        service.trackProviderSelected('aws', 'user');
        expect(sink.trackEvent).toHaveBeenCalledWith('provider_selected', { provider: 'aws', source: 'user' });
    });

    // 'default' vs 'user' is what keeps "accepted the default" separable from "chose AWS"
    // once the dialog reports its opening provider.
    it('trackProviderSelected marks an opening provider as the default', () => {
        service.trackProviderSelected('aws', 'default');
        expect(sink.trackEvent).toHaveBeenCalledWith('provider_selected', { provider: 'aws', source: 'default' });
    });

    it('trackFirstBucketListed forwards first_bucket_listed', async () => {
        service.trackFirstBucketListed();
        await settle();
        expect(sink.trackEvent).toHaveBeenCalledWith('first_bucket_listed', {});
    });

    it('trackPaneAdded forwards explorer_pane_added with pane_count', () => {
        service.trackPaneAdded(2);
        expect(sink.trackEvent).toHaveBeenCalledWith('explorer_pane_added', { pane_count: 2 });
    });

    it('trackPaneRemoved forwards explorer_pane_removed with pane_count', () => {
        service.trackPaneRemoved(1);
        expect(sink.trackEvent).toHaveBeenCalledWith('explorer_pane_removed', { pane_count: 1 });
    });

    it('trackConnectionCreate forwards s3_connection_create with connection_type only when provider omitted', async () => {
        service.trackConnectionCreate(ConnectionTypeEnum.cloud);
        await settle();
        expect(sink.trackEvent).toHaveBeenCalledWith('s3_connection_create', { connection_type: ConnectionTypeEnum.cloud, connector: 's3' });
    });

    it('trackConnectionCreate includes provider when provided', async () => {
        service.trackConnectionCreate(ConnectionTypeEnum.local, 'minio');
        await settle();
        expect(sink.trackEvent).toHaveBeenCalledWith('s3_connection_create', { connection_type: ConnectionTypeEnum.local, connector: 's3', provider: 'minio' });
    });

    it('trackConnectionCreate includes scoped=true when scoped is true', async () => {
        service.trackConnectionCreate(ConnectionTypeEnum.local, 'aws', true);
        await settle();
        expect(sink.trackEvent).toHaveBeenCalledWith('s3_connection_create', { connection_type: ConnectionTypeEnum.local, connector: 's3', provider: 'aws', scoped: true });
    });

    it('trackConnectionCreate includes scoped=false when scoped is false', async () => {
        service.trackConnectionCreate(ConnectionTypeEnum.local, 'aws', false);
        await settle();
        expect(sink.trackEvent).toHaveBeenCalledWith('s3_connection_create', { connection_type: ConnectionTypeEnum.local, connector: 's3', provider: 'aws', scoped: false });
    });

    it('trackConnectionCreate omits scoped when scoped is undefined', async () => {
        service.trackConnectionCreate(ConnectionTypeEnum.local, 'aws');
        await settle();
        expect(sink.trackEvent).toHaveBeenCalledWith('s3_connection_create', { connection_type: ConnectionTypeEnum.local, connector: 's3', provider: 'aws' });
    });

    it('trackConnectionUpdate includes scoped=true when scoped is true', () => {
        service.trackConnectionUpdate(ConnectionTypeEnum.cloud, true);
        expect(sink.trackEvent).toHaveBeenCalledWith('connection_update', { connection_type: ConnectionTypeEnum.cloud, connector: 's3', scoped: true });
    });

    it('trackConnectionUpdate includes scoped=false when scoped is false', () => {
        service.trackConnectionUpdate(ConnectionTypeEnum.cloud, false);
        expect(sink.trackEvent).toHaveBeenCalledWith('connection_update', { connection_type: ConnectionTypeEnum.cloud, connector: 's3', scoped: false });
    });

    it('trackConnectionUpdate omits scoped when scoped is undefined', () => {
        service.trackConnectionUpdate(ConnectionTypeEnum.cloud);
        expect(sink.trackEvent).toHaveBeenCalledWith('connection_update', { connection_type: ConnectionTypeEnum.cloud, connector: 's3' });
    });

    it('trackConnectionCreate includes assume_role when given', async () => {
        service.trackConnectionCreate(ConnectionTypeEnum.local, 'aws', false, true);
        await settle();
        expect(sink.trackEvent).toHaveBeenCalledWith('s3_connection_create', { connection_type: ConnectionTypeEnum.local, connector: 's3', provider: 'aws', scoped: false, assume_role: true });
        service.trackConnectionCreate(ConnectionTypeEnum.local, 'aws', false, false);
        await settle();
        expect(sink.trackEvent).toHaveBeenCalledWith('s3_connection_create', { connection_type: ConnectionTypeEnum.local, connector: 's3', provider: 'aws', scoped: false, assume_role: false });
    });

    it('trackConnectionUpdate includes assume_role when given', () => {
        service.trackConnectionUpdate(ConnectionTypeEnum.local, true, true);
        expect(sink.trackEvent).toHaveBeenCalledWith('connection_update', { connection_type: ConnectionTypeEnum.local, connector: 's3', scoped: true, assume_role: true });
    });

    describe('connection test dimensions', () => {
        const dims = {
            assume_role: false, scoped: true, path_style: true,
            endpoint_kind: 'ip_private' as const, scheme: 'http' as const, auto: true,
        };

        it('trackConnectionTestFailed adds the dimensions', () => {
            service.trackConnectionTestFailed(ConnectionTypeEnum.local, 'HostNameError', 'other', 'edit', dims);
            expect(sink.trackEvent).toHaveBeenCalledWith('s3_connection_test_failed', {
                connection_type: ConnectionTypeEnum.local, connector: 's3', provider: 'other', context: 'edit',
                error_name: 'HostNameError', ...dims,
            });
        });

        it('trackConnectionTestSucceeded sends s3_connection_test_succeeded with the same dimensions', () => {
            service.trackConnectionTestSucceeded(ConnectionTypeEnum.local, 'minio', 'create', dims);
            expect(sink.trackEvent).toHaveBeenCalledWith('s3_connection_test_succeeded', {
                connection_type: ConnectionTypeEnum.local, connector: 's3', provider: 'minio', context: 'create', ...dims,
            });
        });

        it('trackConnectionTestSucceeded omits what the caller does not have', () => {
            service.trackConnectionTestSucceeded(ConnectionTypeEnum.cloud);
            expect(sink.trackEvent).toHaveBeenCalledWith('s3_connection_test_succeeded', { connection_type: ConnectionTypeEnum.cloud, connector: 's3' });
        });
    });

    it('trackMcpTokenCreate sends the permissions preset and whether the token is limited to places', () => {
        service.trackMcpTokenCreate('write-only', true);
        expect(sink.trackEvent).toHaveBeenCalledWith('mcp_token_create', { file_permissions: 'write-only', scoped: true });
    });

    it('trackMcpTokenCreate names the share dialog when a key was made there', () => {
        service.trackMcpTokenCreate('read-only', true, 'share_dialog');
        expect(sink.trackEvent).toHaveBeenCalledWith('mcp_token_create', { file_permissions: 'read-only', scoped: true, source: 'share_dialog' });
    });

    it('trackMcpTokenRevoke sends no params', () => {
        service.trackMcpTokenRevoke();
        expect(sink.trackEvent).toHaveBeenCalledWith('mcp_token_revoke');
    });

    it('trackBucketMeasure forwards counts and flags only, never a bucket name or a prefix', () => {
        service.trackBucketMeasure({
            connectionKind: 'device', source: 'walk', objects: 12_345, passes: 3, completed: false,
        });

        expect(sink.trackEvent).toHaveBeenCalledWith('bucket_measure', {
            connection_kind: 'device', source: 'walk', objects: 12_345, passes: 3, completed: false,
        });
    });

    it('trackBucketMeasure reports a metrics reading as one completed pass', () => {
        service.trackBucketMeasure({
            connectionKind: 'cloud', source: 'metrics', objects: 500, passes: 1, completed: true,
        });

        expect(sink.trackEvent).toHaveBeenCalledWith('bucket_measure', {
            connection_kind: 'cloud', source: 'metrics', objects: 500, passes: 1, completed: true,
        });
    });

    describe('install age', () => {
        const DAY = 24 * 60 * 60 * 1000;

        it('adds secs_since_install to first_bucket_listed and welcome_cta_clicked', async () => {
            onboarding.getInstallAt.mockResolvedValue(Date.now() - 90_500);
            service.trackFirstBucketListed();
            service.trackWelcomeCtaClicked('provider', 'r2');
            await settle();
            expect(sink.trackEvent).toHaveBeenCalledWith('first_bucket_listed', { secs_since_install: 90 });
            expect(sink.trackEvent).toHaveBeenCalledWith('welcome_cta_clicked', { cta: 'provider', provider: 'r2', secs_since_install: 90 });
        });

        it('adds days_since_install to extension_update_available and rate_prompt_shown', async () => {
            onboarding.getInstallAt.mockResolvedValue(Date.now() - 3 * DAY);
            service.trackExtensionUpdateAvailable('1.2.3');
            service.trackRatePromptShown('initial');
            await settle();
            expect(sink.trackEvent).toHaveBeenCalledWith('extension_update_available', { version: '1.2.3', days_since_install: '2-7' });
            expect(sink.trackEvent).toHaveBeenCalledWith('rate_prompt_shown', { step: 'initial', days_since_install: '2-7' });
        });

        it('adds secs_since_install to the install\'s first s3_connection_create', async () => {
            onboarding.getInstallAt.mockResolvedValue(Date.now() - 42_500);
            service.trackConnectionCreate(ConnectionTypeEnum.local, 'aws');
            await settle();
            expect(sink.trackEvent).toHaveBeenCalledWith('s3_connection_create', { connection_type: ConnectionTypeEnum.local, connector: 's3', provider: 'aws', secs_since_install: 42 });
        });

        it('leaves secs_since_install off a create that is not the first', async () => {
            onboarding.getInstallAt.mockResolvedValue(Date.now() - 42_500);
            onboarding.claimFirstConnection.mockResolvedValue(false);
            service.trackConnectionCreate(ConnectionTypeEnum.local, 'aws');
            await settle();
            expect(sink.trackEvent).toHaveBeenCalledWith('s3_connection_create', { connection_type: ConnectionTypeEnum.local, connector: 's3', provider: 'aws' });
        });

        it('sends at once when the install time is already known', () => {
            onboarding.knownInstallAt.mockReturnValue(Date.now() - 3 * DAY);
            service.trackRatePromptShown('initial');
            service.trackFirstBucketListed();
            expect(sink.trackEvent).toHaveBeenCalledWith('rate_prompt_shown', { step: 'initial', days_since_install: '2-7' });
            expect(sink.trackEvent).toHaveBeenCalledWith('first_bucket_listed', { secs_since_install: 3 * 24 * 60 * 60 });
            expect(onboarding.getInstallAt).not.toHaveBeenCalled();
        });

        it('does not spend the first-connection claim without an install time', async () => {
            service.trackConnectionCreate(ConnectionTypeEnum.cloud);
            await settle();
            expect(sink.trackEvent).toHaveBeenCalledWith('s3_connection_create', { connection_type: ConnectionTypeEnum.cloud, connector: 's3' });
            expect(onboarding.claimFirstConnection).not.toHaveBeenCalled();
        });
    });
});

describe('AnalyticsService — engagement events', () => {
    let service: AnalyticsService;
    let sink: MockedObject<AnalyticsSink>;

    beforeEach(() => {
        sink = spyObj<AnalyticsSink>('AnalyticsSink', ['trackEvent']);
        const onboarding = spyObj<OnboardingStateService>('OnboardingStateService', ['getInstallAt', 'knownInstallAt']);
        onboarding.getInstallAt.mockResolvedValue(null);
        onboarding.knownInstallAt.mockReturnValue(null);
        TestBed.configureTestingModule({
            providers: [
                AnalyticsService,
                { provide: AnalyticsSink, useValue: sink },
                { provide: OnboardingStateService, useValue: onboarding },
            ]
        });
        service = TestBed.inject(AnalyticsService);
    });

    it('trackShareOpened fires share_opened with no params', () => {
        service.trackShareOpened();
        expect(sink.trackEvent).toHaveBeenCalledWith('share_opened');
    });

    it('trackShareLinkCopied fires share_link_copied with no params', () => {
        service.trackShareLinkCopied();
        expect(sink.trackEvent).toHaveBeenCalledWith('share_link_copied');
    });

    it('trackShareChannelClicked forwards the channel param', () => {
        service.trackShareChannelClicked('linkedin');
        expect(sink.trackEvent).toHaveBeenCalledWith('share_channel_clicked', { channel: 'linkedin' });
    });

    it('trackRatePromptShown forwards the step param', async () => {
        service.trackRatePromptShown('initial');
        await settle();
        expect(sink.trackEvent).toHaveBeenCalledWith('rate_prompt_shown', { step: 'initial' });
    });

    it('trackRatePromptResponse forwards the response param', () => {
        service.trackRatePromptResponse('positive');
        expect(sink.trackEvent).toHaveBeenCalledWith('rate_prompt_response', { response: 'positive' });
    });

    it('trackBucketSplitSuggested forwards to GA', () => {
        service.trackBucketSplitSuggested(ConnectionTypeEnum.local);
        expect(sink.trackEvent).toHaveBeenCalledWith('bucket_split_suggested', {
            connection_type: 'local',
        });
    });

    it('trackBucketSplitDismissed forwards to GA', () => {
        service.trackBucketSplitDismissed(ConnectionTypeEnum.local);
        expect(sink.trackEvent).toHaveBeenCalledWith('bucket_split_dismissed', {
            connection_type: 'local',
        });
    });

    it('trackBucketSplitApplied names the form the offer was taken in', () => {
        service.trackBucketSplitApplied('hint', ConnectionTypeEnum.cloud);
        expect(sink.trackEvent).toHaveBeenCalledWith('bucket_split_applied', {
            source: 'hint', connection_type: 'cloud',
        });
    });

    it('tracks the connection report funnel without PII', () => {
        service.trackConnectionReportOpened();
        service.trackConnectionReportSent('NoSuchBucket', 3);
        service.trackConnectionReportFailed('permission-denied');

        expect(sink.trackEvent).toHaveBeenCalledWith('connection_report_opened');
        expect(sink.trackEvent).toHaveBeenCalledWith('connection_report_sent', { error_name: 'NoSuchBucket', attempt_count: 3 });
        expect(sink.trackEvent).toHaveBeenCalledWith('connection_report_failed', { reason: 'permission-denied' });
    });
});

describe('AnalyticsService with no sink bound', () => {
    it('sends to the default sink, which sends nothing', () => {
        TestBed.configureTestingModule({
            providers: [{ provide: OnboardingStateService, useValue: {} }],
        });

        expect(TestBed.inject(AnalyticsSink).constructor).toBe(AnalyticsSink);
        expect(() => TestBed.inject(AnalyticsService).trackLogout()).not.toThrow();
    });
});
