import { NgModule } from '@angular/core';
import { BrowserModule } from '@angular/platform-browser';
import { BrowserAnimationsModule } from '@angular/platform-browser/animations';
import { RippleModule } from 'primeng/ripple';
import { AppMenuComponent } from './app.menu.component';
import { AppMenuitemComponent } from './app.menuitem.component';
import { RouterModule } from '@angular/router';
import { AppTopBarComponent } from './app.topbar.component';
import { AppFooterComponent } from './app.footer.component';
import { AppSidebarComponent } from "./app.sidebar.component";
import { AppLayoutComponent } from "./app.layout.component";
import { TooltipModule } from "primeng/tooltip";
import { ButtonModule } from 'primeng/button';
import { MenuModule } from 'primeng/menu';
import { ExtensionUpdateBannerComponent } from './extension-update-banner/extension-update-banner.component';
import { StorageWarningBannerComponent } from './storage-warning-banner/storage-warning-banner.component';

@NgModule({
    declarations: [
        AppMenuitemComponent,
        AppTopBarComponent,
        AppFooterComponent,
        AppMenuComponent,
        AppSidebarComponent,
        AppLayoutComponent,
        ExtensionUpdateBannerComponent,
        StorageWarningBannerComponent,
    ],
    imports: [
        BrowserModule,
        BrowserAnimationsModule,
        RippleModule,
        RouterModule,
        TooltipModule,
        ButtonModule,
        MenuModule,
    ],
    exports: [AppLayoutComponent]
})
export class AppLayoutModule { }
