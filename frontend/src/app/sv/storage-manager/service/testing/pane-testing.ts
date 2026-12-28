import { AnalyticsService } from '../../../../service/analytics.service';
import { ExplorerPanesService } from '../explorer-panes.service';
import { ExplorerToolbarSlotRegistry } from '../explorer-toolbar-slot-registry.service';
import { ExplorerToolbarSlotService } from '../explorer-toolbar-slot.service';
import { S3StateService } from '../s3-state.service';
import { spyObj } from '../../../../../testing/spy-obj';

// The slot service is pane-scoped, so nothing resolves it for a TestBed that renders
// an explorer view outside a pane. Each such TestBed wires its own.
export const TOOLBAR_SLOT_TEST_PROVIDER = {
    provide: ExplorerToolbarSlotService,
    useFactory: () => new ExplorerToolbarSlotService(new ExplorerToolbarSlotRegistry(), 'pane-under-test'),
};

// Room for several panes, so a spec can drive add() without also having
// to fake the width cap.
export const EXPLORER_PANES_TEST_PROVIDER = {
    provide: ExplorerPanesService,
    useFactory: () => {
        const state = {
            whenReady: () => Promise.resolve(),
            getWorkspace: () => null,
            saveWorkspace: () => { },
        } as unknown as S3StateService;
        const analytics = spyObj<AnalyticsService>('AnalyticsService', ['trackPaneAdded', 'trackPaneRemoved']);
        const panes = new ExplorerPanesService(state, analytics);
        panes.setMaxPanes(4);
        return panes;
    },
};
