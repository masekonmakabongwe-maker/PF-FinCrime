"""Selects the evidence files each agent consults for a case.

Every real case's evidence lives in the evidence folder and is matched by
keyword + case number appearing anywhere in the filename (case-insensitive),
not by a strict prefix/suffix: real files use inconsistent separators
(hyphens, spaces, or none) and the case number isn't always right before the
extension, e.g. "customer-profile 51204.pdf", "counterparty-chain51890.pdf",
"RPL-51890-01-counterparty-bank-a..pdf".

A persona won't have every category (only the SIM-swap case has a transfer
log, for instance). Missing categories are skipped, never fabricated.
"""
from __future__ import annotations

import logging
from dataclasses import dataclass
from pathlib import Path

logger = logging.getLogger(__name__)

# Counterparty-reply files don't share one consistent name across personas
# (P2 uses RPL-{case}-NN-{who}.pdf, P4 uses {who}-response-{case}.pdf), so any
# of these keywords in a filename marks it as a counterparty reply.
COUNTERPARTY_REPLY_KEYWORDS: tuple[str, ...] = (
    "counterparty-bank",
    "licensed-casp",
    "payment-acquirer",
    "case-admin",
    "acquirer-delivery-receipt",
    "rpl-",
)

# Agents that always also receive the counterparty-reply files for the case.
AGENTS_WITH_COUNTERPARTY_REPLIES = frozenset({"recallRepatriation", "fundsTrace", "documentGenerator"})

AGENT_EVIDENCE_CATEGORIES: dict[str, tuple[str, ...]] = {
    "caseIntake": ("auth-log", "contact-note", "customer-profile", "viya-case", "transfer-log"),
    "recognitionCheck": ("auth-log", "contact-note", "statement-history", "transfer-log", "mandate-register", "merchant-descriptors"),
    "fraudAssessment": ("contact-note", "customer-profile", "auth-log", "profile-event-log", "transfer-log", "mno-feed-log", "fraud-policy"),
    "transactionClassification": ("auth-log", "statement-history", "contact-note", "transfer-log", "merchant-descriptors"),
    "fundsTrace": ("auth-log", "counterparty-chain", "acquirer-delivery-receipt"),
    "shadowCredit": ("statement-history", "contact-note", "customer-profile", "mandate-register"),
    "chargebackPreparation": ("auth-log", "contact-note", "statement-history"),
    "recallRepatriation": ("auth-log", "counterparty-chain"),
    "obligationCheck": ("auth-log", "contact-note", "profile-event-log", "viya-case", "fraud-policy"),
    # Verified against the real Document Generator input manifest: it does NOT
    # read viya-case, fraud-policy, mandate-register or merchant-descriptors.
    "documentGenerator": ("auth-log", "contact-note", "customer-profile", "statement-history", "profile-event-log", "transfer-log", "counterparty-chain"),
}


@dataclass(frozen=True)
class CaseFile:
    content: bytes
    file_name: str


def case_number_from_id(case_id: str | None) -> str:
    """FNB-51204 -> 51204. Falls back to the P1 case when no id is given."""
    if not case_id:
        return "51204"
    return case_id.replace("FNB-", "").replace("CFD-", "").strip()


def get_case_files(agent_key: str, case_num: str, case_id: str, evidence_dir: Path) -> list[CaseFile]:
    categories = AGENT_EVIDENCE_CATEGORIES.get(agent_key)
    if categories is None:
        logger.warning("No evidence-category mapping defined for agent '%s' - sending no case files.", agent_key)
        return []

    if not evidence_dir.is_dir():
        logger.warning("Evidence directory not found at %s.", evidence_dir)
        return []

    needle = case_num.lower()
    files_for_case = sorted(
        (p for p in evidence_dir.iterdir() if p.is_file() and needle in p.name.lower()),
        key=lambda p: p.name.lower(),
    )

    effective = list(categories)
    if agent_key in AGENTS_WITH_COUNTERPARTY_REPLIES:
        effective.extend(COUNTERPARTY_REPLY_KEYWORDS)

    files: list[CaseFile] = []
    added: set[str] = set()
    for category in effective:
        matches = [p for p in files_for_case if category in p.name.lower()]
        if not matches:
            logger.info("No '%s' file found for case %s - skipping, not fabricating one.", category, case_id)
            continue
        for path in matches:
            key = path.name.lower()
            if key in added:  # already picked up via another keyword - don't send it twice
                continue
            added.add(key)
            try:
                content = path.read_bytes()
            except OSError:
                logger.warning("Failed to read evidence file %s - skipping.", path, exc_info=True)
                continue
            files.append(CaseFile(content, path.name))
            logger.info("Loaded evidence file: %s (%d bytes)", path.name, len(content))

    if not files:
        # Clearly-labelled synthetic fallback, never dressed up as real evidence.
        placeholder = (
            f"Synthetic evidence placeholder for {case_id} - no real files found yet for agent '{agent_key}'."
        ).encode("utf-8")
        files.append(CaseFile(placeholder, f"placeholder-{case_num}.txt"))
        logger.warning(
            "No real evidence files found at all for case %s / agent %s. Using a single synthetic placeholder.",
            case_id,
            agent_key,
        )

    return files
