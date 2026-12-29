import { NgZone } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom } from 'rxjs';
import { DesktopWebAuthFlow } from './desktop-web-auth-flow';
import { SignInCancelled } from '../web-auth-flow';

describe('DesktopWebAuthFlow', () => {
    const CALLBACK = 'http://127.0.0.1:49152/callback';
    const signIn = { listen: vi.fn(), open: vi.fn(), cancel: vi.fn() };
    let flow: DesktopWebAuthFlow;

    beforeEach(() => {
        vi.resetAllMocks();
        (window as any).electronAPI = { signIn };
        flow = new DesktopWebAuthFlow(TestBed.inject(NgZone));
    });

    afterEach(() => {
        delete (window as any).electronAPI;
    });

    it('takes its callback from the listener the main process starts', async () => {
        signIn.listen.mockResolvedValue(CALLBACK);
        expect(await flow.prepareRedirectUri()).toBe(CALLBACK);
    });

    it('answers with the address the browser came back to', async () => {
        signIn.open.mockResolvedValue(CALLBACK + '?code=x');
        expect(await firstValueFrom(flow.launch('https://sv.example/start', true))).toBe(CALLBACK + '?code=x');
        expect(signIn.open).toHaveBeenCalledWith('https://sv.example/start');
    });

    it('tells a sign-in given up from one that failed', async () => {
        signIn.open.mockResolvedValue(null);
        await expect(firstValueFrom(flow.launch('https://sv.example/start', true))).rejects.toThrowError(SignInCancelled);

        signIn.open.mockRejectedValue(new Error('The sign-in took too long.'));
        await expect(firstValueFrom(flow.launch('https://sv.example/start', true))).rejects.toThrowError(/too long/);
    });

    it('passes a cancel on', () => {
        flow.cancel();
        expect(signIn.cancel).toHaveBeenCalledTimes(1);
    });
});
