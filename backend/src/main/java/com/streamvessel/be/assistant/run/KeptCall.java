package com.streamvessel.be.assistant.run;

/** A tool call waiting for the user's answer, with its card and question. */
record KeptCall(ClassifiedCall call, ConfirmChangeArgs card, CardQuestion question) {

    String toolCallId() {
        return "confirm-" + card.confirmationId();
    }

    /** The calls one answer covers. */
    Object group() {
        return question.group();
    }
}
