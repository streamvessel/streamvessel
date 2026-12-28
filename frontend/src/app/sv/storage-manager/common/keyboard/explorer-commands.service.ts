import { Injectable } from '@angular/core';
import { CommandShortcut } from './shortcuts';

export const OPEN_FOLDER_FIRST = 'Open a folder first.';
export const SELECT_FIRST = 'Select an item first.';
/** For a refusal that gives no reason of its own, such as a view rebuilding its rows. */
export const NOT_AVAILABLE_NOW = 'Not available right now.';

export type CommandRunner = (shortcut: CommandShortcut, paneNumber?: number) => void;

/** Null when the command would run now; otherwise why not, or '' where nothing says why. */
export type CommandRefusal = (shortcut: CommandShortcut, paneNumber?: number) => string | null;

@Injectable({ providedIn: 'root' })
export class ExplorerCommandsService {
    private runner: CommandRunner | null = null;
    private refuser: CommandRefusal = () => null;

    get attached(): boolean {
        return this.runner !== null;
    }

    attach(runner: CommandRunner, refusal: CommandRefusal = () => null): () => void {
        this.runner = runner;
        this.refuser = refusal;
        return () => {
            if (this.runner === runner) {
                this.runner = null;
                this.refuser = () => null;
            }
        };
    }

    run(shortcut: CommandShortcut, paneNumber?: number): void {
        this.runner?.(shortcut, paneNumber);
    }

    /** The attached explorer's answer; null with none attached, which the caller asks first. */
    refusal(shortcut: CommandShortcut, paneNumber?: number): string | null {
        return this.refuser(shortcut, paneNumber);
    }
}
