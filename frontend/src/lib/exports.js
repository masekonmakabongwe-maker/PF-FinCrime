// Client-side document exports. No server-side PDF/Word library is involved:
// PDF goes through the browser's print dialog ("Save as PDF"), and the Word
// export is an HTML document saved as .doc, which Word and LibreOffice open
// as an editable document.

const PRINT_CSS = `
    body { font-family: 'Plus Jakarta Sans', Arial, sans-serif; color: #150F26; padding: 32px; max-width: 900px; margin: 0 auto; }
    * { box-sizing: border-box; }
    @media print { .cf-actions { display: none !important; } }
`;

/** Opens a print-styled window. Returns false if the pop-up was blocked. */
export function printHtml(title, bodyHtml) {
    const win = window.open('', '_blank');
    if (!win) return false;
    win.document.write(`<!DOCTYPE html><html><head><title>${title}</title><style>${PRINT_CSS}</style></head><body>${bodyHtml}</body></html>`);
    win.document.close();
    win.onload = () => { win.focus(); win.print(); };
    return true;
}

export function downloadAsWordDoc(fileName, title, bodyHtml) {
    const htmlContent = `<!DOCTYPE html><html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40">
        <head><meta charset="utf-8"><title>${title}</title>
        <style>body { font-family: Calibri, Arial, sans-serif; color: #150F26; } * { box-sizing: border-box; }</style>
        </head><body>${bodyHtml}</body></html>`;
    const blob = new Blob(['﻿', htmlContent], { type: 'application/msword' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
}
