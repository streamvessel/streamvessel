import { Component, Inject, OnDestroy, ChangeDetectionStrategy } from '@angular/core';
import { KEY_PLATFORM, KeyPlatform } from './key-platform';
import { PANE_KEYS } from './pane-keys';
import { MENU_BAR } from './menu-bar';
import { chordsFor, formatChord, formatShortcut, Shortcut, SHORTCUTS } from './shortcuts';
import { ShortcutListService } from './shortcut-list.service';

interface Row { label: string; keys: string[]; text?: string; }

const GROUPS: { id: Shortcut['group']; title: string }[] = [
    { id: 'moving', title: 'Moving' },
    { id: 'ticking', title: 'Ticking' },
    { id: 'actions', title: 'Actions' },
];

@Component({
    selector: 'app-shortcut-list',
    templateUrl: './shortcut-list.component.html',
    styleUrls: ['./shortcut-list.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false,
})
export class ShortcutListComponent implements OnDestroy {

    readonly groups: { title: string; rows: Row[] }[];

    constructor(readonly list: ShortcutListService, @Inject(KEY_PLATFORM) platform: KeyPlatform,
                @Inject(PANE_KEYS) paneKeys: boolean, @Inject(MENU_BAR) menuBar: boolean) {
        this.groups = GROUPS.map(group => ({
            title: group.title,
            rows: SHORTCUTS.filter(s => s.group === group.id)
                .map(s => ({
                    label: s.label,
                    keys: chordsFor(s, platform, paneKeys, menuBar).map(chord => formatChord(chord, platform)),
                    text: s.keysRange ? formatShortcut(s.action, platform, paneKeys, menuBar) : s.keysText,
                }))
                .filter(row => row.text || row.keys.length),
        }));
    }

    ngOnDestroy(): void {
        this.close();
    }

    close(): void {
        this.list.visible.set(false);
    }
}
