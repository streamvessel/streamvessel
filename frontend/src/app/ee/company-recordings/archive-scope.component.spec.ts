import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import type { ArchiveScope } from '../../extension-points/company-recordings';
import { ArchiveScopeComponent } from './archive-scope.component';

describe('ArchiveScopeComponent', () => {
    let fixture: ComponentFixture<ArchiveScopeComponent>;

    async function render(scope: ArchiveScope): Promise<void> {
        TestBed.configureTestingModule({ imports: [ArchiveScopeComponent, NoopAnimationsModule] });
        fixture = TestBed.createComponent(ArchiveScopeComponent);
        fixture.componentRef.setInput('scope', scope);
        fixture.detectChanges();
        await fixture.whenStable();
    }

    const picker = (): HTMLElement | null =>
        fixture.nativeElement.querySelector('[data-testid="recordings-archive-users"]');

    it('changes the dialog\'s scope in place, asking for users only when it is not everyone', async () => {
        const scope: ArchiveScope = { everyone: true, userIds: [], users: [{ id: 'u1', email: 'a@acme.io' }] };
        await render(scope);
        expect(picker()).toBeNull();

        fixture.nativeElement.querySelector('#recordingsArchivePick').click();
        fixture.detectChanges();

        expect(scope.everyone).toBe(false);
        expect(picker()).not.toBeNull();
    });
});
