import { state, authHeaders } from './state.js';

export function evaluateOwnerPanelVisibility() {
    const panel = document.getElementById('owner-panel');
    if (!panel) return;
    panel.style.display = (state.currentRole === 'owner') ? 'block' : 'none';
    if (state.currentRole === 'owner') fetchUserList();
}

export function fetchUserList() {
    if (state.currentRole !== 'owner') return;
    fetch('/api/users', { headers: authHeaders() })
        .then(res => res.ok ? res.json() : Promise.reject(res))
        .then(renderUserList)
        .catch(() => { /* not authorized or not logged in -- panel stays hidden/empty */ });
}

function renderUserList(users) {
    const tbody = document.getElementById('owner-user-body');
    if (!tbody) return;
    tbody.innerHTML = '';
    Object.keys(users).sort().forEach(username => {
        const role = users[username].role;
        const tr = document.createElement('tr');
        const isSelf = username === state.currentUser;
        tr.innerHTML = `
            <td style="color:#fff;">${username}${isSelf ? ' <span style="color:var(--text-faint); font-size:11px;">(you)</span>' : ''}</td>
            <td></td>
            <td></td>
        `;
        const roleCell = tr.children[1];
        const actionCell = tr.children[2];
        if (isSelf) {
            roleCell.innerHTML = `<span style="color:var(--text-dim);">${role}</span>`;
        } else {
            const select = document.createElement('select');
            ['guest', 'editor', 'admin', 'owner'].forEach(r => {
                const opt = document.createElement('option');
                opt.value = r;
                opt.textContent = r;
                if (r === role) opt.selected = true;
                select.appendChild(opt);
            });
            select.addEventListener('change', () => updateUserRole(username, select.value));
            roleCell.appendChild(select);

            const delBtn = document.createElement('button');
            delBtn.className = 'del-btn';
            delBtn.textContent = 'Delete';
            delBtn.addEventListener('click', () => deleteUser(username));
            actionCell.appendChild(delBtn);
        }
        tbody.appendChild(tr);
    });
}

function deleteUser(username) {
    if (!confirm(`Permanently delete the account "${username}"? This can't be undone.`)) return;
    fetch('/api/users/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ username })
    }).then(async (res) => {
        if (!res.ok) {
            const data = await res.json().catch(() => ({}));
            alert(data.error || "Couldn't delete that account.");
        }
        fetchUserList();
    });
}

function updateUserRole(username, role) {
    fetch('/api/users/role', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ username, role })
    }).then(res => {
        if (!res.ok) alert("Couldn't update that user's role.");
        fetchUserList();
    });
}

export function createUser() {
    const usernameInput = document.getElementById('owner-new-username');
    const passwordInput = document.getElementById('owner-new-password');
    const roleSelect = document.getElementById('owner-new-role');
    const username = usernameInput.value.trim();
    const password = passwordInput.value;
    const role = roleSelect.value;
    if (!username || !password) { alert("Username and password are both required."); return; }

    fetch('/api/users/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ username, password, role })
    }).then(async (res) => {
        if (!res.ok) {
            const data = await res.json().catch(() => ({}));
            alert(data.error || "Failed to create user.");
            return;
        }
        usernameInput.value = '';
        passwordInput.value = '';
        fetchUserList();
    });
}
