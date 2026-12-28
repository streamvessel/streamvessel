/**
 * A name every system accepts, as a browser download gets one: a Drive file may be called `a/b`,
 * and Windows refuses the `:` of a timestamped log. Each refused character becomes `_`.
 */
export function localName(name: string): string {
    const safe = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/[. ]+$/, '');
    return safe === '' ? 'download' : safe;
}
