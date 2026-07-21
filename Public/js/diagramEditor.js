import { state, authHeaders } from './state.js';
import { sendMutation } from './syncUtils.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const CANVAS_WIDTH = 2400;
const CANVAS_HEIGHT = 1400;
const DEFAULT_SHAPE_WIDTH = 140;
const DEFAULT_SHAPE_HEIGHT = 70;

// Module-level (not in shared `state`) because it's purely transient
// interaction state -- who's being dragged/resized right now -- that no
// other module needs to read, similar to how the image resize handler in
// textEditor.js keeps its own local drag state.
let dragState = null;
let svgEl = null;
let dragWindowListenersBound = false;
// Set right after a successful upload, consumed the moment the user clicks
// the canvas to place the resulting image shape (same click-to-place flow
// as the rect/ellipse/diamond tools).
let pendingImage = null;

function ensureDiagramData() {
    if (!state.diagramData || !state.diagramData.shapes) {
        state.diagramData = { shapes: {}, connections: {} };
    }
    return state.diagramData;
}

function generateId(prefix) {
    return `${prefix}_${Date.now().toString(36)}_${Math.floor(Math.random() * 10000).toString(36)}`;
}

export function saveActiveDiagramStateToServer() {
    sendMutation(JSON.stringify(state.diagramData));
}

export function pushDiagramUndoSnapshot() {
    state.diagramUndoStack.push(JSON.stringify(state.diagramData));
    if (state.diagramUndoStack.length > 50) state.diagramUndoStack.shift();
}

export function undoDiagramChange() {
    const previous = state.diagramUndoStack.pop();
    if (previous === undefined) return;
    state.diagramData = JSON.parse(previous);
    state.diagramSelectedId = null;
    renderDiagram();
    saveActiveDiagramStateToServer();
}

export function setDiagramMode(mode) {
    state.diagramMode = mode;
    state.diagramConnectorFirstId = null;
    if (mode !== 'image') pendingImage = null;
    ['select', 'rect', 'ellipse', 'diamond', 'connector', 'image'].forEach(m => {
        document.getElementById(`btn-diagram-${m}`)?.classList.toggle('active-toggle', m === mode);
    });
    renderDiagram();
}

function selectDiagramItem(id) {
    state.diagramSelectedId = id;
    renderDiagram();
}

// Uploads to the same /api/upload endpoint (and the same auth/ownership
// checks) the text editor's image button already uses, then arms the
// "image" placement tool -- click the canvas to drop it, same flow as the
// rect/ellipse/diamond tools.
export async function uploadDiagramImage(input) {
    if (!state.canEdit) return;
    const file = input.files[0];
    if (!file) return;

    const formData = new FormData();
    formData.append('image', file);
    formData.append('docId', state.documentId);

    try {
        const res = await fetch('/api/upload', { method: 'POST', headers: authHeaders(), body: formData });
        if (!res.ok) { alert("Image upload rejected -- you may not have edit access to this document."); return; }
        const data = await res.json();
        if (!data.filename) return;
        const src = `/image/${data.filename}`;

        // Preserve the image's aspect ratio for its default size on the canvas.
        const dims = await new Promise((resolve) => {
            const probe = new Image();
            probe.onload = () => resolve({ w: probe.naturalWidth, h: probe.naturalHeight });
            probe.onerror = () => resolve({ w: 200, h: 150 });
            probe.src = src;
        });
        const maxDim = 260;
        const scale = Math.min(1, maxDim / Math.max(dims.w, dims.h, 1));
        pendingImage = { src, width: Math.round(dims.w * scale) || 200, height: Math.round(dims.h * scale) || 150 };
        setDiagramMode('image');
    } catch (err) {
        console.error("[-] Diagram image upload failed:", err);
    } finally {
        input.value = ''; // allow re-selecting the same file again later
    }
}

