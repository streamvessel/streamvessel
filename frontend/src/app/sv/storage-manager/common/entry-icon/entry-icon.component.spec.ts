import { ComponentFixture, TestBed } from '@angular/core/testing';
import { EntryIconComponent } from './entry-icon.component';

describe('EntryIconComponent', () => {
    let fixture: ComponentFixture<EntryIconComponent>;
    let component: EntryIconComponent;

    beforeEach(async () => {
        await TestBed.configureTestingModule({
            declarations: [EntryIconComponent],
        }).compileComponents();
        fixture = TestBed.createComponent(EntryIconComponent);
        component = fixture.componentInstance;
    });

    function render(isFolder: boolean, name: string, isBucket = false): HTMLElement {
        component.isFolder = isFolder;
        component.isBucket = isBucket;
        component.name = name;
        fixture.detectChanges();
        return fixture.nativeElement as HTMLElement;
    }

    it('renders the two-tone svg folder and no font glyph for a folder', () => {
        const el = render(true, 'invoices');

        expect(el.querySelector('svg[data-testid="folder-icon"] .tone-back')).toBeTruthy();
        expect(el.querySelector('svg[data-testid="folder-icon"] .tone-front')).toBeTruthy();
        expect(el.querySelector('i')).toBeNull();
    });

    it('renders the bucket, not the folder, for a bucket', () => {
        const el = render(true, 'photos', true);

        expect(el.querySelector('svg[data-testid="bucket-icon"]')).toBeTruthy();
        expect(el.querySelector('svg[data-testid="folder-icon"]')).toBeNull();
        expect(el.querySelector('i')).toBeNull();
    });

    it('renders the mapped font glyph and no svg for a file', () => {
        const el = render(false, 'q3-report.pdf');

        expect(el.querySelector('svg')).toBeNull();
        expect(el.querySelector('i.pi.pi-file-pdf.text-red-600')).toBeTruthy();
    });

    it('takes the basename when handed a full key', () => {
        const el = render(false, 'deep/nested/path/clip.mp4');

        expect(el.querySelector('i.pi.pi-video.text-indigo-600')).toBeTruthy();
    });
});
