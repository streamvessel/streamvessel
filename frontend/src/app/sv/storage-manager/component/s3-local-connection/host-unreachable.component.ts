import { Component, EventEmitter, Input, Output, ChangeDetectionStrategy } from '@angular/core';
import { HostUnreachable } from '../../common/host-unreachable';

@Component({
    selector: 'app-host-unreachable',
    templateUrl: './host-unreachable.component.html',
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class HostUnreachableComponent {
    @Input() state: HostUnreachable;
    @Output() tryPathStyle = new EventEmitter<void>();

    open(): void {
        window.open(this.state.url, '_blank', 'noopener,noreferrer');
    }
}
