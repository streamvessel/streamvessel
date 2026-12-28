package com.streamvessel.be.assistant.run;

import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Text bound for the chat, with nothing left that would make a browser load something. Every
 * Markdown image becomes a plain link: {@code ![} turns into {@code [}, which covers nested
 * brackets, escapes and reference images alike. Every {@code <} becomes {@code &lt;}, so no HTML tag
 * or comment survives, however it is spelled. Inside a fenced code block {@code <} stays, since the
 * renderer shows code as text. The web app's renderer does the same; this is the second line.
 */
final class AssistantText {

    /** An opening fence as CommonMark reads it: at most three spaces, then three or more of one mark. */
    private static final Pattern OPENING_FENCE = Pattern.compile("^ {0,3}(`{3,}|~{3,})(.*)$");

    private AssistantText() {}

    static String withoutImages(String text) {
        String cleaned = text;
        while (cleaned.contains("![")) {
            cleaned = cleaned.replace("![", "[");
        }
        StringBuilder out = new StringBuilder(cleaned.length());
        String fence = null;
        for (String line : cleaned.split("\n", -1)) {
            if (fence == null) {
                Matcher opening = OPENING_FENCE.matcher(line);
                if (opening.matches()
                        && !(opening.group(1).charAt(0) == '`'
                                && opening.group(2).contains("`"))) {
                    fence = opening.group(1);
                }
                out.append(line.replace("<", "&lt;"));
            } else {
                // A closing fence is read loosely, any indent: closing early only escapes more.
                String trimmed = line.strip();
                char mark = fence.charAt(0);
                if (trimmed.length() >= fence.length() && trimmed.chars().allMatch(each -> each == mark)) {
                    fence = null;
                    out.append(line.replace("<", "&lt;"));
                } else {
                    out.append(line);
                }
            }
            out.append('\n');
        }
        out.setLength(out.length() - 1);
        return out.toString();
    }

    /**
     * JSON text with no {@code <} and no {@code ![} left in it, for a client that shows it raw. Both
     * appear only inside strings, so JSON's own escapes keep every value exactly as it was.
     */
    static String safeJson(String json) {
        return json.replace("<", "\\u003c").replace("![", "\\u0021[");
    }
}
