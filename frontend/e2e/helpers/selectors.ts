// Centralized selectors. Form inputs use existing stable `id` attributes;
// other elements use data-testid.

export type AddableType = 's3' | 'webdav' | 'github';

/** The class PrimeNG puts on a selected tree-table row, as a `toHaveClass` pattern. */
export const SELECTED_TREE_ROW = /(^|\s)p-treetable-row-selected(\s|$)/;

export const sel = {
    // Connections page
    addConnectionButton: '[data-testid="add-connection-button"]',
    addType: (id: AddableType) => `[data-testid="add-type-${id}"]`,
    /** The one muted line naming the kinds still to come. */
    addTypesComing: '[data-testid="add-types-coming"]',
    chooseDeviceConnection: '[data-testid="choose-device-connection"]',
    connectionRow: '[data-testid="connection-row"]',
    webdavTest: '[data-testid="webdav-test"]',
    // The two outcomes of Test, as elements rather than as their words: a failure then
    // reports the message the dialog ACTUALLY showed instead of "not found".
    webdavError: '[data-testid="webdav-error"]',
    webdavTested: '[data-testid="webdav-tested"]',
    webdavSave: '[data-testid="webdav-save"]',
    webdavCancel: '[data-testid="webdav-cancel"]',
    webdavPasswordKept: '[data-testid="webdav-password-kept"]',
    webdavSignIn: '[data-testid="webdav-sign-in"]',
    webdavSignInWaiting: '[data-testid="webdav-sign-in-waiting"]',
    webdavSignInNote: '[data-testid="webdav-sign-in-note"]',
    webdavTypePassword: '[data-testid="webdav-type-password"]',
    webdavHint: '[data-testid="webdav-hint"]',
    webdavAccountWarning: '[data-testid="webdav-account-warning"]',
    /** The priming dialog shown before chrome.permissions.request. */
    hostAccessAllow: '[data-testid="host-access-allow"]',

    // The GitHub connect dialog. `githubConnectionName` is an input, so it is addressed
    // by the id the template already carries, as the other dialogs' fields are.
    githubUserCode: '[data-testid="github-connect-user-code"]',
    githubRepositories: '[data-testid="github-connect-repositories"]',
    githubConnectionName: '#githubConnectionName',
    githubSave: '[data-testid="github-connect-save"]',
    githubReauthNote: '[data-testid="github-connect-reauth"]',
    connectionRowGithubSignIn: '[data-testid="connection-row-github-signin"]',
    bucketGithubSignIn: '[data-testid="bucket-github-signin"]',
    connectionRowOpen: '[data-testid="connection-row-open"]',
    /** The first screen where This PC is the only connection: its card and its three ways on. */
    thisPcStart: '[data-testid="this-pc-start"]',
    thisPcStartOpen: '[data-testid="this-pc-start-open"]',
    thisPcStartAdd: '[data-testid="this-pc-start-add"]',
    // This PC's starting view: a place is a button named by its root id (`home`, `drive-c`).
    thisPcHome: '[data-testid="this-pc-home"]',
    thisPcPlace: '[data-testid="this-pc-place"]',
    thisPcDriveSpace: '[data-testid="this-pc-drive-space"]',
    thisPcHomeLink: '[data-testid="this-pc-home-link"]',
    connectionRowEdit: '[data-testid="connection-row-edit"]',
    connectionRowDelete: '[data-testid="connection-row-delete"]',
    connectionRowMaintenance: '[data-testid="connection-row-maintenance"]',
    connectionRowMaintenanceBadge: '[data-testid="connection-row-maintenance-badge"]',
    connectionRowExposureBadge: '[data-testid="connection-row-exposure-badge"]',
    maintenanceBanner: '[data-testid="maintenance-banner"]',
    maintenanceBannerReview: '[data-testid="maintenance-banner-review"]',
    maintenanceBannerLater: '[data-testid="maintenance-banner-later"]',
    // Maintenance page
    maintenancePage: '[data-testid="maintenance-page"]',
    maintenanceConnection: '[data-testid="maintenance-connection"]',
    maintenanceCheck: '[data-testid="maintenance-check"]',
    maintenanceFailure: '[data-testid="maintenance-failure"]',
    maintenanceTileTotal: '[data-testid="maintenance-tile-total"]',
    maintenanceTileStale: '[data-testid="maintenance-tile-stale"]',
    maintenanceBucketRow: '[data-testid="maintenance-bucket-row"]',
    maintenanceDetail: '[data-testid="maintenance-detail"]',
    bucketExposureBadge: '[data-testid="bucket-exposure-badge"]',
    maintenanceEmpty: '[data-testid="maintenance-empty"]',
    maintenanceExposureCheck: '[data-testid="maintenance-exposure-check"]',
    maintenanceExposureRow: '[data-testid="maintenance-exposure-row"]',
    maintenanceExposureFailure: '[data-testid="maintenance-exposure-failure"]',
    maintenanceExposureListing: '[data-testid="maintenance-exposure-listing"]',
    maintenanceExposureObjects: '[data-testid="maintenance-exposure-objects"]',
    maintenanceSize: '[data-testid="maintenance-size"]',
    maintenanceSizeRow: '[data-testid="maintenance-size-row"]',
    maintenanceSizeObjects: '[data-testid="maintenance-size-objects"]',
    maintenanceSizeBytes: '[data-testid="maintenance-size-bytes"]',
    maintenanceSizeSource: '[data-testid="maintenance-size-source"]',
    maintenanceSizeAction: '[data-testid="maintenance-size-action"]',
    maintenanceSizeStop: '[data-testid="maintenance-size-stop"]',
    maintenanceSizeMetrics: '[data-testid="maintenance-size-metrics"]',
    maintenanceSizeExact: '[data-testid="maintenance-size-exact"]',
    maintenanceSizeEmpty: '[data-testid="maintenance-size-empty"]',
    unfinishedUploadRow: '[data-testid="unfinished-upload-row"]',
    unfinishedFilter: '[data-testid="unfinished-filter"]',
    unfinishedAbortStale: '[data-testid="unfinished-abort-stale"]',
    unfinishedAbortSelected: '[data-testid="unfinished-abort-selected"]',
    unfinishedMeasure: '[data-testid="unfinished-measure"]',

    // PrimeNG confirm dialog (shared component; class selector is stable)
    confirmDialogAccept: '.p-confirmdialog-accept-button',
    confirmDialogReject: '.p-confirmdialog-reject-button',
    confirmDialog: '.p-confirmdialog',
    // The delete prompt (file-actions/delete-object): its own dialog, Cancel focused.
    deleteConfirmDialog: '[data-testid="delete-confirm-dialog"]',
    deleteConfirmAccept: '[data-testid="delete-confirm-accept"] button',
    deleteConfirmCancel: '[data-testid="delete-confirm-cancel"] button',
    undoDismiss: '[data-testid="undo-dismiss"]',
    undoAction: '[data-testid="undo-action"] button, button[data-testid="undo-action"]',
    folderDeleteDialog: '[data-testid="folder-delete-dialog"]',
    folderDeleteTitle: '[data-testid="folder-delete-title"]',
    folderDeleteOutcome: '[data-testid="folder-delete-outcome"]',
    folderDeleteClose: '[data-testid="folder-delete-close"] button',

    // Connection dialog form (existing template ids)
    nameInput: 'input#connectionName',
    accessKeyInput: 'input#accessKey',
    secretKeyInput: 'input#secretKey',
    serviceEndpointInput: 'input#serviceEndpoint',
    regionInput: 'input#region',
    pathStyleCheckbox: 'input#https',         // hidden input — use for isChecked() only
    pathStyleCheckboxClick: 'label[for="https"]', // visible label — use for .click()

    // Connection dialog buttons + state
    testButton: '[data-testid="connection-test-button"]',
    saveButton: '[data-testid="connection-save-button"]',
    // Cloud (web) dialog only — the local/extension dialog has no Apply CORS button.
    applyCorsButton: '[data-testid="connection-apply-cors-button"]',
    bucketList: '[data-testid="connection-bucket-list"]',
    testNegativeIcon: '[data-testid="connection-test-button"] .pi-times-circle',
    testPositiveIcon: '[data-testid="connection-test-button"] .pi-check',

    // Extension update banner
    extUpdateBanner: '[data-testid="extension-update-banner"]',
    extUpdateVersion: '[data-testid="extension-update-version"]',
    extUpdateApply: '[data-testid="extension-update-apply"]',
    extUpdateDismiss: '[data-testid="extension-update-dismiss"]',
    storageWarningBanner: '[data-testid="storage-warning-banner"]',
    extUpdateToastText: '.p-toast-message-text',

    // Provider tiles
    providerTileOther: '[data-testid="provider-tile-other"]',
    providerTileAws: '[data-testid="provider-tile-aws"]',
    providerTileMinio: '[data-testid="provider-tile-minio"]',

    // Advanced section (collapsed by default)
    advancedFieldsetToggle: '[data-testid="advanced-fieldset-toggle"]',

    // Assume-role section
    assumeRoleSwitchInput: 'input#assumeRole',         // hidden — for isChecked()
    roleArnInput: 'input#roleArn',
    externalIdInput: 'input#externalId',
    stsEndpointInput: 'input#stsEndpoint',

    // Share dialog and its pre-signed panels
    shareSelectedButton: '[data-testid="action-share"]',
    shareDialog: '[data-testid="share-dialog"]',
    presignedLinkUrl: '[data-testid="presigned-link-url"]',
    bulkShareDialog: '[data-testid="bulk-share-dialog"]',
    bulkShareRow: '[data-testid="bulk-share-row"]',
    copyAllLinksButton: '[data-testid="copy-all-links-btn"]',

    // Connections page sign-in banner (public; shown where the build has a login)
    connectionsSignInBanner: '[data-testid="connections-sign-in"]',

    // Explorer (S3 file browser)
    explorerTree: '[data-testid="explorer-tree"]',
    explorerViewToggle: '[data-testid="explorer-view-toggle"]',
    bucketSelectorDropdown: '.bucket-selector-dropdown',
    // Every item of the open item menus (a p-tieredMenu), submenus included.
    menuItems: '.p-tieredmenu .p-tieredmenu-item-link',
    dropdownPanel: '.p-select-overlay',
    // A table's or tree's loading mask, which PrimeNG 21 fades out over the rows it covered.
    loadingMasks: '.p-datatable-mask, .p-treetable-mask, .p-tree-mask',
    // PrimeNG swaps the caret for this while [loading] is set, and the dropdown will not open.
    dropdownLoadingIcon: '[data-testid="selector-loading"]',
    // Any PrimeNG overlay panel, in the DOM from its open until its close animation ends.
    overlayPanel: '.p-popover',
    // Compact-mode storage selector (Explorer view): a chip that opens the dropdowns in a dialog.
    storageChip: '[data-testid="storage-chip"]',
    storagePickerDialog: '.storage-picker-dialog',
    // Create bucket: the bucket dropdown's footer button, the explorer body's empty-connection
    // prompt and the dialog.
    createBucket: '[data-testid="create-bucket"]',
    createFirstBucket: '[data-testid="create-first-bucket"]',
    noBucketsYet: '[data-testid="no-buckets-yet"]',
    createBucketName: '#bucket-name',
    createBucketRegion: '#bucket-region',
    createBucketRegionList: 'p-select[data-testid="create-bucket-region"]',
    createBucketRegionHelp: '[data-testid="create-bucket-region-help"]',
    createBucketSubmit: '[data-testid="create-bucket-submit"] button',
    createBucketNameError: '[data-testid="create-bucket-name-error"]',
    createBucketError: '[data-testid="create-bucket-error"]',
    identityLine: '.identity-line',
    // Icon-only toggle options (tooltip carries the "Tree view" / "Explorer view" text).
    explorerViewOptionTreeTable: '[data-testid="explorer-view-option-tree-table"]',
    explorerViewOptionExplorer: '[data-testid="explorer-view-option-explorer"]',
    explorerEmptyRow: '[data-testid="explorer-empty-row"]',
    /** The empty row's "This folder is empty": drawn only once the explorer knows its storage and has listed it. */
    explorerEmptyTitle: '[data-testid="explorer-empty-title"]',
    // Column header of the tree-table. `field` is the Column.field value
    // ('name' | 'extension' | 'size' | 'lastModified' | 'actions'); the blank
    // 'actions' header is rendered with sorting disabled, so clicking it is inert.
    explorerColumnHeader: (field: string) => `th[data-testid="explorer-col-${field}"]`,
    explorerRowName: (path: string) => `[data-testid="explorer-row-${path}"] [data-testid="name-cell"]`,
    // The whole name a cut-off name cell shows over its row while hovered
    // (ExpandNameOnHoverDirective), in every list and the folder tree.
    expandedName: '.sv-expanded-name',
    // Two-pane Explorer view.
    feFileList: '[data-testid="file-list"]',
    feFileListEmpty: '[data-testid="file-list-empty"]',
    // The scroll box the rows sit in; the space below the last row belongs to it.
    feFileListSurface: '[data-testid="file-list"] .p-datatable-table-container',
    feFileListEmptyUpload: '[data-testid="file-list-empty-upload"]',
    feFolderTree: '[data-testid="folder-tree"]',
    feBreadcrumb: '[data-testid="explorer-breadcrumb"]',
    feColumnHeader: (field: string) => `th[data-testid="file-list-sort-${field}"]`,
    feRow: (name: string) => `[data-testid="file-row-${name}"]`,
    feRowName: (name: string) => `[data-testid="file-row-${name}"] [data-testid="name-cell"]`,
    feRowMenu: (name: string) => `[data-testid="file-row-menu-${name}"]`,
    // Rendered by app-explorer-actions. The row-scoped ones are disabled until something is
    // selected. These match the <p-button> host, which PrimeNG never disables -- add
    // " button" to click one or to read its enabled state, or the click lands on the
    // disabled inner button and is lost. The row never wraps: at the default 1280px viewport
    // every control is a button, but on a narrower one the row folds what does not fit into
    // the More menu (feActionMore), whose entries carry the same testids -- open it first.
    feActionMore: '[data-testid="action-more"]',
    /** This PC's Show hidden items: a pressed toggle on the row, or an entry of More once folded. */
    feActionShowHidden: '[data-testid="action-show-hidden"]',
    feActionUpload: '[data-testid="action-upload"]',
    feActionCreateFolder: '[data-testid="action-create-folder"]',
    feActionPaste: '[data-testid="action-paste"]',
    feActionRefresh: '[data-testid="action-refresh"]',
    feActionDelete: '[data-testid="action-delete"]',
    feActionCopy: '[data-testid="action-copy"]',
    feActionCut: '[data-testid="action-cut"]',
    feActionRename: '[data-testid="action-rename"]',
    // Rendered by the shared explorer status strip, so it is not view-scoped.
    selectionCountChip: '[data-testid="explorer-selection-count"]',
    explorerStatusStrip: '[data-testid="explorer-status-strip"]',
    clipboardStrip: '[data-testid="clipboard-strip"]',
    clipboardStripClear: '[data-testid="clipboard-strip-clear"]',
    // app-row-checkbox renders PrimeNG's p-checkbox, whose transparent input lies over the box.
    feRowCheckbox: (name: string) => `[data-testid="file-row-${name}"] .p-checkbox-input`,
    feFolderNode: (prefix: string) => `[data-testid="folder-node-${prefix}"]`,
    feFolderMenu: (prefix: string) => `[data-testid="folder-row-menu-${prefix}"]`,

    // Create-folder dialog (shared by both views)
    createFolderInput: '#folder-name',
    createFolderLocation: '[data-testid="create-folder-location"]',
    createFolderSubmit: '[data-testid="create-folder-submit"] button',

    // Rename dialog (shared by both views)
    renameInput: '#rename-name',
    renameSubmit: '[data-testid="rename-submit"] button',
    renameError: '[data-testid="rename-error"]',

    explorerUploadButton: '[data-testid="explorer-upload-btn"] button',
    fileUploadInput: '[data-testid="file-upload-input"]',
    // The webkitdirectory input. setInputFiles() with relativePath-bearing entries is
    // what makes UploadProgressData group them under a folder row.
    folderUploadInput: '[data-testid="folder-upload-input"]',
    uploadDialog: '[data-testid="upload-dialog"]',
    // Progress panel's own close control: "Stop uploading" while files are in
    // flight, "Close" once nothing is pending.
    uploadProgressClose: '[data-testid="upload-progress-close"]',
    // Progress panel groups. "uploaded" starts collapsed, so its rows are absent
    // from the DOM until its header is clicked.
    uploadGroupToggle: (key: string) => `[data-testid="upload-group-toggle-${key}"]`,
    uploadGroup: (key: string) => `[data-testid="upload-group-${key}"]`,
    uploadFolderToggle: (name: string) => `[data-testid="upload-folder-toggle-${name}"]`,
    uploadFolderChildren: (name: string) => `[data-testid="upload-folder-children-${name}"]`,

    // Transfer progress panel (copy/move). Shares the upload-group-toggle /
    // upload-group testids above -- only the row-level prefixes differ.
    transferProgressStrip: '[data-testid="transfer-progress-strip"]',
    // Group keys are shared with the upload panel, so scope by panel: a spec that
    // pastes during an upload would otherwise match both and fail strict mode.
    transferGroupToggle: (key: string) =>
        `[data-testid="transfer-progress-strip"] [data-testid="upload-group-toggle-${key}"]`,
    transferGroup: (key: string) =>
        `[data-testid="transfer-progress-strip"] [data-testid="upload-group-${key}"]`,
    transferFolderToggle: (name: string) => `[data-testid="transfer-folder-toggle-${name}"]`,
    transferFailed: (name: string) => `[data-testid="transfer-failed-${name}"]`,
    transferError: (name: string) => `[data-testid="transfer-error-${name}"]`,
    transferRetryFailed: '[data-testid="transfer-retry-failed"]',
    transferProgressClose: '[data-testid="transfer-progress-close"]',

    // Bucket search dialog
    searchButton: '[data-testid="action-search"]',
    searchDialog: '[data-testid="search-dialog"]',
    searchInput: '#search-input',
    searchFind: '[data-testid="search-find"]',
    searchRefresh: '[data-testid="search-refresh"]',
    searchScopeCurrent: '[data-testid="search-scope-current"]',
    searchScopeEntire: '[data-testid="search-scope-entire"]',
    searchMeta: '[data-testid="search-meta"]',
    searchStop: '[data-testid="search-stop"]',
    searchResume: '[data-testid="search-resume"]',
    searchCostBanner: '[data-testid="search-cost-banner"]',
    searchCostContinue: '[data-testid="search-cost-continue"]',
    searchCostContinueAlways: '[data-testid="search-cost-continue-always"]',
    searchCostStop: '[data-testid="search-cost-stop"]',
    searchAlwaysPill: '[data-testid="search-always-pill"]',
    searchAlwaysReset: '[data-testid="search-always-reset"]',
    searchLoadMore: '[data-testid="search-load-more"]',

    // Welcome page (first-run hero)
    welcomeKindWebdav: '[data-testid="welcome-kind-webdav"]',

    // Scoped connections
    scopedTestResult: '[data-testid="scoped-test-result"]',
    scopedBucketLabel: '[data-testid="scoped-bucket-label"]',
    connectionRowScope: '[data-testid="connection-row-scope"]',
    bucketPathInput: '#bucketPath',

    // Per-bucket CORS status
    bucketCorsStatus: '[data-testid="bucket-cors-status"]',

    // Endpoint-with-bucket detection
    endpointBucketHint: '[data-testid="endpoint-bucket-hint"]',
    endpointBucketHintDismiss: '[data-testid="endpoint-bucket-hint-dismiss"]',
    bucketScopeMismatchBanner: '[data-testid="bucket-scope-mismatch-banner"]',
    bucketScopeMismatchFix: '[data-testid="bucket-scope-mismatch-fix"]',

    // Passwordless email login
    emailLoginAddress: '#email-login-address',
    emailLoginSubmit: '[data-testid="email-login-submit"]',
    emailLoginSendError: '[data-testid="email-login-send-error"]',
    emailLoginSentNotice: '[data-testid="email-login-sent-notice"]',
    emailLoginCode: '[data-testid="email-login-code"]',
    emailLoginCodeError: '[data-testid="email-login-code-error"]',
    emailLoginVerify: '[data-testid="email-login-verify"]',
    loginVerifyError: '[data-testid="login-verify-error"]',
    loginVerifyBack: '[data-testid="login-verify-back"]',

    // Connection issue report
    lastFailure: '[data-testid="connection-last-failure"]',
    reportOffer: '[data-testid="connection-report-offer"]',
    reportOpen: '[data-testid="connection-report-open"]',
    reportPreview: '[data-testid="report-preview"]',
    reportSend: '[data-testid="report-send"]',
    reportSent: '[data-testid="report-sent"]',
    reportReference: '[data-testid="report-reference"]',

    // Unreachable-host advice
    hostUnreachable: '[data-testid="host-unreachable"]',
    hostUnreachableOpen: '[data-testid="host-unreachable-open"]',
};

export const searchResultRow = (key: string) =>
    `[data-testid="search-result-row-${encodeURIComponent(key)}"]`;

export const explorerRowMenuByPath = (path: string) =>
    `[data-testid="explorer-row-menu-${path}"]`;

export const rowByName = (name: string) =>
    `tr${sel.connectionRow}[data-connection-name="${name}"]`;

export const explorerRowByPath = (path: string) =>
    `tr[data-testid="explorer-row-${path}"]`;

// Reached through the row's own test id: the checkbox has none of its own, and
// it is the only .p-checkbox-input in a row. Same approach as feRowCheckbox above.
export const explorerRowCheckboxByPath = (path: string) =>
    `tr[data-testid="explorer-row-${path}"] .p-checkbox-input`;