export function deleteDiagramSelection() {
    if (!state.canEdit || !state.diagramSelectedId) return;
    pushDiagramUndoSnapshot();
    const id = state.diagramSelectedId;
    const data = ensureDiagramData();
    if (data.shapes[id]) {
        delete data.shapes[id];
        // Dangling connections to a deleted shape would render nothing at
        // both ends and can never be selected/cleaned up again -- drop them too.
        Object.keys(data.connections).forEach(connId => {
            const c = data.connections[connId];
            if (c.from === id || c.to === id) delete data.connections[connId];
        });
    } else if (data.connections[id]) {
        delete data.connections[id];
    }
    state.diagramSelectedId = null;
    saveActiveDiagramStateToServer();
    renderDiagram();
}

function shapeCenter(shape) {
    return { x: shape.x + shape.width / 2, y: shape.y + shape.height / 2 };
}

// Approximates where the line from this shape's center toward (towardX,
// towardY) crosses its bounding box edge -- close enough for rect/ellipse/
// diamond alike without needing separate geometry per shape type.
function edgePoint(shape, towardX, towardY) {
    const c = shapeCenter(shape);
    const dx = towardX - c.x, dy = towardY - c.y;
    if (dx === 0 && dy === 0) return c;
    const halfW = shape.width / 2, halfH = shape.height / 2;
    const scaleX = halfW / Math.abs(dx || 0.0001);
    const scaleY = halfH / Math.abs(dy || 0.0001);
    const scale = Math.min(scaleX, scaleY);
    return { x: c.x + dx * scale, y: c.y + dy * scale };
}

// Full vertex list for a connection: [startEdge, ...bendPoints, endEdge].
// The start/end edge points aim toward the nearest bend point (or the
// opposite shape's center if there are no bends), so the line still docks
// naturally onto the shape boundary even after it's been bent.
function computeConnectionPoints(conn, fromShape, toShape) {
    const waypoints = conn.waypoints || [];
    const firstTarget = waypoints.length ? waypoints[0] : shapeCenter(toShape);
    const lastTarget = waypoints.length ? waypoints[waypoints.length - 1] : shapeCenter(fromShape);
    const start = edgePoint(fromShape, firstTarget.x, firstTarget.y);
    const end = edgePoint(toShape, lastTarget.x, lastTarget.y);
    return [start, ...waypoints, end];
}

function svgPoint(svg, evt) {
    const rect = svg.getBoundingClientRect();
    const scaleX = svg.viewBox.baseVal.width / rect.width;
    const scaleY = svg.viewBox.baseVal.height / rect.height;
    return { x: (evt.clientX - rect.left) * scaleX, y: (evt.clientY - rect.top) * scaleY };
}

export function buildDiagramCanvas(writable) {
    ensureDiagramData();
    state.diagramSelectedId = null;
    state.diagramMode = 'select';
    state.diagramConnectorFirstId = null;
    pendingImage = null;
    closeShapeTextEditor();

    const container = document.getElementById('diagram-container');
    container.innerHTML = '';

    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('width', CANVAS_WIDTH);
    svg.setAttribute('height', CANVAS_HEIGHT);
    svg.setAttribute('viewBox', `0 0 ${CANVAS_WIDTH} ${CANVAS_HEIGHT}`);
    svg.style.background = '#0d0d0d';
    svg.style.display = 'block';

    const defs = document.createElementNS(SVG_NS, 'defs');
    defs.innerHTML = `<marker id="diagram-arrowhead" markerWidth="10" markerHeight="10" refX="8" refY="5" orient="auto" markerUnits="userSpaceOnUse">
        <path d="M0,0 L10,5 L0,10 Z" fill="#888888"></path>
    </marker>`;
    svg.appendChild(defs);

    const connLayer = document.createElementNS(SVG_NS, 'g');
    connLayer.setAttribute('id', 'diagram-connections-layer');
    svg.appendChild(connLayer);

    const shapeLayer = document.createElementNS(SVG_NS, 'g');
    shapeLayer.setAttribute('id', 'diagram-shapes-layer');
    svg.appendChild(shapeLayer);

    container.appendChild(svg);
    svgEl = svg;

    if (writable) setupDiagramInteractions(svg);
    renderDiagram();
}

