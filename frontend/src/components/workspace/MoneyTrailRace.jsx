/* Recovery race: how much of the disputed value is still recoverable right now
   and how that figure decays over the next 72 hours. Reads `race` from
   GET /api/cases/{ref}/money-trail. Pure SVG, no library. Also exports the
   small per-hop sparkline used in the hop drawer. Every field is optional:
   callers hide the panel when `race` is missing. */
import { useMemo, useState } from 'react';
import { formatMoney } from '../../store/caseStore.js';
import { currencyPrefix } from '../../lib/fmt.js';

const TICKS = [0, 6, 12, 24, 48, 72];
const W = 560, H = 190, PL = 54, PR = 14, PT = 16, PB = 26;

function num(v) { const n = Number(v); return v === null || v === undefined || v === '' || Number.isNaN(n) ? null : n; }
function cleanCurve(curve, key) {
    if (!Array.isArray(curve)) return [];
    return curve
        .map(p => ({ hours: num(p && p.hours), v: num(p && p[key]), at: p && p.at }))
        .filter(p => p.hours !== null && p.v !== null)
        .sort((a, b) => a.hours - b.hours);
}
function hoursText(h) { return h < 1 ? 'now' : `${Math.round(h)} h`; }
function interpolate(pts, hours) {
    if (!pts.length) return null;
    if (hours <= pts[0].hours) return pts[0].v;
    for (let i = 1; i < pts.length; i += 1) {
        if (hours <= pts[i].hours) {
            const a = pts[i - 1], b = pts[i];
            const t = b.hours === a.hours ? 0 : (hours - a.hours) / (b.hours - a.hours);
            return a.v + (b.v - a.v) * t;
        }
    }
    return pts[pts.length - 1].v;
}
function shortMoney(v, currency) {
    const n = num(v);
    if (n === null) return '—';
    const abs = Math.abs(n);
    const s = abs >= 1e6 ? `${(n / 1e6).toFixed(1)}m` : abs >= 1e3 ? `${Math.round(n / 1e3)}k` : String(Math.round(n));
    return `${currencyPrefix(currency)}${s}`;
}

