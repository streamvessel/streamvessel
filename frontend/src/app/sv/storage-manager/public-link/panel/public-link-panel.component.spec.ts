import type { MockedObject } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { SelectModule } from 'primeng/select';
import { CheckboxModule } from 'primeng/checkbox';
import { Subject, of, throwError } from 'rxjs';
import { PublicLinkPanelComponent, EXPIRY_OPTIONS } from './public-link-panel.component';
import { PublicLink, PublicLinkApiService } from '../public-link-api.service';
import { ClipboardService } from '../../../../service/clipboard.service';
import { AppMessagesService } from '../../../../service/app-messages.service';
import { spyObj } from '../../../../../testing/spy-obj';

describe('PublicLinkPanelComponent', () => {
    let fixture: ComponentFixture<PublicLinkPanelComponent>;
    let api: MockedObject<PublicLinkApiService>;

    const item = { id: 'photos/', parentId: '', name: 'photos', displayPath: 'photos', isFolder: true, extension: '' };
    const link = (over: Partial<PublicLink> = {}): PublicLink => ({
        id: 'l1', connectionId: 'c', bucket: 'b', key: 'photos/', folder: true, token: 'svpl_abcdefXYZ123',
        passwordProtected: false, createdAt: '2026-11-01T10:00:00Z', expiresAt: null, addedCount: 0, ...over,
    });
    const page = () => fixture.componentInstance;
    const el = () => fixture.nativeElement as HTMLElement;

    beforeEach(() => {
        api = spyObj<PublicLinkApiService>('PublicLinkApiService', ['list', 'create', 'revoke']);
        api.list.mockReturnValue(of([link(), link({ id: 'other', key: 'docs/' })]));
        TestBed.configureTestingModule({
            declarations: [PublicLinkPanelComponent],
            imports: [FormsModule, SelectModule, CheckboxModule, NoopAnimationsModule],
            providers: [
                { provide: PublicLinkApiService, useValue: api },
                { provide: ClipboardService, useValue: { copy: () => Promise.resolve() } },
                { provide: AppMessagesService, useValue: spyObj<AppMessagesService>('AppMessagesService', ['showError', 'showInfo']) },
            ],
            schemas: [NO_ERRORS_SCHEMA],
        });
        fixture = TestBed.createComponent(PublicLinkPanelComponent);
        page().storageDescriptor = { connectionId: 'c', rootId: 'b' };
        page().item = item;
        fixture.detectChanges();
    });

    it('lists only this item\'s links, each told apart by when it was made and its token\'s end', () => {
        const rows = el().querySelectorAll('[data-testid="public-link-list-meta"]');
        expect(rows.length).toBe(1);
        expect(rows[0].textContent).toContain('created Nov 1, 2026');
        expect(rows[0].textContent).toContain('…XYZ123');
    });

    it('reports how many links the item has as they are listed, made and revoked', () => {
        const counts: number[] = [];
        page().countChange.subscribe(count => counts.push(count));
        api.create.mockReturnValue(of(link({ id: 'new', token: 'svpl_newnewNEW999' })));
        api.revoke.mockReturnValue(of(void 0));

        page().ngOnInit();
        page().create();
        page().revoke(page().links[1]);

        expect(counts).toEqual([1, 2, 1]);
    });

    describe('when the item\'s links could not be read', () => {
        const made = link({ id: 'new', token: 'svpl_newnewNEW999' });
        let counts: number[];

        beforeEach(() => {
            counts = [];
            api.list.mockReturnValue(throwError(() => ({ status: 500 })));
            api.create.mockReturnValue(of(made));
            api.revoke.mockReturnValue(of(void 0));
            fixture = TestBed.createComponent(PublicLinkPanelComponent);
            page().storageDescriptor = { connectionId: 'c', rootId: 'b' };
            page().item = item;
            page().countChange.subscribe(count => counts.push(count));
            fixture.detectChanges();
        });

        it('reports no total for the links it made itself', () => {
            page().create();
            expect(counts).toEqual([]);
        });

        it('reads them again after a link is made, and reports that total', () => {
            api.list.mockReturnValue(of([link(), made]));
            page().create();
            expect(counts).toEqual([2]);
        });

        it('reads them again after a link is revoked, and reports that total', () => {
            page().create();
            api.list.mockReturnValue(of([link()]));
            page().revoke(made);
            expect(counts).toEqual([1]);
        });

        it('keeps the newest read when an older one lands after it', () => {
            const older = new Subject<PublicLink[]>();
            const newer = new Subject<PublicLink[]>();
            api.list.mockReturnValueOnce(older).mockReturnValueOnce(newer);
            page().create();
            page().revoke(made);

            newer.next([link()]);
            older.next([link(), made]);

            expect(counts).toEqual([1]);
            expect(page().links.map(l => l.id)).not.toContain('new');
        });
    });

    it('folds the form away once a link is made, so a second click cannot make a second one', () => {
        api.create.mockReturnValue(of(link({ id: 'new', token: 'svpl_newnewNEW999' })));
        page().expiry = EXPIRY_OPTIONS[2];
        page().usePassword = true;
        page().password = 'hunter22';

        page().create();
        fixture.detectChanges();

        expect(api.create).toHaveBeenCalledWith(expect.objectContaining({ expiresInDays: 7, password: 'hunter22' }));
        expect(el().querySelector('[data-testid="public-link-create"]')).toBeNull();
        expect(el().querySelector('[data-testid="public-link-created"]')).not.toBeNull();

        page().createAnother();
        fixture.detectChanges();

        expect(el().querySelector('[data-testid="public-link-create"]')).not.toBeNull();
        expect(page().expiry).toBe(EXPIRY_OPTIONS[0]);
        expect(page().usePassword).toBe(false);
        expect(page().password).toBe('');
    });

    it('starts on Never, and says the link is Stream Vessel’s, not the bucket’s', () => {
        expect(page().expiry.days).toBeNull();
        expect(el().querySelector('[data-testid="public-link-note"]')!.textContent).toContain('not a link to your bucket');
    });
});
