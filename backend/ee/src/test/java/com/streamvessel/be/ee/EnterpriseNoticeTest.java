package com.streamvessel.be.ee;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.streamvessel.be.repository.UserRepository;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.transaction.CannotCreateTransactionException;

@ExtendWith(OutputCaptureExtension.class)
class EnterpriseNoticeTest {

    private final UserRepository users = mock(UserRepository.class);

    private final EnterpriseNotice notice = new EnterpriseNotice(users);

    @Test
    void namesTheLicenseAndTheAccounts(CapturedOutput output) {
        when(users.count()).thenReturn(7L);

        notice.announce();

        assertThat(output).contains("LICENSE_ENTERPRISE", "up to 10 users", "This install has 7 accounts");
    }

    // An exception here would end a server that has just started.
    @Test
    void aDatabaseThatDoesNotAnswerDoesNotStopTheServer(CapturedOutput output) {
        when(users.count()).thenThrow(new CannotCreateTransactionException("database down"));

        assertThatCode(notice::announce).doesNotThrowAnyException();

        assertThat(output).contains("LICENSE_ENTERPRISE", "Could not count this install's accounts");
    }
}
