import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { PROVIDER_TEMPLATES } from '@stream-vessel/s3-endpoint-kit';
import { ProviderTilesComponent } from './provider-tiles.component';

describe('ProviderTilesComponent', () => {
    let fixture: ComponentFixture<ProviderTilesComponent<string>>;
    let component: ProviderTilesComponent<string>;

    beforeEach(() => {
        TestBed.configureTestingModule({ declarations: [ProviderTilesComponent] });
        fixture = TestBed.createComponent(ProviderTilesComponent);
        component = fixture.componentInstance;
        component.options = PROVIDER_TEMPLATES;
        component.selected = 'aws';
        fixture.detectChanges();
    });

    const tile = (id: string) => fixture.debugElement.query(By.css(`[data-testid="provider-tile-${id}"]`));

    it('marks the selected provider', () => {
        expect(tile('aws').nativeElement.getAttribute('aria-pressed')).toBe('true');
        expect(tile('r2').nativeElement.getAttribute('aria-pressed')).toBe('false');
    });

    it('emits the provider whose tile is clicked', () => {
        const picked: string[] = [];
        component.selectedChange.subscribe(id => picked.push(id));
        tile('r2').nativeElement.click();
        expect(picked).toEqual(['r2']);
    });

    it('names the group as its host asks', () => {
        component.label = 'Where are your buckets?';
        fixture.detectChanges();

        expect(fixture.nativeElement.querySelector('label').textContent).toBe('Where are your buckets?');
        expect(fixture.nativeElement.querySelector('[data-testid="provider-tiles"]').getAttribute('aria-label'))
            .toBe('Where are your buckets?');
    });

    it('offers the options it is handed, whatever kind they are', () => {
        component.options = [{ id: 'nextcloud', label: 'Nextcloud' }];
        fixture.detectChanges();

        expect(tile('nextcloud')).toBeTruthy();
        expect(tile('aws')).toBeNull();
    });
});
