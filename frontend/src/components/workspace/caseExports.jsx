import { renderToStaticMarkup } from 'react-dom/server';
import CaseFile from './CaseFile.jsx';
import { showToast } from '../../store/toastStore.js';
import { downloadAsWordDoc, printHtml } from '../../lib/exports.js';
import { formatWallClock, parseAgentJson, renderRichAgentReport } from '../../lib/agentReports.js';

const caseFileHtml = p => renderToStaticMarkup(<CaseFile p={p} forExport />);

export function downloadCaseFilePdf(p) {
    if (!printHtml(`${p.id} — Case File`, caseFileHtml(p))) {
        showToast('Pop-up blocked - allow pop-ups to export PDF.', 'flag', 'flag');
    }
}

export function downloadCaseFileDocx(p) {
    downloadAsWordDoc(`${p.id}-case-file.doc`, `${p.id} — Case File`, caseFileHtml(p));
    showToast('Case file downloaded as .doc', 'msg', 'msg');
}

// Document Generator's output is a document package rather than a reply to
// read on screen, so its result is offered as a printable PDF.
export function downloadGeneratedDocumentsPdf(p) {
    const data = p.a.documentGenerator;
    if (!data || (!data.rawText && !data.finding)) {
        showToast('Document is still generating - try again once it completes.', 'flag', 'flag');
        return;
    }
    const parsed = data.rawText ? parseAgentJson(data.rawText) : null;
    const bodyHtml = parsed
        ? renderRichAgentReport(parsed, 'documentGenerator')
        : `<div style="font-size:13px;line-height:1.6;"><b>${data.finding || ''}</b><p style="margin-top:8px;color:#5E5771;">${data.desc || ''}</p></div>`;

    const opened = printHtml(`${p.id} — Generated Documents`, `
        <div style="border-bottom:2px solid #EFEDF7;padding-bottom:12px;margin-bottom:20px;">
            <div style="font-size:20px;font-weight:800;">Generated Case Documents</div>
            <div style="font-size:12px;color:#5E5771;margin-top:4px;">${p.id} · ${p.customer} · ${formatWallClock(data.completedAt) || ''}</div>
        </div>
        ${bodyHtml}`);
    if (!opened) showToast('Pop-up blocked - allow pop-ups to download the document.', 'flag', 'flag');
}
