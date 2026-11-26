// Thin client for the FastAPI backend. Same-origin by default; set
// VITE_API_BASE_URL at build time if the API is hosted elsewhere.
const API_BASE = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/$/, '');

/**
 * Runs one agent for a case. Resolves with the backend's JSON body
 * ({ success, outputText?, message?, filesUsed? }) for any HTTP status that
 * carries JSON; rejects only when the server can't be reached or replies
 * with something that isn't JSON.
 */
export async function runAgent({ caseId, agentKey, upstreamOutputs }) {
    const res = await fetch(`${API_BASE}/api/fraud/run-agent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ caseId, agentKey, upstreamOutputs }),
    });
    return res.json();
}
