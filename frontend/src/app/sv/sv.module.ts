import { CUSTOM_ELEMENTS_SCHEMA, NgModule } from '@angular/core';
import { CommonModule } from '@angular/common';
import { S3ConnectionFieldsComponent } from './storage-manager/component/s3-connection-fields/s3-connection-fields.component';
import { S3ConnectionComponent } from './storage-manager/component/s3-connection/s3-connection.component';
import { AutoCompleteModule } from "primeng/autocomplete";
import { ButtonModule } from "primeng/button";
import { ProgressBarModule } from "primeng/progressbar";
import { CheckboxModule } from "primeng/checkbox";
import { ColorPickerModule } from "primeng/colorpicker";
import { SelectModule } from "primeng/select";
import { FormsModule, ReactiveFormsModule } from "@angular/forms";
import { ToggleSwitchModule } from "primeng/toggleswitch";
import { InputTextModule } from "primeng/inputtext";
import { IconFieldModule } from "primeng/iconfield";
import { InputIconModule } from "primeng/inputicon";
import { TextareaModule } from "primeng/textarea";
import { KnobModule } from "primeng/knob";
import { ListboxModule } from "primeng/listbox";
import { MultiSelectModule } from "primeng/multiselect";
import { RadioButtonModule } from "primeng/radiobutton";
import { RatingModule } from "primeng/rating";
import { ConfirmationService, SharedModule } from "primeng/api";
import { SliderModule } from "primeng/slider";
import { ToggleButtonModule } from "primeng/togglebutton";
import { ValidationErrorComponent } from './common/components/validation-error/validation-error.component';
import { SvRoutingModule } from "./sv-routing.module";
import { MyProfileComponent } from './common/components/my-profile/my-profile.component';
import { TooltipModule } from "primeng/tooltip";
import { TagModule } from "primeng/tag";
import { TabsModule } from 'primeng/tabs';
import { ToastModule } from "primeng/toast";
import { TableModule } from "primeng/table";
import { ScrollingModule } from '@angular/cdk/scrolling';
import { ScrollingModule as ExperimentalScrollingModule } from '@angular/cdk-experimental/scrolling';
import { S3ExplorerComponent } from './storage-manager/component/s3-explorer/s3-explorer.component';
import { BucketSearchDialogComponent } from './storage-manager/search/bucket-search-dialog.component';
import { DividerModule } from "primeng/divider";
import { SkeletonModule } from "primeng/skeleton";
import { PasswordModule } from "primeng/password";
import { RippleModule } from "primeng/ripple";
import { TreeTableModule } from "primeng/treetable";
import { NgxFilesizeModule } from "ngx-filesize";
import { SelectButtonModule } from 'primeng/selectbutton';
import { TreeModule } from 'primeng/tree';
import { SplitterModule } from 'primeng/splitter';
import { ExplorerShellComponent } from './storage-manager/component/explorer-shell/explorer-shell.component';
import { ExplorerPaneComponent } from './storage-manager/component/explorer-pane/explorer-pane.component';
import { FileExplorerComponent } from './storage-manager/component/file-explorer/file-explorer.component';
import { FolderTreeComponent } from './storage-manager/component/file-explorer/folder-tree/folder-tree.component';
import { FileListComponent } from './storage-manager/component/file-explorer/file-list/file-list.component';
import { ExplorerBreadcrumbComponent } from './storage-manager/component/file-explorer/explorer-breadcrumb/explorer-breadcrumb.component';
import { UploadButtonComponent } from './storage-manager/component/explorer-actions/upload-button.component';
import { ListingStatusComponent } from './storage-manager/component/listing-status/listing-status.component';
import { ExplorerActionsComponent } from './storage-manager/component/explorer-actions/explorer-actions.component';
import { DialogModule } from "primeng/dialog";
import { MediaPlayerComponent } from './common/components/viewers/media-player/media-player.component';
import { LegacyVideoPlayerComponent } from './common/components/viewers/legacy-video-player/legacy-video-player.component';
import { MediaStateDirective } from './common/components/viewers/media-state/media-state.directive';
import { MediaRenewalDirective } from './common/components/viewers/media-renewal.directive';
import { FramedMediaDirective } from './common/components/viewers/framed/framed-media.directive';
import { FullscreenToggleComponent } from './common/components/viewers/framed/fullscreen-toggle.component';
import { ConfirmDialogModule } from "primeng/confirmdialog";
import { TieredMenuModule } from "primeng/tieredmenu";
import { MenuModule } from "primeng/menu";
import { TextEditorComponent } from './storage-manager/file-actions/text-editor/text-editor.component';
import { MarkdownPreviewComponent } from './storage-manager/file-actions/text-editor/markdown-preview/markdown-preview.component';
import { CsvTableComponent } from './storage-manager/file-actions/text-editor/csv-table/csv-table.component';
import { FileViewerShellComponent } from './storage-manager/file-actions/file-viewer/file-viewer-shell/file-viewer-shell.component';
import { FileOpeningComponent } from './storage-manager/file-actions/file-viewer/file-viewer-shell/file-opening.component';
import { LogViewerComponent } from './storage-manager/file-actions/log-viewer/log-viewer.component';
import { LogViewerService } from './storage-manager/file-actions/log-viewer/log-viewer.service';
import { LogJsonTreeComponent } from './storage-manager/file-actions/log-viewer/json-tree/log-json-tree.component';
import { LogSqlConsoleComponent } from './storage-manager/file-actions/log-viewer/sql/log-sql-console.component';
import { LogRowsComponent } from './storage-manager/file-actions/log-viewer/rows/log-rows.component';
import { MonacoEditorModule } from "ngx-monaco-editor-v2";
import { ProgressSpinnerModule } from "primeng/progressspinner";
import { AssistantDockComponent } from "./assistant/assistant-dock.component";
import { ResizeEdgeDirective } from "./assistant/resize-edge.directive";
import { VersioningRequestsComponent } from "./assistant/versioning-requests/versioning-requests.component";
import { OldVersionDaysModule } from "./assistant/versioning-requests/old-version-days.component";
import { FolderOpener } from "./storage-manager/service/folder-opener.service";
import { SpinnerDirective } from './common/directives/spinner.directive';
import { ExpandNameOnHoverDirective } from './common/directives/expand-name-on-hover.directive';
import { RowActionRevealDirective } from './common/directives/row-action-reveal.directive';
import { CurrentRowDirective } from './storage-manager/common/keyboard/current-row/current-row.directive';
import { SkipTabDirective } from './storage-manager/common/keyboard/skip-tab.directive';
import { KeepFocusDirective } from './storage-manager/common/keyboard/keep-focus.directive';
import { ExplorerKeysDirective } from './storage-manager/common/keyboard/explorer-keys.directive';
import { FileDatePipe } from './storage-manager/common/file-date.pipe';
import { TreeRowTogglerComponent } from './common/components/tree-row-toggler/tree-row-toggler.component';
import { AllRowsCheckboxComponent, RowCheckboxComponent } from './common/components/table-checkbox/table-checkbox.component';
import { ProgressLabelDirective } from './common/directives/progress-label.directive';
import { SplitterLabelDirective } from './common/directives/splitter-label.directive';
import { ResizeWithoutSortDirective } from './common/directives/resize-without-sort.directive';
import { ChevronDownIcon } from 'primeng/icons/chevrondown';
import { ChevronRightIcon } from 'primeng/icons/chevronright';
import { ShortcutListComponent } from './storage-manager/common/keyboard/shortcut-list.component';
import { PaneTransferDialogComponent } from './storage-manager/common/keyboard/pane-transfer-dialog.component';
import { FileUploadModule } from "primeng/fileupload";
import { FileDropAreaDirective } from './common/directives/file-drop-area/file-drop-area.directive';
import { DragShieldDirective } from './common/directives/file-drop-area/drag-shield.directive';
import { FileUploadProgressComponent } from './storage-manager/file-actions/file-upload/file-upload-progress/file-upload-progress.component';
import { TransferProgressComponent } from './storage-manager/file-actions/file-copy-move/transfer-progress/transfer-progress.component';
import { DeletionRowsComponent } from './storage-manager/file-actions/file-copy-move/transfer-progress/deletion-rows.component';
import { ProgressPanelComponent } from './storage-manager/common/progress-panel/progress-panel.component';
import { DynamicDialogModule } from "primeng/dynamicdialog";
import { provideDialogService } from "../service/app-dialog.service";
import { MessageModule } from "primeng/message";
import { S3ConnectionsComponent } from './storage-manager/component/s3-connections/s3-connections.component';
import { BucketSelectorComponent } from './storage-manager/component/bucket-selector/bucket-selector.component';
import { ItemMenuComponent } from './storage-manager/component/item-menu/item-menu.component';
import { PopoverModule } from "primeng/popover";
import { FileUploaderComponent } from './storage-manager/file-actions/file-upload/file-uploader/file-uploader.component';
import { CreateFolderComponent } from './storage-manager/component/create-folder/create-folder.component';
import { CREATE_FOLDER_DIALOG, RENAME_DIALOG, VERSION_HISTORY_DIALOG } from './storage-manager/file-actions/dialog-components';
import { RenameDialogComponent } from './storage-manager/file-actions/rename/rename-dialog.component';
import { CreateBucketDialogComponent } from './storage-manager/component/create-bucket/create-bucket-dialog.component';
import { CreateBucketDialogService } from './storage-manager/component/create-bucket/create-bucket-dialog.service';
import { ObjectPropertiesComponent } from './storage-manager/file-actions/object-properties/object-properties.component';
import { ToolbarModule } from "primeng/toolbar";
import { PanelModule } from "primeng/panel";
import { FieldsetModule } from "primeng/fieldset";
import { ImageViewerComponent } from './common/components/viewers/image-viewer/image-viewer.component';
import { MultiFileDownloadService } from './storage-manager/file-actions/file-downloader/multi-file-download.service';
import { LargeFilePrompt, LargeFilePromptComponent } from './storage-manager/file-actions/file-downloader/large-file-prompt.component';
import { FileDownloaderComponent } from './storage-manager/file-actions/file-downloader/file-downloader.component';
import { PdfViewerComponent } from './common/components/viewers/pdf-viewer/pdf-viewer.component';
import { OfficeViewerComponent } from './common/components/viewers/office-viewer/office-viewer.component';
import { RedirectAfterLoginComponent } from './common/components/redirect-after-login/redirect-after-login.component';
import { FileViewService } from "./storage-manager/file-actions/file-viewer/FileViewService";
import { FileCompareService } from "./storage-manager/file-actions/compare/file-compare.service";
import { FileDiffComponent } from "./storage-manager/file-actions/compare/file-diff/file-diff.component";
import { VersionHistoryComponent } from './storage-manager/file-actions/version-history/version-history.component';
import { ViewerHistoryBarComponent } from './storage-manager/file-actions/version-history/viewer-history-bar/viewer-history-bar.component';
import { VersionHistoryService } from './storage-manager/file-actions/version-history/version-history.service';
import { ActionsService } from "./storage-manager/file-actions/actions.service";
import { DeleteObjectService } from "./storage-manager/file-actions/delete-object/delete-object.service";
import { FileDownloaderService } from "./storage-manager/file-actions/file-downloader/file-downloader.service";
import { FileUploadActionExecutorService } from "./storage-manager/file-actions/file-upload/file-upload-action-executor.service";
import { S3LocalConnectionComponent } from './storage-manager/component/s3-local-connection/s3-local-connection.component';
import { ProviderTilesComponent } from './storage-manager/component/provider-tiles/provider-tiles.component';
import { AddConnectionComponent } from './storage-manager/component/add-connection/add-connection.component';
import { HostAccessPromptComponent } from './storage-manager/component/host-access-prompt/host-access-prompt.component';
import { GitHubConnectComponent } from './storage-manager/component/github-connect/github-connect.component';
import { RecordingsConnectComponent } from './storage-manager/component/recordings-connect/recordings-connect.component';
import { RecordingsConnectDialogService } from './storage-manager/component/recordings-connect/recordings-connect-dialog.service';
import { RecordingsArchiveComponent } from './storage-manager/component/recordings-archive/recordings-archive.component';
import { RecordingsArchiveDialogService } from './storage-manager/component/recordings-archive/recordings-archive-dialog.service';
import { ConnectionActivityComponent } from './storage-manager/component/connection-activity/connection-activity.component';
import { ConnectionActivityDialogService } from './storage-manager/component/connection-activity/connection-activity-dialog.service';
import { NearViewportDirective } from './common/components/mcp/audit-log/near-viewport.directive';
import { WebDavConnectionComponent } from './storage-manager/component/webdav-connection/webdav-connection.component';
import { AzureBlobConnectionComponent } from './storage-manager/component/azure-blob-connection/azure-blob-connection.component';
import { GitHubConnectDialogService } from './storage-manager/component/github-connect/github-connect-dialog.service';
import { HostUnreachableComponent } from './storage-manager/component/s3-local-connection/host-unreachable.component';
import { AssumeRoleSectionComponent } from './storage-manager/component/assume-role-section/assume-role-section.component';
import { ConnectionTestHintComponent } from './storage-manager/component/connection-hints/connection-test-hint.component';
import { CredentialAdviceComponent } from './storage-manager/component/connection-hints/credential-advice.component';
import { ConnectionReportComponent } from './storage-manager/component/connection-report/connection-report.component';
import { CreateFolderActionExecutorService } from "./storage-manager/component/create-folder/create-folder-action-executor.service";
import { ItemMenuActionService } from "./storage-manager/component/item-menu/item-menu-action.service";
import { ExplorerPanesService } from './storage-manager/service/explorer-panes.service';
import { ExplorerToolbarSlotRegistry } from './storage-manager/service/explorer-toolbar-slot-registry.service';
import { FileCopyMoveService } from "./storage-manager/file-actions/file-copy-move/file-copy-move.service";
import { TransferProgressData } from "./storage-manager/file-actions/file-copy-move/transfer-progress/TransferProgressData";
import { ActionOverlayService } from "./storage-manager/file-actions/action-overlay.service";
import { ExplorerClipboardService } from "./storage-manager/file-actions/clipboard/explorer-clipboard.service";
import { RenameService } from "./storage-manager/file-actions/rename/rename.service";
import { DeleteConfirmDialogComponent } from './storage-manager/file-actions/delete-object/delete-confirm-dialog.component';
import { FolderDeleteDialogComponent } from './storage-manager/file-actions/delete-object/folder-delete-dialog.component';
import { DeleteConfirmService } from './storage-manager/file-actions/delete-object/delete-confirm.service';
import { ConflictDialogComponent } from './storage-manager/file-actions/write-preflight/conflict-dialog.component';
import { ConflictPromptService } from './storage-manager/file-actions/write-preflight/conflict-prompt.service';
import { WritePreflightService } from './storage-manager/file-actions/write-preflight/write-preflight.service';
import { ExplorerStatusStripComponent } from './storage-manager/component/explorer-shell/explorer-status-strip.component';
import { ClipboardPasteExecutorService } from "./storage-manager/file-actions/clipboard/clipboard-paste-executor.service";
import { UndoBarComponent } from './storage-manager/file-actions/undo/undo-bar.component';
import { UndoService } from './storage-manager/file-actions/undo/undo.service';
import { DocViewerComponent } from './common/components/doc-viewer/doc-viewer.component';
import { DenyTooltipComponent } from './common/components/deny-tooltip/deny-tooltip.component';
import { MarkdownModule } from 'ngx-markdown';
import { WelcomeComponent } from './onboarding/welcome/welcome.component';
import { InputGroupModule } from 'primeng/inputgroup';
import { InputGroupAddonModule } from 'primeng/inputgroupaddon';
import { EndpointBucketHintComponent } from './storage-manager/common/endpoint-bucket/endpoint-bucket-hint.component';
import { BucketScopeMismatchBannerComponent } from './storage-manager/common/endpoint-bucket/bucket-scope-mismatch-banner.component';
import { EntryIconComponent } from './storage-manager/common/entry-icon/entry-icon.component';
import { MaintenanceComponent } from './storage-manager/component/maintenance/maintenance.component';
import { UnfinishedUploadsComponent } from './storage-manager/component/maintenance/unfinished-uploads.component';
import { MaintenanceAlertBannerComponent } from './storage-manager/component/maintenance/maintenance-alert-banner.component';
import { BucketExposureComponent } from './storage-manager/component/maintenance/bucket-exposure.component';
import { BucketSizeComponent } from './storage-manager/component/maintenance/bucket-size.component';
import { BucketVersioningComponent } from './storage-manager/component/maintenance/bucket-versioning.component';
import { ConnectorRegistry } from './storage-manager/connectors/connector-registry.service';
import { PublicLinkConnector } from './storage-manager/public-link/public-link.connector';
import { PublicLinkPageComponent } from './storage-manager/public-link/page/public-link-page.component';
import { PublicLinkPanelComponent } from './storage-manager/public-link/panel/public-link-panel.component';
import { AiAccessPanelComponent } from './storage-manager/share/ai-access-panel.component';
import { ShareDialogComponent } from './storage-manager/share/share-dialog.component';
import { ShareDialogService } from './storage-manager/share/share-dialog.service';
import { PresignedLinkPanelComponent } from './storage-manager/share/presigned-link-panel.component';
import { PresignedLinksPanelComponent } from './storage-manager/share/presigned-links-panel.component';
import { ManageAccessComponent } from './storage-manager/component/manage-access/manage-access.component';
import { AutomationMarkerComponent } from './automations/automation-marker.component';
import { AutomationDialogService } from './automations/automation-dialog.service';
import { PublicLinksComponent } from './storage-manager/public-link/links/public-links.component';
import { S3Connector } from './storage-manager/connectors/s3/s3.connector';
import { DriveConnector } from './storage-manager/connectors/drive/drive.connector';
import { GitHubConnector } from './storage-manager/connectors/github/github.connector';
import { WebDavConnector } from './storage-manager/connectors/webdav/webdav.connector';
import { AzureConnector } from './storage-manager/connectors/azure/azure.connector';
import { DiskConnector } from './storage-manager/connectors/disk/disk.connector';
import { ZoomConnector } from './storage-manager/connectors/zoom/zoom.connector';
import { WebexConnector } from './storage-manager/connectors/webex/webex.connector';
import { SendToDriveService } from './storage-manager/file-actions/send-to-drive/send-to-drive.service';
import { ImportFromDriveService } from './storage-manager/file-actions/import-from-drive/import-from-drive.service';
import { PromoteConnectionService } from './storage-manager/service/promote-connection.service';
import { ManageAccessDialogService } from "./storage-manager/component/manage-access/manage-access-dialog.service";
import { ShareInvitationsComponent } from './storage-manager/component/share-invitations/share-invitations.component';
import { CorsRemedyComponent } from './storage-manager/common/cors-remedy/cors-remedy.component';
import { CorsPauseComponent, CorsPausePrompt } from './storage-manager/common/cors-remedy/cors-pause.component';


