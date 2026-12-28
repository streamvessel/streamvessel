import { CanActivateFn } from '@angular/router';
import { inject } from "@angular/core";
import { RoutingService } from "./routing.service";

export const afterLoginGuard: CanActivateFn = (route, state) => {
    const routingService = inject(RoutingService);
    return routingService.routeAfterLogin$()

};
