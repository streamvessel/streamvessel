package com.streamvessel.be.email;

import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.springframework.web.util.HtmlUtils;

/**
 * The one rule for interpolating caller-controlled text into an HTML mail body, plus the one rule
 * for turning a finished mail body back into plain text.
 *
 * <p>{@link #toPlainText} is mechanical rather than hand-written per mailer: it runs on the exact
 * html string a send call is about to ship, so the text part can never promise something the html
 * does not. There is nothing to keep in sync because there is only one source of copy.
 */
public final class MailText {

    private static final String ABSENT = "—";

    private static final Pattern HEAD = Pattern.compile("(?is)<head\\b.*?</head>");
    private static final Pattern IMG_WITH_ALT = Pattern.compile("(?is)<img\\b[^>]*\\balt=\"([^\"]*)\"[^>]*/?>");
    private static final Pattern ANCHOR = Pattern.compile("(?is)<a\\b[^>]*\\bhref=\"([^\"]*)\"[^>]*>(.*?)</a>");
    private static final Pattern LI_OPEN = Pattern.compile("(?is)<li\\b[^>]*>");
    private static final Pattern LI_CLOSE = Pattern.compile("(?is)</li>");
    private static final Pattern LINE_BREAK = Pattern.compile("(?is)<br\\s*/?>");
    // Paragraph-level closings become a blank line. A list item adds one too wherever its
    // source puts each <li> on its own line, as the support report does.
    private static final Pattern BLOCK_CLOSE = Pattern.compile("(?is)</(p|div|tr|table|h[1-6])>");
    private static final Pattern ANY_TAG = Pattern.compile("(?s)<[^>]+>");
    private static final Pattern BLANK_RUN = Pattern.compile("\n{3,}");

    static final int MAX_NAME_LENGTH = 100;

    private MailText() {}

    /** A name shown in a mail, such as a connection's, cut to {@link #MAX_NAME_LENGTH}. */
    public static String truncateName(String name) {
        return name == null || name.length() <= MAX_NAME_LENGTH ? name : name.substring(0, MAX_NAME_LENGTH);
    }

    /**
     * A person named in a subject. Subjects are not HTML, so escaping one would show entities to the
     * reader; only the characters that could forge a header are stripped.
     */
    public static String subjectName(String value) {
        return value == null || value.isBlank() ? "Someone" : value.replaceAll("[\r\n]", " ");
    }

    /** A reply-to address, with the same header defence; a missing address means no reply-to, not a malformed one. */
    public static String replyToAddress(String email) {
        return email == null || email.isBlank()
                ? null
                : email.replaceAll("[\r\n]", "").trim();
    }

    /** The web app's base URL for links in a mail, without a trailing slash. */
    public static String linkBase(String baseUrl) {
        return baseUrl.endsWith("/") ? baseUrl.substring(0, baseUrl.length() - 1) : baseUrl;
    }

    public static String escapeOrDash(String value) {
        return value == null || value.isBlank() ? ABSENT : HtmlUtils.htmlEscape(value);
    }

    public static String toPlainText(String html) {
        if (html == null || html.isBlank()) {
            return "";
        }
        String text = HEAD.matcher(html).replaceAll("");
        text = stripImages(text);
        text = linkifyAnchors(text);
        text = LI_OPEN.matcher(text).replaceAll("- ");
        text = LI_CLOSE.matcher(text).replaceAll("\n");
        text = LINE_BREAK.matcher(text).replaceAll("\n");
        text = BLOCK_CLOSE.matcher(text).replaceAll("\n\n");
        text = ANY_TAG.matcher(text).replaceAll("");
        // Unescaping must come after tag stripping, or an escaped "&lt;script&gt;" in the body
        // (attacker-controlled text rendered safely as html) would turn back into "<script>" and
        // get eaten by ANY_TAG as if it were a real tag.
        text = HtmlUtils.htmlUnescape(text);
        return collapseWhitespace(text);
    }

    /** Alt text stands in for a dropped image; a logo with no alt just leaves nothing behind. */
    private static String stripImages(String html) {
        StringBuilder result = new StringBuilder();
        Matcher matcher = IMG_WITH_ALT.matcher(html);
        while (matcher.find()) {
            matcher.appendReplacement(result, Matcher.quoteReplacement(matcher.group(1)));
        }
        matcher.appendTail(result);
        return result.toString();
    }

    /** A link's target has to stay visible in text, since there is nothing to click. */
    private static String linkifyAnchors(String html) {
        StringBuilder result = new StringBuilder();
        Matcher matcher = ANCHOR.matcher(html);
        while (matcher.find()) {
            String label = matcher.group(2).replaceAll("\\s+", " ").trim();
            String href = matcher.group(1);
            String replacement = label.isEmpty() ? href : label + " (" + href + ")";
            matcher.appendReplacement(result, Matcher.quoteReplacement(replacement));
        }
        matcher.appendTail(result);
        return result.toString();
    }

    private static String collapseWhitespace(String text) {
        StringBuilder result = new StringBuilder();
        for (String line : text.split("\n", -1)) {
            result.append(line.strip().replaceAll("[ \t]+", " ")).append('\n');
        }
        return BLANK_RUN.matcher(result).replaceAll("\n\n").strip();
    }
}
