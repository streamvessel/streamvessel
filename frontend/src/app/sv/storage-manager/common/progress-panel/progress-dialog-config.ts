import { DynamicDialogConfig } from 'primeng/dynamicdialog';

/**
 * How a progress panel's dialog opens, the same for uploads and transfers. `data` is the panel's
 * own: its model and `onCloseRequest`.
 */
export function progressDialogConfig(data: Record<string, unknown>, title: string, phone: boolean): DynamicDialogConfig {
    return {
        // On a phone the panel covers the explorer, so it opens folded to its header.
        data: { ...data, collapsible: phone },
        // The panel retitles the dialog as work moves on; it opens already titled, since a title
        // written while the dialog first draws is one it has already checked.
        header: title,
        modal: false,
        resizable: true,
        // We own both close routes: PrimeNG binds Esc once at open time and hardcodes the header
        // X to hide(), so neither can be intercepted. The panel renders its own control instead.
        closable: false,
        closeOnEscape: false,
        focusOnShow: false,
        // PrimeNG's own words, unhyphenated: a value it does not know centres the panel over the
        // files, where the slots' margins cannot keep two of them apart.
        position: phone ? 'bottom' : 'bottomright',
        // Padding lives in the panel so group headers and their rules span its full width.
        // `overflow` must be *set*, not deleted: PrimeNG ships .p-dialog-content{overflow-y:auto}
        // in a global layered stylesheet, so dropping the inline value falls back to that rule.
        contentStyle: { 'padding': '0', 'display': 'flex', 'overflow': 'hidden' },
        // Holds the dialog to the panel's width, so a long title wraps instead of widening it.
        styleClass: 'sv-progress-dialog',
    };
}