function setupDiagramInteractions(svg) {
    svg.addEventListener('mousedown', (e) => {
        if (!state.canEdit) return;
        const data = ensureDiagramData();
        const resizeHandle = e.target.closest('[data-resize-handle]');
        const waypointHandle = e.target.closest('[data-waypoint-handle]');
        const midpointHandle = e.target.closest('[data-midpoint-handle]');
        const shapeGroup = e.target.closest('[data-shape-id]');
        const connGroup = e.target.closest('[data-connection-id]');

        if (resizeHandle) {
            e.preventDefault();
            const shapeId = resizeHandle.getAttribute('data-resize-handle');
            const shape = data.shapes[shapeId];
            if (!shape) return;
            pushDiagramUndoSnapshot();
            dragState = { mode: 'resize', shapeId, startX: e.clientX, startY: e.clientY, startW: shape.width, startH: shape.height };
            return;
        }

        // Drag an existing bend point to reposition it.
        if (waypointHandle) {
            e.preventDefault();
            const [connId, idxStr] = waypointHandle.getAttribute('data-waypoint-handle').split(':');
            pushDiagramUndoSnapshot();
            dragState = { mode: 'waypoint', connId, waypointIndex: parseInt(idxStr) };
            selectDiagramItem(connId);
            return;
        }

        // Drag a midpoint marker to create a brand new bend point at that segment.
        if (midpointHandle) {
            e.preventDefault();
            const [connId, segStr] = midpointHandle.getAttribute('data-midpoint-handle').split(':');
            pushDiagramUndoSnapshot();
            dragState = { mode: 'new-waypoint', connId, segmentIndex: parseInt(segStr) };
            selectDiagramItem(connId);
            return;
        }

        if (shapeGroup) {
            const shapeId = shapeGroup.getAttribute('data-shape-id');
            if (state.diagramMode === 'connector') {
                if (!state.diagramConnectorFirstId) {
                    state.diagramConnectorFirstId = shapeId;
                    selectDiagramItem(shapeId);
                } else if (state.diagramConnectorFirstId !== shapeId) {
                    pushDiagramUndoSnapshot();
                    const connId = generateId('conn');
                    data.connections[connId] = { id: connId, from: state.diagramConnectorFirstId, to: shapeId, waypoints: [] };
                    state.diagramConnectorFirstId = null;
                    state.diagramSelectedId = connId;
                    saveActiveDiagramStateToServer();
                    renderDiagram();
                } else {
                    state.diagramConnectorFirstId = null;
                    selectDiagramItem(null);
                }
                return;
            }
            // Clicking an existing shape always selects/moves it, regardless of
            // which tool is currently armed -- you shouldn't have to switch back
            // to Select just to pick up or edit something you already placed.
            e.preventDefault();
            const shape = data.shapes[shapeId];
            if (!shape) return;
            selectDiagramItem(shapeId);
            pushDiagramUndoSnapshot();
            const pt = svgPoint(svg, e);
            dragState = { mode: 'move', shapeId, offsetX: pt.x - shape.x, offsetY: pt.y - shape.y };
            return;
        }

        if (connGroup) {
            selectDiagramItem(connGroup.getAttribute('data-connection-id'));
            return;
        }

        // Clicked empty canvas.
        if (['rect', 'ellipse', 'diamond'].includes(state.diagramMode)) {
            pushDiagramUndoSnapshot();
            const pt = svgPoint(svg, e);
            const id = generateId('shape');
            data.shapes[id] = {
                id, type: state.diagramMode,
                x: Math.max(0, pt.x - DEFAULT_SHAPE_WIDTH / 2), y: Math.max(0, pt.y - DEFAULT_SHAPE_HEIGHT / 2),
                width: DEFAULT_SHAPE_WIDTH, height: DEFAULT_SHAPE_HEIGHT, text: '', fontSize: '13px', bold: false, italic: false
            };
            setDiagramMode('select');
            selectDiagramItem(id);
            saveActiveDiagramStateToServer();
        } else if (state.diagramMode === 'image' && pendingImage) {
            pushDiagramUndoSnapshot();
            const pt = svgPoint(svg, e);
            const id = generateId('shape');
            data.shapes[id] = {
                id, type: 'image', src: pendingImage.src,
                x: Math.max(0, pt.x - pendingImage.width / 2), y: Math.max(0, pt.y - pendingImage.height / 2),
                width: pendingImage.width, height: pendingImage.height, text: '', fontSize: '13px', bold: false, italic: false
            };
            pendingImage = null;
            setDiagramMode('select');
            selectDiagramItem(id);
            saveActiveDiagramStateToServer();
        } else {
            selectDiagramItem(null);
        }
    });

    svg.addEventListener('dblclick', (e) => {
        if (!state.canEdit) return;

        // Double-clicking a bend point removes it (mirrors how it was created).
        const waypointHandle = e.target.closest('[data-waypoint-handle]');
        if (waypointHandle) {
            const [connId, idxStr] = waypointHandle.getAttribute('data-waypoint-handle').split(':');
            const conn = ensureDiagramData().connections[connId];
            if (conn && conn.waypoints) {
                pushDiagramUndoSnapshot();
                conn.waypoints.splice(parseInt(idxStr), 1);
                saveActiveDiagramStateToServer();
                renderDiagram();
            }
            return;
        }

        const shapeGroup = e.target.closest('[data-shape-id]');
        if (!shapeGroup) return;
        openShapeTextEditor(shapeGroup.getAttribute('data-shape-id'));
    });
}

