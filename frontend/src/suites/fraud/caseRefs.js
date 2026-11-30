/* Case ids are database references (CASE-PQR-51204 …) and pass through unchanged.
   The map below joins the old in-browser persona ids (FNB-51204 …) to their
   database cases, kept for anything that still holds one of those ids. */
const BY_NUMBER = { '51204': 'CASE-PQR-51204', '51890': 'CASE-PQR-51890', '52377': 'CASE-PQR-52377', '53042': 'CASE-PQR-53042' };

export function dbCaseReference(personaId) {
    if (!personaId) return null;
    if (String(personaId).startsWith('CASE-')) return personaId;
    const m = String(personaId).match(/(\d{5})/);
    return m ? BY_NUMBER[m[1]] || null : null;
}
