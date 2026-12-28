package com.streamvessel.be.email;

import static com.streamvessel.be.TestHosts.APP_STREAMVESSEL_TEST;
import static com.streamvessel.be.TestHosts.HTTPS_APP_STREAMVESSEL_TEST;
import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

class EmailShellTest {

    private static final String LOGO = "https://streamvessel.com/images/sv-logo-refined.png";

    private final EmailShell shell = new EmailShell(HTTPS_APP_STREAMVESSEL_TEST, "", "");

    @Test
    void passesTheBodyThroughUntouched() {
        String body = "<p>a &amp; b</p><ul><li>&lt;kept&gt;</li></ul>";

        assertThat(shell.wrap(body)).contains(body);
    }

    @Test
    void showsTheSitesPngLogoByDefault() {
        assertThat(shell.wrap("<p>x</p>")).contains("src=\"" + LOGO + "\"");
        assertThat(new EmailShell(HTTPS_APP_STREAMVESSEL_TEST, "", "  ").wrap("<p>x</p>"))
                .contains("src=\"" + LOGO + "\"");
    }

    @Test
    void doesNotDoubleTheSlashWhenTheConfiguredHostHasOne() {
        EmailShell trailing = new EmailShell(HTTPS_APP_STREAMVESSEL_TEST + "/", "", "");

        assertThat(trailing.wrap("<p>x</p>")).contains("href=\"" + HTTPS_APP_STREAMVESSEL_TEST + "\"");
    }

    @Test
    void showsTheConfiguredLogo() {
        EmailShell configured = new EmailShell(HTTPS_APP_STREAMVESSEL_TEST, "", " https://streamvessel.test/logo.png ");

        assertThat(configured.wrap("<p>x</p>")).contains("src=\"https://streamvessel.test/logo.png\"");
    }

    /** A client styles alt text off the img itself, so the declarations must live on that tag. */
    @Test
    void fallsBackToAWordmarkWhenTheImageIsBlocked() {
        assertThat(shell.wrap("<p>x</p>")).containsPattern("<img[^>]*alt=\"Stream Vessel\"[^>]*font-weight:700");
    }

    @Test
    void linksTheWebAppWhenNoSiteIsConfigured() {
        assertThat(shell.wrap("<p>x</p>"))
                .contains("<a href=\"" + HTTPS_APP_STREAMVESSEL_TEST + "\" style=\"text-decoration:none;\">")
                .contains(">" + APP_STREAMVESSEL_TEST + "</a>");
    }

    @Test
    void linksTheConfiguredSiteByItsHost() {
        EmailShell withSite = new EmailShell(HTTPS_APP_STREAMVESSEL_TEST, "https://streamvessel.test/", "");

        assertThat(withSite.wrap("<p>x</p>"))
                .contains("<a href=\"https://streamvessel.test\" style=\"text-decoration:none;\">")
                .contains(">streamvessel.test</a>");
    }

    @Test
    void declaresACharacterSet() {
        assertThat(shell.wrap("<p>x</p>")).contains("<meta charset=\"utf-8\">");
    }
}
