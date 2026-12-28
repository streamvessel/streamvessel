import { Injectable, TemplateRef } from '@angular/core';
import { BehaviorSubject, Observable } from 'rxjs';
import type { ActionTarget } from '../common/keyboard/action-target';

@Injectable()
export class ExplorerToolbarSlotRegistry {

    private readonly byPane = new Map<string, BehaviorSubject<TemplateRef<void> | null>>();
    private readonly selectionCountByPane = new Map<string, BehaviorSubject<number>>();

    private readonly targets = new Map<string, ActionTarget>();

    setActionTarget(paneId: string, target: ActionTarget): void {
        this.targets.set(paneId, target);
    }

    /** Leaves alone a target another view has registered for the pane since. */
    clearActionTarget(paneId: string, target: ActionTarget): void {
        if (this.targets.get(paneId) === target) {
            this.targets.delete(paneId);
        }
    }

    actionTargetFor(paneId: string): ActionTarget | null {
        return this.targets.get(paneId) ?? null;
    }

    setTemplate(paneId: string, template: TemplateRef<void> | null): void {
        this.subjectFor(paneId).next(template);
    }

    templateFor(paneId: string): Observable<TemplateRef<void> | null> {
        return this.subjectFor(paneId).asObservable();
    }

    setSelectionCount(paneId: string, count: number): void {
        this.selectionCountSubjectFor(paneId).next(count);
    }

    /** The count now, for a reader that samples rather than follows (the assistant's context). */
    selectionCount(paneId: string): number {
        return this.selectionCountByPane.get(paneId)?.value ?? 0;
    }

    selectionCountFor(paneId: string): Observable<number> {
        return this.selectionCountSubjectFor(paneId).asObservable();
    }

    private subjectFor(paneId: string): BehaviorSubject<TemplateRef<void> | null> {
        let subject = this.byPane.get(paneId);
        if (!subject) {
            subject = new BehaviorSubject<TemplateRef<void> | null>(null);
            this.byPane.set(paneId, subject);
        }
        return subject;
    }

    private selectionCountSubjectFor(paneId: string): BehaviorSubject<number> {
        let subject = this.selectionCountByPane.get(paneId);
        if (!subject) {
            subject = new BehaviorSubject<number>(0);
            this.selectionCountByPane.set(paneId, subject);
        }
        return subject;
    }
}
