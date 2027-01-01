// First: it must run before @ag-ui/core makes its schemas (zod-jitless.ts).
import './zod-jitless';
import { NgModule, NgZone } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { AutoCompleteModule } from 'primeng/autocomplete';
import { ButtonModule } from 'primeng/button';
import { CheckboxModule } from 'primeng/checkbox';
import { InputTextModule } from 'primeng/inputtext';
import { PasswordModule } from 'primeng/password';
import { SelectModule } from 'primeng/select';
import { TagModule } from 'primeng/tag';
import { TooltipModule } from 'primeng/tooltip';
import { TextFieldModule } from '@angular/cdk/text-field';
import { OldVersionDaysModule } from '../versioning-requests/old-version-days.component';
import { backendBase } from '../../../service/backend-url';
import { usesClientToken } from '../../../service/client-token';
import { AssistantApiService } from './api/assistant-api.service';
import { AssistantAgent, AssistantSession } from './assistant-agent';
import { AssistantContextService } from './assistant-context.service';
import { AssistantPanelComponent } from './assistant-panel.component';
import { AssistantReasoningComponent } from './assistant-reasoning.component';
import { AssistantPanelState } from './assistant-panel-state.service';
import { AssistantChatComponent } from './chat/assistant-chat.component';
import { AssistantChat } from './chat/assistant-chat.service';
import { ConfirmChangeCardComponent } from './confirm-change/confirm-change-card.component';
import { ConfirmChangeOffersComponent } from './confirm-change/confirm-change-offers.component';
import { CardTextComponent } from './confirm-change/card-text.component';
import { SafeMarkdownComponent } from './safe-markdown.component';
import { AssistantSettingsComponent } from './settings/assistant-settings.component';
import { ToolCallRowComponent } from './tool-call-row.component';
import { ClientTokenAssistantSession } from './client-token-assistant-session';
import { WebAssistantSession } from './web-assistant-session';
import { AssistantPlaces } from './places/assistant-places.service';
import { PlaceLinksComponent } from './places/place-links.component';
import { ResizeEdgeDirective } from '../resize-edge.directive';

export const ASSISTANT_AGENT_PATH = '/api/assistant/agent';

export function assistantAgent(zone: NgZone, session: AssistantSession, context: AssistantContextService,
                               state: AssistantPanelState): AssistantAgent {
    return new AssistantAgent(zone, session, { url: backendBase() + ASSISTANT_AGENT_PATH }, () => {
        const explorer = context.runView();
        return explorer ? { aiServiceId: state.aiServiceForRun(), explorer } : null;
    });
}

@NgModule({
    declarations: [
        AssistantPanelComponent,
        AssistantChatComponent,
        AssistantReasoningComponent,
        AssistantSettingsComponent,
        SafeMarkdownComponent,
        ToolCallRowComponent,
        ConfirmChangeCardComponent,
        ConfirmChangeOffersComponent,
        CardTextComponent,
        PlaceLinksComponent,
    ],
    imports: [
        CommonModule, FormsModule, AutoCompleteModule, ButtonModule, CheckboxModule, InputTextModule, PasswordModule, SelectModule,
        TagModule, TooltipModule, TextFieldModule, OldVersionDaysModule, ResizeEdgeDirective,
    ],
    providers: [
        { provide: AssistantSession, useClass: usesClientToken() ? ClientTokenAssistantSession : WebAssistantSession },
        AssistantApiService,
        AssistantPanelState,
        AssistantContextService,
        {
            provide: AssistantAgent, useFactory: assistantAgent,
            deps: [NgZone, AssistantSession, AssistantContextService, AssistantPanelState],
        },
        AssistantChat,
        AssistantPlaces,
    ],
})
export class AssistantPanelModule {
    static readonly panel = AssistantPanelComponent;
}