// Bound once, ever -- called from main.js at startup, same pattern as
// initImageResizeHandles in textEditor.js. The SVG itself gets fully
// recreated on every buildDiagramCanvas call, but window-level drag tracking
// only needs to exist a single time.
export function initDiagramDragHandlers() {
    if (dragWindowListenersBound) return;
    dragWindowListenersBound = true;

    window.addEventListener('mousemove', (e) => {
        if (!dragState || !svgEl) return;
        const data = ensureDiagramData();

        if (dragState.mode === 'move' || dragState.mode === 'resize') {
            const shape = data.shapes[dragState.shapeId];
            if (!shape) return;
            if (dragState.mode === 'move') {
                const pt = svgPoint(svgEl, e);
                shape.x = Math.max(0, pt.x - dragState.offsetX);
                shape.y = Math.max(0, pt.y - dragState.offsetY);
            } else {
                const deltaX = e.clientX - dragState.startX;
                const deltaY = e.clientY - dragState.startY;
                shape.width = Math.max(40, Math.round(dragState.startW + deltaX));
                shape.height = Math.max(30, Math.round(dragState.startH + deltaY));
            }
        } else if (dragState.mode === 'waypoint') {
            const conn = data.connections[dragState.connId];
            if (!conn) return;
            if (!conn.waypoints) conn.waypoints = [];
            const pt = svgPoint(svgEl, e);
            conn.waypoints[dragState.waypointIndex] = { x: pt.x, y: pt.y };
        } else if (dragState.mode === 'new-waypoint') {
            const conn = data.connections[dragState.connId];
            if (!conn) return;
            if (!conn.waypoints) conn.waypoints = [];
            const pt = svgPoint(svgEl, e);
            conn.waypoints.splice(dragState.segmentIndex, 0, { x: pt.x, y: pt.y });
            // Once inserted, keep dragging that same point as an ordinary waypoint.
            dragState = { mode: 'waypoint', connId: dragState.connId, waypointIndex: dragState.segmentIndex };
        }
        renderDiagram();
    });

    window.addEventListener('mouseup', () => {
        if (dragState) {
            saveActiveDiagramStateToServer();
            dragState = null;
        }
    });
}

export function handleDiagramKeydownIntercept(e) {
    if (state.docType !== 'diagram' || !state.canEdit) return;
    const isUndo = (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey;
    if (isUndo) { e.preventDefault(); undoDiagramChange(); return; }

    const active = document.activeElement;
    const isTyping = active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable);

    if (e.key === 'Enter' && !isTyping && state.diagramSelectedId) {
        const data = ensureDiagramData();
        if (data.shapes[state.diagramSelectedId]) {
            e.preventDefault();
            openShapeTextEditor(state.diagramSelectedId);
        }
        return;
    }

    if ((e.key === 'Delete' || e.key === 'Backspace') && state.diagramSelectedId) {
        if (isTyping) return;
        e.preventDefault();
        deleteDiagramSelection();
    }
}

