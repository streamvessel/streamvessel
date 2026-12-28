import { ExplorerCommandsService } from './explorer-commands.service';
import { commandShortcut } from './shortcuts';

describe('ExplorerCommandsService', () => {
    it('runs a command through the attached explorer', () => {
        const hub = new ExplorerCommandsService();
        const runner = vi.fn();
        hub.attach(runner);
        hub.run(commandShortcut('focusPane'), 2);
        expect(runner).toHaveBeenCalledTimes(1);
        expect(runner).toHaveBeenCalledWith(commandShortcut('focusPane'), 2);
    });

    it('reports nothing attached once the explorer detaches', () => {
        const hub = new ExplorerCommandsService();
        const detach = hub.attach(vi.fn());
        detach();
        expect(hub.attached).toBe(false);
    });

    it('keeps a newer explorer attached when an older one detaches late', () => {
        const hub = new ExplorerCommandsService();
        const detachOld = hub.attach(vi.fn());
        const newer = vi.fn();
        hub.attach(newer);
        detachOld();
        hub.run(commandShortcut('help'));
        expect(newer).toHaveBeenCalled();
    });

    it('asks the attached explorer whether a command can run, and stops asking once it detaches', () => {
        const hub = new ExplorerCommandsService();
        const detach = hub.attach(vi.fn(), shortcut => shortcut.action === 'rename' ? 'Select an item first.' : null);
        expect(hub.refusal(commandShortcut('rename'))).toBe('Select an item first.');
        expect(hub.refusal(commandShortcut('paste'))).toBeNull();
        detach();
        expect(hub.refusal(commandShortcut('rename'))).toBeNull();
    });
});