function RaceChart({ curve, secured, currency }) {
    const pts = useMemo(() => cleanCurve(curve, 'expected'), [curve]);
    const [hover, setHover] = useState(null);
    const sec = num(secured);
    const maxX = 72;
    const maxY = Math.max(1, ...pts.map(p => p.v), sec || 0) * 1.08;
    const sx = h => PL + (Math.min(maxX, Math.max(0, h)) / maxX) * (W - PL - PR);
    const sy = v => PT + (1 - v / maxY) * (H - PT - PB);
    if (!pts.length) return <div className="mt-empty-small">No decay curve for this case yet.</div>;

    const line = pts.map((p, i) => `${i ? 'L' : 'M'} ${sx(p.hours).toFixed(1)} ${sy(p.v).toFixed(1)}`).join(' ');
    const area = `${line} L ${sx(pts[pts.length - 1].hours).toFixed(1)} ${sy(0).toFixed(1)} L ${sx(pts[0].hours).toFixed(1)} ${sy(0).toFixed(1)} Z`;
    const yTicks = [0, 0.5, 1].map(f => (maxY / 1.08) * f);

    const onMove = ev => {
        const rect = ev.currentTarget.getBoundingClientRect();
        const x = ((ev.clientX - rect.left) / rect.width) * W;
        const hours = Math.min(maxX, Math.max(0, ((x - PL) / (W - PL - PR)) * maxX));
        setHover({ hours, v: interpolate(pts, hours) });
    };

    return (
        <svg className="mt-race-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Expected recoverable amount over the next 72 hours" onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
            {yTicks.map((v, i) => (
                <g key={i}>
                    <line x1={PL} x2={W - PR} y1={sy(v)} y2={sy(v)} stroke="var(--border-soft)" strokeWidth="1" />
                    <text x={PL - 6} y={sy(v) + 3.5} textAnchor="end" fontSize="9.5" fill="var(--text-3)" fontFamily="var(--mono)">{shortMoney(v, '')}</text>
                </g>
            ))}
            <path d={area} fill="var(--purple-500, #7C3AED)" opacity="0.14" />
            <path d={line} fill="none" stroke="var(--purple-700)" strokeWidth="2" strokeLinejoin="round" />
            {sec !== null && (
                <g>
                    <line x1={PL} x2={W - PR} y1={sy(sec)} y2={sy(sec)} stroke="var(--green-700, #15803D)" strokeWidth="1.2" strokeDasharray="5 4" />
                    <text x={W - PR} y={sy(sec) - 4} textAnchor="end" fontSize="9.5" fontWeight="700" fill="var(--green-700, #15803D)">secured {formatMoney(sec, currency)}</text>
                </g>
            )}
            <line x1={sx(0)} x2={sx(0)} y1={PT} y2={H - PB} stroke="var(--text)" strokeWidth="1.2" />
            <text x={sx(0) + 4} y={PT + 9} fontSize="9.5" fontWeight="700" fill="var(--text)">now</text>
            {TICKS.map(t => (
                <g key={t}>
                    <line x1={sx(t)} x2={sx(t)} y1={H - PB} y2={H - PB + 4} stroke="var(--text-3)" />
                    <text x={sx(t)} y={H - PB + 15} textAnchor="middle" fontSize="9.5" fill="var(--text-3)" fontFamily="var(--mono)">{t === 0 ? '0' : `${t}h`}</text>
                </g>
            ))}
            <line x1={PL} x2={W - PR} y1={H - PB} y2={H - PB} stroke="var(--border)" />
            {hover && hover.v !== null && (
                <g pointerEvents="none">
                    <line x1={sx(hover.hours)} x2={sx(hover.hours)} y1={PT} y2={H - PB} stroke="var(--purple-700)" strokeWidth="1" strokeDasharray="3 3" />
                    <circle cx={sx(hover.hours)} cy={sy(hover.v)} r="3.5" fill="var(--purple-700)" stroke="var(--white, #fff)" strokeWidth="1.5" />
                    {(() => {
                        const label = `${hoursText(hover.hours)} · ${formatMoney(hover.v, currency)}`;
                        const lw = label.length * 6.4 + 14;
                        const left = sx(hover.hours) + lw + 10 > W - PR;
                        const bx = left ? sx(hover.hours) - lw - 8 : sx(hover.hours) + 8;
                        const by = Math.max(PT, Math.min(sy(hover.v) - 11, H - PB - 22));
                        return (
                            <g>
                                <rect x={bx} y={by} width={lw} height={20} rx="6" fill="var(--text)" opacity="0.92" />
                                <text x={bx + lw / 2} y={by + 13.5} textAnchor="middle" fontSize="10.5" fontFamily="var(--mono)" fill="var(--white, #fff)">{label}</text>
                            </g>
                        );
                    })()}
                </g>
            )}
        </svg>
    );
}

function DropTile({ label, value, now, currency }) {
    const v = num(value), n = num(now);
    const drop = v !== null && n !== null ? n - v : null;
    return (
        <div className="mt-race-tile">
            <div className="l">{label}</div>
            <div className="v mono">{formatMoney(v, currency)}</div>
            {drop !== null && drop > 0.005 && <div className="d mono">−{formatMoney(drop, currency)}</div>}
            {drop !== null && drop <= 0.005 && <div className="d flat">no change</div>}
        </div>
    );
}