// --- Floating shape text/size/bold/italic editor (opened via double-click) ---

function closeShapeTextEditor() {
    document.getElementById('diagram-shape-text-editor')?.remove();
}

function openShapeTextEditor(shapeId) {
    const data = ensureDiagramData();
    const shape = data.shapes[shapeId];
    if (!shape) return;
    const shapeGroup = svgEl.querySelector(`[data-shape-id="${shapeId}"]`);
    if (!shapeGroup) return;
    closeShapeTextEditor();

    const rect = shapeGroup.getBoundingClientRect();
    let boldState = !!shape.bold;
    let italicState = !!shape.italic;

    const overlay = document.createElement('div');
    overlay.id = 'diagram-shape-text-editor';
    overlay.style.cssText = `position:fixed; left:${Math.round(rect.left)}px; top:${Math.round(rect.bottom + 8)}px; z-index:1000; background:#181818; border:1px solid #444; border-radius:4px; padding:8px; box-shadow:0 4px 16px rgba(0,0,0,0.6);`;

    const toolbar = document.createElement('div');
    toolbar.style.cssText = 'display:flex; gap:4px; margin-bottom:6px; align-items:center;';
    toolbar.innerHTML = `
        <button type="button" data-role="bold" style="font-weight:bold; padding:2px 8px;">B</button>
        <button type="button" data-role="italic" style="font-style:italic; padding:2px 8px;">I</button>
        <select data-role="size">
            <option value="11px">Small</option>
            <option value="13px">Normal</option>
            <option value="17px">Large</option>
            <option value="22px">Huge</option>
        </select>
    `;
    overlay.appendChild(toolbar);

    const textArea = document.createElement('div');
    textArea.contentEditable = 'true';
    textArea.style.cssText = 'width:220px; min-height:44px; background:#0d0d0d; color:#cccccc; border:1px solid #333; border-radius:3px; padding:6px; outline:none;';
    textArea.textContent = shape.text || '';
    overlay.appendChild(textArea);

    const actions = document.createElement('div');
    actions.style.cssText = 'display:flex; gap:6px; margin-top:6px; justify-content:flex-end;';
    actions.innerHTML = `
        <button type="button" data-role="cancel" style="color:#888;">Cancel</button>
        <button type="button" data-role="save" style="color:#fff; border-color:#666;">Save</button>
    `;
    overlay.appendChild(actions);

    document.body.appendChild(overlay);

    const boldBtn = toolbar.querySelector('[data-role="bold"]');
    const italicBtn = toolbar.querySelector('[data-role="italic"]');
    const sizeSelect = toolbar.querySelector('[data-role="size"]');

    sizeSelect.value = shape.fontSize || '13px';
    textArea.style.fontSize = sizeSelect.value;
    textArea.style.fontWeight = boldState ? 'bold' : 'normal';
    textArea.style.fontStyle = italicState ? 'italic' : 'normal';
    boldBtn.classList.toggle('active-toggle', boldState);
    italicBtn.classList.toggle('active-toggle', italicState);

    boldBtn.addEventListener('click', () => {
        boldState = !boldState;
        textArea.style.fontWeight = boldState ? 'bold' : 'normal';
        boldBtn.classList.toggle('active-toggle', boldState);
        textArea.focus();
    });
    italicBtn.addEventListener('click', () => {
        italicState = !italicState;
        textArea.style.fontStyle = italicState ? 'italic' : 'normal';
        italicBtn.classList.toggle('active-toggle', italicState);
        textArea.focus();
    });
    sizeSelect.addEventListener('change', () => { textArea.style.fontSize = sizeSelect.value; });

    function commit() {
        pushDiagramUndoSnapshot();
        shape.text = textArea.textContent.trim();
        shape.fontSize = sizeSelect.value;
        shape.bold = boldState;
        shape.italic = italicState;
        saveActiveDiagramStateToServer();
        closeShapeTextEditor();
        renderDiagram();
    }

    actions.querySelector('[data-role="save"]').addEventListener('click', commit);
    actions.querySelector('[data-role="cancel"]').addEventListener('click', closeShapeTextEditor);

    textArea.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); commit(); }
        if (e.key === 'Escape') { e.preventDefault(); closeShapeTextEditor(); }
    });

    textArea.focus();
    const range = document.createRange();
    range.selectNodeContents(textArea);
    range.collapse(false);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
}

