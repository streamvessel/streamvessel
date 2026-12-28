import { ComponentFixture, TestBed } from '@angular/core/testing';
import { McpTokenListComponent } from './mcp-token-list.component';
import { McpToken } from '../../service/dto/McpToken';

function token(overrides: Partial<McpToken> = {}): McpToken {
    return {
        id: 'a1', name: 'laptop', tokenPrefix: 'svmcp_8Kj2mQxR', scope: 'READ',
        createdAt: '2026-08-01T00:00:00Z', lastUsedAt: null, expiresAt: null, revokedAt: null,
        ...overrides
    };
}

describe('McpTokenListComponent', () => {

    let fixture: ComponentFixture<McpTokenListComponent>;
    let component: McpTokenListComponent;

    beforeEach(async () => {
        await TestBed.configureTestingModule({ imports: [McpTokenListComponent] }).compileComponents();
        fixture = TestBed.createComponent(McpTokenListComponent);
        component = fixture.componentInstance;
    });

    it('renders a row per token', () => {
        component.tokens = [token(), token({ id: 'a2', name: 'ci' })];
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelectorAll('[data-testid="mcp-token-row"]').length).toBe(2);
    });

    // Not "Token": the value is a stored, complete, non-secret fragment, and a credential-shaped
    // label reads as "we store credentials in clear". It is in the details, not the row.
    it('keeps the key prefix and created date in the details, folded', () => {
        component.tokens = [token()];
        fixture.detectChanges();
        const details: HTMLElement = fixture.nativeElement.querySelector('[data-testid="mcp-token-details"]');
        expect(details.hidden).toBe(true);
        expect(details.textContent).toContain('Key prefix');
        expect(details.querySelector('[data-testid="mcp-token-prefix"]')!.textContent).toContain('svmcp_8Kj2mQxR');
        expect(details.textContent).toContain('Created');

        const toggle: HTMLElement = fixture.nativeElement.querySelector('[data-testid="mcp-token-details-toggle"]');
        toggle.click();
        fixture.detectChanges();
        expect(details.hidden).toBe(false);
        expect(toggle.getAttribute('aria-expanded')).toBe('true');
    });

    it('shows an app that signs in with nothing that reads as a secret', () => {
        component.tokens = [token({ id: 'o1', name: 'Claude', tokenPrefix: null, kind: 'OAUTH' })];
        fixture.detectChanges();
        const row: HTMLElement = fixture.nativeElement.querySelector('[data-testid="mcp-token-row"]');
        expect(row.querySelector('[data-testid="mcp-token-kind"]')!.textContent!.trim()).toBe('Signs in');
        expect(row.querySelector('code')).toBeNull();
        expect(row.querySelector('[data-testid="mcp-token-legacy"]')).toBeNull();
        expect(row.querySelector('[data-testid="mcp-revoke-o1"]')!.textContent).toContain('Disconnect');
    });

    it('titles a single-place key, and an app, by its name, with the place under Reaches', () => {
        component.connectionNames = { c1: 'Prod' };
        component.tokens = [
            token({ name: 'Claude Code — team', scopes: [{ connectionId: 'c1', bucket: 'media', keyPrefix: 'team/' }] }),
            token({ id: 'o1', name: 'Claude', kind: 'OAUTH', tokenPrefix: null, scopes: [{ connectionId: 'c1', bucket: 'media' }] }),
        ];
        fixture.detectChanges();
        const texts = (testid: string) => [...fixture.nativeElement.querySelectorAll(`[data-testid="${testid}"]`)]
            .map((cell: Element) => cell.textContent!.trim());
        expect(texts('mcp-token-title')).toEqual(['Claude Code — team', 'Claude']);
        expect(texts('mcp-token-reach')[0]).toContain('s3://media/team/');
    });

    it('offers to open a place with a bucket, and not a whole connection', () => {
        component.placesOpen = true;
        component.tokens = [token({ scopes: [{ connectionId: 'c1' }, { connectionId: 'c1', bucket: 'media', keyPrefix: 'team/' }] })];
        fixture.detectChanges();
        const links = fixture.nativeElement.querySelectorAll('[data-testid="mcp-token-place-open"]');
        expect(links.length).toBe(1);

        const opened: unknown[] = [];
        component.openPlace.subscribe(place => opened.push(place));
        links[0].click();
        expect(opened).toEqual([{ connectionId: 'c1', bucket: 'media', keyPrefix: 'team/' }]);
    });

    it('emits revoke with the token id', () => {
        component.tokens = [token()];
        fixture.detectChanges();

        const emitted: string[] = [];
        component.revoke.subscribe(id => emitted.push(id));
        fixture.nativeElement.querySelector('[data-testid="mcp-revoke-a1"]').click();

        expect(emitted).toEqual(['a1']);
    });

    it('says "in 1 day" rather than "in 1 days"', () => {
        component.tokens = [token({ expiresAt: new Date(Date.now() + 86_400_000 - 60_000).toISOString() })];
        expect(component.expiresInLabel(component.tokens[0])).toBe('in 1 day');
    });

    it('pluralises beyond a single day', () => {
        component.tokens = [token({ expiresAt: new Date(Date.now() + 3 * 86_400_000).toISOString() })];
        expect(component.expiresInLabel(component.tokens[0])).toBe('in 3 days');
    });

    it('does not offer revoke on an already-revoked token', () => {
        component.tokens = [token({ revokedAt: '2026-08-10T00:00:00Z' })];
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('[data-testid="mcp-revoke-a1"]')).toBeNull();
    });

    it('suppresses "No tokens yet" when the load failed', () => {
        component.tokens = [];
        component.loadFailed = true;
        fixture.detectChanges();

        expect(fixture.nativeElement.querySelector('[data-testid="mcp-token-empty"]')).toBeNull();
    });

    it('highlights only the row matching highlightTokenId', () => {
        component.tokens = [token(), token({ id: 'a2', name: 'ci' })];
        component.highlightTokenId = 'a2';
        fixture.detectChanges();

        const rows = fixture.nativeElement.querySelectorAll('[data-testid="mcp-token-row"]');
        expect(rows[0].classList).not.toContain('mcp-token-row-new');
        expect(rows[1].classList).toContain('mcp-token-row-new');
    });

    it('highlights nothing when highlightTokenId is null', () => {
        component.tokens = [token()];
        component.highlightTokenId = null;
        fixture.detectChanges();

        expect(fixture.nativeElement.querySelector('.mcp-token-row-new')).toBeNull();
    });

    it('shows "No tokens yet" when the load succeeded with zero tokens', () => {
        component.tokens = [];
        component.loadFailed = false;
        fixture.detectChanges();

        expect(fixture.nativeElement.querySelector('[data-testid="mcp-token-empty"]')).not.toBeNull();
    });

    it('shows what each key can do with files', () => {
        component.tokens = [
            token({ id: 'w', scope: null, filePermissions: ['WRITE'] }),
            token({ id: 'o', scope: 'WRITE', filePermissions: ['LIST', 'OPEN', 'WRITE'] }),
            token({ id: 'f', scope: 'FULL', filePermissions: ['LIST', 'OPEN', 'WRITE', 'REPLACE_AND_DELETE'] })
        ];
        fixture.detectChanges();

        const rows = fixture.nativeElement.querySelectorAll('[data-testid="mcp-token-row"]');
        const chips = (row: Element) => Array.from(row.querySelectorAll('[data-testid^="mcp-file-permission-"]'))
            .map(chip => chip.textContent.trim());

        expect(chips(rows[0])).toEqual(['Write files']);
        expect(chips(rows[1])).toEqual(['List files', 'Open files', 'Write files']);
        expect(chips(rows[2])).toEqual(['List files', 'Open files', 'Write files', 'Replace and delete']);
    });

    it('reads the old tier from a backend that sends no permissions', () => {
        component.tokens = [token({ id: 'w', scope: 'WRITE' })];
        fixture.detectChanges();

        const row = fixture.nativeElement.querySelector('[data-testid="mcp-token-row"]');
        expect(row.querySelectorAll('[data-testid^="mcp-file-permission-"]').length).toBe(3);
    });

    it('marks a token that never expires as an old one, not as the rule', () => {
        component.tokens = [token()];
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('[data-testid="mcp-token-legacy"]')?.textContent).toContain('old key');
    });

    it('does not ask to revoke a revoked token that never expired', () => {
        component.tokens = [token({ revokedAt: '2026-08-10T00:00:00Z' })];
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('[data-testid="mcp-token-legacy"]')).toBeNull();
        expect(fixture.nativeElement.querySelector('[data-testid="mcp-token-expires"]').textContent).toContain('never');
    });

    it('says a token without scopes reaches every connection', () => {
        component.tokens = [token()];
        fixture.detectChanges();
        const reach = fixture.nativeElement.querySelector('[data-testid="mcp-token-reach"]');
        expect(reach.textContent.trim()).toBe('All connections');
        // Flagged: a whole-account key is the widest thing on the page.
        expect(reach.querySelector('[data-testid="mcp-token-all-connections"]')).not.toBeNull();
    });

    // "What can this credential reach" is the question the page exists to answer.
    it('lists every place a scoped token reaches, by connection name', () => {
        component.connectionNames = { c1: 'Prod' };
        component.tokens = [token({ scopes: [
                    { connectionId: 'c1' },
                    { connectionId: 'c1', bucket: 'media', keyPrefix: 'team/' }
                ] })];
        fixture.detectChanges();
        const lines = [...fixture.nativeElement.querySelectorAll('[data-testid="mcp-token-reach"] div')]
            .map((line: Element) => line.textContent!.trim());
        expect(lines).toEqual(['Prod — Whole connection', 'Prod — s3://media/team/']);
    });

    it('says a scoped connection is unavailable once it is no longer listed', () => {
        component.connectionNames = {};
        component.tokens = [token({ scopes: [{ connectionId: 'gone', bucket: 'media' }] })];
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('[data-testid="mcp-token-reach"]').textContent)
            .toContain('Unavailable connection — s3://media');
    });

    // Names not loaded (yet, or at all) are not evidence the connection is gone.
    it('uses a neutral name while connection names are unknown', () => {
        component.connectionNames = null;
        component.tokens = [token({ scopes: [{ connectionId: 'c1', bucket: 'media' }] })];
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('[data-testid="mcp-token-reach"]').textContent)
            .toContain('Connection — s3://media');
    });
});