@NgModule({
    declarations: [
        ValidationErrorComponent,
        FileDiffComponent,
        VersionHistoryComponent,
        ViewerHistoryBarComponent,
        MyProfileComponent,
        S3ExplorerComponent,
        ExplorerShellComponent,
        AssistantDockComponent,
        VersioningRequestsComponent,
        ExplorerPaneComponent,
        ExplorerStatusStripComponent,
        FileExplorerComponent,
        FolderTreeComponent,
        FileListComponent,
        ExplorerBreadcrumbComponent,
        UploadButtonComponent,
        ListingStatusComponent,
        ExplorerActionsComponent,
        BucketSearchDialogComponent,
        S3ConnectionComponent,
        S3ConnectionFieldsComponent,
        S3LocalConnectionComponent,
        ProviderTilesComponent,
        MediaPlayerComponent,
        LegacyVideoPlayerComponent,
        MediaStateDirective,
        MediaRenewalDirective,
        FramedMediaDirective,
        FullscreenToggleComponent,
        TextEditorComponent,
        MarkdownPreviewComponent,
        CsvTableComponent,
        FileViewerShellComponent,
        FileOpeningComponent,
        CorsRemedyComponent,
        CorsPauseComponent,
        PublicLinkPageComponent,
        PublicLinkPanelComponent,
        ShareDialogComponent,
        PresignedLinkPanelComponent,
        PresignedLinksPanelComponent,
        PublicLinksComponent,
        LogViewerComponent,
        LogJsonTreeComponent,
        LogSqlConsoleComponent,
        LogRowsComponent,
        SpinnerDirective,
        ExpandNameOnHoverDirective,
        RowActionRevealDirective,
        CurrentRowDirective,
        SkipTabDirective,
        KeepFocusDirective,
        ExplorerKeysDirective,
        FileDatePipe,
        TreeRowTogglerComponent,
        ProgressLabelDirective,
        SplitterLabelDirective,
        ResizeWithoutSortDirective,
        ShortcutListComponent,
        PaneTransferDialogComponent,
        FileDropAreaDirective,
        FileUploadProgressComponent,
        TransferProgressComponent,
        DeletionRowsComponent,
        ProgressPanelComponent,
        S3ConnectionsComponent,
        BucketSelectorComponent,
        ItemMenuComponent,
        FileUploaderComponent,
        CreateFolderComponent,
        ObjectPropertiesComponent,
        ImageViewerComponent,
        FileDownloaderComponent,
        LargeFilePromptComponent,
        PdfViewerComponent,
        OfficeViewerComponent,
        RedirectAfterLoginComponent,
        WelcomeComponent,
        DocViewerComponent,
        HostAccessPromptComponent,
        GitHubConnectComponent,
        RecordingsConnectComponent,
        RecordingsArchiveComponent,
        ConnectionActivityComponent,
        WebDavConnectionComponent,
        AzureBlobConnectionComponent,
        AddConnectionComponent,
        HostUnreachableComponent,
        AssumeRoleSectionComponent,
        ConnectionTestHintComponent,
        CredentialAdviceComponent,
        ConnectionReportComponent,
        EndpointBucketHintComponent,
        BucketScopeMismatchBannerComponent,
        EntryIconComponent,
        DenyTooltipComponent,
        MaintenanceComponent,
        UnfinishedUploadsComponent,
        MaintenanceAlertBannerComponent,
        BucketExposureComponent,
        BucketSizeComponent,
        BucketVersioningComponent,
        RenameDialogComponent,
        DeleteConfirmDialogComponent,
        FolderDeleteDialogComponent,
        ConflictDialogComponent,
        CreateBucketDialogComponent,
        UndoBarComponent,
    ],
    imports: [
        ResizeEdgeDirective,
        NearViewportDirective,
        OldVersionDaysModule,
        SvRoutingModule,
        ManageAccessComponent,
        AiAccessPanelComponent,
        CommonModule,
        AutomationMarkerComponent,
        AutoCompleteModule,
        ButtonModule,
        ProgressBarModule,
        CheckboxModule,
        ColorPickerModule,
        SelectModule,
        FormsModule,
        ToggleSwitchModule,
        InputTextModule,
        IconFieldModule,
        InputIconModule,
        TextareaModule,
        KnobModule,
        ListboxModule,
        MultiSelectModule,
        RadioButtonModule,
        RatingModule,
        SharedModule,
        SliderModule,
        ToggleButtonModule,
        ReactiveFormsModule,
        TooltipModule,
        TagModule,
        TabsModule,
        ToastModule,
        TableModule,
        ScrollingModule,
        ExperimentalScrollingModule,
        DividerModule,
        SkeletonModule,
        PasswordModule,
        RippleModule,
        TreeTableModule,
        SelectButtonModule,
        TreeModule,
        SplitterModule,
        ChevronDownIcon,
        RowCheckboxComponent,
        AllRowsCheckboxComponent,
        DragShieldDirective,
        ChevronRightIcon,
        NgxFilesizeModule,
        DialogModule,
        ConfirmDialogModule,
        TieredMenuModule,
        MenuModule,
        MonacoEditorModule,
        ProgressSpinnerModule,
        FileUploadModule,
        DynamicDialogModule,
        MessageModule,
        PopoverModule,
        ToolbarModule,
        PanelModule,
        FieldsetModule,
        MarkdownModule.forChild(),
        InputGroupModule,
        InputGroupAddonModule,
        ShareInvitationsComponent
    ],
    // Only module-scoped services belong here. AccountService and
    // CredentialsStorageService are providedIn:'root' and used to be listed too,
    // which gave the lazy injector a SECOND instance of each while root-scoped
    // consumers kept the first — harmless only for as long as both stay stateless.
    // DialogService is deliberate — see app.module.ts.
    providers: [
        provideDialogService(),
        ConfirmationService,
        FileViewService,
        FileCompareService,
        VersionHistoryService,
        { provide: VERSION_HISTORY_DIALOG, useValue: VersionHistoryComponent },
        LogViewerService,
        ActionsService,
        DeleteObjectService,
        FileDownloaderService,
        LargeFilePrompt,
        MultiFileDownloadService,
        CorsPausePrompt,
        FileUploadActionExecutorService,
        CreateFolderActionExecutorService,
        { provide: CREATE_FOLDER_DIALOG, useValue: CreateFolderComponent },
        ItemMenuActionService,
        SendToDriveService,
        ImportFromDriveService,
        FileCopyMoveService,
        TransferProgressData,
        ExplorerPanesService,
        // Stateless; one for the module, so a lazily created feature (the assistant's panel) need not provide its own.
        FolderOpener,
        ExplorerToolbarSlotRegistry,
        ActionOverlayService,
        ExplorerClipboardService,
        ClipboardPasteExecutorService,
        UndoService,
        RenameService,
        { provide: RENAME_DIALOG, useValue: RenameDialogComponent },
        DeleteConfirmService,
        ConflictPromptService,
        WritePreflightService,
        ManageAccessDialogService,
        ShareDialogService,
        AutomationDialogService,
        GitHubConnectDialogService,
        RecordingsConnectDialogService,
        RecordingsArchiveDialogService,
        ConnectionActivityDialogService,
        CreateBucketDialogService,
        PromoteConnectionService,
    ],
    schemas: [
        CUSTOM_ELEMENTS_SCHEMA
    ]
})
export class SvModule {

    // The registry is providedIn:'root' but empty until something registers.
    constructor(registry: ConnectorRegistry) {
        registry.register('s3', S3Connector);
        registry.register('drive', DriveConnector);
        registry.register('github', GitHubConnector);
        registry.register('webdav', WebDavConnector);
        registry.register('azure', AzureConnector);
        registry.register('zoom', ZoomConnector);
        registry.register('webex', WebexConnector);
        registry.register('disk', DiskConnector);
        registry.register('public', PublicLinkConnector);
    }
}
