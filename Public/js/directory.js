import { state, authHeaders, hasAdminAuthority } from './state.js';

export function fetchSystemDirectory() {
    fetch('/api/directory').then(res => res.json()).then(dir => {
        state.globalDatabaseDirectory = dir;
        renderDirectoryListing();
        if (hasAdminAuthority(state.currentRole)) syncAdminDirectoryView();
    }).catch(err => console.error("Error linking system network directory mapping:", err));
}

export function renderDirectoryListing() {
    const container = document.getElementById('document-render-target');
    container.innerHTML = '';
    const entries = Object.keys(state.globalDatabaseDirectory);
    if (entries.length === 0) { container.innerHTML = '<span style="color:#444;">No active document structures allocated.</span>'; return; }
    entries.forEach(key => {
        const doc = state.globalDatabaseDirectory[key];
        const div = document.createElement('div');
        div.className = 'doc-item';
        div.innerHTML = `
            <div><span style="color:#ffffff; font-weight:bold;">${doc.name}</span><span style="color:#444; font-size:11px; margin-left:10px;">[${doc.type.toUpperCase()}]</span></div>
            <button class="dash-btn" style="margin:0; padding:6px 12px; width:auto; font-size:12px;" onclick="window.location.search='?id=${doc.id}'">Open</button>`;
        container.appendChild(div);
    });
}

export function evaluateAdminDashboardVisibility() {
    const adminPanel = document.getElementById('admin-directory-panel');
    adminPanel.style.display = hasAdminAuthority(state.currentRole) ? 'block' : 'none';
}

export function syncAdminDirectoryView() {
    const tbody = document.getElementById('admin-directory-body');
    if (!tbody) return;
    tbody.innerHTML = '';
    Object.keys(state.globalDatabaseDirectory).forEach(id => {
        const doc = state.globalDatabaseDirectory[id];
        const tr = document.createElement('tr');
        tr.innerHTML = `
            <td style="font-family: monospace; color: #666;">${id}</td>
            <td><input type="text" id="rename-${id}" value="${doc.name}" /></td>
            <td><span style="color:#888; font-size:11px;">${doc.type.toUpperCase()}</span></td>
            <td><button class="del-btn" onclick="adminGlobalDelete('${id}')">Delete</button></td>
        `;
        tbody.appendChild(tr);
        document.getElementById(`rename-${id}`).addEventListener('change', (e) => adminGlobalRename(id, e.target.value));
    });
}

export function adminGlobalRename(id, newName) {
    fetch('/api/directory/rename', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ id, newName: newName.trim() })
    }).then(res => { if (res.ok) fetchSystemDirectory(); else alert("Unauthorized."); });
}

export function adminGlobalDelete(id) {
    if (confirm(`Confirm total system purging sequence for document ${id}?`)) {
        fetch('/api/directory/purge', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...authHeaders() },
            body: JSON.stringify({ id })
        }).then(res => { if (res.ok) fetchSystemDirectory(); else alert("Unauthorized."); });
    }
}

export function createNewDocument(type) {
    const randomId = 'doc-' + Math.random().toString(36).substring(2, 11);
    fetch('/api/directory/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ id: randomId, type })
    }).then(res => {
        if (!res.ok) { alert("You need editor or admin access to create documents."); return; }
        window.location.search = `?id=${randomId}`;
    });
}

export function joinExistingDocument() {
    const inputId = document.getElementById('join-id-input').value.trim();
    if (!inputId || !state.globalDatabaseDirectory[inputId]) { alert("Target key allocation validation structural error."); return; }
    window.location.search = `?id=${inputId}`;
}
