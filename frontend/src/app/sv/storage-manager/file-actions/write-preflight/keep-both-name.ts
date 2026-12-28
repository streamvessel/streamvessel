/**
 * The name "Keep both" writes: `report (1).pdf`, `report (2).pdf`, … — the first that `taken`
 * does not hold, compared case-sensitively as S3 and WebDAV compare keys. A dotfile or a name
 * without an extension takes the number at its end (`.env (1)`), and a number already there is
 * counted on from rather than nested (`a (1).txt` becomes `a (2).txt`, never `a (1) (1).txt`).
 */
export function keepBothName(name: string, taken: ReadonlySet<string>): string {
    const dot = name.lastIndexOf('.');
    const hasExtension = dot > 0;
    const stem = hasExtension ? name.slice(0, dot) : name;
    const extension = hasExtension ? name.slice(dot) : '';
    const numbered = /^(.*) \((\d+)\)$/.exec(stem);
    const base = numbered ? numbered[1] : stem;
    let n = numbered ? Number(numbered[2]) + 1 : 1;
    while (taken.has(`${base} (${n})${extension}`)) {
        n++;
    }
    return `${base} (${n})${extension}`;
}
