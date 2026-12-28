import { environment } from '../../environments/environment';
import { backendBase, backendHostLabel, backendOrigin, backendOriginPattern, defaultBackendOrigin, onDefaultServer, publicServerOrigin, useChosenServer, } from './backend-url';

describe('backendBase', () => {

    let originalTarget: string;

    beforeEach(() => {
        originalTarget = environment.target;
    });

    afterEach(() => {
        environment.target = originalTarget;
    });

    it('should return a relative prefix in web builds', () => {
        environment.target = 'web';

        expect(backendBase()).toBe('/be');
    });

    it('should return an absolute origin in packaged builds', () => {
        environment.target = 'extension';

        expect(backendBase()).toBe(backendOrigin() + '/be');
    });

    it('should re-read the environment on every call', () => {
        environment.target = 'web';
        const web = backendBase();
        environment.target = 'extension';

        expect(backendBase()).not.toBe(web);
    });
});

describe('backend origin helpers', () => {

    let original: {
        target: string;
        backEndUrl: string;
        backEndPort: string;
    };

    beforeEach(() => {
        original = {
            target: environment.target,
            backEndUrl: environment.backEndUrl,
            backEndPort: environment.backEndPort,
        };
        environment.backEndUrl = 'https://app.streamvessel.com';
        environment.backEndPort = '';
    });

    afterEach(() => {
        environment.target = original.target;
        environment.backEndUrl = original.backEndUrl;
        environment.backEndPort = original.backEndPort;
    });

    it('is the configured address alone when no port is set', () => {
        expect(backendOrigin()).toBe('https://app.streamvessel.com');
    });

    it('should build a match pattern from the backend origin', () => {
        expect(backendOriginPattern()).toBe('https://app.streamvessel.com/*');
    });

    it('should expose the bare host as a label', () => {
        expect(backendHostLabel()).toBe('app.streamvessel.com');
    });

    it('should drop a path from the configured backend url', () => {
        environment.backEndUrl = 'https://app.streamvessel.com/some/path';

        expect(backendOriginPattern()).toBe('https://app.streamvessel.com/*');
        expect(backendHostLabel()).toBe('app.streamvessel.com');
    });

    it('carries a configured port into everything derived from the origin', () => {
        environment.backEndUrl = 'http://localhost';
        environment.backEndPort = '8080';
        environment.target = 'extension';

        expect(backendOrigin()).toBe('http://localhost:8080');
        expect(backendBase()).toBe('http://localhost:8080/be');
        expect(backendOriginPattern()).toBe('http://localhost:8080/*');
        expect(backendHostLabel()).toBe('localhost:8080');
    });
});

describe('a server the user chose', () => {

    let original: {
        target: string;
        backEndUrl: string;
    };

    beforeEach(() => {
        original = { target: environment.target, backEndUrl: environment.backEndUrl };
        environment.backEndUrl = 'https://app.example.com';
        useChosenServer('');
    });

    afterEach(() => {
        environment.target = original.target;
        environment.backEndUrl = original.backEndUrl;
        useChosenServer('');
    });

    it('starts on the build\'s server', () => {
        environment.target = 'extension';

        expect(backendOrigin()).toBe('https://app.example.com');
        expect(onDefaultServer()).toBe(true);
    });

    it('reaches the server the user chose instead', () => {
        environment.target = 'desktop';
        useChosenServer('https://sv.example.com');

        expect(backendBase()).toBe('https://sv.example.com/be');
        expect(backendOriginPattern()).toBe('https://sv.example.com/*');
        expect(backendHostLabel()).toBe('sv.example.com');
        expect(defaultBackendOrigin()).toBe('https://app.example.com');
        expect(onDefaultServer()).toBe(false);
    });

    it('never applies a chosen server on web, which stays same-origin', () => {
        environment.target = 'web';
        useChosenServer('https://sv.example.com');

        expect(backendBase()).toBe('/be');
        expect(onDefaultServer()).toBe(true);
    });

    it('is given out as the page\'s own origin on web, and as the server in use elsewhere', () => {
        environment.target = 'web';
        expect(publicServerOrigin()).toBe(window.location.origin);

        environment.target = 'extension';
        expect(publicServerOrigin()).toBe('https://app.example.com');

        useChosenServer('https://sv.example.com');
        expect(publicServerOrigin()).toBe('https://sv.example.com');
    });
});
