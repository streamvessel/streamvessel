import { firstValueFrom } from 'rxjs';
import { WebCookieAccessor } from './web-cookie-accessor';

describe('WebCookieAccessor', () => {
    let cookies: WebCookieAccessor;

    beforeEach(() => {
        cookies = new WebCookieAccessor();
    });

    it('get emits null and completes', async () => {
        const value = await firstValueFrom(cookies.get('https://example.test', 'XSRF-TOKEN'));
        expect(value).toBeNull();
    });
});
