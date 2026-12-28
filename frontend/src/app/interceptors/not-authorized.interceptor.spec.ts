import type { MockedObject } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { NgZone } from '@angular/core';
import { HTTP_INTERCEPTORS, HttpClient, HttpContext } from '@angular/common/http';
import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { NotAuthorizedInterceptor } from './not-authorized.interceptor';
import { AuthService } from '../service/auth.service';
import { environment } from '../../environments/environment';
import { spyObj } from '../../testing/spy-obj';
import { HANDLES_UNAUTHORIZED } from './http-context-tokens';

describe('NotAuthorizedInterceptor', () => {
    let http: HttpClient;
    let controller: HttpTestingController;
    let auth: MockedObject<AuthService>;

    beforeEach(() => {
        auth = spyObj<AuthService>('AuthService', ['login']);
        TestBed.configureTestingModule({
            imports: [HttpClientTestingModule],
            providers: [
                { provide: AuthService, useValue: auth },
                { provide: HTTP_INTERCEPTORS, useClass: NotAuthorizedInterceptor, multi: true },
            ],
        });
        http = TestBed.inject(HttpClient);
        controller = TestBed.inject(HttpTestingController);
    });

    afterEach(() => controller.verify());

    function fail(url: string, status: number) {
        http.get(url).subscribe({ next: () => { }, error: () => { } });
        controller.expectOne(url).flush(null, { status, statusText: 'error' });
    }

    const refuse = (url: string) => fail(url, 401);

    it('sends a web session to sign in when the API refuses it', () => {
        refuse('/be/api/s3/connections');
        expect(auth.login).toHaveBeenCalledTimes(1);
    });

    // The upload and copy queues make their backend calls from outside the zone, and a sign-in
    // started out there would not be drawn.
    it('starts the sign-in inside the zone for a call made from outside it', () => {
        const zone = TestBed.inject(NgZone);
        let inZone: boolean | null = null;
        auth.login.mockImplementation(() => { inZone = NgZone.isInAngularZone(); });

        zone.runOutsideAngular(() => refuse('/be/api/s3/connections'));

        expect(inZone).toBe(true);
    });

    it('leaves a 401 to a caller that answers it itself', () => {
        const url = '/be/api/s3/connections/federated/resolve';
        http.post(url, {}, { context: new HttpContext().set(HANDLES_UNAUTHORIZED, true) })
            .subscribe({ next: () => { }, error: () => { } });
        controller.expectOne(url).flush(null, { status: 401, statusText: 'error' });

        expect(auth.login).not.toHaveBeenCalled();
    });

    it('leaves any other failure alone', () => {
        fail('/be/api/s3/connections', 500);
        expect(auth.login).not.toHaveBeenCalled();
    });

    it('leaves a 401 outside the API alone', () => {
        refuse('/be/auth');
        expect(auth.login).not.toHaveBeenCalled();
    });

    it('does not send a packaged client to sign in', () => {
        const wasTarget = environment.target;
        environment.target = 'extension';
        try {
            refuse('https://app.streamvessel.com/be/api/s3/connections');
        }
        finally {
            environment.target = wasTarget;
        }
        expect(auth.login).not.toHaveBeenCalled();
    });
});
