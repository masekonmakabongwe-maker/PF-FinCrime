// Client-side document export. No server-side PDF library is involved:
// PDF goes through the browser's print dialog ("Save as PDF").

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

