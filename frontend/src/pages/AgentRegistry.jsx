/* Agent registry: every agent in both suites on one runtime (mock page, static catalogue). */
import { Crumb, Kpi, chip } from '../shell/Shell.jsx';
import Ic from '../shell/icons.jsx';
import { AGENTS as FRAUD_AGENTS } from '../data/constants.js';

const FRAUD_WHERE = {
    caseIntake: 'Gate 01 · Case Summary', recognitionCheck: 'Gate 01 · Case Summary', fraudAssessment: 'Gate 02 · Fraud Assessment',
    transactionClassification: 'Gate 03 · Recovery', fundsTrace: 'Gate 03 · Recovery', shadowCredit: 'Gate 04 · Customer Position',
    chargebackPreparation: 'Gate 05 · Recovery Actions', recallRepatriation: 'Gate 05 · Recovery Actions', obligationCheck: 'Gate 06 · Obligations',
    documentGenerator: 'Gate 06 · Obligations', messageComposer: 'Cross-stage',
};
const CDD = [
    ['KYC Profile', 'Tier 1 · Data collection', 'Profile changes since last review from the KYC vault'],
    ['Transactions', 'Tier 1 · Data collection', '12-month inflows, corridors, cash ratio and anomalies'],
    ['PEP', 'Tier 1 · Data collection', 'PEP / RCA screening'],
    ['Sanctions', 'Tier 1 · Data collection', 'OFSI, OFAC, UN, EU on customer and counterparties'],
    ['Adverse Media', 'Tier 1 · Data collection', 'News corpus with relevance filtering'],
    ['Companies House', 'Tier 1 · Data collection', 'Directorships and appointments since last review'],
    ['External Signals', 'Tier 1 · Data collection', 'Electoral roll, Land Registry, offshore leaks'],
    ['Vulnerability', 'Tier 2 · Gating', 'Vulnerability score and routing before any contact'],
    ['Risk Scoring', 'Tier 2 · Reasoning', 'Rating delta against firm policy triggers'],
    ['Pre-Call', 'Tier 2 · Gating', 'Tipping-off and vulnerability gates, scoped questions'],
    ['Call Digital Expert', 'Tier 3 · Voice', 'Scoped outbound call (ElevenLabs)'],
    ['Post-Call', 'Tier 3 · Voice', 'Reads the transcript and issues the disposition'],
    ['Report Writer', 'Tier 3 · Case file', 'Narrative case file with evidence index'],
    ['SAR Writer', 'Tier 3 · SAR', 'NCA 9-section SAR draft for MLRO review'],
];

export default function AgentRegistry() {
    const fraud = Object.entries(FRAUD_AGENTS).map(([k, a]) => ['fraud', a.label || a.name || k, FRAUD_WHERE[k] || 'Stage', a.desc || a.summary || a.role || '']);
    const rows = [...fraud, ...CDD.map(c => ['cdd', ...c])];
    return (
        <div className="pf-page">
            <div className="ph"><div><Crumb root="Command centre" rootTo="/home" t="Digital expert registry" /><h1>Digital expert registry</h1><div className="sub">Every digital expert in every suite, on one Purple Fabric runtime. Agreement and override rates fill in as decisions are recorded.</div></div>
                <div className="acts"><button className="pbtn pri"><Ic name="spark" size={14} />Open digital expert studio</button></div></div>
            <div className="grid g4" style={{ marginBottom: 14 }}>
                <Kpi l="Digital experts in production" v={rows.length} d={`${fraud.length} fraud · ${CDD.length} CDD`} />
                <Kpi l="Runtime" v="1" d="Purple Fabric · idxpdemo tenant" />
                <Kpi l="Runs (24h)" v="—" d="from agent_runs once suites write to it" />
                <Kpi l="Failed / retried (24h)" v="—" d="" />
            </div>
            <div className="card"><div className="tscroll"><table className="tbl"><thead><tr><th>Suite</th><th>Digital expert</th><th>Where it runs</th><th style={{ minWidth: 260 }}>What it does</th><th>Agreement</th><th>Override</th></tr></thead><tbody>
                {rows.map((a, i) => <tr key={i}><td>{chip(a[0] === 'fraud' ? 'Fraud' : 'CDD', a[0] === 'fraud' ? 'brand' : 'blue')}</td><td className="b nowrap">{a[1]}</td><td className="sm muted nowrap">{a[2]}</td><td className="sm">{a[3]}</td><td className="muted">—</td><td className="muted">—</td></tr>)}
            </tbody></table></div></div>
        </div>
    );
}