export default function RecoveryRace({ race, currency: fallbackCurrency, onOpenHop, inPlay }) {
    if (!race || typeof race !== 'object') return null;
    const currency = race.currency || fallbackCurrency || null;
    const drop = race.biggest_drop && typeof race.biggest_drop === 'object' ? race.biggest_drop : null;
    const dropText = drop && drop.text ? String(drop.text) : null;
    return (
        <section className="mt-race" aria-label="Recovery race">
            <div className="mt-race-left">
                <div className="mt-race-l">Expected recovery now</div>
                <div className="mt-race-big mono">{formatMoney(race.recoverable_now, currency)}</div>
                <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>what the likelihoods add up to, out of {formatMoney(inPlay, currency)} in play</div>
                <div className="mt-race-tiles">
                    <DropTile label="in 6 h" value={race.in_6h} now={race.recoverable_now} currency={currency} />
                    <DropTile label="in 24 h" value={race.in_24h} now={race.recoverable_now} currency={currency} />
                    <DropTile label="in 72 h" value={race.in_72h} now={race.recoverable_now} currency={currency} />
                </div>
            </div>
            <div className="mt-race-right">
                <div className="mt-race-l">Expected recoverable over the next 72 h if nothing more is done <span className="muted" style={{ fontWeight: 400, textTransform: 'none', letterSpacing: 0 }}>· each hop&apos;s chance of recovery falls as its window closes; the dashed line is what is already secured</span></div>
                <RaceChart curve={race.curve} secured={race.secured} currency={currency} />
                {dropText && (
                    <div className={`mt-race-drop${drop.hopId && onOpenHop ? ' link' : ''}`} onClick={drop.hopId && onOpenHop ? () => onOpenHop(drop.hopId) : undefined} role={drop.hopId && onOpenHop ? 'button' : undefined}>
                        {dropText}{drop.hopId ? <span className="mt-alert-hop"> {drop.hopId}</span> : null}
                    </div>
                )}
            </div>
        </section>
    );
}

/* Tiny 72-hour sparkline for a single hop's curve (expected, or p when expected is absent). */
export function HopSparkline({ curve, currency, width = 220, height = 44 }) {
    const key = Array.isArray(curve) && curve.some(p => p && num(p.expected) !== null) ? 'expected' : 'p';
    const pts = useMemo(() => cleanCurve(curve, key), [curve, key]);
    if (key === 'p' || pts.length < 2) return null;   // a percentage-only curve is not shown (no source for it)
    const maxX = Math.max(72, ...pts.map(p => p.hours));
    const maxY = Math.max(1e-9, ...pts.map(p => p.v));
    const pad = 3;
    const sx = h => pad + (h / maxX) * (width - pad * 2);
    const sy = v => pad + (1 - v / maxY) * (height - pad * 2 - 10);
    const line = pts.map((p, i) => `${i ? 'L' : 'M'} ${sx(p.hours).toFixed(1)} ${sy(p.v).toFixed(1)}`).join(' ');
    const area = `${line} L ${sx(pts[pts.length - 1].hours).toFixed(1)} ${height - 10} L ${sx(pts[0].hours).toFixed(1)} ${height - 10} Z`;
    const first = pts[0], last = pts[pts.length - 1];
    const fmt = v => (key === 'expected' ? formatMoney(v, currency) : `${Math.round(v * 100)}%`);
    return (
        <div className="mt-spark">
            <div className="mt-spark-l">Next 72 h <span className="muted">{fmt(first.v)} → {fmt(last.v)}</span></div>
            <svg viewBox={`0 0 ${width} ${height}`} width="100%" height={height} role="img" aria-label="Recovery likelihood over the next 72 hours">
                <path d={area} fill="var(--purple-500, #7C3AED)" opacity="0.14" />
                <path d={line} fill="none" stroke="var(--purple-700)" strokeWidth="1.6" strokeLinejoin="round" />
                {TICKS.filter(t => t <= maxX).map(t => <text key={t} x={sx(t)} y={height - 1} textAnchor={t === 0 ? 'start' : t === maxX ? 'end' : 'middle'} fontSize="8.5" fill="var(--text-3)" fontFamily="var(--mono)">{t}h</text>)}
            </svg>
        </div>
    );
}
