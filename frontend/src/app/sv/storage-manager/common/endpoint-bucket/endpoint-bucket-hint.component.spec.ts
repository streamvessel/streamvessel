import { ComponentFixture, TestBed } from '@angular/core/testing';
import { EndpointBucketHintComponent } from './endpoint-bucket-hint.component';
import { MessageModule } from 'primeng/message';
import { ButtonModule } from 'primeng/button';

describe('EndpointBucketHintComponent', () => {
    let fixture: ComponentFixture<EndpointBucketHintComponent>;
    let component: EndpointBucketHintComponent;

    beforeEach(async () => {
        await TestBed.configureTestingModule({
            declarations: [EndpointBucketHintComponent],
            imports: [MessageModule, ButtonModule],
        }).compileComponents();
        fixture = TestBed.createComponent(EndpointBucketHintComponent);
        component = fixture.componentInstance;
        component.detection = { correctedEndpoint: 'https://nyc3.digitaloceanspaces.com', extractedBucket: 'mybucket', style: 'virtual' };
    });

    it('renders the empty-bucketPath copy when no existing bucketPath', () => {
        component.existingBucketPath = '';
        fixture.detectChanges();
        const text = fixture.nativeElement.textContent as string;
        expect(text).toContain('mybucket');
        expect(text).toContain('Move to Bucket / path');
    });

    it('renders the conflict copy when existingBucketPath differs', () => {
        component.existingBucketPath = 'otherbucket';
        fixture.detectChanges();
        const text = fixture.nativeElement.textContent as string;
        expect(text).toContain('mybucket');
        expect(text).toContain('otherbucket');
    });

    it('emits accept when Apply is clicked', () => {
        const onAccept = vi.fn();
        component.accept.subscribe(onAccept);
        component.existingBucketPath = '';
        fixture.detectChanges();
        const applyBtn: HTMLButtonElement = fixture.nativeElement.querySelector('[data-testid="endpoint-bucket-hint-apply"]');
        expect(applyBtn).toBeTruthy();
        applyBtn.click();
        expect(onAccept).toHaveBeenCalled();
    });

    it('emits dismiss when × is clicked', () => {
        const onDismiss = vi.fn();
        component.dismiss.subscribe(onDismiss);
        fixture.detectChanges();
        const dismissBtn: HTMLButtonElement = fixture.nativeElement.querySelector('[data-testid="endpoint-bucket-hint-dismiss"]');
        expect(dismissBtn).toBeTruthy();
        dismissBtn.click();
        expect(onDismiss).toHaveBeenCalled();
    });

    it('renders role=status and aria-live=polite', () => {
        fixture.detectChanges();
        const root: HTMLElement = fixture.nativeElement.querySelector('[data-testid="endpoint-bucket-hint"]');
        expect(root.getAttribute('role')).toBe('status');
        expect(root.getAttribute('aria-live')).toBe('polite');
    });
});
