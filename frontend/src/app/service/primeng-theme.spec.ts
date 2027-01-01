import { DARK_SURFACE, LIGHT_PAGE_BACKGROUND } from './primeng-theme';

/**
 * Two places draw the theme's colours without reading the preset, so they copy them: the PDF frame,
 * a sandboxed page that cannot read the app's variables (src/pdf-viewer/viewer.css), and the page's
 * ground before PrimeNG writes its tokens (src/styles.scss). The test target serves both files as
 * they are in the source (`assets` in angular.json, under /spec-page/), and these specs hold their
 * copies to the preset, so retuning a grey without them fails here instead of leaving the PDF
 * viewer or the first paint a shade off.
 */
describe('the theme\'s colours copied outside the preset', () => {
    async function source(path: string): Promise<string> {
        const response = await fetch(`/spec-page/${path}`);
        if (!response.ok) {
            throw new Error(`the test target did not serve ${path}`);
        }
        return response.text();
    }

    /** The body of the top-level rule written as `selector {`, at the start of a line. */
    function ruleBody(css: string, selector: string): string {
        const opening = `\n${selector} {`;
        const start = `\n${css}`.indexOf(opening);
        if (start < 0) {
            throw new Error(`no ${selector} rule`);
        }
        const from = start + opening.length - 1;
        return css.slice(from, css.indexOf('}', from));
    }

    /** The custom properties a rule declares, by name, lower-cased. */
    function declarations(css: string, selector: string): Map<string, string> {
        return new Map([...ruleBody(css, selector).matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)]
            .map(([, name, value]) => [name, value.trim().toLowerCase()]));
    }

    it('the PDF frame\'s dark colours are the dark scheme\'s greys', async () => {
        const dark = declarations(await source('pdf-viewer/viewer.css'), ':root.dark');
        // Each of the frame's roles and the step the app draws the same role with.
        const steps: Record<string, keyof typeof DARK_SURFACE> = {
            '--fg': 100,
            '--ground': 950,
            '--bar': 900,
            '--surface': 900,
            '--line': 600,
            '--hairline': 700,
            '--pressed': 700,
            '--control': 800,
            '--hover': 800,
            '--muted': 400,
            '--secondary': 200,
            '--strong': 50,
        };
        for (const [name, step] of Object.entries(steps)) {
            expect(dark.get(name), `${name}, surface ${step}`).toBe(DARK_SURFACE[step]);
        }
    });

    it('the Office frame\'s colours are the PDF frame\'s, in both schemes', async () => {
        const pdf = await source('pdf-viewer/viewer.css');
        const office = await source('office-viewer/viewer.css');
        for (const selector of [':root', ':root.dark']) {
            const theirs = declarations(pdf, selector);
            for (const [name, value] of declarations(office, selector)) {
                expect(value, `${selector} ${name}`).toBe(theirs.get(name));
            }
        }
    });

    it('the page\'s first-paint ground is the preset\'s page in each scheme', async () => {
        const styles = await source('styles.scss');
        const fallback = (selector: string) =>
            /var\(--p-page-background,\s*(#[0-9a-f]+)\)/i.exec(ruleBody(styles, selector))?.[1].toLowerCase();
        expect(fallback('html'), 'html').toBe(LIGHT_PAGE_BACKGROUND);
        expect(fallback('html.sv-dark-mode'), 'html.sv-dark-mode').toBe(DARK_SURFACE[950]);
    });

    it('the first paint\'s bar is the preset\'s card in each scheme', async () => {
        const styles = await source('styles.scss');
        const fallback = (selector: string) =>
            /var\(--p-content-background,\s*(#[0-9a-f]+)\)/i.exec(ruleBody(styles, selector))?.[1].toLowerCase();
        expect(fallback('.sv-app-shell'), '.sv-app-shell').toBe('#ffffff');
        expect(fallback('html.sv-dark-mode .sv-app-shell'), 'html.sv-dark-mode .sv-app-shell').toBe(DARK_SURFACE[900]);
    });
});
