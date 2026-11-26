from pathlib import Path

from app.services.evidence import case_number_from_id, get_case_files

EVIDENCE_DIR = Path(__file__).resolve().parent.parent / "evidence"


def names(agent_key: str, case_num: str) -> list[str]:
    return [f.file_name for f in get_case_files(agent_key, case_num, f"FNB-{case_num}", EVIDENCE_DIR)]


def test_case_number_from_id():
    assert case_number_from_id("FNB-51204") == "51204"
    assert case_number_from_id("CFD-47958") == "47958"
    assert case_number_from_id("") == "51204"
    assert case_number_from_id(None) == "51204"


def test_case_intake_files_for_p1_match_real_manifest():
    assert names("caseIntake", "51204") == [
        "auth-log-51204.pdf",
        "contact-note-51204.pdf",
        "customer-profile 51204.pdf",
        "viya-case-51204.docx",
    ]


def test_fraud_assessment_keeps_category_order():
    assert names("fraudAssessment", "51204") == [
        "contact-note-51204.pdf",
        "customer-profile 51204.pdf",
        "auth-log-51204.pdf",
        "profile-event-log 51204.pdf",
        "fraud-policy51204.docx",
    ]


def test_recall_agent_also_gets_counterparty_replies_without_duplicates():
    files = names("recallRepatriation", "51890")
    assert files[:2] == ["auth-log-51890.pdf", "counterparty-chain51890.pdf"]
    assert any(f.startswith("RPL-51890-") for f in files)
    assert len(files) == len(set(files))


def test_files_never_leak_across_cases():
    assert all("53042" in f for f in names("documentGenerator", "53042"))


def test_unknown_agent_sends_no_files():
    assert names("notAnAgent", "51204") == []


def test_placeholder_when_case_has_no_files(tmp_path):
    files = get_case_files("caseIntake", "99999", "FNB-99999", tmp_path)
    assert [f.file_name for f in files] == ["placeholder-99999.txt"]
    assert b"Synthetic evidence placeholder" in files[0].content
