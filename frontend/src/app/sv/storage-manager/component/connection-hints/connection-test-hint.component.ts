import { Component, EventEmitter, Input, Output, ChangeDetectionStrategy } from '@angular/core';
import { TestFailureHint } from '../../common/test-failure-hint';

@Component({
    selector: 'app-connection-test-hint',
    templateUrl: './connection-test-hint.component.html',
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class ConnectionTestHintComponent {
    @Input() hint: TestFailureHint | null = null;
    @Output() enterBucket = new EventEmitter<void>();
}
