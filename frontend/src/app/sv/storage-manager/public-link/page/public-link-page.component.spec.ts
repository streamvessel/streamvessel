import type { Mock, MockedObject } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ServerConfigStateService } from '../../../../service/server-config/server-config-state.service';
import { configServing } from '../../../../service/server-config/server-features.testing';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';
import { BehaviorSubject, of, throwError } from 'rxjs';
import { PublicLinkPageComponent } from './public-link-page.component';
import { PublicLinkApiService, PublicLinkInfo, PublicListPage } from '../public-link-api.service';
import { FileViewService } from '../../file-actions/file-viewer/FileViewService';
import { FileDownloaderService } from '../../file-actions/file-downloader/file-downloader.service';
import { AuthService } from '../../../../service/auth.service';
import { AnalyticsService } from '../../../../service/analytics.service';
import { FeaturesService } from '../../../../service/features.service';
import { PublicLinkEngagement, PublicLinkView, PublicLinkVisit } from '../../../../extension-points/public-link-visit';
import { FolderOpener } from '../../service/folder-opener.service';
import { spyObj } from '../../../../../testing/spy-obj';

describe('PublicLinkPageComponent', () => {
    let fixture: ComponentFixture<PublicLinkPageComponent>;
    let api: MockedObject<PublicLinkApiService>;
    let viewer: MockedObject<FileViewService>;
    let downloader: MockedObject<FileDownloaderService>;
    let auth: {
        signedIn$: BehaviorSubject<boolean>;
        login: Mock;
    };
    let analytics: MockedObject<AnalyticsService>;
    let visit: PublicLinkVisit;
    let router: {
        url: string;
        navigate: Mock;
    };
    let folders: MockedObject<FolderOpener>;

    const info = (over: Partial<PublicLinkInfo> = {}): PublicLinkInfo => ({
        name: 'photos', folder: true, size: null, lastModified: null, expiresAt: null, passwordRequired: false, ...over,
    });
    const pageOf = (items: PublicListPage['items'], next: string | null = null): PublicListPage => ({ items, nextContinuationToken: next });
    const page = () => fixture.componentInstance;
    const el = () => fixture.nativeElement as HTMLElement;
    const ids = () => page().lines.filter(l => l.kind === 'node').map(l => l.kind === 'node' ? l.node.item.id : '');

    /** Answers listFolder by its arguments, as Jasmine's `withArgs` did; any other call gets undefined. */
    function answerListFolder(...answers: [token: string, path: string, continuationToken: string | undefined, page: PublicListPage][]): void {
        api.listFolder.mockImplementation((token, path, continuationToken) => {
            const answer = answers.find(([t, p, c]) => t === token && p === path && c === continuationToken);
            return answer ? of(answer[3]) : undefined;
        });
    }

    beforeEach(() => {
        api = spyObj<PublicLinkApiService>('PublicLinkApiService', ['info', 'unlock', 'listFolder', 'fileUrl', 'add']);
        api.listFolder.mockReturnValue(of(pageOf([])));
        viewer = spyObj<FileViewService>('FileViewService', ['open']);
        downloader = spyObj<FileDownloaderService>('FileDownloaderService', ['download']);
        auth = { signedIn$: new BehaviorSubject(false), login: vi.fn() };
        analytics = spyObj<AnalyticsService>('AnalyticsService', ['trackSignInPromptShown', 'trackSignInPromptClicked']);
        router = { url: '/p/svpl_t', navigate: vi.fn() };
        folders = spyObj<FolderOpener>('FolderOpener', ['open']);
        folders.open.mockReturnValue(of('opened'));
        try {
            sessionStorage.removeItem('sv_public_link_add_after_sign_in');
        }
        catch { /* refused */ }
        TestBed.configureTestingModule({
            declarations: [PublicLinkPageComponent],
            imports: [FormsModule],
            providers: [
                { provide: PublicLinkApiService, useValue: api },
                { provide: FileViewService, useValue: viewer },
                { provide: FileDownloaderService, useValue: downloader },
                { provide: AuthService, useValue: auth },
                { provide: AnalyticsService, useValue: analytics },
                // As every build with sign-in ships: receiving shares and MCP on.
                { provide: FeaturesService, useValue: { isEnabled: (flag: string) => ['RECEIVE_SHARED_CONNECTIONS', 'MCP'].includes(flag) } },
                { provide: Router, useValue: router },
                { provide: ActivatedRoute, useValue: { paramMap: of(convertToParamMap({ token: 'svpl_t' })) } },
            ],
            schemas: [NO_ERRORS_SCHEMA],
        }).overrideComponent(PublicLinkPageComponent, { set: { providers: [
                    { provide: FolderOpener, useValue: folders },
                ] } });
        visit = TestBed.inject(PublicLinkVisit);
        fixture = TestBed.createComponent(PublicLinkPageComponent);
    });

    it('opens a shared file in the viewer as soon as it is known', () => {
        api.info.mockReturnValue(of(info({ name: 'report.pdf', folder: false, size: 2048 })));
        fixture.detectChanges();

        expect(page().state.kind).toBe('file');
        expect(viewer.open).toHaveBeenCalledTimes(1);
        const request = vi.mocked(viewer.open).mock.lastCall[0];
        expect(request.storageDescriptor).toEqual(expect.objectContaining({ connectionId: 'svpl_t', connector: 'public' }));
        expect(request.items[0]).toEqual(expect.objectContaining({ id: '', name: 'report.pdf', extension: 'pdf', size: 2048 }));
    });

    it('shows a shared folder as a tree, folders first, each opening in place', () => {
        api.info.mockReturnValue(of(info()));
        answerListFolder(
            ['svpl_t', '', undefined, pageOf([
                { path: 'b.jpg', folder: false, size: 5, lastModified: null },
                { path: 'z/', folder: true, size: null, lastModified: null },
                { path: 'a.jpg', folder: false, size: 5, lastModified: null },
            ])],
            ['svpl_t', 'z/', undefined, pageOf([
                { path: 'z/inner.txt', folder: false, size: 1, lastModified: null },
            ])],
        );
        fixture.detectChanges();

        expect(ids()).toEqual(['z/', 'a.jpg', 'b.jpg']);
        expect(el().querySelector('[data-testid="public-link-title"]')!.textContent).toContain('photos');

        page().activate(page().root!.children![0]);
        expect(ids()).toEqual(['z/', 'z/inner.txt', 'a.jpg', 'b.jpg']);
        const inner = page().lines.find(l => l.kind === 'node' && l.node.item.id === 'z/inner.txt');
        expect(inner && inner.kind === 'node' && inner.node.depth).toBe(1);

        page().activate(page().root!.children![0]);
        expect(ids()).toEqual(['z/', 'a.jpg', 'b.jpg']);
        page().activate(page().root!.children![0]);
        expect(api.listFolder).toHaveBeenCalledTimes(2);
    });

    it('opens a file with the files of its own folder for Next and Previous', () => {
        api.info.mockReturnValue(of(info()));
        api.listFolder.mockReturnValue(of(pageOf([
            { path: 'a.jpg', folder: false, size: 5, lastModified: null },
            { path: 'b.jpg', folder: false, size: 5, lastModified: null },
            { path: 'z/', folder: true, size: null, lastModified: null },
        ])));
        const engaged: PublicLinkEngagement[] = [];
        visit.engaged$.subscribe(e => engaged.push(e));
        fixture.detectChanges();

        page().activate(page().root!.children![2]);

        const request = vi.mocked(viewer.open).mock.lastCall[0];
        expect(request.items.map(i => i.id)).toEqual(['a.jpg', 'b.jpg']);
        expect(request.index).toBe(1);
        expect(engaged).toEqual(['view']);
    });

    it('gives every file row a View button beside Download, and folders neither', () => {
        api.info.mockReturnValue(of(info()));
        api.listFolder.mockReturnValue(of(pageOf([
            { path: 'z/', folder: true, size: null, lastModified: null },
            { path: 'a.jpg', folder: false, size: 5, lastModified: null },
        ])));
        fixture.detectChanges();

        const views = el().querySelectorAll<HTMLButtonElement>('[data-testid="public-link-row-view"]');
        expect(views.length).toBe(1);
        expect(views[0].getAttribute('aria-label')).toBe('View a.jpg');

        views[0].click();
        expect(viewer.open).toHaveBeenCalledWith(expect.objectContaining({ index: 0 }));
        expect(vi.mocked(viewer.open).mock.lastCall[0].items.map(i => i.id)).toEqual(['a.jpg']);
    });

    it('loads more of a big folder from where it stopped', () => {
        api.info.mockReturnValue(of(info()));
        answerListFolder(
            ['svpl_t', '', undefined, pageOf([{ path: 'a.jpg', folder: false, size: 1, lastModified: null }], 'next')],
            ['svpl_t', '', 'next', pageOf([{ path: 'b.jpg', folder: false, size: 1, lastModified: null }])],
        );
        fixture.detectChanges();

        expect(page().lines.some(l => l.kind === 'more')).toBe(true);
        page().continueListing(page().root!);

        expect(ids()).toEqual(['a.jpg', 'b.jpg']);
        expect(page().lines.some(l => l.kind === 'more')).toBe(false);
    });

    it('asks for the password, then shows the link once it is right', () => {
        api.info.mockReturnValueOnce(of(info({ name: null, passwordRequired: true }))).mockReturnValueOnce(of(info()));
        api.unlock.mockReturnValue(of(undefined));
        fixture.detectChanges();
        expect(page().state.kind).toBe('password');
        expect(el().querySelector('label[for="publicLinkPassword"]')!.textContent).toContain('Password');

        page().password = 'secret';
        page().unlock();

        expect(api.unlock).toHaveBeenCalledWith('svpl_t', 'secret');
        expect(page().state.kind).toBe('folder');
    });

    it('says so when the password is wrong', () => {
        api.info.mockReturnValue(of(info({ name: null, passwordRequired: true })));
        api.unlock.mockReturnValue(throwError(() => ({ status: 401, error: { error: 'wrong_password' } })));
        fixture.detectChanges();

        page().password = 'nope';
        page().unlock();
        fixture.detectChanges();

        expect(el().textContent).toContain('That password is not right.');
    });

    it('tells a visitor an expired link has expired, and tells the page\'s panels why', () => {
        const views: (PublicLinkView | null)[] = [];
        visit.view$.subscribe(v => views.push(v));
        api.info.mockReturnValue(throwError(() => ({ status: 410, error: { error: 'expired' } })));
        fixture.detectChanges();

        expect(el().textContent).toContain('This link has expired');
        expect(views[views.length - 1]).toEqual({ kind: 'failed', reason: 'expired' });
    });

    it('downloads a row through the downloader, keyed by its path in the link', () => {
        const engaged: PublicLinkEngagement[] = [];
        visit.engaged$.subscribe(e => engaged.push(e));
        api.info.mockReturnValue(of(info()));
        api.listFolder.mockReturnValue(of(pageOf([{ path: 'a.jpg', folder: false, size: 5, lastModified: null }])));
        fixture.detectChanges();

        page().download(page().root!.children![0].item);
        expect(downloader.download).toHaveBeenCalledWith(expect.objectContaining({ key: 'a.jpg', name: 'a.jpg' }));
        expect(engaged).toEqual(['download']);
    });

    describe('locked actions', () => {
        beforeEach(() => {
            api.info.mockReturnValue(of(info()));
        });

        it('shows signed-out visitors what an account adds, and sends them back here after sign-in', () => {
            fixture.detectChanges();

            expect(el().querySelector('[data-testid="public-link-locked"]')).not.toBeNull();
            expect(analytics.trackSignInPromptShown).toHaveBeenCalledTimes(1);
            expect(analytics.trackSignInPromptShown).toHaveBeenCalledWith('public_link');

            page().showLockedHint(page().lockedActions[0]);
            fixture.detectChanges();
            expect(el().querySelector('[data-testid="public-link-locked-hint"]')!.textContent).toContain('Sign in to search');

            page().signIn();
            expect(auth.login).toHaveBeenCalledWith('/p/svpl_t', 'public_link');
        });

        it('offers nothing an account would add where the server does not serve public links', () => {
            TestBed.inject(ServerConfigStateService).set(configServing({ sharing: true, publicLinks: false, mcp: true }));
            fixture.detectChanges();

            expect(el().querySelector('[data-testid="public-link-locked"]')).toBeNull();
            expect(el().querySelector('[data-testid="public-link-tree"]')).not.toBeNull();
            expect(analytics.trackSignInPromptShown).not.toHaveBeenCalled();
        });

        it('leaves Use with MCP out where the server does not serve MCP', () => {
            TestBed.inject(ServerConfigStateService).set(configServing({ sharing: true, publicLinks: true, mcp: false }));
            fixture.detectChanges();

            expect(page().lockedActions.map(action => action.id)).toEqual(['search', 'copy']);
        });

        it('leaves Use with MCP out on a folder MCP does not reach', () => {
            api.info.mockReturnValue(of(info({ mcp: false })));
            TestBed.inject(ServerConfigStateService).set(configServing({ sharing: true, publicLinks: true, mcp: true }));
            fixture.detectChanges();

            expect(page().lockedActions.map(action => action.id)).toEqual(['search', 'copy']);
        });

        it('shows nothing locked to a signed-in visitor', () => {
            auth.signedIn$.next(true);
            fixture.detectChanges();

            expect(el().querySelector('[data-testid="public-link-locked"]')).toBeNull();
            expect(analytics.trackSignInPromptShown).not.toHaveBeenCalled();
        });

        it('never locks viewing or downloading', () => {
            api.listFolder.mockReturnValue(of(pageOf([{ path: 'a.jpg', folder: false, size: 5, lastModified: null }])));
            fixture.detectChanges();

            page().activate(page().root!.children![0]);
            page().download(page().root!.children![0].item);

            expect(viewer.open).toHaveBeenCalled();
            expect(downloader.download).toHaveBeenCalled();
            expect(auth.login).not.toHaveBeenCalled();
        });
    });

    it('tells the panels the page is gone once it closes', () => {
        api.info.mockReturnValue(of(info()));
        const seen: (PublicLinkView | null)[] = [];
        visit.view$.subscribe(v => seen.push(v));
        fixture.detectChanges();
        fixture.destroy();

        expect(seen[seen.length - 1]).toBeNull();
    });

    describe('adding to the visitor\'s account', () => {
        const added = { connectionId: 'conn-1', bucket: 'b', keyPrefix: 'photos/', owned: false };

        beforeEach(() => { api.info.mockReturnValue(of(info())); });

        it('offers a signed-in visitor to add the folder, saying the owner will see them', () => {
            auth.signedIn$.next(true);
            fixture.detectChanges();

            expect(el().querySelector('[data-testid="public-link-add"]')!.textContent).toContain('will see your email');
            expect(el().querySelector('[data-testid="public-link-locked"]')).toBeNull();
        });

        it('adds it, then opens it in the Explorer as a shared connection', () => {
            auth.signedIn$.next(true);
            api.add.mockReturnValue(of(added));
            fixture.detectChanges();

            page().addToAccount();
            fixture.detectChanges();
            expect(api.add).toHaveBeenCalledWith('svpl_t');
            expect(el().querySelector('[data-testid="public-link-add"]')!.textContent).toContain('Added to your StreamVessel');

            page().openInExplorer();
            expect(folders.open).toHaveBeenCalledWith('conn-1', added.bucket, added.keyPrefix, { includeShared: true });
            expect(router.navigate).not.toHaveBeenCalled();
        });

        it('opens the connection itself when the folder cannot be placed', () => {
            auth.signedIn$.next(true);
            api.add.mockReturnValue(of(added));
            folders.open.mockReturnValue(of('connectionGone'));
            fixture.detectChanges();
            page().addToAccount();

            page().openInExplorer();
            expect(router.navigate).toHaveBeenCalledWith(['/s3-explorer'], { queryParams: { open: 'conn-1' } });
        });

        it('adds it at once for a visitor back from a locked action\'s sign-in, and only once', () => {
            fixture.detectChanges();
            page().signIn();

            api.add.mockReturnValue(of(added));
            auth.signedIn$.next(true);
            expect(api.add).toHaveBeenCalledTimes(1);
            expect(page().add.kind).toBe('added');

            auth.signedIn$.next(false);
            auth.signedIn$.next(true);
            expect(api.add).toHaveBeenCalledTimes(1);
        });

        it('tells the owner it is their own folder', () => {
            auth.signedIn$.next(true);
            api.add.mockReturnValue(of({ ...added, owned: true }));
            fixture.detectChanges();

            page().addToAccount();

            expect(page().add.kind).toBe('owned');
        });

        it('points to Shared with me when the owner already shared the folder by email', () => {
            auth.signedIn$.next(true);
            api.add.mockReturnValue(throwError(() => ({ status: 409, error: { error: 'already_shared' } })));
            fixture.detectChanges();

            page().addToAccount();
            fixture.detectChanges();

            expect(el().querySelector('[data-testid="public-link-add"]')!.textContent).toContain('already shared with you');
        });
    });
});
