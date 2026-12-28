package com.streamvessel.be.assistant.run;

/** A tool call waiting for the user's answer, and the card that asks about it. */
record KeptCall(ClassifiedCall call, ConfirmChangeArgs card) {

    String toolCallId() {
        return "confirm-" + card.confirmationId();
    }
}
