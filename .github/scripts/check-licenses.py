#!/usr/bin/env python3
"""Fails when a dependency is under the GPL or the AGPL, or declares no license.

    check-licenses.py npm <license-checker JSON>
    check-licenses.py gradle <gradle-license-report index.json>

A package that offers the GPL as one choice among others is fine once it is on
the allowlist (license-allowlist.txt, next to this script): one fnmatch pattern
per line, matched against the npm package name or the Gradle group:artifact. It
still fails unless one way to take it avoids the GPL: an npm expression is
read with its AND and OR, and the licenses a Gradle module lists are
alternatives. The LGPL is not the GPL and passes.
"""

import fnmatch
import json
import re
import sys
from pathlib import Path

ALLOWLIST = Path(__file__).with_name("license-allowlist.txt")
GPL = re.compile(
    r"(?<![a-z])A?GPL(?![a-uw-z])|(?<!lesser )(?<!library )general public licen[cs]e|affero",
    re.IGNORECASE,
)
NONE = {"", "unknown", "unlicensed", "none"}


def avoids_gpl(expression):
    """Whether some way to satisfy a license expression needs no GPL license.

    AND binds tighter than OR, as in SPDX. Text that is not an expression, such
    as a license name from a POM, is one license.
    """
    tokens = re.findall(r"[()]|[^\s()]+", expression)
    pos = 0

    def peek():
        return tokens[pos].upper() if pos < len(tokens) else None

    def either():
        nonlocal pos
        result = both()
        while peek() == "OR":
            pos += 1
            result = both() or result
        return result

    def both():
        nonlocal pos
        result = single()
        while peek() == "AND":
            pos += 1
            result = single() and result
        return result

    def single():
        nonlocal pos
        if peek() == "(":
            pos += 1
            result = either()
            if peek() != ")":
                raise ValueError(expression)
            pos += 1
            return result
        start = pos
        while peek() not in (None, "(", ")", "AND", "OR"):
            pos += 1
        if pos == start:
            raise ValueError(expression)
        return not GPL.search(" ".join(tokens[start:pos]))

    try:
        result = either()
        if pos != len(tokens):
            raise ValueError(expression)
        return result
    except ValueError:
        return not GPL.search(expression)


def npm(report):
    for key, info in report.items():
        name = key.rsplit("@", 1)[0]
        licenses = info.get("licenses") or []
        if isinstance(licenses, str):
            licenses = [licenses]
        yield key, name, [l for l in licenses if l.strip().lower() not in NONE]


def gradle(report):
    for module in report["dependencies"]:
        name = module["moduleName"]
        licenses = [l.get("moduleLicense") for l in module.get("moduleLicenses") or []]
        yield f"{name}:{module['moduleVersion']}", name, [l for l in licenses if l]


def main(kind, path):
    allowed = [
        line.strip()
        for line in ALLOWLIST.read_text(encoding="utf-8").splitlines()
        if line.strip() and not line.startswith("#")
    ]
    report = json.loads(Path(path).read_text(encoding="utf-8"))
    failures = 0
    for package, name, licenses in {"npm": npm, "gradle": gradle}[kind](report):
        if not licenses:
            problem = "declares no license"
        elif any(GPL.search(l) for l in licenses) and (
            not any(fnmatch.fnmatch(name, pattern) for pattern in allowed)
            or not any(avoids_gpl(l) for l in licenses)
        ):
            problem = "is under the GPL or the AGPL: " + "; ".join(licenses)
        else:
            continue
        failures += 1
        print(f"::error::{package} {problem}")
    print(f"{failures} problem(s) in {path}")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main(*sys.argv[1:]))
