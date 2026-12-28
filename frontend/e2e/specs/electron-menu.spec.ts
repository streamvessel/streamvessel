import { test, expect, resetUserData } from '../fixtures/electron-app';
import { sel } from '../helpers/selectors';

type MenuShape = { label: string; items: { id: string; label: string; accelerator: string | null }[] }[];

test.beforeAll(() => {
    resetUserData();
});

test.afterAll(() => {
    resetUserData();
});

test.describe('Desktop menu bar', () => {
    test('lists the explorer commands with their keys', async ({ electronApp, appPage }) => {
        await appPage.waitForLoadState('domcontentloaded');
        await expect.poll(async () => electronApp.evaluate(({ Menu }) =>
            Menu.getApplicationMenu()?.getMenuItemById('rename')?.accelerator ?? null), { timeout: 15_000 })
            .toBe('F2');

        const menus: MenuShape = await electronApp.evaluate(({ Menu }) =>
            Menu.getApplicationMenu()!.items.map(menu => ({
                // Windows and Linux labels keep their mnemonic, as in '&File'.
                label: menu.label.replace('&', ''),
                items: (menu.submenu?.items ?? []).map(item => ({ id: item.id, label: item.label, accelerator: item.accelerator ?? null })),
            })));
        expect(menus.map(m => m.label)).toEqual(expect.arrayContaining(['File', 'Edit', 'View', 'Help']));
        expect(menus.find(m => m.label === 'Edit')!.items.map(i => i.id)).toEqual(expect.arrayContaining(['cut', 'copy', 'paste']));
        expect.soft(menus.find(m => m.label === 'File')!.items.map(i => i.id))
            .toEqual(expect.arrayContaining(['newConnection', 'upload', 'download']));
        expect.soft(menus.find(m => m.label === 'View')!.items.find(i => i.id === 'refresh')?.accelerator).toBe('Ctrl+R');
        expect.soft(menus.find(m => m.label === 'Help')!.items.map(i => i.label)).toEqual(expect.arrayContaining(['Keyboard shortcuts']));
        expect.soft(menus.find(m => m.label === 'Help')!.items.some(i => i.label.includes('About'))).toBe(true);
    });

    test('a picked command reaches the page', async ({ electronApp, appPage }) => {
        await expect.poll(async () => electronApp.evaluate(({ Menu }) =>
            !!Menu.getApplicationMenu()?.getMenuItemById('rename')), { timeout: 15_000 }).toBe(true);
        await electronApp.evaluate(({ Menu, BrowserWindow }) =>
            Menu.getApplicationMenu()!.getMenuItemById('rename')!.click(undefined, BrowserWindow.getAllWindows()[0]));
        await expect(appPage.getByText('Open a connection first.')).toBeVisible();
    });

    test('greys out the explorer commands while no explorer is open, and never the clipboard', async ({ electronApp, appPage }) => {
        await appPage.waitForLoadState('domcontentloaded');
        const enabled = (id: string) => electronApp.evaluate(({ Menu }, itemId) =>
            Menu.getApplicationMenu()?.getMenuItemById(itemId)?.enabled ?? null, id);
        await expect.poll(() => enabled('rename'), { timeout: 15_000 }).toBe(false);
        expect.soft(await enabled('delete')).toBe(false);
        expect.soft(await enabled('copy')).toBe(true);
        expect.soft(await enabled('paste')).toBe(true);
        expect.soft(await enabled('help')).toBe(true);
    });

    test('New connection opens the connection picker from any screen', async ({ electronApp, appPage }) => {
        await expect.poll(async () => electronApp.evaluate(({ Menu }) =>
            !!Menu.getApplicationMenu()?.getMenuItemById('newConnection')), { timeout: 15_000 }).toBe(true);
        await electronApp.evaluate(({ Menu, BrowserWindow }) =>
            Menu.getApplicationMenu()!.getMenuItemById('newConnection')!.click(undefined, BrowserWindow.getAllWindows()[0]));
        await expect(appPage.locator(sel.addType('s3'))).toBeVisible();
    });
});
