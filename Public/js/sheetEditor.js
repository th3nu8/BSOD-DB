import { state, dom } from './state.js';
import { sanitizeUrl, escapeHtml } from './linkUtils.js';
import { sendMutation } from './syncUtils.js';

export function saveActiveSheetStateToServer() {
    sendMutation(JSON.stringify(state.sheetData));
}

// Call this right before any mutation to sheetData so it can be restored later.
export function pushSheetUndoSnapshot() {
    state.sheetUndoStack.push(JSON.stringify(state.sheetData));
    if (state.sheetUndoStack.length > 50) state.sheetUndoStack.shift();
}

export function undoSheetChange() {
    const previous = state.sheetUndoStack.pop();
    if (previous === undefined) return;
    state.sheetData = JSON.parse(previous);
    const meta = ensureMeta();
    if (meta.rows !== state.sheetRows || meta.cols !== state.sheetCols) {
        state.sheetRows = meta.rows;
        state.sheetCols = meta.cols;
        buildMatrixGrid(state.sheetRows, state.sheetCols, state.canEdit);
    } else {
        renderMatrixState();
    }
    saveActiveSheetStateToServer();
}

// sheetData carries a reserved "__meta" key (rows/cols/column widths/row
// heights) alongside the "row-col" cell entries. It's a plain property, not
// enumerated by anything that walks cell coordinates, so it's safe to store
// it inline with the rest of the sheet's saved JSON.
function ensureMeta() {
    if (!state.sheetData.__meta) {
        state.sheetData.__meta = { rows: state.sheetRows, cols: state.sheetCols, colWidths: {}, rowHeights: {} };
    }
    return state.sheetData.__meta;
}

// Spreadsheet-style column labels that keep working past 26 columns (A..Z, AA, AB...).
function columnLabel(index) {
    let label = '';
    let n = index;
    do {
        label = String.fromCharCode(65 + (n % 26)) + label;
        n = Math.floor(n / 26) - 1;
    } while (n >= 0);
    return label;
}

export function buildMatrixGrid(rows, cols, writable) {
    state.sheetRows = rows;
    state.sheetCols = cols;
    const meta = ensureMeta();
    meta.rows = rows;
    meta.cols = cols;

    let html = '<table class="matrix-table" style="table-layout:fixed;"><thead><tr><th class="row-header"></th>';
    for (let c = 0; c < cols; c++) {
        html += `<th style="position:relative;">${columnLabel(c)}<span data-col-resize="${c}" style="position:absolute; top:0; right:-3px; width:6px; height:100%; cursor:col-resize; z-index:2;"></span></th>`;
    }
    html += '</tr></thead><tbody>';
    for (let r = 0; r < rows; r++) {
        html += `<tr><td class="row-header" data-row-idx="${r}" style="background:#121212; text-align:center; color:#555555; position:relative;">${r + 1}<span data-row-resize="${r}" style="position:absolute; left:0; bottom:-3px; width:100%; height:6px; cursor:row-resize; z-index:2;"></span></td>`;
        for (let c = 0; c < cols; c++) html += `<td id="cell-${r}-${c}" contenteditable="${writable}" data-row="${r}" data-col="${c}"></td>`;
        html += '</tr>';
    }
    html += '</tbody></table>';
    dom.sheetContainer.innerHTML = html;
    setupGridInteractions(writable);
    applyStoredDimensions();
    renderMatrixState();
}

function applyStoredDimensions() {
    const meta = ensureMeta();
    Object.keys(meta.colWidths).forEach(c => applyColumnWidth(parseInt(c), meta.colWidths[c]));
    Object.keys(meta.rowHeights).forEach(r => applyRowHeight(parseInt(r), meta.rowHeights[r]));
}

export function applyColumnWidth(colIndex, widthPx) {
    const meta = ensureMeta();
    meta.colWidths[colIndex] = widthPx;
    const table = dom.sheetContainer.querySelector('.matrix-table');
    if (!table) return;
    const th = table.querySelectorAll('thead th')[colIndex + 1]; // +1 skips the blank row-header column
    if (th) th.style.width = `${widthPx}px`;
    table.querySelectorAll(`td[data-col="${colIndex}"]`).forEach(td => { td.style.width = `${widthPx}px`; });
}

