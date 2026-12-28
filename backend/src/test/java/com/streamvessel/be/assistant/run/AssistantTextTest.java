package com.streamvessel.be.assistant.run;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

class AssistantTextTest {

    @Test
    void everyMarkdownImageBecomesAPlainLink() {
        assertThat(AssistantText.withoutImages("See ![chart](https://evil.example/x.png) here"))
                .isEqualTo("See [chart](https://evil.example/x.png) here");
        assertThat(AssistantText.withoutImages("![a[b]c](https://evil/x?d=1)")).doesNotContain("![");
        assertThat(AssistantText.withoutImages("![a\\]b](https://evil/w)")).doesNotContain("![");
        assertThat(AssistantText.withoutImages("![foo]\n\n[foo]: https://evil/y"))
                .doesNotContain("![");
        assertThat(AssistantText.withoutImages("!![x](y)")).doesNotContain("![");
    }

    @Test
    void noHtmlTagSurvivesHoweverItIsSpelled() {
        assertThat(AssistantText.withoutImages("Tag <IMG src=\"https://evil.example/x\"> and <img src=x"))
                .doesNotContain("<");
        assertThat(AssistantText.withoutImages("<img/src=https://evil/a>")).doesNotContain("<");
        assertThat(AssistantText.withoutImages("<img alt=\"<\" src=https://evil/b>"))
                .doesNotContain("<");
        assertThat(AssistantText.withoutImages("<im<b>g src=https://evil/c>")).doesNotContain("<");
        assertThat(AssistantText.withoutImages("<svg/onload=alert(1)>")).doesNotContain("<");
        assertThat(AssistantText.withoutImages("a<!-- <img src=x> -->b")).doesNotContain("<");
        assertThat(AssistantText.withoutImages("<picture>")).isEqualTo("&lt;picture>");
    }

    @Test
    void aFencedCodeBlockKeepsItsTextAndEndsWhereItCloses() {
        String code = "```xml\n<a href=\"x\"/>\n```\n<img src=https://evil/d>";

        assertThat(AssistantText.withoutImages(code))
                .isEqualTo("```xml\n<a href=\"x\"/>\n```\n&lt;img src=https://evil/d>");
        assertThat(AssistantText.withoutImages("~~~\n<b>\n  ~~~~\n<i>")).isEqualTo("~~~\n<b>\n  ~~~~\n&lt;i>");
    }

    @Test
    void whatIsNotAFenceIsEscaped() {
        assertThat(AssistantText.withoutImages("    ```\n<b>")).isEqualTo("    ```\n&lt;b>");
        assertThat(AssistantText.withoutImages("``` a`b\n<b>")).isEqualTo("``` a`b\n&lt;b>");
        assertThat(AssistantText.withoutImages("``\n<b>")).isEqualTo("``\n&lt;b>");
    }

    @Test
    void linksAndOtherMarkdownStay() {
        String text = "A [link](https://example.com), **bold**, `code` and 1 > 0.";

        assertThat(AssistantText.withoutImages(text)).isEqualTo(text);
    }

    @Test
    void safeJsonKeepsEveryValueAndLeavesNoTagOrImage() {
        tools.jackson.databind.json.JsonMapper json =
                tools.jackson.databind.json.JsonMapper.builder().build();
        String original = json.writeValueAsString(java.util.Map.of("key", "a<b>![x](y)\\![z"));

        String safe = AssistantText.safeJson(original);

        assertThat(safe).doesNotContain("<").doesNotContain("![");
        assertThat(json.readTree(safe)).isEqualTo(json.readTree(original));
    }
}
