/* Module-level cache of the per-case read models the workspace tabs fetch
   (forensic timeline, money trail, obligations, individual source records), keyed by case
   reference. A tab renders the cached response the moment it mounts and
   refreshes in the background; the store invalidates a case whenever it
   performs an action on it, so the next mount fetches fresh. */
const cases = new Map();

function entry(ref) {
    let e = cases.get(ref);
    if (!e) { e = { data: {}, sources: new Map() }; cases.set(ref, e); }
    return e;
}

/** Cached response for `kind` ('timeline' | 'moneyTrail' | 'obligations') or undefined. */
export function getCached(ref, kind) {
    if (!ref) return undefined;
    const e = cases.get(ref);
    return e ? e.data[kind] : undefined;
}

export function setCached(ref, kind, value) {
    if (!ref) return;
    entry(ref).data[kind] = value;
}

/** Cached source record for table/id, or undefined. */
export function getSourceRecord(ref, table, id) {
    if (!ref) return undefined;
    const e = cases.get(ref);
    return e ? e.sources.get(`${table}/${id}`) : undefined;
}

export function setSourceRecord(ref, table, id, record) {
    if (!ref) return;
    entry(ref).sources.set(`${table}/${id}`, record);
}

/** Drops everything cached for one case (after an action changed it). */
export function invalidateCase(ref) {
    if (ref) cases.delete(ref);
}

export function clearCaseCache() {
    cases.clear();
}

/* Opening a case fetches every tab's read model once, in parallel, so switching
   tabs costs nothing. A tab that mounts later finds its answer cached and only
   refreshes in the background. Runs once per case until the case is invalidated. */
const inflight = new Map();
export function prefetchCase(ref, api) {
    if (!ref || inflight.has(ref)) return;
    const kinds = [['timeline', 'timeline'], ['moneyTrail', 'money-trail'], ['obligations', 'obligations'], ['links', 'links']];
    const wanted = kinds.filter(([kind]) => getCached(ref, kind) === undefined);
    if (!wanted.length) return;
    const p = Promise.all(wanted.map(([kind, path]) => api(`/api/cases/${encodeURIComponent(ref)}/${path}`).then(d => setCached(ref, kind, d)).catch(() => {})))
        .finally(() => inflight.delete(ref));
    inflight.set(ref, p);
}
