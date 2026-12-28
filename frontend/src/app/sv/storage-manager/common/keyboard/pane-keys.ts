import { inject, InjectionToken } from '@angular/core';
import { FeaturesService } from '../../../../service/features.service';

export const PANE_KEYS = new InjectionToken<boolean>('PANE_KEYS', {
    providedIn: 'root',
    factory: () => inject(FeaturesService).isEnabled('PANE_FUNCTION_KEYS'),
});
