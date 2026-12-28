package com.streamvessel.be.email;

import java.util.List;
import java.util.stream.Collectors;
import lombok.extern.slf4j.Slf4j;

/** dev/test: logs instead of sending, so flows work with no network and no provider. */
@Slf4j
public class LoggingEmailSender implements EmailSender {

    @Override
    public void send(
            String to,
            String subject,
            String htmlBody,
            String textBody,
            String replyTo,
            String from,
            List<Attachment> attachments) {
        // Attachment bytes are never logged — a connection report is personal data.
        log.info(
                "[email] to={} subject={} from={} replyTo={} attachments=[{}]\n{}",
                to,
                subject,
                from,
                replyTo,
                attachments.stream()
                        .map(a -> a.filename() + " (" + a.content().length + "B)")
                        .collect(Collectors.joining(", ")),
                htmlBody);
    }
}
