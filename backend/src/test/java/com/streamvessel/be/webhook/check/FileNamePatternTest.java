package com.streamvessel.be.webhook.check;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

class FileNamePatternTest {

    @ParameterizedTest
    @CsvSource({
        "*.pdf, invoice.pdf, true",
        "*.pdf, invoice.pdf.txt, false",
        "*.pdf, .pdf, true",
        "invoice-?.pdf, invoice-7.pdf, true",
        "invoice-?.pdf, invoice-42.pdf, false",
        "*, anything, true",
        "a*b*c, axxbyyc, true",
        "a*b*c, axxbyy, false",
        "report, report, true",
        "report, Report, false",
        "*.*, a.b, true",
        "**x, abcx, true",
        "'a*', '*a', false",
        "'*-*', 'ends-with-*', true",
        // Regex characters are literal: a regex-based matcher would get these wrong.
        "[a].pdf, [a].pdf, true",
        "a+b.pdf, a+b.pdf, true",
        "a.pdf, axpdf, false"
    })
    void matchesTheWholeName(String glob, String name, boolean expected) {
        assertThat(FileNamePattern.matches(glob, name)).isEqualTo(expected);
    }
}
