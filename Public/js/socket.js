import { state, dom, hasAdminAuthority } from './state.js';
import { renderDirectoryListing, syncAdminDirectoryView, adminGlobalRename } from './directory.js';
import { saveActiveTextState } from './textEditor.js';
import { buildMatrixGrid, renderMatrixState, saveActiveSheetStateToServer } from './sheetEditor.js';
import { buildDiagramCanvas, renderDiagram, saveActiveDiagramStateToServer } from './diagramEditor.js';
import { handleMutationAck, clearPendingAcks } from './syncUtils.js';

let reconnectAttempts = 0;
let reconnectTimeoutId = null;

export function renderIdDisplay() {
    const container = document.getElementById('id-display-container');
    const title = state.globalDatabaseDirectory[state.documentId]?.name || state.documentId;
    container.innerHTML = hasAdminAuthority(state.currentRole) ? `<input type="text" class="id-edit-input" value="${title}" onchange="performLiveRename(this.value)" />` : `<span style="color:#ffffff;">${title}</span>`;
}

export function performLiveRename(newName) {
    if (hasAdminAuthority(state.currentRole) && newName.trim()) adminGlobalRename(state.documentId, newName);
}

export function launchEditor(id) {
    state.documentId = id;
    document.getElementById('dashboard-view').style.display = 'none';
    document.getElementById('editor-view').style.display = 'flex';
    document.getElementById('url-text').textContent = window.location.href;
    reconnectAttempts = 0;
    connectSocket();
}

// Pulled out from launchEditor so the exact same connection logic can run
// again on reconnect -- including re-sending INITIALIZE_SESSION, since the
// server tracks canEdit/docId per WebSocket connection, and a brand new
// socket after a drop means the server has no memory of the old one.
function connectSocket() {
    if (reconnectTimeoutId) { clearTimeout(reconnectTimeoutId); reconnectTimeoutId = null; }

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    state.socket = new WebSocket(`${protocol}//${window.location.host}`);

    state.socket.onopen = () => {
        reconnectAttempts = 0;
        dom.statusEl.textContent = "● Connected System State";
        dom.statusEl.style.color = "#444444";
        fetch('/api/directory').then(res => res.json()).then(dir => {
            state.globalDatabaseDirectory = dir;
            state.docType = state.globalDatabaseDirectory[state.documentId]?.type || 'text';
            renderIdDisplay();
            // Sending the session token lets the server verify who this actually
            // is and decide canEdit itself, instead of trusting a claimed username.
            state.socket.send(JSON.stringify({ type: 'INITIALIZE_SESSION', docId: state.documentId, docType: state.docType, token: state.sessionToken }));
        });
    };

    state.socket.onclose = () => {
        clearPendingAcks(); // anything in flight on the old connection will never get its ack now
        dom.statusEl.textContent = "● Disconnected -- reconnecting...";
        dom.statusEl.style.color = "#ff5555";
        reconnectAttempts += 1;
        const delay = Math.min(1000 * 2 ** (reconnectAttempts - 1), 15000); // 1s, 2s, 4s, 8s, capped at 15s
        reconnectTimeoutId = setTimeout(connectSocket, delay);
    };

    state.socket.onerror = () => {
        // onclose always fires right after onerror for WebSockets, so the
        // actual reconnect scheduling lives there -- this just avoids an
        // unhandled error spamming the console on every dropped connection.
    };

    state.socket.onmessage = (event) => {
        const packet = JSON.parse(event.data);
        if (packet.type === 'MUTATION_ACK') {
            handleMutationAck(packet);
            return;
        }
        if (packet.type === 'DIRECTORY_STATE_UPDATE') {
            state.globalDatabaseDirectory = packet.payload;
            renderDirectoryListing();
            if (hasAdminAuthority(state.currentRole)) syncAdminDirectoryView();
        }
        if (packet.type === 'SESSION_INITIALIZED') {
            state.canEdit = !!packet.canEdit;
            const badge = document.getElementById('user-status-badge');
            badge.innerText = state.currentUser
                ? `Role (${state.currentRole.toUpperCase()})${state.canEdit ? '' : ' - Read Only'}`
                : "(Read-Only Mode)";
            if (state.docType === 'sheet') {
                dom.editor.style.display = 'none'; dom.textToolbar.style.display = 'none'; dom.sheetToolbar.style.display = 'flex'; dom.sheetContainer.style.display = 'block';
                dom.diagramToolbar.style.display = 'none'; dom.diagramContainer.style.display = 'none';
                state.sheetData = JSON.parse(packet.payload || '{}');
                const meta = state.sheetData.__meta || { rows: 30, cols: 15 };
                buildMatrixGrid(meta.rows || 30, meta.cols || 15, state.canEdit);
            } else if (state.docType === 'diagram') {
                dom.editor.style.display = 'none'; dom.textToolbar.style.display = 'none'; dom.sheetToolbar.style.display = 'none'; dom.sheetContainer.style.display = 'none';
                dom.diagramToolbar.style.display = 'flex'; dom.diagramContainer.style.display = 'block';
                state.diagramData = JSON.parse(packet.payload || '{}');
                if (!state.diagramData.shapes) state.diagramData = { shapes: {}, connections: {} };
                buildDiagramCanvas(state.canEdit);
            } else {
                dom.editor.style.display = 'block'; dom.textToolbar.style.display = 'flex'; dom.sheetToolbar.style.display = 'none'; dom.sheetContainer.style.display = 'none';
                dom.diagramToolbar.style.display = 'none'; dom.diagramContainer.style.display = 'none';
                dom.editor.innerHTML = packet.payload || '<div>Start drafting...</div>'; dom.editor.contentEditable = state.canEdit;
                if (state.canEdit && dom.editor.dataset.inputBound !== 'true') {
                    dom.editor.dataset.inputBound = 'true';
                    dom.editor.addEventListener('input', () => { saveActiveTextState(); });
                }
            }
            if (state.canEdit) {
                window.saveActiveSheetStateToServer = saveActiveSheetStateToServer;
                window.saveActiveDiagramStateToServer = saveActiveDiagramStateToServer;
            }
        }
        if (packet.type === 'UPSTREAM_MUTATION_SYNC') {
            if (state.docType === 'sheet') {
                state.sheetData = JSON.parse(packet.payload || '{}');
                const meta = state.sheetData.__meta || { rows: state.sheetRows, cols: state.sheetCols };
                if (meta.rows !== state.sheetRows || meta.cols !== state.sheetCols) {
                    // Someone else added a row/column -- rebuild the grid to match
                    // rather than just re-rendering the cells we already have.
                    buildMatrixGrid(meta.rows, meta.cols, state.canEdit);
                } else {
                    renderMatrixState();
                }
            } else if (state.docType === 'diagram') {
                state.diagramData = JSON.parse(packet.payload || '{}');
                if (!state.diagramData.shapes) state.diagramData = { shapes: {}, connections: {} };
                renderDiagram();
            } else {
                dom.editor.innerHTML = packet.payload;
            }
        }
    };
}
