/* The one way markup from outside reaches the page (security fix F5).
   Agent outputs, case text and customer emails can carry HTML. Before any of it is
   rendered with dangerouslySetInnerHTML it goes through DOMPurify: tags and
   attributes that run code (script, iframe, on...= handlers, javascript: links)
   are removed; formatting (b, br, lists, tables, class, style, data-*) stays. */
import DOMPurify from 'dompurify';

const OPTIONS = {
    USE_PROFILES: { html: true },
    // inline style attributes stay (the report layouts use them; they cannot run code),
    // <button> stays (the clickable facts in letters), forms and frames go
    FORBID_TAGS: ['style', 'form', 'input', 'textarea', 'select', 'iframe', 'object', 'embed'],
    ALLOW_DATA_ATTR: true,
    ADD_ATTR: ['target'],
};

// links that leave the page open in a new tab without access back to it
DOMPurify.addHook('afterSanitizeAttributes', node => {
    if (node.tagName === 'A' && node.getAttribute('target') === '_blank') node.setAttribute('rel', 'noopener noreferrer');
});

export function safeHtml(html) {
    return html ? DOMPurify.sanitize(String(html), OPTIONS) : '';
}
