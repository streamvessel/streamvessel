import { NO_ERRORS_SCHEMA } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ConnectionTestHintComponent } from './connection-test-hint.component';

describe('ConnectionTestHintComponent', () => {

    let fixture: ComponentFixture<ConnectionTestHintComponent>;
    let component: ConnectionTestHintComponent;
    let el: HTMLElement;

    beforeEach(async () => {
        await TestBed.configureTestingModule({
            declarations: [ConnectionTestHintComponent],
            schemas: [NO_ERRORS_SCHEMA],
        }).compileComponents();
        fixture = TestBed.createComponent(ConnectionTestHintComponent);
        component = fixture.componentInstance;
        el = fixture.nativeElement;
    });

    it('asks whether the key is from AWS', () => {
        component.hint = 'wrong-provider';
        fixture.detectChanges();

        expect(el.querySelector('[data-testid="connection-hint-wrong-provider"] p-message').getAttribute('text'))
            .toContain('Is this an AWS key?');
    });

    it('sends the user to the bucket field from the bucket-path hint', () => {
        component.hint = 'bucket-path';
        let asked = false;
        component.enterBucket.subscribe(() => asked = true);
        fixture.detectChanges();

        el.querySelector<HTMLButtonElement>('[data-testid="connection-hint-bucket-path-go"]').click();
        expect(asked).toBe(true);
    });

    it('shows nothing without a hint', () => {
        fixture.detectChanges();
        expect(el.textContent.trim()).toBe('');
    });
});
