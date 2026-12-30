export const Channels = {
    StorageGet: 'storage:get',
    StorageSet: 'storage:set',
    StorageRemove: 'storage:remove',
    StorageGetAll: 'storage:getAll',
    StorageChanged: 'storage:changed',
    UpdaterStatus: 'updater:status',
    UpdaterApply: 'updater:apply',
    UpdaterGetStatus: 'updater:getStatus',
    UpdaterCheck: 'updater:check',
    ProbeGet: 'probe:get',
    ProbeCancel: 'probe:cancel',
    MenuSet: 'menu:set',
    MenuCommand: 'menu:command',
    MenuNative: 'menu:native',
    MenuState: 'menu:state',
    DownloadsSave: 'downloads:save',
    DefaultAppOpen: 'default-app:open',
    DefaultAppCancel: 'default-app:cancel',
    DefaultAppProgress: 'default-app:progress',
    SignInListen: 'sign-in:listen',
    SignInOpen: 'sign-in:open',
    SignInCancel: 'sign-in:cancel',
    DiskCall: 'disk:call',
    DiskCancel: 'disk:cancel',
    DiskToken: 'disk:token',
    DiskProgress: 'disk:progress',
    DiskTrash: 'disk:trash',
    DiskShowInFolder: 'disk:showInFolder',
    DiskOpenWithDefault: 'disk:openWithDefault',
    DiskPins: 'disk:pins',
    DiskPin: 'disk:pin',
    DiskUnpin: 'disk:unpin',
    DiskWatch: 'disk:watch',
    DiskUnwatch: 'disk:unwatch',
    DiskChanged: 'disk:changed',
    DiskDragOut: 'disk:dragOut',
} as const;

/**
 * What main passes the preload on its command line (`webPreferences.additionalArguments`), each
 * followed by its value. NOTE: keep in sync with `electron/preload/preload.ts`, which cannot import
 * this at runtime.
 */
export const RUNTIME_ARGS = {
    version: '--sv-version=',
    storageEncrypted: '--sv-storage-encrypted=',
    diskServed: '--sv-disk-served=',
    trashName: '--sv-trash-name=',
} as const;

export type ChannelName = (typeof Channels)[keyof typeof Channels];

export interface StorageChangedEvent {
    key: string;
    value: unknown;
}

// NOTE: keep in sync with `src/app/service/runtime/desktop/electron-api.d.ts`.
// The renderer cannot import from `electron/` (separate tsconfig project /
// architectural seam), so this type is structurally duplicated there.
export type UpdaterStatusEvent =
    | { state: 'checking' }
    // `manual`: this app cannot install it, so it is offered as a download (macOS).
    | { state: 'available'; version: string; manual?: true }
    | { state: 'downloaded'; version: string }
    // `download`: an update was found and failed to arrive; `check`: the feed could not be read.
    | { state: 'error'; message: string; during: 'check' | 'download' };

// NOTE: keep in sync with `src/app/service/runtime/update-channel.ts`.
/** What a check the user asked for found. `unsupported`: not an installed app, which never checks. */
export type UpdateCheckOutcome =
    | { state: 'current'; version: string }
    | { state: 'available'; version: string; manual?: true }
    | { state: 'unsupported' }
    | { state: 'error'; message: string };

/** The Help menu's own item; the renderer runs the check and reports what it found. */
export const CHECK_FOR_UPDATES_COMMAND = 'check-for-updates';

// NOTE: keep in sync with `src/app/service/runtime/desktop/electron-api.d.ts`.
export type AppMenuName = 'file' | 'edit' | 'view' | 'help';

export type AppMenuEntry =
    | { menu: AppMenuName; separator: true }
    | { menu: AppMenuName; id: string; label: string; accelerator?: string };

export type NativeEditRole = 'copy' | 'cut' | 'paste' | 'selectAll';

/** Which of the page's entries can run now, by id; an entry left out keeps its last state. */
export type AppMenuState = Record<string, boolean>;
