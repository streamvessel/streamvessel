import { environment } from '../../environments/environment';
import { InvalidServerAddress, normalizeServerAddress, ServerAddressService } from './server-address.service';
import { backendBase, backendOrigin, onDefaultServer, useChosenServer } from './backend-url';
import { spyObj } from '../../testing/spy-obj';
import type { KeyValueStorage } from './runtime/key-value-storage';

describe('normalizeServerAddress', () => {

    it('keeps only the origin', () => {
        expect(normalizeServerAddress(' https://sv.example.com/be/api?x=1 ')).toBe('https://sv.example.com');
    });

    it('assumes https when no scheme is typed', () => {
        expect(normalizeServerAddress('sv.example.com:8443')).toBe('https://sv.example.com:8443');
    });

    it('accepts plain http to this computer or a private address', () => {
        expect(normalizeServerAddress('http://localhost:8080')).toBe('http://localhost:8080');
        expect(normalizeServerAddress('http://192.168.1.10:8080')).toBe('http://192.168.1.10:8080');
    });

    ([
        ['plain http to a public name', 'http://sv.example.com'],
        ['plain http to a name that only looks private', 'http://10.0.0.5.nip.io'],
        ['another scheme', 'ftp://sv.example.com'],
        ['credentials in the address', 'https://me:secret@sv.example.com'],
        ['something that is not an address', 'https://'],
    ] as const).forEach(([what, input]) => {
        it(`refuses ${what}`, () => {
            expect(() => normalizeServerAddress(input)).toThrowError(InvalidServerAddress);
        });
    });
});

describe('ServerAddressService', () => {

    let original: {
        target: string;
        backEndUrl: string;
    };
    let storage: any;

    beforeEach(() => {
        original = { target: environment.target, backEndUrl: environment.backEndUrl };
        environment.target = 'extension';
        environment.backEndUrl = 'https://app.example.com';
        useChosenServer('');
        storage = spyObj<KeyValueStorage>('KeyValueStorage', ['get', 'set', 'remove']);
        storage.get.mockReturnValue(Promise.resolve(undefined));
        storage.set.mockReturnValue(Promise.resolve());
        storage.remove.mockReturnValue(Promise.resolve());
    });

    afterEach(() => {
        environment.target = original.target;
        environment.backEndUrl = original.backEndUrl;
        useChosenServer('');
    });

    it('uses the build\'s server when nothing is stored', async () => {
        const service = new ServerAddressService(storage);
        await service.hydrate();

        expect(service.current).toBe('https://app.example.com');
        expect(onDefaultServer()).toBe(true);
    });

    it('uses the stored server from startup on', async () => {
        storage.get.mockReturnValue(Promise.resolve('https://sv.example.com'));

        await new ServerAddressService(storage).hydrate();

        expect(backendBase()).toBe('https://sv.example.com/be');
    });

    it('falls back to the build\'s server when the stored value is no longer valid', async () => {
        storage.get.mockReturnValue(Promise.resolve('http://sv.example.com'));

        await new ServerAddressService(storage).hydrate();

        expect(backendOrigin()).toBe('https://app.example.com');
    });

    it('reads storage once however many startup steps wait on it', async () => {
        const service = new ServerAddressService(storage);

        await Promise.all([service.hydrate(), service.hydrate()]);

        expect(storage.get).toHaveBeenCalledTimes(1);
    });

    it('stores and starts using a saved address at once', async () => {
        const service = new ServerAddressService(storage);

        const kept = await service.save('sv.example.com/anything');

        expect(kept).toBe('https://sv.example.com');
        expect(storage.set).toHaveBeenCalledWith('server_address', 'https://sv.example.com');
        expect(service.current).toBe('https://sv.example.com');
    });

    it('stores nothing for the build\'s own server, so it stays the default', async () => {
        const service = new ServerAddressService(storage);
        await service.save('https://sv.example.com');

        await service.save('app.example.com');

        expect(storage.remove).toHaveBeenCalledWith('server_address');
        expect(onDefaultServer()).toBe(true);
    });

    it('goes back to the build\'s server', async () => {
        const service = new ServerAddressService(storage);
        await service.save('https://sv.example.com');

        await service.useDefault();

        expect(storage.remove).toHaveBeenCalledWith('server_address');
        expect(service.current).toBe('https://app.example.com');
    });

    it('stores nothing it refuses', async () => {
        await expect(new ServerAddressService(storage).save('http://sv.example.com')).rejects.toThrowError(InvalidServerAddress);
        expect(storage.set).not.toHaveBeenCalled();
    });

    it('reads nothing on web', async () => {
        environment.target = 'web';

        await new ServerAddressService(storage).hydrate();

        expect(storage.get).not.toHaveBeenCalled();
    });
});
