import { Component, OnInit, ChangeDetectionStrategy } from '@angular/core';
import { AccountService } from "../../service/account.service";
import { FormBuilder, Validators } from "@angular/forms";
import { MessageService } from "primeng/api";
import { AnalyticsService } from '../../../../service/analytics.service';
import { Router } from "@angular/router";
import { AFTER_LOGIN_AND_REGISTRATION_PATH } from "../../../../route-constants";
import { permissionMessage } from '../../../../service/app-messages.service';
import { termsUrl } from '../../../../service/legal-links';
import { serverChangeable } from '../../../../service/target';
import { backendHostLabel } from '../../../../service/backend-url';

@Component({
    selector: 'app-my-profile',
    templateUrl: './my-profile.component.html',
    styleUrls: ['./my-profile.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class MyProfileComponent implements OnInit {
    firstTime = false;

    accountForm = this.formBuilder.group({
        id: ['', Validators.required],
        email: [{ value: '' }, Validators.required],
        firstName: ['', Validators.required],
        lastName: ['', Validators.required],
        acceptedTermsOfService: [false, Validators.requiredTrue],
    });

    readonly termsUrl = termsUrl();

    /** The server this account lives on, where the user could have picked another. */
    readonly serverHost = serverChangeable() ? backendHostLabel() : null;

    constructor(public accountService: AccountService,
                private formBuilder: FormBuilder,
                private messageService: MessageService,
                private analyticsService: AnalyticsService,
                private router: Router) {
    }


    ngOnInit(): void {
        this.getAccountData();
    }

    getAccountData() {
        this.accountService.getAccountData().subscribe({
            next: response => {
                this.firstTime = !response.acceptedTermsOfService;
                this.accountForm.patchValue(response);
            },
            error: err => this.messageService.add({
                severity: 'error',
                summary: permissionMessage(err) ?? 'Your account details could not be loaded.',
            }),
        })
    }

    onSubmit() {
        if (!this.accountForm.valid) {
            this.accountForm.markAllAsTouched();
            return;
        }
        this.accountService.saveAccountData(this.accountForm.value).subscribe({
            next: () => {
                this.messageService.add({ severity: 'success', summary: 'Saved!', life: 3000 });
                if (this.firstTime) {
                    this.analyticsService.trackSignUp();
                    void this.router.navigate([AFTER_LOGIN_AND_REGISTRATION_PATH]);
                }
            },
            error: err => this.messageService.add({
                severity: 'error',
                summary: permissionMessage(err) ?? 'Something went wrong...',
            })
        })

    }
}
