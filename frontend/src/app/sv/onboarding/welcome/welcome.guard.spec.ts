import type { Mock, MockedObject } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { Router, UrlTree } from '@angular/router';
import { Observable, of, throwError } from 'rxjs';
import { firstRunGuard, welcomeGuard } from './welcome.guard';
import { OnboardingStateService } from '../../../service/onboarding-state.service';
import { environment } from '../../../../environments/environment';
import { DynamicS3ConnectionService } from '../../storage-manager/service/dynamic-s3-connection.service';
import { ConnectionTypeEnum, S3Connection } from '../../storage-manager/service/dto/S3Connection';
import { spyObj } from '../../../../testing/spy-obj';

const sampleConnection = (overrides: Partial<S3Connection> = {}): S3Connection => ({
    connectionId: 'c1',
    connectionName: 'test',
    accessKey: 'AKIA',
    secretKey: 'secret',
    serviceEndpoint: 'https://s3.amazonaws.com',
    type: ConnectionTypeEnum.local,
    ...overrides
});

import { thisPcConnection } from '../../storage-manager/connectors/disk/disk-enabled';
describe('welcomeGuard', () => {
    let connectionService: MockedObject<DynamicS3ConnectionService>;
    let markSeen: Mock;

    beforeEach(() => {
        connectionService = spyObj<DynamicS3ConnectionService>('DynamicS3ConnectionService', ['listConnections']);
        markSeen = vi.fn().mockResolvedValue(undefined);
        TestBed.configureTestingModule({
            providers: [
                { provide: DynamicS3ConnectionService, useValue: connectionService },
                { provide: OnboardingStateService, useValue: { markWelcomeSeen: markSeen } }
            ]
        });
    });

    const listed = (connections: S3Connection[], accountFailed = false) => connectionService.listConnections.mockReturnValue(of({ connections, accountFailed }));

    const runGuard = (): Observable<boolean | UrlTree> => TestBed.runInInjectionContext(() => welcomeGuard({} as any, {} as any)) as Observable<boolean | UrlTree>;

    it('asks for connections shared with the user, not only their own', () => new Promise<void>(resolve => {
        listed([]);
        runGuard().subscribe(() => {
            expect(connectionService.listConnections).toHaveBeenCalledWith(true);
            resolve();
        });
    }));

    it('returns true when the user has no connections', () => new Promise<void>(resolve => {
        listed([]);
        runGuard().subscribe(result => {
            expect(result).toBe(true);
            expect(markSeen).not.toHaveBeenCalled();
            resolve();
        });
    }));

    it('still welcomes a user whose only connection is This PC', () => new Promise<void>(resolve => {
        listed([thisPcConnection() as unknown as S3Connection]);
        runGuard().subscribe(result => {
            expect(result).toBe(true);
            expect(markSeen).not.toHaveBeenCalled();
            resolve();
        });
    }));

    it('redirects to /s3-connections when the user has one connection', () => new Promise<void>(resolve => {
        listed([sampleConnection()]);
        runGuard().subscribe(result => {
            expect(result).toBeInstanceOf(UrlTree);
            const router = TestBed.inject(Router);
            expect(router.serializeUrl(result as UrlTree)).toBe('/s3-connections');
            // So the app's home stops sending them here (firstRunGuard).
            expect(markSeen).toHaveBeenCalled();
            resolve();
        });
    }));

    it('redirects to /s3-connections when the user has multiple connections', () => new Promise<void>(resolve => {
        listed([
            sampleConnection({ connectionId: 'a' }),
            sampleConnection({ connectionId: 'b' })
        ]);
        runGuard().subscribe(result => {
            expect(result).toBeInstanceOf(UrlTree);
            resolve();
        });
    }));

    // Only a signed-in client past the terms ever asks the account, so a failure to read it
    // is proof this is not a first run — whatever this device happens to hold.
    it('does not greet a user whose account could not be read', () => new Promise<void>(resolve => {
        listed([], true);
        runGuard().subscribe(result => {
            expect(result).toBeInstanceOf(UrlTree);
            expect(markSeen).not.toHaveBeenCalled();
            const router = TestBed.inject(Router);
            expect(router.serializeUrl(result as UrlTree)).toBe('/s3-connections');
            resolve();
        });
    }));

    it('returns true (fail-open) when the listing errors', () => new Promise<void>(resolve => {
        connectionService.listConnections.mockReturnValue(throwError(() => new Error('network')));
        runGuard().subscribe({
            next: (result) => {
                expect(result).toBe(true);
                resolve();
            },
            error: () => {
                throw new Error('guard should not propagate the error');
                resolve();
            }
        });
    }));
});

describe('firstRunGuard', () => {
    let onboarding: MockedObject<OnboardingStateService>;
    let originalTarget: string;

    beforeEach(() => {
        originalTarget = environment.target;
        environment.target = 'extension';
        onboarding = spyObj<OnboardingStateService>('OnboardingStateService', ['isWelcomeSeen']);
        onboarding.isWelcomeSeen.mockResolvedValue(false);
        TestBed.configureTestingModule({
            providers: [{ provide: OnboardingStateService, useValue: onboarding }]
        });
    });

    afterEach(() => environment.target = originalTarget);

    /** `true`, or the URL it redirects to. */
    const runGuard = async (): Promise<boolean | string> => {
        const result = await (TestBed.runInInjectionContext(() => firstRunGuard({} as any, {} as any)) as Promise<boolean | UrlTree>);
        return result instanceof UrlTree ? TestBed.inject(Router).serializeUrl(result) : result;
    };

    it('opens the welcome page again while it is unseen', async () => {
        expect(await runGuard()).toBe('/welcome');
    });

    it('lets home through once the page has been seen', async () => {
        onboarding.isWelcomeSeen.mockResolvedValue(true);

        expect(await runGuard()).toBe(true);
    });

    it('never redirects in a build that does not open the page on its own', async () => {
        environment.target = 'web';

        expect(await runGuard()).toBe(true);
        expect(onboarding.isWelcomeSeen).not.toHaveBeenCalled();
    });
});
