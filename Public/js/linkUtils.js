// Shared by the text editor and sheet editor's "Link" buttons.

// Rejects javascript: URLs (a classic XSS vector for user-supplied links)
// and adds https:// if the person didn't type a scheme themselves.
export function sanitizeUrl(rawUrl) {
    const trimmed = (rawUrl || '').trim();
    if (!trimmed) return null;
    if (/^javascript:/i.test(trimmed)) return null;
    if (/^mailto:/i.test(trimmed)) return trimmed;
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) return trimmed;
    return `https://${trimmed}`;
}

// Escapes text before it's dropped into an HTML string via insertHTML/innerHTML,
// so link text typed by the user can't inject markup.
export function escapeHtml(str) {
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
}
