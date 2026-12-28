import { Component, OnDestroy, Renderer2, ChangeDetectionStrategy } from '@angular/core';
import { Observable, Subscription } from 'rxjs';
import { ExtensionUpdateService } from '../../service/extension-update.service';
import { UpdateState } from '../../service/runtime/update-channel';

const BODY_CLASS = 'has-ext-update-banner';

@Component({
    selector: 'app-extension-update-banner',
    templateUrl: './extension-update-banner.component.html',
    styleUrls: ['./extension-update-banner.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class ExtensionUpdateBannerComponent implements OnDestroy {
    state$: Observable<UpdateState | null>;
    private sub: Subscription;

    constructor(private updateService: ExtensionUpdateService, private renderer: Renderer2) {
        this.state$ = this.updateService.updateAvailable$;
        this.sub = this.state$.subscribe(s => {
            if (s) {
                this.renderer.addClass(document.body, BODY_CLASS);
            } else {
                this.renderer.removeClass(document.body, BODY_CLASS);
            }
        });
    }

    ngOnDestroy(): void {
        this.sub.unsubscribe();
        this.renderer.removeClass(document.body, BODY_CLASS);
    }

    apply(): void {
        void this.updateService.applyUpdate();
    }

    dismiss(): void {
        this.updateService.dismissForSession();
    }
}