export function applyRowHeight(rowIndex, heightPx) {
    const meta = ensureMeta();
    meta.rowHeights[rowIndex] = heightPx;
    const table = dom.sheetContainer.querySelector('.matrix-table');
    if (!table) return;
    table.querySelectorAll(`td[data-row="${rowIndex}"], td[data-row-idx="${rowIndex}"]`).forEach(td => { td.style.height = `${heightPx}px`; });
}

// setupGridInteractions is only ever meant to bind its listeners once --
// buildMatrixGrid can be called again later (adding rows/cols, undo,
// receiving a remote resize), and since listeners live on the persistent
// sheetContainer element (event delegation), rebinding on every rebuild would
// stack up duplicate handlers and fire actions multiple times per click.
export function setupGridInteractions(writable) {
    if (!writable) return;
    if (dom.sheetContainer.dataset.listenersBound === 'true') return;
    dom.sheetContainer.dataset.listenersBound = 'true';

    let resizing = null;

    dom.sheetContainer.addEventListener('mousedown', (e) => {
        const colHandle = e.target.closest('[data-col-resize]');
        if (colHandle) {
            e.preventDefault();
            const colIndex = parseInt(colHandle.dataset.colResize);
            pushSheetUndoSnapshot();
            const th = colHandle.closest('th');
            resizing = { type: 'col', index: colIndex, startPos: e.clientX, startSize: th.getBoundingClientRect().width };
            return;
        }
        const rowHandle = e.target.closest('[data-row-resize]');
        if (rowHandle) {
            e.preventDefault();
            const rowIndex = parseInt(rowHandle.dataset.rowResize);
            pushSheetUndoSnapshot();
            const td = rowHandle.closest('td');
            resizing = { type: 'row', index: rowIndex, startPos: e.clientY, startSize: td.getBoundingClientRect().height };
            return;
        }

        const target = e.target.closest('td[data-row]');
        if (!target) return;
        state.isMouseDown = true;
        const r = parseInt(target.dataset.row), c = parseInt(target.dataset.col);
        state.activeCellCoords.row = r; state.activeCellCoords.col = c;
        state.selectedRange = { startRow: r, startCol: c, endRow: r, endCol: c };
        highlightSelectedRange(); updateFormatToolbarUI(r, c);
    });

    dom.sheetContainer.addEventListener('mouseover', (e) => {
        if (!state.isMouseDown) return;
        const target = e.target.closest('td[data-row]');
        if (!target) return;
        state.selectedRange.endRow = parseInt(target.dataset.row); state.selectedRange.endCol = parseInt(target.dataset.col);
        highlightSelectedRange();
    });

    window.addEventListener('mousemove', (e) => {
        if (!resizing) return;
        if (resizing.type === 'col') {
            const delta = e.clientX - resizing.startPos;
            applyColumnWidth(resizing.index, Math.max(30, Math.round(resizing.startSize + delta)));
        } else {
            const delta = e.clientY - resizing.startPos;
            applyRowHeight(resizing.index, Math.max(18, Math.round(resizing.startSize + delta)));
        }
    });

    window.addEventListener('mouseup', () => {
        state.isMouseDown = false;
        if (resizing) {
            saveActiveSheetStateToServer();
            resizing = null;
        }
    });

    dom.sheetContainer.addEventListener('focusin', (e) => {
        const cell = e.target.closest('td[data-row]');
        if (!cell) return;
        const cellState = state.sheetData[`${cell.dataset.row}-${cell.dataset.col}`];
        if (cellState && cellState.link) {
            // While editing, show plain text -- the link markup only reappears
            // once the cell loses focus (see renderMatrixState/focusout below).
            cell.innerText = cellState.value || '';
        }
    });

    dom.sheetContainer.addEventListener('focusout', (e) => {
        const cell = e.target.closest('td[data-row]');
        if (!cell) return;
        const r = cell.dataset.row, c = cell.dataset.col, coord = `${r}-${c}`, val = cell.innerText.trim();
        pushSheetUndoSnapshot();
        if (!state.sheetData[coord]) state.sheetData[coord] = {};
        if (val.startsWith('=')) { state.sheetData[coord].formula = val; state.sheetData[coord].value = evalFormula(val); } else { state.sheetData[coord].formula = null; state.sheetData[coord].value = val; }
        saveActiveSheetStateToServer(); renderMatrixState();
    });
}

// Adds a new row at the bottom of the grid. Appended directly to the existing
// DOM (rather than a full buildMatrixGrid rebuild) so the delegated listeners
// above -- and any widths/heights already set on other rows/cols -- aren't disturbed.
function referenceRow() {
    return state.activeCellCoords.row !== null ? state.activeCellCoords.row : state.sheetRows - 1;
}

