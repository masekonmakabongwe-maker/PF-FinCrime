/**
 * Renders formatter output that contains markup: agent summaries (which use
 * <b>/<br/>) and the rich report bodies built in lib/agentReports.js.
 * The content comes from the Purple Fabric agents via our own backend.
 */
export default function RichHtml({ html, as: Tag = 'div', ...rest }) {
    return <Tag {...rest} dangerouslySetInnerHTML={{ __html: html || '' }} />;
}
