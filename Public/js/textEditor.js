import { state, dom, authHeaders } from './state.js';
import { sanitizeUrl, escapeHtml } from './linkUtils.js';
import { sendMutation } from './syncUtils.js';

// Images are inserted inside a small wrapper with an explicit width/height
// and a visible bottom-right handle, instead of relying on the browser's
// native `resize: both` on the <img> itself -- that CSS property isn't
// reliably supported on replaced elements like <img> across browsers, so the
// "resize box" (a viewframe) would sometimes drag without the image content
// actually scaling with it. Driving width/height with our own JS makes the
// image itself resize, not just its frame.
export async function uploadAndInsertImage(input) {
    if (!state.canEdit) return;
    const file = input.files[0];
    if (!file) return;

    const formData = new FormData();
    formData.append('image', file);
    formData.append('docId', state.documentId);

    try {
        const res = await fetch('/api/upload', { method: 'POST', headers: authHeaders(), body: formData });
        if (!res.ok) { console.error("[-] Image upload rejected:", res.status); return; }
        const data = await res.json();
        if (data.filename) {
            const wrapperHtml = `<span class="resizable-image-wrapper" contenteditable="false" style="position:relative; display:inline-block; width:300px; height:auto; vertical-align:top;">` +
                `<img src="/image/${data.filename}" style="width:100%; height:100%; display:block;" />` +
                `<span class="image-resize-handle" style="position:absolute; right:0; bottom:0; width:14px; height:14px; cursor:nwse-resize; background:rgba(255,255,255,0.35); border-top-left-radius:3px;"></span>` +
                `</span>`;
            document.execCommand('insertHTML', false, wrapperHtml);
            saveActiveTextState();
        }
    } catch (err) { console.error("[-] Image upload failed:", err); }
}

// Delegated drag handler for the resize handles above. Bound once (called
// from main.js at startup) on the persistent #editor element, so it keeps
// working for images inserted later, including ones synced in from other users.
export function initImageResizeHandles() {
    let activeResize = null;

    dom.editor.addEventListener('mousedown', (e) => {
        if (!state.canEdit) return;
        const handle = e.target.closest('.image-resize-handle');
        if (!handle) return;
        const wrapper = handle.closest('.resizable-image-wrapper');
        if (!wrapper) return;
        e.preventDefault();
        const rect = wrapper.getBoundingClientRect();
        activeResize = { wrapper, startX: e.clientX, startY: e.clientY, startWidth: rect.width, startHeight: rect.height };
    });

    window.addEventListener('mousemove', (e) => {
        if (!activeResize) return;
        const { wrapper, startX, startY, startWidth, startHeight } = activeResize;
        const newWidth = Math.max(40, Math.round(startWidth + (e.clientX - startX)));
        const newHeight = Math.max(40, Math.round(startHeight + (e.clientY - startY)));
        wrapper.style.width = `${newWidth}px`;
        wrapper.style.height = `${newHeight}px`;
    });

    window.addEventListener('mouseup', () => {
        if (activeResize) {
            saveActiveTextState();
            activeResize = null;
        }
    });
}

export function applyTextFormat(cmd, val = null) {
    if (state.canEdit) {
        document.execCommand(cmd, false, val);
        dom.editor.focus();
        saveActiveTextState();
        updateTextToolbarUI();
    }
}

// If text is selected, wraps it in a link. Otherwise prompts for link text
// too and inserts a brand new link at the cursor.
export function insertLink() {
    if (!state.canEdit) return;
    const rawUrl = prompt("Link URL:");
    if (rawUrl === null) return;
    const safeUrl = sanitizeUrl(rawUrl);
    if (!safeUrl) { alert("That doesn't look like a valid URL."); return; }

    dom.editor.focus();
    const selection = window.getSelection();
    const hasSelection = selection && selection.toString().length > 0;

    if (hasSelection) {
        document.execCommand('createLink', false, safeUrl);
        // execCommand doesn't let us set target/rel directly, so find the
        // link it just created off the current selection and add them after.
        const sel = window.getSelection();
        if (sel && sel.anchorNode) {
            const anchorEl = sel.anchorNode.nodeType === 3 ? sel.anchorNode.parentElement : sel.anchorNode;
            const linkEl = anchorEl && anchorEl.closest('a');
            if (linkEl) { linkEl.target = '_blank'; linkEl.rel = 'noopener noreferrer'; }
        }
    } else {
        const linkText = prompt("Link text:", safeUrl);
        if (!linkText) return;
        const html = `<a href="${safeUrl}" target="_blank" rel="noopener noreferrer">${escapeHtml(linkText)}</a>`;
        document.execCommand('insertHTML', false, html);
    }

    saveActiveTextState();
    updateTextToolbarUI();
}

export function saveActiveTextState() {
    localStorage.setItem(`textDocCache_${state.documentId}`, dom.editor.innerHTML);
    sendMutation(dom.editor.innerHTML);
}

// document.queryCommandValue('foreColor') returns something like "rgb(255, 51, 51)";
// convert it to hex so it can be matched against our <option value="#..."> values.
function rgbToHex(rgb) {
    const match = /^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/.exec(rgb || '');
    if (!match) return rgb;
    const toHex = (n) => parseInt(n, 10).toString(16).padStart(2, '0');
    return `#${toHex(match[1])}${toHex(match[2])}${toHex(match[3])}`;
}

// Reflects the current selection's formatting (bold/italic/underline/strike,
// alignment, font size, color) in the text toolbar controls.
export function updateTextToolbarUI() {
    if (!state.canEdit || state.docType !== 'text') return;

    document.getElementById('btn-text-bold')?.classList.toggle('active-toggle', document.queryCommandState('bold'));
    document.getElementById('btn-text-italic')?.classList.toggle('active-toggle', document.queryCommandState('italic'));
    document.getElementById('btn-text-underline')?.classList.toggle('active-toggle', document.queryCommandState('underline'));
    document.getElementById('btn-text-strike')?.classList.toggle('active-toggle', document.queryCommandState('strikeThrough'));
    document.getElementById('btn-text-left')?.classList.toggle('active-toggle', document.queryCommandState('justifyLeft'));
    document.getElementById('btn-text-center')?.classList.toggle('active-toggle', document.queryCommandState('justifyCenter'));
    document.getElementById('btn-text-right')?.classList.toggle('active-toggle', document.queryCommandState('justifyRight'));

    const sizeSelect = document.getElementById('text-font-size');
    if (sizeSelect) {
        const sizeVal = document.queryCommandValue('fontSize');
        if (sizeVal) sizeSelect.value = sizeVal;
    }

    const colorSelect = document.getElementById('text-fore-color');
    if (colorSelect) {
        const colorVal = rgbToHex(document.queryCommandValue('foreColor'));
        const validValues = Array.from(colorSelect.options).map(o => o.value);
        if (validValues.includes(colorVal)) colorSelect.value = colorVal;
    }
}
