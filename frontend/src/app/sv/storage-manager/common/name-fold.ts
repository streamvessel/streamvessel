import { ConnectorCapabilities } from '../connectors/capabilities';

/** How a connector compares two names: as they are, or with case folded where it ignores case. */
export type NameFold = (name: string) => string;

/**
 * The fold for a connector's names, or undefined where names compare as they are. Upper case, as
 * NTFS folds: its table maps each character to its capital.
 */
export function nameFoldOf(caps: Pick<ConnectorCapabilities, 'caseInsensitiveNames'> | undefined): NameFold | undefined {
    return caps?.caseInsensitiveNames ? name => name.toUpperCase() : undefined;
}

/** Whether `a` and `b` are one name to that connector. */
export function sameName(fold: NameFold | undefined, a: string, b: string): boolean {
    return fold ? fold(a) === fold(b) : a === b;
}

/** A set of names that holds and finds each by its fold: `Report.txt` is found as `report.txt`. */
class FoldedNames extends Set<string> {
    constructor(private readonly fold: NameFold) {
        super();
    }

    override add(name: string): this {
        return super.add(this.fold(name));
    }

    override has(name: string): boolean {
        return super.has(this.fold(name));
    }

    override delete(name: string): boolean {
        return super.delete(this.fold(name));
    }
}

/** A set of names compared as the connector compares them; a plain Set where it keeps case. */
export function nameSet(fold: NameFold | undefined, names: Iterable<string> = []): Set<string> {
    const set = fold ? new FoldedNames(fold) : new Set<string>();
    for (const name of names) {
        set.add(name);
    }
    return set;
}
