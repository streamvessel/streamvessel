#!/usr/bin/env python3
"""Fails when a tracked file refers to an issue or pull request by number.

The repository's history starts fresh, so a hash followed by digits points
nowhere a reader can follow, or at the wrong issue. Describe the reason in
words, or link the full URL of a public issue.

Some text looks like a reference without being one, such as a CSS colour.
The allowlist (issue-references-allowlist.txt, next to this script) names
those cases, one per line:

    <glob>            skip every file the glob matches
    <glob> <regex>    in those files, allow a reference the regex match covers

Globs use fnmatch, where * also matches /. Lines starting with # are comments.
"""

import fnmatch
import re
import subprocess
import sys
from pathlib import Path

REFERENCE = re.compile(r"(?<![&#/?])#\d+\b")
ALLOWLIST = Path(__file__).with_name("issue-references-allowlist.txt")


def load_allowlist():
    skipped, allowed = [], []
    for line in ALLOWLIST.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        glob, _, regex = line.partition(" ")
        if regex.strip():
            allowed.append((glob, re.compile(regex.strip(), re.IGNORECASE)))
        else:
            skipped.append(glob)
    return skipped, allowed


def main():
    skipped, allowed = load_allowlist()
    files = subprocess.run(
        ["git", "ls-files", "-z"], check=True, capture_output=True
    ).stdout.decode().split("\0")
    found = 0
    for path in filter(None, files):
        if any(fnmatch.fnmatch(path, glob) for glob in skipped):
            continue
        try:
            text = Path(path).read_text(encoding="utf-8")
        except (UnicodeDecodeError, IsADirectoryError, FileNotFoundError):
            continue  # binary files, deleted files
        if not REFERENCE.search(text):
            continue
        rules = [regex for glob, regex in allowed if fnmatch.fnmatch(path, glob)]
        for number, line in enumerate(text.splitlines(), 1):
            refs = list(REFERENCE.finditer(line))
            if not refs:
                continue
            covers = [m.span() for regex in rules for m in regex.finditer(line)]
            refs = [r for r in refs if not any(a <= r.start() and r.end() <= b for a, b in covers)]
            for ref in refs:
                print(f"::error file={path},line={number}::Issue reference {ref.group()}: "
                      "describe it in words or link the full URL")
            if refs:
                found += len(refs)
                print(f"{path}:{number}: {line.strip()[:160]}")
    if found:
        print(f"\n{found} issue reference(s). Allow a false positive in {ALLOWLIST.name}.")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
