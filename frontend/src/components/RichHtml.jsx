/**
 * Renders formatter output that contains markup: agent summaries (which use
 * <b>/<br/>) and the rich report bodies built in lib/agentReports.js.
 * The content comes from the Purple Fabric agents, which can copy case text and
 * emails, so it is sanitised first (lib/safeHtml.js, security fix F5).
 */
import { safeHtml } from '../lib/safeHtml.js';

export default function RichHtml({ html, as: Tag = 'div', ...rest }) {
    return <Tag {...rest} dangerouslySetInnerHTML={{ __html: safeHtml(html) }} />;
}