export function renderDiagram() {
    if (!svgEl) return;
    const data = ensureDiagramData();
    const connLayer = svgEl.querySelector('#diagram-connections-layer');
    const shapeLayer = svgEl.querySelector('#diagram-shapes-layer');
    connLayer.innerHTML = '';
    shapeLayer.innerHTML = '';

    Object.values(data.connections).forEach(conn => {
        const fromShape = data.shapes[conn.from];
        const toShape = data.shapes[conn.to];
        if (!fromShape || !toShape) return;
        const points = computeConnectionPoints(conn, fromShape, toShape);
        const pointsAttr = points.map(p => `${p.x},${p.y}`).join(' ');
        const isSelected = state.diagramSelectedId === conn.id;

        const g = document.createElementNS(SVG_NS, 'g');
        g.setAttribute('data-connection-id', conn.id);
        g.style.cursor = 'pointer';

        // A wide, invisible line makes the connection much easier to click
        // than the thin visible line alone would allow.
        const hitLine = document.createElementNS(SVG_NS, 'polyline');
        hitLine.setAttribute('points', pointsAttr);
        hitLine.setAttribute('fill', 'none');
        hitLine.setAttribute('stroke', 'transparent');
        hitLine.setAttribute('stroke-width', '14');
        g.appendChild(hitLine);

        const line = document.createElementNS(SVG_NS, 'polyline');
        line.setAttribute('points', pointsAttr);
        line.setAttribute('fill', 'none');
        line.setAttribute('stroke', isSelected ? '#ff3333' : '#888888');
        line.setAttribute('stroke-width', isSelected ? '3' : '2');
        line.setAttribute('marker-end', 'url(#diagram-arrowhead)');
        g.appendChild(line);

        if (isSelected && state.canEdit) {
            // Existing bend points: drag to move, double-click to remove.
            (conn.waypoints || []).forEach((wp, idx) => {
                const h = document.createElementNS(SVG_NS, 'circle');
                h.setAttribute('data-waypoint-handle', `${conn.id}:${idx}`);
                h.setAttribute('cx', wp.x); h.setAttribute('cy', wp.y); h.setAttribute('r', 5);
                h.setAttribute('fill', '#ff3333');
                h.style.cursor = 'move';
                g.appendChild(h);
            });
            // Midpoint of every segment: drag to create a brand new bend point there.
            for (let s = 0; s < points.length - 1; s++) {
                const midX = (points[s].x + points[s + 1].x) / 2;
                const midY = (points[s].y + points[s + 1].y) / 2;
                const h = document.createElementNS(SVG_NS, 'circle');
                h.setAttribute('data-midpoint-handle', `${conn.id}:${s}`);
                h.setAttribute('cx', midX); h.setAttribute('cy', midY); h.setAttribute('r', 4);
                h.setAttribute('fill', '#ffcc00');
                h.setAttribute('fill-opacity', '0.75');
                h.style.cursor = 'crosshair';
                g.appendChild(h);
            }
        }

        connLayer.appendChild(g);
    });

    Object.values(data.shapes).forEach(shape => {
        const g = document.createElementNS(SVG_NS, 'g');
        g.setAttribute('data-shape-id', shape.id);
        g.style.cursor = state.diagramMode === 'connector' ? 'crosshair' : 'move';

        const isSelected = state.diagramSelectedId === shape.id;
        const strokeColor = state.diagramConnectorFirstId === shape.id ? '#ffcc00' : (isSelected ? '#ff3333' : '#666666');

        let shapeEl;
        if (shape.type === 'image') {
            shapeEl = document.createElementNS(SVG_NS, 'image');
            // Some browsers still only honor the XLink-namespaced attribute on
            // SVG <image> even though plain `href` is valid per SVG2 -- set
            // both so this renders consistently everywhere.
            shapeEl.setAttributeNS('http://www.w3.org/1999/xlink', 'href', shape.src);
            shapeEl.setAttribute('href', shape.src);
            shapeEl.setAttribute('x', shape.x); shapeEl.setAttribute('y', shape.y);
            shapeEl.setAttribute('width', shape.width); shapeEl.setAttribute('height', shape.height);
            shapeEl.setAttribute('preserveAspectRatio', 'none'); // free-resize like the doc editor's images, not locked to aspect ratio
            shapeEl.addEventListener('error', () => console.error('[-] Diagram image failed to load:', shape.src));
            g.appendChild(shapeEl);

            const border = document.createElementNS(SVG_NS, 'rect');
            border.setAttribute('x', shape.x); border.setAttribute('y', shape.y);
            border.setAttribute('width', shape.width); border.setAttribute('height', shape.height);
            border.setAttribute('fill', 'none');
            border.setAttribute('stroke', strokeColor);
            border.setAttribute('stroke-width', isSelected ? '2.5' : '1.5');
            g.appendChild(border);
        } else {
            if (shape.type === 'ellipse') {
                shapeEl = document.createElementNS(SVG_NS, 'ellipse');
                shapeEl.setAttribute('cx', shape.x + shape.width / 2);
                shapeEl.setAttribute('cy', shape.y + shape.height / 2);
                shapeEl.setAttribute('rx', shape.width / 2);
                shapeEl.setAttribute('ry', shape.height / 2);
            } else if (shape.type === 'diamond') {
                shapeEl = document.createElementNS(SVG_NS, 'polygon');
                const cx = shape.x + shape.width / 2, cy = shape.y + shape.height / 2;
                const points = [[cx, shape.y], [shape.x + shape.width, cy], [cx, shape.y + shape.height], [shape.x, cy]]
                    .map(p => p.join(',')).join(' ');
                shapeEl.setAttribute('points', points);
            } else {
                shapeEl = document.createElementNS(SVG_NS, 'rect');
                shapeEl.setAttribute('x', shape.x); shapeEl.setAttribute('y', shape.y);
                shapeEl.setAttribute('width', shape.width); shapeEl.setAttribute('height', shape.height);
                shapeEl.setAttribute('rx', '6');
            }
            shapeEl.setAttribute('fill', '#1a1a1a');
            shapeEl.setAttribute('stroke', strokeColor);
            shapeEl.setAttribute('stroke-width', isSelected ? '2.5' : '1.5');
            g.appendChild(shapeEl);
        }

        if (shape.text) {
            const text = document.createElementNS(SVG_NS, 'text');
            text.setAttribute('x', shape.x + shape.width / 2);
            text.setAttribute('text-anchor', 'middle');
            if (shape.type === 'image') {
                text.setAttribute('y', shape.y + shape.height + 14);
                text.setAttribute('dominant-baseline', 'hanging');
            } else {
                text.setAttribute('y', shape.y + shape.height / 2);
                text.setAttribute('dominant-baseline', 'middle');
            }
            text.setAttribute('fill', '#cccccc');
            text.setAttribute('font-size', shape.fontSize || '13px');
            text.setAttribute('font-weight', shape.bold ? 'bold' : 'normal');
            text.setAttribute('font-style', shape.italic ? 'italic' : 'normal');
            text.setAttribute('pointer-events', 'none');
            text.textContent = shape.text;
            g.appendChild(text);
        }

        if (isSelected && state.canEdit) {
            const handle = document.createElementNS(SVG_NS, 'rect');
            handle.setAttribute('data-resize-handle', shape.id);
            handle.setAttribute('x', shape.x + shape.width - 8);
            handle.setAttribute('y', shape.y + shape.height - 8);
            handle.setAttribute('width', 10);
            handle.setAttribute('height', 10);
            handle.setAttribute('fill', '#ff3333');
            handle.style.cursor = 'nwse-resize';
            g.appendChild(handle);
        }

        shapeLayer.appendChild(g);
    });
}
