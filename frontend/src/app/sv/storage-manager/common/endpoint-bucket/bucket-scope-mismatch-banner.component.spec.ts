import { ComponentFixture, TestBed } from '@angular/core/testing';
import { BucketScopeMismatchBannerComponent } from './bucket-scope-mismatch-banner.component';
import { MessageModule } from 'primeng/message';
import { ButtonModule } from 'primeng/button';

describe('BucketScopeMismatchBannerComponent', () => {
    let fixture: ComponentFixture<BucketScopeMismatchBannerComponent>;
    let component: BucketScopeMismatchBannerComponent;

    beforeEach(async () => {
        await TestBed.configureTestingModule({
            declarations: [BucketScopeMismatchBannerComponent],
            imports: [MessageModule, ButtonModule],
        }).compileComponents();
        fixture = TestBed.createComponent(BucketScopeMismatchBannerComponent);
        component = fixture.componentInstance;
        component.detection = { correctedEndpoint: 'https://nyc3.digitaloceanspaces.com', extractedBucket: 'mybucket', style: 'virtual' };
    });

    it('renders the bucket name and the fix action', () => {
        component.existingBucketPath = '';
        fixture.detectChanges();
        const text = fixture.nativeElement.textContent as string;
        expect(text).toContain('mybucket');
        expect(text).toContain('Fix endpoint');
    });

    it('emits accept when the fix action is clicked', () => {
        const onAccept = vi.fn();
        component.accept.subscribe(onAccept);
        fixture.detectChanges();
        const btn: HTMLButtonElement = fixture.nativeElement.querySelector('[data-testid="bucket-scope-mismatch-fix"]');
        expect(btn).toBeTruthy();
        btn.click();
        expect(onAccept).toHaveBeenCalled();
    });

    it('renders role=alert', () => {
        fixture.detectChanges();
        const root: HTMLElement = fixture.nativeElement.querySelector('[data-testid="bucket-scope-mismatch-banner"]');
        expect(root.getAttribute('role')).toBe('alert');
    });
});
