import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { of, throwError } from 'rxjs';
import { ShareUploadsComponent } from './share-uploads.component';
import { ConnectionShareService } from '../../connectors/s3/backend/connection-share.service';
import { ConnectionShare, ShareUploads } from '../../service/dto/connection-share';

const NOW = new Date('2026-12-17T12:00:00Z');
const hoursAgo = (hours: number): string => new Date(NOW.getTime() - hours * 3_600_000).toISOString();

const share = (over: Partial<ConnectionShare> = {}): ConnectionShare => ({
    shareId: 's1', connectionId: 'c1', recipientEmail: 'bob@acme.io', bucket: 'media',
    keyPrefix: 'drop/', permission: 'WRITE_ONLY', createdAt: '2026-12-01T10:00:00Z',
    notifiedAt: null, notifyStatus: 'SENT', acceptedAt: '2026-12-01T11:00:00Z', lastUploadAt: null, ...over,
});

describe('ShareUploadsComponent', () => {
    let fixture: ComponentFixture<ShareUploadsComponent>;
    let uploads: ReturnType<typeof vi.fn>;

    const trigger = (): HTMLButtonElement => fixture.nativeElement.querySelector('[data-testid="share-row-uploads"]');
    const inPanel = (testId: string): HTMLElement[] =>
        Array.from(document.body.querySelectorAll(`[data-testid="share-uploads-panel"] [data-testid="${testId}"]`));

    const render = (over: Partial<ConnectionShare> = {}): void => {
        fixture = TestBed.createComponent(ShareUploadsComponent);
        fixture.componentRef.setInput('share', share(over));
        fixture.componentRef.setInput('now', () => NOW);
        fixture.detectChanges();
    };

    const open = async (): Promise<void> => {
        trigger().click();
        fixture.detectChanges();
        await fixture.whenStable();
        fixture.detectChanges();
    };

    beforeEach(async () => {
        uploads = vi.fn();
        await TestBed.configureTestingModule({
            imports: [ShareUploadsComponent, NoopAnimationsModule],
            providers: [{ provide: ConnectionShareService, useValue: { uploads } }],
        }).compileComponents();
    });

    afterEach(() => {
        fixture?.componentInstance.panel?.hide();
        fixture?.destroy();
    });

    it('names when the last file arrived', () => {
        render({ lastUploadAt: hoursAgo(2) });

        expect(trigger().textContent.trim()).toBe('Last upload 2 hours ago');
    });

    it('says nothing has been uploaded before the first file', () => {
        render();

        expect(trigger().textContent.trim()).toBe('No uploads yet');
    });

    it('lists the newest files when opened, below the shared folder, with their size and age', async () => {
        const answer: ShareUploads = {
            lastUploadAt: hoursAgo(1),
            files: [
                { bucket: 'media', key: 'drop/2026/invoice.pdf', size: 2048, uploadedAt: hoursAgo(1) },
                { bucket: 'media', key: 'drop/photo.jpg', size: null, uploadedAt: hoursAgo(26) },
            ],
        };
        uploads.mockReturnValue(of(answer));
        render({ lastUploadAt: hoursAgo(3) });

        await open();

        expect(uploads).toHaveBeenCalledWith('s1');
        const files = inPanel('share-uploads-file');
        expect(files.map(file => file.querySelector('.share-uploads-name')?.textContent.trim()))
            .toEqual(['2026/invoice.pdf', 'photo.jpg']);
        expect(files[0].querySelector('.share-uploads-detail')?.textContent.trim()).toBe('2.05 kB · 1 hour ago');
        expect(files[1].querySelector('.share-uploads-detail')?.textContent.trim()).toBe('yesterday');
        // An upload the person's browser never confirmed is found by this read, and the line follows it.
        expect(trigger().textContent.trim()).toBe('Last upload 1 hour ago');
    });

    it('says so when nothing has arrived', async () => {
        uploads.mockReturnValue(of({ lastUploadAt: null, files: [] }));
        render();

        await open();

        expect(inPanel('share-uploads-empty').length).toBe(1);
    });

    it('offers to try again when the list cannot be read', async () => {
        uploads.mockReturnValueOnce(throwError(() => new Error('offline')));
        render();

        await open();
        expect(inPanel('share-uploads-error').length).toBe(1);

        uploads.mockReturnValue(of({ lastUploadAt: null, files: [] }));
        inPanel('share-uploads-retry')[0].click();
        fixture.detectChanges();

        expect(uploads).toHaveBeenCalledTimes(2);
        expect(inPanel('share-uploads-empty').length).toBe(1);
    });
});
