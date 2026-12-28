"""Compare two OSV-Scanner JSON reports and fail on the vulnerabilities the second one adds.

    python3 new-vulns.py BASE.json HEAD.json   # a pull request: exit 1 if HEAD adds any
    python3 new-vulns.py - HEAD.json           # no base to compare: report only, exit 0

A vulnerability is the pair (package, advisory id), not the installed version, so bumping a
package that still carries the same advisory adds nothing. The known ones stay listed in the job
summary; the gate only stops them from growing. Both reports come from the same run, against the
same advisory database, so an advisory published today never fails a pull request that did not
touch the dependency it names.
"""
import json
import os
import sys


def vulns(path):
    found = {}
    if path == '-':
        return found
    with open(path) as f:
        report = json.load(f)
    for result in report.get('results') or []:
        for pkg in result.get('packages') or []:
            name = pkg['package']['name']
            version = pkg['package'].get('version', '')
            for group in pkg.get('groups') or []:
                key = (name, min(group['ids']))
                found[key] = (version, group.get('max_severity') or '?')
    return found


def table(rows):
    lines = ['| Package | Version | Advisory | Severity |', '|---|---|---|---|']
    for (name, vid), (version, severity) in sorted(rows.items()):
        lines.append(f'| `{name}` | {version} | [{vid}](https://osv.dev/{vid}) | {severity} |')
    return '\n'.join(lines)


def main():
    base_path, head_path = sys.argv[1], sys.argv[2]
    base, head = vulns(base_path), vulns(head_path)
    no_base = base_path == '-'
    added = {} if no_base else {k: v for k, v in head.items() if k not in base}
    gone = [k for k in base if k not in head]

    out = ['## OSV-Scanner']
    if no_base:
        out.append(f'{len(head)} known vulnerabilities (no dependency change to compare, nothing fails).')
    else:
        out.append(f'{len(head)} known, {len(added)} added by this change, {len(gone)} fixed by it.')
    if added:
        out += ['', '### Added by this change', table(added)]
    if head:
        out += ['', '<details><summary>All known</summary>', '', table(head), '', '</details>']
    text = '\n'.join(out) + '\n'

    print(text)
    summary = os.environ.get('GITHUB_STEP_SUMMARY')
    if summary:
        with open(summary, 'a') as f:
            f.write(text)
    for (name, vid), (version, _) in sorted(added.items()):
        print(f'::error title=OSV-Scanner::{name} {version} adds {vid} (https://osv.dev/{vid})')
    return 1 if added else 0


if __name__ == '__main__':
    sys.exit(main())
