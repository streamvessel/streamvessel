import type { MockedObject } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { ExplorerBreadcrumbComponent } from './explorer-breadcrumb.component';
import { BreadcrumbSegment } from '../file-explorer-types';
import { TooltipModule } from 'primeng/tooltip';
import { MenuModule } from 'primeng/menu';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { ClipboardService } from '../../../../../service/clipboard.service';
import { KeyValueChange, KeyValueStorage } from '../../../../../service/runtime/key-value-storage';
import { NEVER, of, Subject } from 'rxjs';
import { COPY_CHOICE_KEY } from './copy-path';
import { EntryIconComponent } from '../../../common/entry-icon/entry-icon.component';
import { ConnectorRegistry } from '../../../connectors/connector-registry.service';
import { Connector } from '../../../connectors/connector';
import { ConnectionScope } from '../../../common/connection-scope';
import { ConnectorId, DEFAULT_CONNECTOR } from '../../../connectors/connector-id';
import { s3LocationAddresses } from '../../../connectors/s3/s3-location-addresses';
import { webDavLocationAddresses } from '../../../connectors/webdav/webdav-location-addresses';
import { LocationAddresses } from '../../../connectors/location-addresses';
import { spyObj } from '../../../../../../testing/spy-obj';

/** GitHub's answers wait here until a spec sends them, the way a release lookup does. */
let pending: {
    id: string;
    answer: Subject<LocationAddresses | undefined>;
}[] = [];
const answer = (index: number, text: string) => {
    pending[index].answer.next({ full: { text, label: 'Copy URL' } });
    pending[index].answer.complete();
};

/**
 * Each connector answers with its real address builder; WebDAV's base URL is what its record
 * would say, and Zoom has no `locationAddresses` at all.
 */
const ADDRESSING: Partial<Record<ConnectorId, Partial<Connector>>> = {
    s3: { locationAddresses: (scope, id) => of(s3LocationAddresses(scope.rootId, id)) },
    webdav: { locationAddresses: (_scope, id) => of(webDavLocationAddresses('https://dav.example.com/files', id)) },
    zoom: {},
    github: {
        locationAddresses: (_scope, id) => {
            const late = new Subject<LocationAddresses | undefined>();
            pending.push({ id, answer: late });
            return late;
        },
    },
};
const addressingRegistry = {
    for: (scope: ConnectionScope) => ADDRESSING[scope.connector ?? DEFAULT_CONNECTOR] as Connector,
} as unknown as ConnectorRegistry;

/** The copy controls' two dependencies, stubbed: nothing here reaches a real clipboard or store. */
function copyProviders(clipboard: Partial<ClipboardService> = spyObj<ClipboardService>('ClipboardService', ['tryCopy']), storage: Pick<KeyValueStorage, 'get' | 'set' | 'onChangedWithPrefix'> = { get: () => Promise.resolve(undefined), set: () => Promise.resolve(), onChangedWithPrefix: () => NEVER }) {
    return [{ provide: ClipboardService, useValue: clipboard }, { provide: KeyValueStorage, useValue: storage },
        { provide: ConnectorRegistry, useValue: addressingRegistry }];
}

