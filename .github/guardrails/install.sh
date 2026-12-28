#!/usr/bin/env bash
# Installs the guardrail checkers CI runs (.github/workflows/guardrails.yml) into
# $RUNNER_TEMP/guardrails-bin and puts that folder on the PATH of the later steps.
#
#     .github/guardrails/install.sh jactionlint betterleaks hadolint squawk
#
# Each tool is a pinned release asset checked against the SHA-256 recorded here, so a release
# re-uploaded under the same tag fails the job instead of running. To bump one, change its URL and
# its hash together: download the asset and run sha256sum on it.
set -euo pipefail

bin="${RUNNER_TEMP:-/tmp}/guardrails-bin"
mkdir -p "$bin"

for tool in "$@"; do
    case "$tool" in
        jactionlint)
            url=https://github.com/jdx/jactionlint/releases/download/v2.3.0/jactionlint_2.3.0_linux_amd64.tar.gz
            sha=907e6f6a59e181879f7e6936e19ee2eca1cbc51de134fb85460cfa8d65a71f28 ;;
        betterleaks)
            url=https://github.com/betterleaks/betterleaks/releases/download/v1.9.0/betterleaks_1.9.0_linux_x64.tar.gz
            sha=f8b185a39ffcece2a1ca82bf3a4e7435cd81963ffd16b7a9128daf75f35f6de7 ;;
        osv-scanner)
            url=https://github.com/google/osv-scanner/releases/download/v2.7.0/osv-scanner_linux_amd64
            sha=160c6253e2922e9e0a6a9771c5c4c40a4b3c6090b34a3cdd5e80c96cc2e4218b ;;
        hadolint)
            url=https://github.com/hadolint/hadolint/releases/download/v2.15.1/hadolint-linux-x86_64
            sha=c7187db94eeeeca956519a6af171adc31453941a1e777961f6e680f697c8c507 ;;
        squawk)
            url=https://github.com/sbdchd/squawk/releases/download/v2.70.0/squawk-linux-x64
            sha=836ba2ab0c0ec30ae02c9f2cec065b341ff853765ceaa3965c22109c2f53eb1c ;;
        *)
            echo "install.sh: unknown tool '$tool'" >&2
            exit 2 ;;
    esac
    dl="$bin/$tool.download"
    curl -fsSL --retry 4 --retry-all-errors -o "$dl" "$url"
    echo "$sha  $dl" | sha256sum --check --strict --quiet
    case "$url" in
        *.tar.gz) tar -xzf "$dl" -C "$bin" "$tool" && rm "$dl" ;;
        *) mv "$dl" "$bin/$tool" ;;
    esac
    chmod +x "$bin/$tool"
done

if [ -n "${GITHUB_PATH:-}" ]; then
    echo "$bin" >> "$GITHUB_PATH"
fi
