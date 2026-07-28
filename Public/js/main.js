import { state, dom } from './state.js';
import { admin, renderAuthPanel, handleAuth, logout } from './auth.js';
import {
    fetchSystemDirectory, renderDirectoryListing, evaluateAdminDashboardVisibility,
    syncAdminDirectoryView, adminGlobalRename, adminGlobalDelete,
    createNewDocument, joinExistingDocument
} from './directory.js';
import { uploadAndInsertImage, applyTextFormat, updateTextToolbarUI, initImageResizeHandles, insertLink } from './textEditor.js';
import {
    toggleSheetFormat, applySheetStyleProperty, mergeCells, unmergeCells,
    applyBorder, clearBorders, handleGlobalKeydownIntercept,
    insertSheetRow, deleteSheetRow, insertSheetColumn, deleteSheetColumn, applySheetLink
} from './sheetEditor.js';
import {
    setDiagramMode, deleteDiagramSelection, initDiagramDragHandlers,
    handleDiagramKeydownIntercept, uploadDiagramImage
} from './diagramEditor.js';
import { launchEditor, performLiveRename } from './socket.js';
import { evaluateOwnerPanelVisibility, createUser } from './ownerPanel.js';

function exitToDashboard() {
    window.location.href = window.location.pathname;
}

function copyUrlToClipboard() {
    navigator.clipboard.writeText(window.location.href);
    alert("Copied!");
}

// index.html uses inline onclick/onchange attributes, which only see the
// global (window) scope -- so the handlers they need are exposed here.
Object.assign(window, {
    admin,
    handleAuth,
    logout,
    adminGlobalRename,
    adminGlobalDelete,
    createNewDocument,
    joinExistingDocument,
    uploadAndInsertImage,
    applyTextFormat,
    insertLink,
    toggleSheetFormat,
    applySheetStyleProperty,
    mergeCells,
    unmergeCells,
    applyBorder,
    clearBorders,
    insertSheetRow,
    deleteSheetRow,
    insertSheetColumn,
    deleteSheetColumn,
    applySheetLink,
    setDiagramMode,
    deleteDiagramSelection,
    uploadDiagramImage,
    performLiveRename,
    createUser,
    exitToDashboard,
    copyUrlToClipboard
});

window.addEventListener('DOMContentLoaded', () => {
    fetchSystemDirectory();
    const urlParams = new URLSearchParams(window.location.search);
    const idParam = urlParams.get('id');
    renderAuthPanel();
    evaluateAdminDashboardVisibility();
    evaluateOwnerPanelVisibility();
    if (idParam) { launchEditor(idParam); }
    window.addEventListener('keydown', handleGlobalKeydownIntercept);
    window.addEventListener('keydown', handleDiagramKeydownIntercept);
    initImageResizeHandles();
    initDiagramDragHandlers();

    // Reflect bold/italic/size/color/alignment of whatever the cursor is
    // currently in/selecting, so the toolbar always shows the active state.
    document.addEventListener('selectionchange', () => {
        const sel = document.getSelection();
        if (sel && sel.anchorNode && dom.editor.contains(sel.anchorNode)) {
            updateTextToolbarUI();
        }
    });
});
