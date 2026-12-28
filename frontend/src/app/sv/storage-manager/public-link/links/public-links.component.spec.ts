import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { Router, RouterLink, provideRouter } from '@angular/router';
import { TableModule } from 'primeng/table';
import { of } from 'rxjs';
import { PublicLinksComponent } from './public-links.component';
import { PublicLink, PublicLinkApiService } from '../public-link-api.service';
import { ClipboardService } from '../../../../service/clipboard.service';
import { AppMessagesService } from '../../../../service/app-messages.service';
import { ServerFeatures } from '../../../../service/server-config/server-features.service';
import { environment } from '../../../../../environments/environment';
import { spyObj } from '../../../../../testing/spy-obj';

describe('PublicLinksComponent', () => {
    let fixture: ComponentFixture<PublicLinksComponent>;
    let clipboard: { copy: ReturnType<typeof vi.fn> };
    const originalTarget = environment.target;

    const link: PublicLink = {
        id: 'l1', connectionId: 'c', bucket: 'b', key: 'photos/', folder: true, token: 'svpl_abc',
        passwordProtected: false, createdAt: '2026-11-01T10:00:00Z', expiresAt: null, addedCount: 0,
    };
    const el = () => fixture.nativeElement as HTMLElement;
    const open = () => el().querySelector<HTMLAnchorElement>('[data-testid="public-links-open"]');

    function render(target: string): void {
        environment.target = target;
        const api = spyObj<PublicLinkApiService>('PublicLinkApiService', ['list', 'revoke']);
        api.list.mockReturnValue(of([link]));
        clipboard = { copy: vi.fn(() => Promise.resolve()) };
        TestBed.configureTestingModule({
            declarations: [PublicLinksComponent],
            imports: [TableModule, RouterLink],
            providers: [
                provideRouter([]),
                { provide: PublicLinkApiService, useValue: api },
                { provide: ClipboardService, useValue: clipboard },
                { provide: AppMessagesService, useValue: spyObj<AppMessagesService>('AppMessagesService', ['showError', 'showInfo']) },
                { provide: ServerFeatures, useValue: { shown: () => true } },
            ],
            schemas: [NO_ERRORS_SCHEMA],
        });
        fixture = TestBed.createComponent(PublicLinksComponent);
        fixture.detectChanges();
    }

    afterEach(() => {
        environment.target = originalTarget;
    });

    it('opens a link on the web app in a new tab on web', () => {
        render('web');
        expect(open().getAttribute('target')).toBe('_blank');
        expect(open().href).toBe(`${window.location.origin}/p/svpl_abc`);
    });

    for (const target of ['extension', 'desktop']) {
        it(`opens a link on its own page, in the same tab, in the ${target} build`, async () => {
            render(target);
            const navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);

            expect(open().getAttribute('target')).toBeNull();
            open().click();
            await fixture.whenStable();

            expect(String(navigate.mock.calls[0][0])).toBe('/p/svpl_abc');
        });

        it(`still copies the web address in the ${target} build, since others open it`, () => {
            render(target);
            fixture.componentInstance.copy(link);
            expect(clipboard.copy.mock.calls[0][0]).toMatch(/^https?:\/\/[^/]+\/p\/svpl_abc$/);
            expect(clipboard.copy.mock.calls[0][0]).not.toContain('chrome-extension:');
        });
    }
});
