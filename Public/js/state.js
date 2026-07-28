// Central mutable state shared across modules.
// Other modules import `state` and mutate its properties directly
// (ES module bindings are live, but object properties need a shared object
// to stay in sync across files).
export const state = {
    documentId: null,
    docType: 'text',
    currentUser: localStorage.getItem('bsodUser') || null,
    currentRole: localStorage.getItem('bsodRole') || 'guest',
    // The server issues this on successful login (/api/auth) and verifies it
    // on every privileged request from then on -- currentUser/currentRole
    // above are kept only for display purposes and are never trusted by the
    // server for authorization.
    sessionToken: localStorage.getItem('bsodToken') || null,
    globalDatabaseDirectory: {},
    sheetData: {},
    selectedRange: { startRow: null, startCol: null, endRow: null, endCol: null },
    activeCellCoords: { row: null, col: null },
    isMouseDown: false,
    matrixClipboardCache: null,
    socket: null,
    sheetUndoStack: [],
    sheetRows: 30,
    sheetCols: 15,
    // Diagram editor state (shapes + connections, mirrors sheetData's role for sheets)
    diagramData: { shapes: {}, connections: {} },
    diagramSelectedId: null,
    diagramMode: 'select', // 'select' | 'rect' | 'ellipse' | 'diamond' | 'connector'
    diagramConnectorFirstId: null,
    diagramUndoStack: [],
    // Whether the current user is actually allowed to edit the open document.
    // This is set from the server's SESSION_INITIALIZED response, not just
    // from being logged in -- an "editor" can only edit documents they own.
    canEdit: false
};

// Attach to any fetch() that hits a privileged endpoint.
export function authHeaders() {
    return state.sessionToken ? { 'X-Session-Token': state.sessionToken } : {};
}

// Mirrors the server's hasAdminAuthority() -- owner has every admin UI
// privilege plus user management. Client-side this only controls what's
// *shown*; the server independently re-checks this on every actual request.
export function hasAdminAuthority(role) {
    return role === 'admin' || role === 'owner';
}

// Cached DOM references used across modules.
export const dom = {
    editor: document.getElementById('editor'),
    sheetContainer: document.getElementById('sheet-container'),
    diagramContainer: document.getElementById('diagram-container'),
    textToolbar: document.getElementById('text-toolbar'),
    sheetToolbar: document.getElementById('sheet-toolbar'),
    diagramToolbar: document.getElementById('diagram-toolbar'),
    statusEl: document.getElementById('status'),
    saveIndicator: document.getElementById('save-indicator')
};