describe('ExplorerBreadcrumbComponent', () => {
    let fixture: ComponentFixture<ExplorerBreadcrumbComponent>;
    let component: ExplorerBreadcrumbComponent;
    let clipboard: MockedObject<ClipboardService>;
    let stored: Record<string, unknown>;
    let storage: Pick<KeyValueStorage, 'get' | 'set' | 'onChangedWithPrefix'>;
    let changes: Subject<KeyValueChange>;

    // A scoped connection: the bucket and 'team' sit above the scope root, 'docs' is
    // the root itself, 'drafts' is a folder inside it.
    const SCOPED: BreadcrumbSegment[] = [
        { label: 'my-bucket', prefix: '', id: '', navigable: false },
        { label: 'team', prefix: '', id: 'team/', navigable: false },
        { label: 'docs', prefix: '', id: 'team/docs/', navigable: true },
        { label: 'drafts', prefix: 'drafts', id: 'team/docs/drafts/', navigable: true },
    ];

    const S3: ConnectionScope = { connectionId: 'c', rootId: 'b' };
    const render = (segments: BreadcrumbSegment[], scope: ConnectionScope = S3) => {
        // setInput, in the template's order, so ngOnChanges runs as it does in the app.
        fixture.componentRef.setInput('segments', segments);
        fixture.componentRef.setInput('scope', scope);
        fixture.detectChanges();
    };

    // Queried by data-testid rather than style class: these assertions are about
    // semantics, and keying them to `.out-of-scope` would let a stylesheet rename
    // break tests that have nothing to do with styling.
    const segmentAt = (i: number) => fixture.debugElement.query(By.css(`[data-testid="breadcrumb-segment-${i}"]`)).nativeElement as HTMLElement;
    const anchors = () => fixture.debugElement.queryAll(By.css('a.seg'));
    const inert = () => fixture.debugElement.queryAll(By.css('.seg.out-of-scope'));
    const emissions = () => {
        const seen: string[] = [];
        component.navigate.subscribe(p => seen.push(p));
        return seen;
    };

    beforeEach(async () => {
        pending = [];
        clipboard = spyObj<ClipboardService>('ClipboardService', ['tryCopy']);
        clipboard.tryCopy.mockResolvedValue(true);
        stored = {};
        changes = new Subject<KeyValueChange>();
        storage = {
            get: <T>(key: string) => Promise.resolve(stored[key] as T),
            set: (key: string, value: unknown) => { stored[key] = value; return Promise.resolve(); },
            onChangedWithPrefix: () => changes,
        };
        await TestBed.configureTestingModule({
            declarations: [ExplorerBreadcrumbComponent, EntryIconComponent],
            imports: [TooltipModule, MenuModule, NoopAnimationsModule],
            providers: copyProviders(clipboard, storage),
        }).compileComponents();
        fixture = TestBed.createComponent(ExplorerBreadcrumbComponent);
        component = fixture.componentInstance;
    });

    // Covers order, separator placement, separator count and the scheme in one go —
    // a template that emitted the segments reversed would pass a count assertion.
    it('renders the whole location as an s3:// path', () => {
        render(SCOPED);
        const text = fixture.debugElement.query(By.css('.explorer-breadcrumb'))
            .nativeElement.textContent.replace(/\s+/g, '');
        expect(text).toBe('s3://my-bucket/team/docs/drafts');
    });

    it('renders the out-of-scope prefix without an anchor', () => {
        render(SCOPED);
        expect(inert().map(e => e.nativeElement.textContent.trim())).toEqual(['my-bucket', 'team']);
        expect(anchors().map(e => e.nativeElement.textContent.trim())).toEqual(['docs', 'drafts']);
    });

    // The scope root is the "go home" jump — the highest-consequence click in the
    // component, and the only one whose prefix is the empty string.
    it('emits the empty prefix when the scope root is clicked', () => {
        const emitted = emissions();
        render(SCOPED);

        segmentAt(2).click();
        expect(emitted).toEqual(['']);
    });

    // The whole point of the change: the segment you are already in stays a jump
    // target, so nothing about being last may make it inert.
    it('keeps the last segment clickable', () => {
        const emitted = emissions();
        render(SCOPED);

        const last = segmentAt(3);
        expect(last.textContent!.trim()).toBe('drafts');
        last.click();
        expect(emitted).toEqual(['drafts']);
    });

    // tabindex + role="link" exist solely to make an href-less anchor keyboard
    // reachable. Without a test, deleting the keydown binding leaves the suite green.
    it('activates a segment with Enter', () => {
        const emitted = emissions();
        render(SCOPED);

        segmentAt(3).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        expect(emitted).toEqual(['drafts']);
    });

    it('marks the last segment as the current location', () => {
        render(SCOPED);
        expect(segmentAt(3).classList).toContain('current');
        expect(segmentAt(3).getAttribute('aria-current')).toBe('location');
        expect(segmentAt(2).getAttribute('aria-current')).toBeNull();
    });

    // Defence in depth: the inert segments carry prefix '', so a template regression
    // that made one clickable would navigate to the scope root rather than fail loudly.
    it('emits nothing when a non-navigable segment is clicked through', () => {
        const emitted = emissions();
        render(SCOPED);

        component.onSegmentClick(SCOPED[0]);
        expect(emitted).toEqual([]);
    });

    it('shows the s3:// scheme once, outside the navigation', () => {
        render(SCOPED);
        const scheme = fixture.debugElement.queryAll(By.css('.scheme'));
        expect(scheme.length).toBe(1);
        expect(scheme[0].nativeElement.textContent.trim()).toBe('s3://');
        expect(fixture.debugElement.query(By.css('nav .scheme'))).toBeNull();
    });

    // The reported defect, pinned. p-breadcrumb rendered href-less anchors, so hovering
    // a clickable segment showed a text caret and nothing said it could be clicked.
    // Asserted on the CURRENT segment too: `.current` is a separate rule, and adding
    // `text-decoration: none` to it would satisfy an anchors()[0]-only test while
    // breaking the rule that the segment you are in stays clickable.
    it('shows a pointer and an underline on clickable segments, and neither on inert ones', () => {
        render(SCOPED);

        for (const el of [segmentAt(2), segmentAt(3)]) {
            const style = getComputedStyle(el);
            expect(style.cursor).toBe('pointer');
            expect(style.textDecorationLine).toContain('underline');
        }

        const outOfScope = getComputedStyle(segmentAt(0));
        expect(outOfScope.cursor).toBe('default');
        expect(outOfScope.textDecorationLine).not.toContain('underline');
    });

    // `team//docs` is a real S3 prefix, so an empty label is data, not a bug. Rendered
    // naively it is a ~4px anchor with no accessible name — and for a scope ending in
    // `//` that empty component IS the scope root, i.e. the only go-home control.
    it('gives an empty path component a name and a hit target', () => {
        const emitted = emissions();
        render([
            { label: 'my-bucket', prefix: '', id: '', navigable: false },
            { label: 'team', prefix: '', id: '', navigable: false },
            { label: '', prefix: '', id: '', navigable: true },
        ]);

        const empty = segmentAt(2);
        expect(empty.getAttribute('aria-label')).toBe('Unnamed folder');
        expect(empty.getBoundingClientRect().width).toBeGreaterThan(8);

        empty.click();
        expect(emitted).toEqual(['']);
    });

    it('leaves a non-empty segment without a redundant aria-label', () => {
        render(SCOPED);
        expect(segmentAt(3).getAttribute('aria-label')).toBeNull();
    });

    // The commonest runtime shape: an unscoped connection at the bucket root. One
    // segment, no separators, and it is simultaneously first, last and navigable.
    it('renders a lone navigable bucket with no separators', () => {
        const emitted = emissions();
        render([{ label: 'my-bucket', prefix: '', id: '', navigable: true }]);

        expect(fixture.debugElement.queryAll(By.css('.sep')).length).toBe(0);
        expect(segmentAt(0).classList).toContain('current');

        segmentAt(0).click();
        expect(emitted).toEqual(['']);
    });

    it('draws the archive segment as the archive, with a Read-only chip, and no other', () => {
        render([
            { label: 'my-bucket', prefix: '', id: '', navigable: true },
            { label: 'bundle.zip', prefix: 'bundle.zip!', id: 'bundle.zip!/', navigable: true, archive: true },
            { label: 'etl', prefix: 'bundle.zip!/etl', id: 'bundle.zip!/etl/', navigable: true },
        ]);

        const chips = fixture.debugElement.queryAll(By.css('[data-testid^="breadcrumb-archive-readonly-"]'));
        expect(chips.map(chip => chip.nativeElement.getAttribute('data-testid'))).toEqual(['breadcrumb-archive-readonly-1']);
        expect(chips[0].nativeElement.textContent.trim()).toBe('Read-only');
        // Beside the link, so the underline and focus ring stay the name's.
        const icons = fixture.debugElement.queryAll(By.css('.archive-icon'));
        expect(icons.length).toBe(1);
        expect(icons[0].nativeElement.querySelector('i').className).toContain('pi-box');
        expect(icons[0].nativeElement.nextElementSibling).toBe(segmentAt(1));
        expect(segmentAt(1).querySelector('i')).toBeNull();
        expect(segmentAt(1).textContent!.trim()).toBe('bundle.zip');
    });

    // The segment is an archive by construction, so its icon never depends on the extension.
    it('draws the archive icon for an archive the file-type map does not name', () => {
        render([
            { label: 'my-bucket', prefix: '', id: '', navigable: true },
            { label: 'lib.jar', prefix: 'lib.jar!', id: 'lib.jar!/', navigable: true, archive: true },
        ]);
        expect(fixture.debugElement.query(By.css('.archive-icon i')).nativeElement.className).toContain('pi-box');
    });

    it('draws no chip where no segment is an archive', () => {
        render(SCOPED);
        expect(fixture.debugElement.queryAll(By.css('.archive-chip')).length).toBe(0);
    });

    describe('switching the root', () => {
        const BUCKET: BreadcrumbSegment[] = [
            { label: 'b', prefix: '', id: '', navigable: true },
            { label: 'logs', prefix: 'logs', id: 'logs/', navigable: true },
        ];
        const caret = () => fixture.nativeElement.querySelector('[data-testid="bucket-switch"]') as HTMLButtonElement | null;

        it('shows no caret when there is nothing to switch to', () => {
            render(BUCKET);
            expect(caret()).toBeNull();
        });

        it('opens the list from the caret and still goes to the root from the name', () => {
            component.switchRootLabel = 'Switch bucket';
            const navigated = emissions();
            const switched: Event[] = [];
            component.switchRoot.subscribe(event => switched.push(event));
            render(BUCKET);

            expect(caret()!.getAttribute('aria-label')).toBe('Switch bucket');
            expect(caret()!.closest('li')).toBe(segmentAt(0).closest('li'));
            caret()!.click();
            expect(switched.length).toBe(1);
            expect(navigated).toEqual([]);

            segmentAt(0).click();
            expect(navigated).toEqual(['']);
        });
    });

    describe('copying the location', () => {
        const PATH: BreadcrumbSegment[] = [
            { label: 'b', prefix: '', id: '', navigable: true },
            { label: 'a', prefix: 'a', id: 'a/', navigable: true },
            { label: 'c', prefix: 'a/c', id: 'a/c/', navigable: true },
        ];
        const copyButton = () => fixture.nativeElement.querySelector('[data-testid="copy-path"]') as HTMLButtonElement | null;
        const toggle = () => fixture.nativeElement.querySelector('[data-testid="copy-path-menu-toggle"]') as HTMLButtonElement | null;
        const settle = async () => { await fixture.whenStable(); fixture.detectChanges(); };
        const menuEntry = (testid: string) => document.querySelector(`[data-testid="${testid}"]`) as HTMLElement | null;

        afterEach(() => document.querySelectorAll('.copy-path-menu').forEach(el => el.remove()));

        it('offers nothing to copy with nothing on screen', () => {
            render([]);
            expect(copyButton()).toBeNull();
        });

        it('copies the full path in one click, toast showing it', async () => {
            render(PATH);
            expect(component.copyLabel).toBe('Copy path');
            copyButton()!.click();
            await settle();
            expect(clipboard.tryCopy).toHaveBeenCalledWith('s3://b/a/c/', 'Path copied', 's3://b/a/c/');
        });

        it('copies the scoped path whole, segments above the scope included', async () => {
            render(SCOPED, { connectionId: 'c', rootId: 'my-bucket', rootPrefix: 'team/docs/' });
            copyButton()!.click();
            await settle();
            expect(clipboard.tryCopy).toHaveBeenCalledWith('s3://my-bucket/team/docs/drafts/', 'Path copied', expect.any(String));
        });

        it('offers the key and bucket name from its menu, and remembers the choice', async () => {
            render(PATH);
            toggle()!.click();
            await settle();
            expect(menuEntry('copy-path-full')!.textContent).toContain('Copy full path');
            menuEntry('copy-path-root')!.click();
            await settle();
            expect(clipboard.tryCopy).toHaveBeenCalledWith('b', 'Path copied', 'b');
            expect(stored[COPY_CHOICE_KEY]).toBe('root');

            clipboard.tryCopy.mockClear();
            copyButton()!.click();
            await settle();
            expect(clipboard.tryCopy).toHaveBeenCalledWith('b', 'Path copied', 'b');
            expect(component.copyLabel).toBe('Copy bucket name');
        });

        it('previews a long path by its end, the whole of it on hover and on the clipboard', async () => {
            const deep: BreadcrumbSegment[] = [
                { label: 'cloudflare-managed-f067e062', prefix: '', id: '', navigable: true },
                { label: '09806319-a478-48c1-98c6-15b953a98dfe', prefix: 'x', id: 'x/', navigable: true },
                { label: 'cf-worker', prefix: 'x/cf-worker', id: 'x/cf-worker/', navigable: true },
                { label: '20261021', prefix: 'x/cf-worker/20261021',
                    id: '09806319-a478-48c1-98c6-15b953a98dfe/cf-worker/20261021/', navigable: true },
            ];
            render(deep, { connectionId: 'c', rootId: 'cloudflare-managed-f067e062' });
            toggle()!.click();
            await settle();
            const full = 's3://cloudflare-managed-f067e062/09806319-a478-48c1-98c6-15b953a98dfe/cf-worker/20261021/';
            const preview = menuEntry('copy-path-full')!.querySelector('.copy-preview') as HTMLElement;
            expect(preview.textContent!.trim()).toBe('s3://…/cf-worker/20261021/');
            expect(preview.getAttribute('title')).toBe(full);

            menuEntry('copy-path-full')!.click();
            await settle();
            expect(clipboard.tryCopy).toHaveBeenCalledWith(full, 'Path copied', full);
        });

        it('follows a choice made in another pane', async () => {
            render(PATH);
            await settle();
            changes.next({ key: COPY_CHOICE_KEY, value: 'root' });
            expect(component.copyLabel).toBe('Copy bucket name');
        });

        it('switches the shared menu from right-click entries to copy choices in one click', async () => {
            render(PATH);
            segmentAt(1).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
            await settle();
            toggle()!.click();
            await settle();
            expect(menuEntry('copy-path-full'), 'copy choices open').not.toBeNull();
        });

        it('has no folder key at the bucket root', async () => {
            render([PATH[0]]);
            toggle()!.click();
            await settle();
            expect(menuEntry('copy-path-full')).not.toBeNull();
            expect(menuEntry('copy-path-key')).toBeNull();
        });

        it('starts from the stored choice', async () => {
            stored[COPY_CHOICE_KEY] = 'key';
            render(PATH);
            await settle();
            copyButton()!.click();
            await settle();
            expect(clipboard.tryCopy).toHaveBeenCalledWith('a/c/', 'Path copied', 'a/c/');
        });

        it('offers no copy where the connector gives the place no address, only a name on right-click', async () => {
            render([{ label: 'me', prefix: '', id: '', navigable: true }, { label: 'recordings', prefix: 'recordings', id: 'recordings/', navigable: true }], { connectionId: 'z', rootId: 'me', connector: 'zoom' });
            expect(copyButton()).toBeNull();
            expect(toggle()).toBeNull();

            segmentAt(1).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
            await settle();
            expect(menuEntry('copy-segment-path')).toBeNull();
            menuEntry('copy-segment-name')!.click();
            await settle();
            expect(clipboard.tryCopy).toHaveBeenCalledWith('recordings', 'Path copied', 'recordings');
        });

        it('copies the address of a segment above the scope root, which the connector answers too', async () => {
            render(SCOPED, { connectionId: 'c', rootId: 'my-bucket', rootPrefix: 'team/docs/' });
            segmentAt(1).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
            await settle();
            menuEntry('copy-segment-path')!.click();
            await settle();
            expect(clipboard.tryCopy).toHaveBeenCalledWith('s3://my-bucket/team/', 'Path copied', expect.any(String));
        });

        describe('with a connector that answers late', () => {
            const GITHUB: ConnectionScope = { connectionId: 'g', rootId: 'octo/app', connector: 'github' };
            const repoRoot: BreadcrumbSegment = { label: 'octo/app', prefix: '', id: '', navigable: true };
            const code: BreadcrumbSegment = { label: 'code', prefix: 'code', id: 'code/', navigable: true };

            it('ignores the answer for a folder the user has left, however late it lands', async () => {
                render([repoRoot], GITHUB);
                render([repoRoot, code], GITHUB);
                expect(copyButton(), 'nothing to copy until the folder on screen is answered').toBeNull();

                answer(1, 'https://github.com/octo/app');
                answer(2, 'https://github.com/octo/app/branches');
                answer(0, 'https://github.com/octo/app?stale');
                fixture.detectChanges();
                copyButton()!.click();
                await settle();
                expect(clipboard.tryCopy).toHaveBeenCalledWith('https://github.com/octo/app/branches', 'Path copied', expect.any(String));
            });

            it('never copies the previous connection\'s address while the new one is asked', async () => {
                render(PATH);
                render([repoRoot, code], GITHUB);
                expect(pending.map(p => p.id), 'asked once, of the new connector, after both inputs').toEqual(['', 'code/']);
                expect(copyButton()).toBeNull();

                answer(0, 'https://github.com/octo/app');
                answer(1, 'https://github.com/octo/app/branches');
                fixture.detectChanges();
                copyButton()!.click();
                await settle();
                expect(clipboard.tryCopy).toHaveBeenCalledWith('https://github.com/octo/app/branches', 'Path copied', expect.any(String));
            });

            it('asks nothing again when only the labels change, and keeps the answer it has', () => {
                render([repoRoot, code], GITHUB);
                answer(0, 'https://github.com/octo/app');
                answer(1, 'https://github.com/octo/app/branches');
                render([{ ...repoRoot }, { ...code, label: 'Code' }], GITHUB);
                expect(pending.length).toBe(2);
                expect(copyButton()).not.toBeNull();
            });
        });

        it('copies what the connector answers for the folder now on screen, not the one before', async () => {
            render(PATH);
            render(PATH.slice(0, 2));
            copyButton()!.click();
            await settle();
            expect(clipboard.tryCopy).toHaveBeenCalledWith('s3://b/a/', 'Path copied', 's3://b/a/');
        });

        it('copies a WebDAV folder as its URL, with the server address and folder path in the menu', async () => {
            render([{ label: 'dav.example.com', prefix: '', id: '', navigable: true }, { label: 'My docs', prefix: 'My docs', id: 'My docs/', navigable: true }], { connectionId: 'w', rootId: 'dav.example.com', connector: 'webdav' });
            expect(component.copyLabel).toBe('Copy URL');
            copyButton()!.click();
            await settle();
            expect(clipboard.tryCopy).toHaveBeenCalledWith('https://dav.example.com/files/My%20docs/', 'Path copied', expect.any(String));

            toggle()!.click();
            await settle();
            expect(menuEntry('copy-path-root')!.textContent).toContain('Copy server address');
            expect(menuEntry('copy-path-key')!.textContent).toContain('Copy folder path');
        });

        it('copies the path up to a right-clicked segment, or its name', async () => {
            render(PATH);
            segmentAt(1).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
            await settle();
            expect(menuEntry('copy-segment-path')!.textContent).toContain('Copy path to here');
            menuEntry('copy-segment-path')!.click();
            await settle();
            expect(clipboard.tryCopy).toHaveBeenCalledWith('s3://b/a/', 'Path copied', 's3://b/a/');

            segmentAt(1).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
            await settle();
            menuEntry('copy-segment-name')!.click();
            await settle();
            expect(clipboard.tryCopy).toHaveBeenCalledWith('a', 'Path copied', 'a');
        });
    });

    describe('sharing a folder', () => {
        const PATH: BreadcrumbSegment[] = [
            { label: 'b', prefix: '', id: '', navigable: true },
            { label: 'a', prefix: 'a', id: 'a/', navigable: true },
            { label: 'c', prefix: 'a/c', id: 'a/c/', navigable: true },
        ];
        const settle = async () => { await fixture.whenStable(); fixture.detectChanges(); };
        const menuEntry = (testid: string) => document.querySelector(`[data-testid="${testid}"]`) as HTMLElement | null;
        const shared = () => {
            const seen: unknown[] = [];
            component.shareFolder.subscribe(share => seen.push(share));
            return seen;
        };
        const rightClick = async (i: number) => {
            segmentAt(i).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
            await settle();
        };
        afterEach(() => document.querySelectorAll('.copy-path-menu').forEach(el => el.remove()));

        it('offers Share… and AI apps for the folder right-clicked, and says which', async () => {
            const seen = shared();
            component.sharing = { share: true, ai: true };
            render(PATH);
            await rightClick(1);
            expect(menuEntry('breadcrumb-ai')!.textContent).toContain('Use with AI apps…');
            menuEntry('breadcrumb-share')!.click();
            await rightClick(1);
            menuEntry('breadcrumb-ai')!.click();
            expect(seen).toEqual([{ id: 'a/' }, { id: 'a/', method: 'ai' }]);
        });

        it('shares the whole bucket from its root segment', async () => {
            const seen = shared();
            component.sharing = { share: false, ai: true };
            render(PATH);
            await rightClick(0);
            expect(menuEntry('breadcrumb-share'), 'Share… follows its own gate').toBeNull();
            expect(menuEntry('breadcrumb-ai')!.textContent).toContain('Use with AI apps…');
            menuEntry('breadcrumb-ai')!.click();
            expect(seen).toEqual([{ id: '', method: 'ai' }]);
        });

        it('offers them for the folder on screen in the copy menu too', async () => {
            const seen = shared();
            component.sharing = { share: true, ai: false };
            render(PATH);
            (fixture.nativeElement.querySelector('[data-testid="copy-path-menu-toggle"]') as HTMLElement).click();
            await settle();
            expect(menuEntry('copy-path-full')).not.toBeNull();
            expect(menuEntry('breadcrumb-ai')).toBeNull();
            menuEntry('breadcrumb-share')!.click();
            expect(seen).toEqual([{ id: 'a/c/' }]);
        });

        it('offers nothing above a limited connection\'s root, inside an archive, or where the connection shares nothing', async () => {
            component.sharing = { share: true, ai: true };
            render(SCOPED, { connectionId: 'c', rootId: 'my-bucket', rootPrefix: 'team/docs/' });
            await rightClick(1);
            expect(menuEntry('breadcrumb-share')).toBeNull();
            await rightClick(2);
            expect(menuEntry('breadcrumb-share'), 'the scope root is the user\'s').not.toBeNull();

            render([PATH[0], { label: 'bundle.zip', prefix: 'bundle.zip!', id: 'bundle.zip!/', navigable: true, archive: true }]);
            await rightClick(1);
            expect(menuEntry('breadcrumb-share')).toBeNull();

            component.sharing = null;
            render(PATH);
            await rightClick(1);
            expect(menuEntry('breadcrumb-share')).toBeNull();
            expect(menuEntry('breadcrumb-ai')).toBeNull();
        });
    });
});

