package com.streamvessel.be.email;

import java.time.Duration;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.web.client.RestClient;

@Configuration
@EnableConfigurationProperties(EmailProperties.class)
public class EmailConfiguration {

    /**
     * A client of its own, with timeouts: without them a hung Resend endpoint would hold the sign-in
     * that is sending the email.
     */
    @Bean
    @ConditionalOnProperty(name = "app.email.provider", havingValue = "resend")
    EmailSender resendEmailSender(EmailProperties properties) {
        SimpleClientHttpRequestFactory factory = new SimpleClientHttpRequestFactory();
        factory.setConnectTimeout(Duration.ofSeconds(2));
        factory.setReadTimeout(Duration.ofSeconds(5));
        RestClient.Builder builder = RestClient.builder().requestFactory(factory);
        return new ResendEmailSender(builder, properties);
    }

    @Bean
    @ConditionalOnProperty(name = "app.email.provider", havingValue = "smtp")
    EmailSender smtpEmailSender(EmailProperties properties) {
        return new SmtpEmailSender(SmtpEmailSender.transport(properties.smtp()), properties);
    }

    @Bean
    @ConditionalOnProperty(name = "app.email.provider", havingValue = "logging")
    EmailSender loggingEmailSender() {
        return new LoggingEmailSender();
    }
}
