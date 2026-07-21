import { state } from './state.js';

// NOTE: this is a client-side-only override -- it just writes to localStorage
// and reloads, without ever obtaining a real session token from the server.
// Now that every privileged request (create/rename/purge/edit/upload) is
// verified server-side against an actual session token, calling admin() only
// affects local UI cosmetics (e.g. showing the Master Directory panel) --
// any real action still gets rejected server-side with no valid session.
// It's still not great to leave lying around, but it's no longer a live
// privilege-escalation path. Recommend removing it regardless.
export function admin(targetUser) {
    const username = targetUser || 'Th3Nu8';
    localStorage.setItem('bsodUser', username);
    localStorage.setItem('bsodRole', 'admin');
    state.currentUser = username;
    state.currentRole = 'admin';
    setTimeout(() => { window.location.href = window.location.pathname; }, 50);
    return "Executing admin core state transition override...";
}

export function renderAuthPanel() {
    const panel = document.getElementById('auth-panel');
    if (state.currentUser) {
        panel.innerHTML = `<div style="font-size:13px; color:#888; text-align:left; display:flex; justify-content:space-between; align-items:center;"><span>Authorized Admins: <b>${state.currentUser}</b> (${state.currentRole})</span><button style="background:#121212; color:#888; border:1px solid #2a2a2a; padding:4px 8px; border-radius:2px; cursor:pointer;" onclick="logout()">Logout</button></div>`;
    }
}

export function handleAuth(mode) {
    const username = document.getElementById('auth-user').value.trim();
    const password = document.getElementById('auth-pass').value;
    if (!username || !password) return;
    fetch('/api/auth', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password, mode }) })
        .then(res => { if (!res.ok) throw res; return res.json(); })
        .then(data => {
            localStorage.setItem('bsodUser', data.username);
            localStorage.setItem('bsodRole', data.role);
            localStorage.setItem('bsodToken', data.token);
            location.reload();
        })
        .catch(async (err) => { const errorData = await err.json().catch(() => ({})); alert(errorData.error || "Authentication error."); });
}

export function logout() {
    const token = localStorage.getItem('bsodToken');
    fetch('/api/auth/logout', { method: 'POST', headers: { 'X-Session-Token': token || '' } })
        .finally(() => {
            localStorage.removeItem('bsodUser');
            localStorage.removeItem('bsodRole');
            localStorage.removeItem('bsodToken');
            location.reload();
        });
}