/**
 * The scheme is a TEMPLATE binding, which needs its own test (`docs/design-notes/lint-and-type-checking.md`):
 * `strictTemplates` checks that a bound property exists, not that the right one is
 * bound, and a rename once shipped that rendered `undefined` with the build green.
 * This element was once the literal string 's3://' for every connector, so a
 * WebDAV folder read as `s3:///photos/`.
 */
describe('ExplorerBreadcrumbComponent scheme', () => {
    let fixture: ComponentFixture<ExplorerBreadcrumbComponent>;

    beforeEach(() => {
        TestBed.configureTestingModule({ declarations: [ExplorerBreadcrumbComponent, EntryIconComponent],
            imports: [TooltipModule, MenuModule],
            providers: copyProviders() });
        fixture = TestBed.createComponent(ExplorerBreadcrumbComponent);
        fixture.componentInstance.segments = [{ label: 'my-bucket', prefix: '', id: '', navigable: true }];
    });

    const scheme = () => fixture.debugElement.query(By.css('.scheme'));

    it('shows s3:// for an S3 location', () => {
        fixture.componentInstance.scope = { connectionId: 'c', rootId: 'my-bucket', connector: 's3' };
        fixture.detectChanges();

        expect(scheme().nativeElement.textContent.trim()).toBe('s3://');
    });

    it('treats a missing connector as s3, as the scope contract does', () => {
        fixture.detectChanges();

        expect(scheme().nativeElement.textContent.trim()).toBe('s3://');
    });

    /**
     * Absent, not blank. An empty element would still take the stylesheet's margin, so
     * a WebDAV breadcrumb would open with a gap where a scheme used to be.
     */
    it('renders no scheme element at all for a connector that has none', () => {
        fixture.componentInstance.scope = { connectionId: 'c', rootId: 'my-bucket', connector: 'webdav' };
        fixture.detectChanges();

        expect(scheme()).toBeNull();
    });
});
