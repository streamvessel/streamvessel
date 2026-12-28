import { PlacePermission } from '../../common/access-level';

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
    /**
     * A key whose newest entry is a delete marker, listed by Show deleted. For a folder: every key
     * under it is deleted. `size` and `lastModified` are then the newest real version's, where the
     * same page holds it.
     */
    deleted?: true;
}
