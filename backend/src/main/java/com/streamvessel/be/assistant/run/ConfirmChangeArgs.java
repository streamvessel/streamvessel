package com.streamvessel.be.assistant.run;

import com.fasterxml.jackson.annotation.JsonInclude;
import java.util.List;
import java.util.UUID;
import java.util.regex.Pattern;
import lombok.Builder;

/**
 * The arguments of the {@code confirm_change} call: one card the web app shows as it comes, whatever
 * the question. Never sent to the AI service. A name the user or the model chose appears only as a
 * {@link CardText} value. {@code toolCallId} is the call's own tool call. {@code kind} is for tests
 * and analytics; the app needs only the words and choices. The answer names one of {@code choices}
 * by its id. {@code footnote}, shown under the buttons, says what Allow covers beyond what the card
 * lists; {@code storageClass} is the storage class card's change. An app that does not know a field
 * ignores it.
 */
@Builder(toBuilder = true)
@JsonInclude(JsonInclude.Include.NON_NULL)
public record ConfirmChangeArgs(
        String confirmationId,
        String toolCallId,
        CardKind kind,
        CardTone tone,
        List<CardText> title,
        List<List<CardText>> lines,
        List<CardFact> facts,
        CardList list,
        List<CardChoice> choices,
        List<CardOffer> offers,
        List<CardText> footnote,
        StorageClassChange storageClass) {

    /** What the card asks about. */
    public enum CardKind {
        READ,
        COPY,
        DELETE,
        OVERWRITE,
        MOVE,
        ABORT_UPLOADS,
        STORAGE_CLASS
    }

    /** How serious the question is: shown with an icon as well as a colour. */
    public enum CardTone {
        INFO,
        WARN,
        DANGER
    }

    /**
     * One part of a line: {@code text} Stream Vessel wrote, or a {@code value} from the user or the
     * model, shown as plain text and, with {@code place}, as a link. A value shows control and
     * text-direction characters as U+FFFD, so a file name cannot reorder the card ({@code fdp.exe}
     * read as {@code exe.pdf}); the place keeps the exact name.
     */
    @JsonInclude(JsonInclude.Include.NON_NULL)
    public record CardText(String text, String value, CardPlace place, Weight weight) {

        private static final Pattern HIDDEN_CHARACTERS =
                Pattern.compile("[\\p{Cc}\\u061C\\u200E\\u200F\\u202A-\\u202E\\u2066-\\u2069]");

        public static CardText text(String text) {
            return new CardText(text, null, null, null);
        }

        public static CardText value(String value) {
            return new CardText(null, shown(value), null, null);
        }

        public static CardText value(String value, CardPlace place) {
            return new CardText(null, shown(value), place, null);
        }

        /** The same part, shown with {@code weight}. */
        public CardText weighted(Weight weight) {
            return new CardText(text, value, place, weight);
        }

        static String shown(String value) {
            return value == null ? null : HIDDEN_CHARACTERS.matcher(value).replaceAll("\uFFFD");
        }
    }

    /** How a part is shown: absent is normal. An app reads a weight it does not know as normal. */
    public enum Weight {
        /** What is lost or shared: bold. */
        STRONG,
        /** Why, or what the user may want to know besides: muted. */
        MUTED
    }

    /**
     * The storage class card's change: {@code from} the class every listed file is in now, absent when
     * they differ or one could not be read; {@code to} the new class, absent when the files go to
     * different ones.
     */
    @JsonInclude(JsonInclude.Include.NON_NULL)
    public record StorageClassChange(String from, String to) {}

    /** A bucket, folder or file: {@code path} empty for the bucket root, a folder ending in '/'. */
    public record CardPlace(UUID connectionId, String bucket, String path) {}

    /** A label and a value Stream Vessel worked out, such as a size. */
    public record CardFact(String label, String value) {}

    /** The files or folders the card is about, the first few; {@code more} counts the rest. */
    public record CardList(List<CardText> items, int more) {}

    /**
     * One button. {@code answered} is the line the chat keeps once it was chosen; {@code answeredParts}
     * is the same line in parts, with names as values, absent when it names nothing.
     */
    @JsonInclude(JsonInclude.Include.NON_NULL)
    public record CardChoice(
            String id, String label, ChoiceStyle style, String answered, List<CardText> answeredParts) {

        public CardChoice(String id, String label, ChoiceStyle style, String answered) {
            this(id, label, style, answered, null);
        }

        /** A choice whose answered line is {@code parts}, also sent as plain text for older apps. */
        public static CardChoice answeredIn(String id, String label, ChoiceStyle style, List<CardText> parts) {
            StringBuilder line = new StringBuilder();
            parts.forEach(part -> line.append(part.value() != null ? part.value() : part.text()));
            return new CardChoice(id, label, style, line.toString(), List.copyOf(parts));
        }
    }

    public enum ChoiceStyle {
        PRIMARY,
        DANGER,
        PLAIN
    }

    /**
     * An action the app may offer beside the choices, then answer the card itself. {@code answered}:
     * TURN_ON_VERSIONING's Allow line without the bucket, which the line saying versioning is on names.
     */
    @JsonInclude(JsonInclude.Include.NON_NULL)
    public record CardOffer(OfferType type, UUID connectionId, String bucket, String owner, List<CardText> answered) {}

    public enum OfferType {
        /** Turn on versioning in the bucket (owner only), then allow. */
        TURN_ON_VERSIONING,
        /** Ask {@code owner} to turn versioning on (a shared connection). */
        ASK_OWNER
    }
}
