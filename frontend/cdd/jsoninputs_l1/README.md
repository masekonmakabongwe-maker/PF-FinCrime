# CDD v0.1 — Per-Persona Mock Input Bundle

5 persona folders. Each folder contains **8 input files** that the 7 Tier 1 agents + Trigger Agent consume.

## Folder structure

```
personas/
├── CB-50281937/                     (Persona 1 — Auto-close)
│   ├── case_trigger.json            → Trigger Agent
│   ├── kyc_profile.json             → KYC Profile Agent
│   ├── transactions.json            → Transaction Agent
│   ├── pep.json                     → PEP Agent
│   ├── sanctions.json               → Sanctions Agent
│   ├── adverse_media.json           → Adverse Media Agent
│   ├── companies_house.json         → Companies House Agent
│   └── external_signals.json        → External Signals Agent
├── CB-19384726/                     (Persona 2 — Escalate, no voice)
│   └── ... same 8 files ...
├── CB-48271905/                     (Persona 3 — Escalate, with voice — DEMO HEADLINER)
├── CB-71203984/                     (Persona 4 — Vulnerable, route to human)
└── CB-66103928/                     (Persona 5 — Tipping-off suppress voice)
```

5 folders × 8 files = **40 input files**.

## Persona index

| Customer ID | Persona | Disposition | Voice? |
|---|---|---|---|
| `CB-50281937` | P1 — Auto-close (NHS doctor, clean periodic) | auto-close | No (no residual gaps) |
| `CB-19384726` | P2 — Escalate without voice (contractor, adverse media + tipping-off) | escalate | No (POCA 2002) |
| `CB-48271905` | P3 — Escalate with voice (Premier consultant, RCA Tier 3, Lagos inheritance) | escalate | **Yes — full voice call** |
| `CB-71203984` | P4 — Vulnerable, route to human (78yo, new "son" payee) | escalate-human | No (vulnerability) |
| `CB-66103928` | P5 — Tipping-off suppress voice (TM-driven, post-SAR) | exit-sar | No (POCA 2002) |

## How agents load their input (S3-compatible)

```python
import boto3, json

def load_kyc(customer_id):
    s3 = boto3.client("s3")
    obj = s3.get_object(Bucket="cdd-mock-data", Key=f"personas/{customer_id}/kyc_profile.json")
    return json.loads(obj["Body"].read())

# Or for local dev:
def load_kyc_local(customer_id):
    with open(f"personas/{customer_id}/kyc_profile.json") as f:
        return json.load(f)
```

The agent then receives a single JSON document and must:
1. Skip the `$schema` and `$contract` documentation fields (engineers strip these at runtime, or the agent ignores them)
2. Reason over the `vaultRecord` / `transactions` / `providers` etc. payload
3. Produce its structured output per the contract documented in each file

## Conventions

- **`$schema` and `$contract` keys** at the top of each file are documentation. Engineers can strip them at runtime, or leave them in (the agent's prompt should ignore unknown `$`-prefixed fields).
- **Customer names** appear as `[customer N]` placeholders. Engineers substitute synthetic display names at demo time.
- **Time references** use `DAY1-T+0s`, `DAY-T-1825d` etc. — relative to the demo's notional Day 1.
- **Numbers are concrete and consistent** within each persona — the £165K declared income in P3's KYC matches the salary aggregate in P3's transactions, which contextualises the £754K Lagos-corridor inflows.

## Cross-persona consistency checks

| Persona | Inflows | Outflows | Net | Cash ratio | Story coherence |
|---|---:|---:|---:|---:|---|
| P1 | £52,040 | £49,280 | £2,760 | 0% | NHS SHO salary tracks pay band; no anomalies |
| P2 | £71,406 | £65,070 | £6,336 | 12.4% | Self-employed contractor; trade-typical cash |
| P3 | £919,500 | £295,400 | £624,100 | 0% | +224% YoY; £754K Lagos corridor explains the question for voice |
| P4 | £23,280 | £22,234 | £1,046 | 0% | Stable retiree + £14,200 trigger to "Mark Stevens son" |
| P5 | £59,490 | £55,600 | £3,890 | 24.6% | Structuring pattern + £14,200 onward to high-risk corridor |

## Agent-by-agent positive hits across personas (for engineer test reference)

| Agent | P1 | P2 | P3 | P4 | P5 |
|---|---|---|---|---|---|
| KYC Profile | clean | clean | 3 material changes (employer, income, net worth) | clean | clean |
| Transaction | no anomalies | no anomalies | high YoY + Lagos corridor | first-time-large-payee anomaly | structuring + onward-transfer anomalies |
| PEP | clean | sub-threshold near-miss (discount) | **RCA Tier 3 hit on father** | sub-threshold near-miss (discount) | clean |
| Sanctions | clean | clean | clean | clean | sanctioned-adjacent jurisdiction concern |
| Adverse Media | 3 noise hits (filter all) | **1 HIGH-severity HMRC tax-fraud hit** | 2 noise hits (filter all) | clean | 1 noise hit (filter) |
| Companies House | empty | sole trader | 2 new NG directorships (cross-jurisdictional) | empty | empty |
| External Signals | electoral match, no property | electoral match + 1 property | electoral match + £720K UK property + £380K declared inheritance gap | electoral match + mortgage-free home | electoral match, no property |

## Validation

```bash
# Validate all 40 files parse
for d in personas/CB-*/; do
  for f in $d*.json; do
    python3 -c "import json; json.load(open('$f'))" && echo "OK: $f"
  done
done
```