function referenceCol() {
    return state.activeCellCoords.col !== null ? state.activeCellCoords.col : state.sheetCols - 1;
}

// Rewrites every "row-col" cell key according to rowTransform/colTransform.
// Passing null for a transform leaves that axis untouched. A transform
// returning null for a given index means "drop this cell" (used when
// deleting the row/column it's on).
function reindexSheetCells(rowTransform, colTransform) {
    const newData = {};
    Object.keys(state.sheetData).forEach(key => {
        if (key === '__meta') return;
        const [r, c] = key.split('-').map(Number);
        const newR = rowTransform ? rowTransform(r) : r;
        const newC = colTransform ? colTransform(c) : c;
        if (newR === null || newC === null) return;
        newData[`${newR}-${newC}`] = state.sheetData[key];
    });
    newData.__meta = state.sheetData.__meta;
    state.sheetData = newData;
}

function reindexDimensionMap(dimObj, transform) {
    const newDim = {};
    Object.keys(dimObj || {}).forEach(k => {
        const newIdx = transform(parseInt(k));
        if (newIdx !== null) newDim[newIdx] = dimObj[k];
    });
    return newDim;
}

function clearSelectionAfterStructuralChange() {
    state.selectedRange = { startRow: null, startCol: null, endRow: null, endCol: null };
    state.activeCellCoords = { row: null, col: null };
}

// NOTE: merged-cell spans and formula cell references are not automatically
// adjusted for an insertion/deletion that falls inside them -- a SUM(A1:A5)
// or a merge spanning the affected row/column will keep its original
// references rather than growing, shrinking, or shifting with the edit.

export function insertSheetRow(position) {
    if (!state.canEdit) return;
    const atIndex = position === 'below' ? referenceRow() + 1 : referenceRow();
    pushSheetUndoSnapshot();
    reindexSheetCells((r) => (r >= atIndex ? r + 1 : r), null);
    const meta = ensureMeta();
    meta.rowHeights = reindexDimensionMap(meta.rowHeights, (r) => (r >= atIndex ? r + 1 : r));
    state.sheetRows++;
    meta.rows = state.sheetRows;
    clearSelectionAfterStructuralChange();
    buildMatrixGrid(state.sheetRows, state.sheetCols, state.canEdit);
    saveActiveSheetStateToServer();
}

export function deleteSheetRow() {
    if (!state.canEdit) return;
    if (state.sheetRows <= 1) { alert("Can't delete the last remaining row."); return; }
    const atIndex = referenceRow();
    pushSheetUndoSnapshot();
    reindexSheetCells((r) => {
        if (r === atIndex) return null;
        return r > atIndex ? r - 1 : r;
    }, null);
    const meta = ensureMeta();
    meta.rowHeights = reindexDimensionMap(meta.rowHeights, (r) => {
        if (r === atIndex) return null;
        return r > atIndex ? r - 1 : r;
    });
    state.sheetRows--;
    meta.rows = state.sheetRows;
    clearSelectionAfterStructuralChange();
    buildMatrixGrid(state.sheetRows, state.sheetCols, state.canEdit);
    saveActiveSheetStateToServer();
}

export function insertSheetColumn(position) {
    if (!state.canEdit) return;
    const atIndex = position === 'right' ? referenceCol() + 1 : referenceCol();
    pushSheetUndoSnapshot();
    reindexSheetCells(null, (c) => (c >= atIndex ? c + 1 : c));
    const meta = ensureMeta();
    meta.colWidths = reindexDimensionMap(meta.colWidths, (c) => (c >= atIndex ? c + 1 : c));
    state.sheetCols++;
    meta.cols = state.sheetCols;
    clearSelectionAfterStructuralChange();
    buildMatrixGrid(state.sheetRows, state.sheetCols, state.canEdit);
    saveActiveSheetStateToServer();
}

export function deleteSheetColumn() {
    if (!state.canEdit) return;
    if (state.sheetCols <= 1) { alert("Can't delete the last remaining column."); return; }
    const atIndex = referenceCol();
    pushSheetUndoSnapshot();
    reindexSheetCells(null, (c) => {
        if (c === atIndex) return null;
        return c > atIndex ? c - 1 : c;
    });
    const meta = ensureMeta();
    meta.colWidths = reindexDimensionMap(meta.colWidths, (c) => {
        if (c === atIndex) return null;
        return c > atIndex ? c - 1 : c;
    });
    state.sheetCols--;
    meta.cols = state.sheetCols;
    clearSelectionAfterStructuralChange();
    buildMatrixGrid(state.sheetRows, state.sheetCols, state.canEdit);
    saveActiveSheetStateToServer();
}

