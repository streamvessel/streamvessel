import type { MockedObject } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { DynamicDialogRef } from 'primeng/dynamicdialog';
import { CreateLogAgentComponent } from './create-log-agent.component';
import { LogAgentService } from '../../service/log-agents/log-agent.service';
import { CreatedLogAgent } from '../../service/dto/LogAgent';
import { S3BackendConnectionService } from '../../../storage-manager/connectors/s3/backend/s3-backend-connection.service';
import { ConnectorRegistry } from '../../../storage-manager/connectors/connector-registry.service';
import { Connector } from '../../../storage-manager/connectors/connector';
import { S3Connection } from '../../../storage-manager/service/dto/S3Connection';
import { McpPlacesComponent } from '../mcp/mcp-places.component';
import { spyObj } from '../../../../../testing/spy-obj';

describe('CreateLogAgentComponent', () => {

    const created = {
        agent: { id: 'ag1', clientId: 'sva_1', name: 'web', connectionId: 'c1', bucket: 'logs', prefix: '', folder: 'ag1/' },
        clientId: 'sva_1',
        clientSecret: 'svas_x'
    } as CreatedLogAgent;

    let fixture: ComponentFixture<CreateLogAgentComponent>;
    let component: CreateLogAgentComponent;
    let place: McpPlacesComponent;
    let ref: MockedObject<DynamicDialogRef>;
    let agents: MockedObject<LogAgentService>;
    let connector: MockedObject<Pick<Connector, 'list' | 'listRoots'>>;
    let connections: MockedObject<S3BackendConnectionService>;

    const owned = { connectionId: 'c1', connectionName: 'Prod', owned: true, permission: 'FULL' } as S3Connection;
    const shared = {
        connectionId: 'c2', connectionName: 'Team', owned: false, ownerEmail: 'ann@example.com', permission: 'FULL'
    } as S3Connection;

    function el(testId: string): HTMLElement | null {
        return fixture.nativeElement.querySelector(`[data-testid="${testId}"]`);
    }

    beforeEach(async () => {
        ref = spyObj<DynamicDialogRef<any>>('DynamicDialogRef', ['close']);
        agents = spyObj<LogAgentService>('LogAgentService', ['create']);
        agents.create.mockReturnValue(of(created));
        connections = spyObj<S3BackendConnectionService>('S3BackendConnectionService', ['getConnections']);
        connections.getConnections.mockReturnValue(of([owned, shared]));
        connector = spyObj<Connector>('Connector', ['list', 'listRoots']);
        connector.list.mockReturnValue(of([]));
        connector.listRoots.mockReturnValue(of(['logs', 'media']));

        await TestBed.configureTestingModule({
            imports: [CreateLogAgentComponent],
            providers: [
                { provide: DynamicDialogRef, useValue: ref },
                { provide: LogAgentService, useValue: agents },
                { provide: S3BackendConnectionService, useValue: connections },
                { provide: ConnectorRegistry, useValue: { for: () => connector } }
            ]
        }).compileComponents();

        fixture = TestBed.createComponent(CreateLogAgentComponent);
        component = fixture.componentInstance;
        fixture.detectChanges();
        place = component.placeField;
    });

    // An agent writes to one folder, so there is no "All connections" to pick.
    it('asks for one place, without the reach choice or more rows', () => {
        expect(place.isScoped).toBe(true);
        expect(place.places.length).toBe(1);
        expect(el('mcp-reach')).toBeNull();
        expect(el('mcp-scope-add')).toBeNull();
        expect(el('mcp-scope-remove')).toBeNull();
        place.addPlace();
        expect(place.places.length).toBe(1);
    });

    // The server takes an agent on an owned connection only; a shared one would be refused.
    it('offers only connections the user owns', () => {
        expect(place.connectionOptions.map(option => option.value)).toEqual(['c1']);
        // The one connection fills the row on its own.
        expect(place.places.at(0).value.connectionId).toBe('c1');
    });

    it('requires a bucket', () => {
        component.form.patchValue({ name: 'web' });
        component.submit();
        fixture.detectChanges();

        expect(agents.create).not.toHaveBeenCalled();
        expect(el('mcp-scope-error')?.textContent).toContain('Choose a bucket.');
    });

    it('requires a name', () => {
        place.places.at(0).patchValue({ bucket: 'logs' });
        component.submit();
        expect(agents.create).not.toHaveBeenCalled();
    });

    it('creates the agent at the place, with the folder as the server stores it', () => {
        component.form.patchValue({ name: '  web  ' });
        place.places.at(0).patchValue({ bucket: 'logs', keyPrefix: '/agents' });
        component.submit();

        expect(agents.create).toHaveBeenCalledTimes(1);

        expect(agents.create).toHaveBeenCalledWith({
            name: 'web', connectionId: 'c1', bucket: 'logs', prefix: 'agents/'
        });
        expect(ref.close).toHaveBeenCalledTimes(1);
        expect(ref.close).toHaveBeenCalledWith(created);
    });

    it('leaves the prefix out for the bucket root', () => {
        component.form.patchValue({ name: 'web' });
        place.places.at(0).patchValue({ bucket: 'logs' });
        component.submit();
        expect(vi.mocked(agents.create).mock.lastCall[0]).toEqual({ name: 'web', connectionId: 'c1', bucket: 'logs' });
    });

    // The server refuses a place outside the connection's bucket path, and an empty folder is the
    // bucket root.
    describe('on a connection scoped to a bucket path', () => {
        beforeEach(() => {
            connections.getConnections.mockReturnValue(of([{ ...owned, bucketPath: 'logs/team' }]));
            fixture = TestBed.createComponent(CreateLogAgentComponent);
            component = fixture.componentInstance;
            fixture.detectChanges();
            place = component.placeField;
        });

        it('starts the place at the scope root', () => {
            expect(place.places.at(0).value).toEqual({ connectionId: 'c1', bucket: 'logs', keyPrefix: 'team/' });
        });

        it('creates the agent inside the scope', () => {
            component.form.patchValue({ name: 'web' });
            place.places.at(0).patchValue({ keyPrefix: 'team/agents' });
            component.submit();
            expect(agents.create).toHaveBeenCalledTimes(1);
            expect(agents.create).toHaveBeenCalledWith({ name: 'web', connectionId: 'c1', bucket: 'logs', prefix: 'team/agents/' });
        });

        it('refuses a folder outside the scope, and says why', () => {
            component.form.patchValue({ name: 'web' });
            place.places.at(0).patchValue({ keyPrefix: '' });
            component.submit();
            fixture.detectChanges();
            expect(agents.create).not.toHaveBeenCalled();
            expect(el('mcp-scope-error')?.textContent).toContain('limited to one bucket path');
        });
    });

    it('stays open and says so when the create fails', () => {
        agents.create.mockReturnValue(throwError(() => ({ status: 500 })));
        component.form.patchValue({ name: 'web' });
        place.places.at(0).patchValue({ bucket: 'logs' });
        component.submit();
        fixture.detectChanges();

        expect(ref.close).not.toHaveBeenCalled();
        expect(component.submitting).toBe(false);
        expect(el('log-agent-create-error')).not.toBeNull();
    });
});
