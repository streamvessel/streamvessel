import { PlacePermission } from '../../common/access-level';
import type { HistoryAccess } from '../../common/history-access';

export interface S3Object {
    bucket: string;
    key: string;
    /** Absent only on a deleted row whose versions this page does not hold: the size is not known. */
    size?: number;
    lastModified: string;
    /**
     * What the caller may do at this key, stamped by the backend. Absent on every target with no
     * sharing concept — extension, desktop, local connections — which reads as unrestricted.
     * The backend's browse-only `null` is normalized to 'NONE' on decode; null never travels.
     */
    permission?: PlacePermission;
    /** What the caller may do with this key's history, stamped by a backend that shares it. Absent
     *  for an owner and from an older backend. */
    history?: HistoryAccess;
    /**
     * A key whose newest entry is a delete marker, listed by Show deleted. For a folder: every key
     * under it is deleted. `size` and `lastModified` are then the newest real version's, where the
     * same page holds it.
     */
    deleted?: true;
}