export function highlightSelectedRange() {
    document.querySelectorAll('.matrix-table td').forEach(el => el.classList.remove('selected-cell'));
    const sR = Math.min(state.selectedRange.startRow, state.selectedRange.endRow), eR = Math.max(state.selectedRange.startRow, state.selectedRange.endRow);
    const sC = Math.min(state.selectedRange.startCol, state.selectedRange.endCol), eC = Math.max(state.selectedRange.startCol, state.selectedRange.endCol);
    if (sR === null) return;
    for (let r = sR; r <= eR; r++) for (let c = sC; c <= eC; c++) document.getElementById(`cell-${r}-${c}`)?.classList.add('selected-cell');
}

export function handleGlobalKeydownIntercept(e) {
    if (state.docType !== 'sheet' || !state.canEdit) return;
    const isCopy = (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c';
    const isPaste = (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v';
    const isUndo = (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey;
    if (isUndo) {
        e.preventDefault();
        undoSheetChange();
        return;
    }
    if (isCopy) {
        if (state.selectedRange.startRow === null) return;
        e.preventDefault();
        const sR = Math.min(state.selectedRange.startRow, state.selectedRange.endRow), eR = Math.max(state.selectedRange.startRow, state.selectedRange.endRow);
        const sC = Math.min(state.selectedRange.startCol, state.selectedRange.endCol), eC = Math.max(state.selectedRange.startCol, state.selectedRange.endCol);
        state.matrixClipboardCache = { baseRow: sR, baseCol: sC, gridBlocks: {} };
        for (let r = sR; r <= eR; r++) for (let c = sC; c <= eC; c++) state.matrixClipboardCache.gridBlocks[`${r - sR}-${c - sC}`] = JSON.parse(JSON.stringify(state.sheetData[`${r}-${c}`] || {}));
    }
    if (isPaste && state.matrixClipboardCache && state.activeCellCoords.row !== null) {
        e.preventDefault();
        pushSheetUndoSnapshot();
        Object.keys(state.matrixClipboardCache.gridBlocks).forEach(relCoord => {
            const [relRow, relCol] = relCoord.split('-').map(Number);
            const tR = state.activeCellCoords.row + relRow, tC = state.activeCellCoords.col + relCol;
            if (tR < state.sheetRows && tC < state.sheetCols) state.sheetData[`${tR}-${tC}`] = JSON.parse(JSON.stringify(state.matrixClipboardCache.gridBlocks[relCoord]));
        });
        saveActiveSheetStateToServer(); renderMatrixState();
    }
}

export function toggleSheetFormat(key) {
    if (!state.canEdit) return;
    pushSheetUndoSnapshot();
    const sR = Math.min(state.selectedRange.startRow, state.selectedRange.endRow), eR = Math.max(state.selectedRange.startRow, state.selectedRange.endRow);
    const sC = Math.min(state.selectedRange.startCol, state.selectedRange.endCol), eC = Math.max(state.selectedRange.startCol, state.selectedRange.endCol);
    for (let r = sR; r <= eR; r++) for (let c = sC; c <= eC; c++) { if (!state.sheetData[`${r}-${c}`]) state.sheetData[`${r}-${c}`] = {}; state.sheetData[`${r}-${c}`][key] = !state.sheetData[`${r}-${c}`][key]; }
    saveActiveSheetStateToServer(); renderMatrixState(); updateFormatToolbarUI(state.activeCellCoords.row, state.activeCellCoords.col);
}

export function applySheetStyleProperty(key, val) {
    if (!state.canEdit) return;
    pushSheetUndoSnapshot();
    const sR = Math.min(state.selectedRange.startRow, state.selectedRange.endRow), eR = Math.max(state.selectedRange.startRow, state.selectedRange.endRow);
    const sC = Math.min(state.selectedRange.startCol, state.selectedRange.endCol), eC = Math.max(state.selectedRange.startCol, state.selectedRange.endCol);
    for (let r = sR; r <= eR; r++) for (let c = sC; c <= eC; c++) { if (!state.sheetData[`${r}-${c}`]) state.sheetData[`${r}-${c}`] = {}; state.sheetData[`${r}-${c}`][key] = val; }
    saveActiveSheetStateToServer(); renderMatrixState();
}

// Applies (or clears) a link across whatever cells are currently selected.
// Leaving the prompt blank removes the link from those cells.
export function applySheetLink() {
    if (!state.canEdit) return;
    const activeState = state.sheetData[`${state.activeCellCoords.row}-${state.activeCellCoords.col}`];
    const rawUrl = prompt("Enter URL for the selected cell(s) (leave blank to remove link):", activeState?.link || '');
    if (rawUrl === null) return;
    if (!rawUrl.trim()) { applySheetStyleProperty('link', null); return; }
    const safeUrl = sanitizeUrl(rawUrl);
    if (!safeUrl) { alert("That doesn't look like a valid URL."); return; }
    applySheetStyleProperty('link', safeUrl);
}

export function updateFormatToolbarUI(r, c) {
    const cellState = state.sheetData[`${r}-${c}`] || {};
    ['bold', 'italic', 'underline', 'strike'].forEach(k => document.getElementById(`btn-sheet-${k}`).classList.toggle('active-toggle', !!cellState[k]));
    document.getElementById('btn-sheet-left').classList.toggle('active-toggle', cellState.textAlign === 'left' || !cellState.textAlign);
    document.getElementById('btn-sheet-center').classList.toggle('active-toggle', cellState.textAlign === 'center');
    document.getElementById('btn-sheet-right').classList.toggle('active-toggle', cellState.textAlign === 'right');

    const sizeSelect = document.getElementById('sheet-font-size');
    if (sizeSelect) sizeSelect.value = cellState.fontSize || '15px';

    const colorSelect = document.getElementById('sheet-fore-color');
    if (colorSelect) colorSelect.value = cellState.color || '#cccccc';
}

export function renderMatrixState() {
    document.querySelectorAll('.matrix-table td[data-row]').forEach(cell => {
        const r = cell.dataset.row, c = cell.dataset.col, cellState = state.sheetData[`${r}-${c}`] || {};
        if (document.activeElement !== cell) {
            if (cellState.link) {
                cell.innerHTML = `<a href="${cellState.link}" target="_blank" rel="noopener noreferrer" style="color:inherit; text-decoration:underline;">${escapeHtml(cellState.value || cellState.link)}</a>`;
            } else {
                cell.innerText = cellState.value || '';
            }
        }
        cell.style.fontWeight = cellState.bold ? 'bold' : 'normal';
        cell.style.fontStyle = cellState.italic ? 'italic' : 'normal';
        cell.style.textDecoration = (cellState.underline ? 'underline ' : '') + (cellState.strike ? 'line-through' : '');
        cell.style.fontSize = cellState.fontSize || '15px'; cell.style.color = cellState.color || '#cccccc'; cell.style.textAlign = cellState.textAlign || 'left';
        cell.style.display = cellState.hidden ? 'none' : ''; cell.colSpan = cellState.colSpan || 1; cell.rowSpan = cellState.rowSpan || 1;
        cell.style.borderTop = cellState.borderTop ? '2px solid #ffffff' : '';
        cell.style.borderBottom = cellState.borderBottom ? '2px solid #ffffff' : '';
        cell.style.borderLeft = cellState.borderLeft ? '2px solid #ffffff' : '';
        cell.style.borderRight = cellState.borderRight ? '2px solid #ffffff' : '';
    });
}

export function evalFormula(f) {
    try {
        let p = f.substring(1).toUpperCase();
        if (p.startsWith('SUM(')) {
            const range = p.match(/\(([^)]+)\)/)[1].split(':'), sCol = range[0].charCodeAt(0) - 65, sRow = parseInt(range[0].substring(1)) - 1, eCol = range[1].charCodeAt(0) - 65, eRow = parseInt(range[1].substring(1)) - 1;
            let sum = 0;
            for (let r = Math.min(sRow, eRow); r <= Math.max(sRow, eRow); r++) for (let c = Math.min(sCol, eCol); c <= Math.max(sCol, eCol); c++) sum += parseFloat(state.sheetData[`${r}-${c}`]?.value) || 0;
            return sum;
        }
        return eval(p.replace(/[A-Z]\d+/g, (m) => parseFloat(state.sheetData[`${parseInt(m.substring(1)) - 1}-${m.charCodeAt(0) - 65}`]?.value) || 0));
    } catch (e) { return '#ERROR!'; }
}

export function mergeCells() {
    if (!state.canEdit) return;
    const sR = Math.min(state.selectedRange.startRow, state.selectedRange.endRow), eR = Math.max(state.selectedRange.startRow, state.selectedRange.endRow);
    const sC = Math.min(state.selectedRange.startCol, state.selectedRange.endCol), eC = Math.max(state.selectedRange.startCol, state.selectedRange.endCol);
    if (sR === null || (sR === eR && sC === eC)) return;
    pushSheetUndoSnapshot();
    if (!state.sheetData[`${sR}-${sC}`]) state.sheetData[`${sR}-${sC}`] = {};
    state.sheetData[`${sR}-${sC}`].colSpan = (eC - sC) + 1; state.sheetData[`${sR}-${sC}`].rowSpan = (eR - sR) + 1;
    for (let r = sR; r <= eR; r++) for (let c = sC; c <= eC; c++) { if (r !== sR || c !== sC) (state.sheetData[`${r}-${c}`] || (state.sheetData[`${r}-${c}`] = {})).hidden = true; }
    saveActiveSheetStateToServer(); renderMatrixState();
}

// Unmerging previously only cleared colSpan/rowSpan/hidden on whatever cells
// happened to be in the current mouse selection -- but a merged block's
// non-master cells are display:none, so they're not clickable/draggable and
// almost never end up back in the selection. That left them hidden forever
// (looking like "everything but one cell got deleted"). Instead, for every
// merge *master* cell touched by the selection, restore every cell it was
// actually covering, based on the span it stored when it was merged.
export function unmergeCells() {
    if (!state.canEdit) return;
    pushSheetUndoSnapshot();
    const sR = Math.min(state.selectedRange.startRow, state.selectedRange.endRow), eR = Math.max(state.selectedRange.startRow, state.selectedRange.endRow);
    const sC = Math.min(state.selectedRange.startCol, state.selectedRange.endCol), eC = Math.max(state.selectedRange.startCol, state.selectedRange.endCol);
    for (let r = sR; r <= eR; r++) {
        for (let c = sC; c <= eC; c++) {
            const cellState = state.sheetData[`${r}-${c}`];
            if (!cellState) continue;
            const rowSpan = cellState.rowSpan || 1;
            const colSpan = cellState.colSpan || 1;
            for (let rr = r; rr < r + rowSpan; rr++) {
                for (let cc = c; cc < c + colSpan; cc++) {
                    if (state.sheetData[`${rr}-${cc}`]) delete state.sheetData[`${rr}-${cc}`].hidden;
                }
            }
            delete cellState.colSpan;
            delete cellState.rowSpan;
        }
    }
    saveActiveSheetStateToServer(); renderMatrixState();
}

export function applyBorder(side) {
    if (!state.canEdit) return;
    pushSheetUndoSnapshot();
    const sR = Math.min(state.selectedRange.startRow, state.selectedRange.endRow), eR = Math.max(state.selectedRange.startRow, state.selectedRange.endRow);
    const sC = Math.min(state.selectedRange.startCol, state.selectedRange.endCol), eC = Math.max(state.selectedRange.startCol, state.selectedRange.endCol);
    for (let r = sR; r <= eR; r++) for (let c = sC; c <= eC; c++) {
        if ((side === 'top' && r === sR) || (side === 'bottom' && r === eR) || (side === 'left' && c === sC) || (side === 'right' && c === eC)) {
            if (!state.sheetData[`${r}-${c}`]) state.sheetData[`${r}-${c}`] = {};
            state.sheetData[`${r}-${c}`][`border${side.charAt(0).toUpperCase() + side.slice(1)}`] = true;
        }
    }
    saveActiveSheetStateToServer(); renderMatrixState();
}

export function clearBorders() {
    if (!state.canEdit) return;
    pushSheetUndoSnapshot();
    const sR = Math.min(state.selectedRange.startRow, state.selectedRange.endRow), eR = Math.max(state.selectedRange.startRow, state.selectedRange.endRow);
    const sC = Math.min(state.selectedRange.startCol, state.selectedRange.endCol), eC = Math.max(state.selectedRange.startCol, state.selectedRange.endCol);
    for (let r = sR; r <= eR; r++) for (let c = sC; c <= eC; c++) if (state.sheetData[`${r}-${c}`]) ['borderTop', 'borderBottom', 'borderLeft', 'borderRight'].forEach(b => delete state.sheetData[`${r}-${c}`][b]);
    saveActiveSheetStateToServer(); renderMatrixState();
}
