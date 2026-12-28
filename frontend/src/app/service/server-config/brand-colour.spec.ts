import { AA_CONTRAST, contrastRatio, CONTROL_CONTRAST, DARK_CARD, primaryTheme } from './brand-colour';

describe('brand colour', () => {

    it('measures contrast as WCAG does', () => {
        expect(contrastRatio('#ffffff', '#000000')).toBeCloseTo(21, 5);
        expect(contrastRatio('#000', '#fff')).toBeCloseTo(21, 5);
        expect(contrastRatio('#777777', '#777777')).toBeCloseTo(1, 5);
        expect(contrastRatio('#ffffff', '#767676')).toBeGreaterThanOrEqual(AA_CONTRAST);
    });

    it('keeps the usual steps for a colour that reads in both schemes', () => {
        const theme = primaryTheme('#1a73e8')!;

        expect(theme.shades['500'].toLowerCase()).toBe('#1a73e8');
        expect(theme.light.color).toBe('600');
        expect(theme.dark.color).toBe('400');
    });

    it('takes a darker step under white text where the usual one falls short (orange)', () => {
        const theme = primaryTheme('#ff6600')!;

        expect(contrastRatio('#ffffff', theme.shades['600'])).toBeLessThan(AA_CONTRAST);
        expect(theme.light).toEqual({ color: '700', hoverColor: '800', activeColor: '900' });
        expect(theme.dark.color).toBe('400');
    });

    it('takes a lighter step on the dark card where the usual one falls short (purple)', () => {
        const theme = primaryTheme('#6a1b9a')!;

        expect(contrastRatio(theme.shades['400'], DARK_CARD)).toBeLessThan(AA_CONTRAST);
        expect(theme.dark).toEqual({ color: '300', hoverColor: '200', activeColor: '100' });
        expect(theme.light.color).toBe('600');
    });

    it('fills dark-scheme controls with a step white text reads on, deeper on hover and press', () => {
        for (const hex of ['#1a73e8', '#ff6600', '#6a1b9a', '#06c']) {
            const { shades, darkFill } = primaryTheme(hex)!;
            const steps = Object.keys(shades);
            const step = (colour: string) => steps.indexOf(steps.find(s => shades[s] === colour)!);

            expect(contrastRatio('#ffffff', darkFill.background), hex).toBeGreaterThanOrEqual(AA_CONTRAST);
            expect(step(darkFill.hoverBackground), hex).toBe(step(darkFill.background) + 1);
            expect(step(darkFill.activeBackground), hex).toBe(step(darkFill.background) + 2);
        }
    });

    it('fills with the lightest such step that also stands out from the dark card', () => {
        const { shades, darkFill } = primaryTheme('#1a73e8')!;
        const usable = (colour: string) =>
            contrastRatio('#ffffff', colour) >= AA_CONTRAST && contrastRatio(colour, DARK_CARD) >= CONTROL_CONTRAST;

        expect(usable(darkFill.background)).toBe(true);
        const lighter = ['500', '600', '700', '800'].map(step => shades[step]);
        expect(lighter.slice(0, lighter.indexOf(darkFill.background)).some(usable)).toBe(false);
    });

    it('gives the dark scheme\'s primary as hex, for Monaco\'s selection', () => {
        const theme = primaryTheme('#ff6600')!;

        expect(theme.darkPrimary).toBe(theme.shades[theme.dark.color]);
        expect(theme.darkPrimary).toMatch(/^#[0-9a-f]{6}$/i);
    });

    it('refuses a colour no step makes readable', () => {
        expect(primaryTheme('#ffeb3b')).toBeNull();
        expect(primaryTheme('#ffffff')).toBeNull();
    });

    it('reads three-digit hex', () => {
        expect(primaryTheme('#06c')).not.toBeNull();
    });
});
