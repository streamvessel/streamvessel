/** A modal dialog's mask, until it starts fading out. */
export const OPEN_MODAL = '.p-dialog-mask.p-overlay-mask:not(.p-overlay-mask-leave-active)';
/** A popup menu or popover: PrimeNG renders their containers while open, and while they fade out. */
export const OPEN_POPUP = ':is(.p-tieredmenu-overlay, .p-menu-overlay, .p-popover):not(.p-anchored-overlay-leave-active)';
/** Any dialog on screen, modal or not, such as the upload dialog, which has no mask. */
export const OPEN_DIALOG = '.p-dialog';
export const KEYBOARD_LIST = 'table[data-keyboard-list]';
/** Dialogs and menus, some of them appended to the body. */
export const POPUPS = '.p-dialog, .p-tieredmenu, .p-popover, .p-overlay';
