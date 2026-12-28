import { NgZone } from '@angular/core';
import { DialogService, DynamicDialogConfig } from 'primeng/dynamicdialog';
import { ObjectPropertiesComponent } from '../object-properties/object-properties.component';
import { ActionOverlayService } from '../action-overlay.service';
import { SHEET_WINDOW_CLASS } from '../../common/sheet-window';
import { revokeIfObjectUrl } from '../../common/object-url';
import { ViewPropertiesEvent } from '../object-properties/view-properties-event';
import type { ViewerShellData } from './file-viewer-shell/file-viewer-shell.component';

/** The class the viewer window's size rules hang on (file-viewer-shell.component.scss). */
export const VIEWER_WINDOW_CLASS = 'sv-viewer-window';

/**
 * Whether the window holding `host` is the topmost dialog, so its keys are its own: false while
 * something opened over it (Properties, a confirmation) has them. By document order, not PrimeNG's
 * z-index register: a tooltip on one of the window's own buttons registers there too, and would take
 * Esc from the window. The viewer and the compare window both ask it.
 */
export function isTopmostWindow(host: HTMLElement): boolean {
    const own = host.closest('.p-dialog');
    const dialogs = document.querySelectorAll('.p-dialog');
    return !!own && dialogs[dialogs.length - 1] === own;
}

/**
 * The viewer window's config, built new for every open: a shared object handed one file's
 * data to the next. The shell draws the header and handles Esc itself, so the text
 * editor can ask about unsaved changes before anything closes. The compare window takes the
 * same size and rules with its own data.
 */
export function viewerWindowConfig<T = ViewerShellData>(data: T): DynamicDialogConfig<T> {
    return {
        modal: true,
        showHeader: false,
        closeOnEscape: false,
        dismissableMask: false,
        draggable: false,
        resizable: false,
        baseZIndex: 10000,
        position: 'center',
        styleClass: `${VIEWER_WINDOW_CLASS} ${SHEET_WINDOW_CLASS}`,
        contentStyle: { padding: '0', overflow: 'hidden' },
        data,
    };
}

/** Opens an item's Properties, counted as an open overlay, from the menu or the viewer alike. */
export function openPropertiesDialog(dialogService: DialogService, overlay: ActionOverlayService,
                                     event: ViewPropertiesEvent): void {
    const ref = dialogService.open(ObjectPropertiesComponent, propertiesDialogConfig(event));
    if (!ref) { return; }
    overlay.markOpen();
    ref.onClose.subscribe(() => overlay.markClosed());
}

/**
 * The dialog draws its own header and handles Esc, so closing over unsaved changes asks first:
 * PrimeNG's header button and Esc would close it without a word.
 */
function propertiesDialogConfig(event: ViewPropertiesEvent): DynamicDialogConfig {
    return {
        modal: true,
        showHeader: false,
        closeOnEscape: false,
        width: '40rem',
        style: { maxWidth: 'calc(100vw - 1rem)' },
        contentStyle: { padding: '0', overflow: 'hidden' },
        baseZIndex: 10000,
        position: 'center',
        data: { event },
    };
}

/**
 * The opened tab owns the URL, so revoking when the opener finishes would blank the file
 * being read. A blocked popup (null window) never opened it at all.
 */
export function revokeWhenWindowCloses(openedWindow: Window | null, url: string,
                                       pollMs = 2000, zone?: NgZone): void {
    if (!url?.startsWith('blob:')) {
        return;
    }
    if (!openedWindow) {
        revokeIfObjectUrl(url);
        return;
    }
    // Outside Angular: in-zone this ticks change detection and blocks isStable forever.
    const schedule = () => {
        const timer = setInterval(() => {
            if (openedWindow.closed) {
                clearInterval(timer);
                URL.revokeObjectURL(url);
            }
        }, pollMs);
    };
    zone ? zone.runOutsideAngular(schedule) : schedule();
}
