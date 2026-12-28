package com.streamvessel.be.email;

import static com.streamvessel.be.TestHosts.HTTPS_APP_STREAMVESSEL_TEST;
import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

class MailTextTest {

    @Test
    void stripsTagsButKeepsTheirText() {
        assertThat(MailText.toPlainText("<p>Hello <strong>world</strong></p>")).isEqualTo("Hello world");
    }

    @Test
    void turnsALinkIntoItsTextFollowedByTheUrl() {
        assertThat(MailText.toPlainText("<p><a href=\"" + HTTPS_APP_STREAMVESSEL_TEST + "/x\">Sign in</a></p>"))
                .isEqualTo("Sign in (" + HTTPS_APP_STREAMVESSEL_TEST + "/x)");
    }

    @Test
    void turnsListItemsIntoDashBullets() {
        assertThat(MailText.toPlainText("<ul><li>Reporter: a@b.com</li><li>Attempts: 3</li></ul>"))
                .isEqualTo("- Reporter: a@b.com\n- Attempts: 3");
    }

    @Test
    void extractsImageAltTextInPlaceOfTheImage() {
        assertThat(MailText.toPlainText("<img src=\"logo.png\" alt=\"Stream Vessel\">"))
                .isEqualTo("Stream Vessel");
    }

    @Test
    void dropsAnImageWithNoAltText() {
        assertThat(MailText.toPlainText("<p>before</p><img src=\"spacer.png\"><p>after</p>"))
                .isEqualTo("before\n\nafter");
    }

    /** The alt pattern runs before the general tag strip, so it has to win on an img that has one. */
    @Test
    void prefersAltTextOverDroppingTheImage() {
        assertThat(MailText.toPlainText("<p>a</p><img src=\"l.png\" alt=\"Stream Vessel\"><p>b</p>"))
                .contains("Stream Vessel");
    }

    @Test
    void unescapesHtmlEntities() {
        assertThat(MailText.toPlainText("<p>Ben &amp; Jerry&#39;s &mdash; &lt;ok&gt;</p>"))
                .isEqualTo("Ben & Jerry's — <ok>");
    }

    @Test
    void separatesParagraphsWithABlankLine() {
        assertThat(MailText.toPlainText("<p>first</p><p>second</p>")).isEqualTo("first\n\nsecond");
    }

    @Test
    void collapsesRunsOfWhitespaceLeftBehindByIndentedMarkup() {
        String html = """
                <p>first</p>


                <p>second</p>
                """;

        assertThat(MailText.toPlainText(html)).isEqualTo("first\n\nsecond");
    }

    @Test
    void dropsTheHeadElementEntirely() {
        // A style element is the reason this pattern exists: stripping tags alone would leave
        // its rules behind as body text.
        assertThat(MailText.toPlainText("<html><head><meta charset=\"utf-8\">"
                        + "<style>p{color:red}</style></head>"
                        + "<body><p>content</p></body></html>"))
                .isEqualTo("content");
    }

    @Test
    void blankAndNullProduceAnEmptyString() {
        assertThat(MailText.toPlainText(null)).isEmpty();
        assertThat(MailText.toPlainText("")).isEmpty();
        assertThat(MailText.toPlainText("   ")).isEmpty();
    }

    /**
     * Run the real frame through the converter rather than a hand-built fixture: the guarantee
     * this method exists for is that the text part reflects whatever html is actually being sent,
     * including the shell's own markup, not just a mailer's inner fragment.
     */
    @Test
    void derivesReadableTextFromAFullShellWrappedEmail() {
        EmailShell shell = new EmailShell(HTTPS_APP_STREAMVESSEL_TEST, "https://streamvessel.test", "");
        String html = shell.wrap("<p>Sign in to Stream Vessel:</p>" + "<p><a href=\"" + HTTPS_APP_STREAMVESSEL_TEST
                + "/link\">Sign in</a></p>");

        String text = MailText.toPlainText(html);

        assertThat(text)
                .doesNotContain("<")
                .contains("Sign in to Stream Vessel:")
                .contains("Sign in (" + HTTPS_APP_STREAMVESSEL_TEST + "/link)")
                .contains("streamvessel.test (https://streamvessel.test)");
    }
}
