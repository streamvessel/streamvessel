import { Directive, Input, OnChanges, Renderer2, ViewContainerRef } from '@angular/core';
import { ProgressSpinner } from "primeng/progressspinner";

@Directive({
    selector: '[appSpinner]',
    standalone: false
})
export class SpinnerDirective implements OnChanges {
    @Input() showSpinner: boolean = false;
    uuid = SpinnerDirective.generateRandomString();

    constructor(private renderer: Renderer2, public vcRef: ViewContainerRef) {
    }

    ngOnChanges() {
        if (this.showSpinner) {
            this.show();
        } else {
            this.hide();
        }
    }

    private show() {
        const div = this.renderer.createElement('div');
        this.renderer.addClass(div, this.uuid);
        this.renderer.setStyle(div, 'position', 'absolute');
        this.renderer.setStyle(div, 'top', `${this.vcRef.element.nativeElement.offsetTop}px`);
        this.renderer.setStyle(div, 'left', `${this.vcRef.element.nativeElement.offsetLeft}px`);
        this.renderer.setStyle(div, 'height', `${this.vcRef.element.nativeElement.offsetHeight}px`);
        this.renderer.setStyle(div, 'width', `${this.vcRef.element.nativeElement.offsetWidth}px`);
        this.renderer.setStyle(div, 'display', 'flex');
        this.renderer.setStyle(div, 'align-items', 'center');
        this.renderer.setStyle(div, 'justify-content', 'center');
        this.renderer.appendChild(this.vcRef.element.nativeElement, div);

        const spinnerRef = this.vcRef.createComponent(ProgressSpinner);

        this.renderer.appendChild(div, spinnerRef.location.nativeElement);
    }

    private hide() {
        const spinner = this.vcRef.element.nativeElement.querySelector(`div.${this.uuid}`);
        if (spinner) {
            this.renderer.removeChild(this.vcRef.element.nativeElement, spinner);
        }
    }

    static generateRandomString(): string {
        const getRandomChar = (characters) => characters[Math.floor(Math.random() * characters.length)];

        const alphabet = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
        const numbers = '0123456789';

        const randomLetter = getRandomChar(alphabet);
        const randomString = Array.from({ length: 4 }, () => getRandomChar(alphabet + numbers)).join('');

        return randomLetter + randomString;
    }
}
