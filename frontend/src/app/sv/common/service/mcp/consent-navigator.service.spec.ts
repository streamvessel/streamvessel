import { TestBed } from '@angular/core/testing';
import { DOCUMENT } from '@angular/core';
import { ConsentNavigator } from './consent-navigator.service';

describe('ConsentNavigator', () => {

    // A real form in a detached document, so submit() is observed rather than navigating the runner.
    let doc: Document;
    let submitted: HTMLFormElement | null;

    beforeEach(() => {
        doc = document.implementation.createHTMLDocument('consent');
        submitted = null;
        vi.spyOn(HTMLFormElement.prototype, 'submit').mockImplementation(function (this: HTMLFormElement) {
            submitted = this;
        });
        TestBed.configureTestingModule({ providers: [{ provide: DOCUMENT, useValue: doc }] });
    });

    it('posts the consent to the server\'s authorize endpoint, on this origin', () => {
        TestBed.inject(ConsentNavigator).post([['client_id', 'abc'], ['state', 's1'], ['scope', 'mcp:read']]);

        expect(submitted).not.toBeNull();
        expect(submitted!.method).toBe('post');
        expect(submitted!.getAttribute('action')).toBe('/be/oauth/authorize');
        expect(Array.from(submitted!.querySelectorAll('input')).map(input => [input.name, input.value]))
            .toEqual([['client_id', 'abc'], ['state', 's1'], ['scope', 'mcp:read']]);
    });
});
