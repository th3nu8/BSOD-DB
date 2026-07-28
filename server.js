const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const multer = require('multer');

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

// Without these, any single uncaught error anywhere in the process -- not
// just in the WebSocket handler above -- brings the entire server down,
// silently dropping every connected client and losing whatever they were
// about to save. Logging and staying up is much better for a small
// always-on internal tool than crashing on the first unexpected error.
process.on('uncaughtException', (err) => {
    console.error('[-] Uncaught exception (server staying up):', err);
});
process.on('unhandledRejection', (reason) => {
    console.error('[-] Unhandled promise rejection (server staying up):', reason);
});

const PORT = process.env.PORT || 3000;
const USERS_FILE = path.join(__dirname, 'users.json');
const DOCS_DIR = path.join(__dirname, 'docs');
const IMG_DIR = path.join(__dirname, 'image');
const DIRECTORY_FILE = path.join(__dirname, 'directory.json');

// Ensure directories exist
if (!fs.existsSync(DOCS_DIR)) fs.mkdirSync(DOCS_DIR);
if (!fs.existsSync(IMG_DIR)) fs.mkdirSync(IMG_DIR);

// Store uploads under the real image directory (absolute path, not relative
// to whatever the process's cwd happens to be) and keep the original file
// extension so express.static can infer the correct Content-Type -- without
// an extension, browsers/servers can't reliably tell it's an image and the
// <img> tag can fail to render.
const imageStorage = multer.diskStorage({
    destination: (req, file, cb) => cb(null, IMG_DIR),
    filename: (req, file, cb) => {
        const ext = path.extname(file.originalname) || '';
        const uniqueName = `${Date.now()}-${Math.round(Math.random() * 1e9)}${ext}`;
        cb(null, uniqueName);
    }
});
const upload = multer({ storage: imageStorage });

// --- Session Store ---
// Previously every privileged action (create/rename/purge/edit/upload) just
// trusted a "username" or "role" field the client sent in its request body.
// That means anyone could just say {"username": "someoneElse", "role":
// "admin"} in a raw request and the server would believe it. Real sessions
// close that: a token is only ever handed out after a password actually
// checks out in /api/auth, and every privileged route from here on derives
// identity by looking that token up server-side -- never from client-supplied
// username/role fields.
const SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const sessions = new Map(); // token -> { username, role, expiresAt }

function createSession(username, role) {
    const token = crypto.randomBytes(32).toString('hex');
    sessions.set(token, { username, role, expiresAt: Date.now() + SESSION_TTL_MS });
    return token;
}

function getSession(token) {
    if (!token) return null;
    const session = sessions.get(token);
    if (!session) return null;
    if (Date.now() > session.expiresAt) { sessions.delete(token); return null; }
    return session;
}

function destroySession(token) {
    if (token) sessions.delete(token);
}

// Periodically sweep expired sessions so this Map doesn't grow forever.
setInterval(() => {
    const now = Date.now();
    for (const [token, session] of sessions.entries()) {
        if (now > session.expiresAt) sessions.delete(token);
    }
}, 30 * 60 * 1000);

// Attaches req.session (or null) based on the X-Session-Token header.
// Doesn't block the request -- individual routes decide what they require.
function attachSession(req, res, next) {
    req.session = getSession(req.headers['x-session-token']);
    next();
}

// --- Core Initialization ---
function initializeUserRegistry() {
    let registry = {};
    if (fs.existsSync(USERS_FILE)) {
        try {
            registry = JSON.parse(fs.readFileSync(USERS_FILE, 'utf8'));
        } catch (err) { console.error("[-] Error reading users registry:", err); }
    }
    if (!registry['admin']) registry['admin'] = { password: 'admin', role: 'admin' };
    if (!registry['Th3Nu8']) registry['Th3Nu8'] = { password: 'password123', role: 'admin' };
    fs.writeFileSync(USERS_FILE, JSON.stringify(registry, null, 4));
}

let globalDirectory = {};
let documentStorage = {};

// Directory metadata (id -> {id, name, type}) is now persisted separately
// from document content, so custom renames and doc types survive restarts.
function loadDirectoryMetadata() {
    if (fs.existsSync(DIRECTORY_FILE)) {
        try {
            globalDirectory = JSON.parse(fs.readFileSync(DIRECTORY_FILE, 'utf8'));
        } catch (err) {
            console.error("[-] Error reading directory metadata:", err);
            globalDirectory = {};
        }
    }
}

function persistDirectoryMetadata() {
    fs.writeFileSync(DIRECTORY_FILE, JSON.stringify(globalDirectory, null, 4));
}

function readUserRegistry() {
    try {
        return JSON.parse(fs.readFileSync(USERS_FILE, 'utf8'));
    } catch (err) {
        console.error("[-] Error reading users registry:", err);
        return {};
    }
}

const VALID_ROLES = ['guest', 'editor', 'admin', 'owner'];

// owner sits above admin: same full document authority, plus the ability to
// manage user accounts (create users, change roles) via the website instead
// of hand-editing users.json.
function hasAdminAuthority(role) {
    return role === 'admin' || role === 'owner';
}

function canCreateDocs(role) {
    return role === 'editor' || hasAdminAuthority(role);
}

// Authoritative check: looks the user's role up in the registry itself
// (rather than trusting whatever role a client claims) and, for the
// 'editor' role, requires the document's stored owner to match. Admins and
// owners can edit everything; anyone else (including logged-out guests) is
// read-only.
function computeCanEdit(username, docId) {
    if (!username) return false;
    const registry = readUserRegistry();
    const user = registry[username];
    if (!user) return false;
    if (hasAdminAuthority(user.role)) return true;
    if (user.role === 'editor') {
        const doc = globalDirectory[docId];
        return !!doc && doc.owner === username;
    }
    return false;
}

function contentFilePath(id) {
    return path.join(DOCS_DIR, `${id}.dat`);
}

function loadExistingDocs() {
    // Load content for every doc already known to the directory metadata.
    Object.keys(globalDirectory).forEach(id => {
        const modernPath = contentFilePath(id);
        const legacyPath = path.join(DOCS_DIR, `${id}.html`); // pre-existing files from before this update
        if (fs.existsSync(modernPath)) {
            documentStorage[id] = fs.readFileSync(modernPath, 'utf8');
        } else if (fs.existsSync(legacyPath)) {
            documentStorage[id] = fs.readFileSync(legacyPath, 'utf8');
        }
    });

    // Backward compatibility: pick up any legacy .html files that predate
    // directory.json and were never registered in the metadata file.
    if (fs.existsSync(DOCS_DIR)) {
        fs.readdirSync(DOCS_DIR).forEach(file => {
            const id = path.parse(file).name;
            if (!globalDirectory[id]) {
                const content = fs.readFileSync(path.join(DOCS_DIR, file), 'utf8');
                globalDirectory[id] = { id, name: id, type: 'text' };
                documentStorage[id] = content;
            }
        });
        persistDirectoryMetadata();
    }
}

initializeUserRegistry();
loadDirectoryMetadata();
loadExistingDocs();

// --- Middleware & Routes ---
app.use(express.json());
app.use(attachSession);
// no-store on the app's own files (HTML/JS/CSS) means browsers always
// re-fetch from the server instead of possibly reusing a stale cached
// response -- including a stale 404, which is exactly what just happened
// here. Uploaded images are left on normal caching since each filename is
// already unique per upload (timestamp + random suffix), so there's nothing
// to go stale.
app.use(express.static(path.join(__dirname, 'Public'), {
    setHeaders: (res) => { res.set('Cache-Control', 'no-store'); }
}));
app.use('/image', express.static(IMG_DIR));

app.get('/', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.sendFile(path.join(__dirname, 'Public', 'index.html'));
});

app.get('/api/directory', (req, res) => res.json(globalDirectory));

app.post('/api/upload', upload.single('image'), (req, res) => {
    if (!req.session) return res.status(401).json({ error: "Authentication required" });
    const docId = req.body.docId;
    if (!docId || !computeCanEdit(req.session.username, docId)) {
        return res.status(403).json({ error: "Unauthorized for this document" });
    }
    if (!req.file) return res.status(400).json({ error: "Upload failed" });
    res.json({ filename: req.file.filename });
});

app.post('/api/directory/create', (req, res) => {
    const { id, type } = req.body;
    if (!id) return res.status(400).json({ error: "Missing id" });
    if (!req.session || !canCreateDocs(req.session.role)) {
        return res.status(403).json({ error: "Unauthorized -- editor, admin, or owner access required to create documents" });
    }
    const username = req.session.username;
    const docType = type === 'sheet' ? 'sheet' : type === 'diagram' ? 'diagram' : 'text';
    if (!globalDirectory[id]) {
        globalDirectory[id] = { id, name: id, type: docType, owner: username };
        documentStorage[id] = docType === 'text' ? '' : '{}';
        fs.writeFileSync(contentFilePath(id), documentStorage[id]);
        persistDirectoryMetadata();
        broadcastDirectoryUpdate();
    }
    res.json({ success: true, id });
});

app.post('/api/directory/rename', (req, res) => {
    const { id, newName } = req.body;
    if (!req.session || !hasAdminAuthority(req.session.role)) return res.status(403).json({ error: "Unauthorized" });
    if (!globalDirectory[id]) return res.status(404).json({ error: "Document not found" });
    globalDirectory[id].name = newName;
    persistDirectoryMetadata();
    broadcastDirectoryUpdate();
    res.json({ success: true });
});

app.post('/api/directory/purge', (req, res) => {
    const { id } = req.body;
    if (!req.session || !hasAdminAuthority(req.session.role)) return res.status(403).json({ error: "Unauthorized" });
    delete globalDirectory[id];
    delete documentStorage[id];
    [contentFilePath(id), path.join(DOCS_DIR, `${id}.html`)].forEach(filePath => {
        if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    });
    persistDirectoryMetadata();
    broadcastDirectoryUpdate();
    res.json({ success: true });
});

// --- User management (owner only) ---
// Lets an owner create accounts and change roles from the website instead of
// hand-editing users.json on the server.

app.get('/api/users', (req, res) => {
    if (!req.session || req.session.role !== 'owner') return res.status(403).json({ error: "Unauthorized" });
    const registry = readUserRegistry();
    const sanitized = {};
    Object.keys(registry).forEach(username => { sanitized[username] = { role: registry[username].role }; }); // never send passwords to the client
    res.json(sanitized);
});

app.post('/api/users/create', (req, res) => {
    if (!req.session || req.session.role !== 'owner') return res.status(403).json({ error: "Unauthorized" });
    const { username, password, role } = req.body;
    if (!username || !password || !role) return res.status(400).json({ error: "Missing username, password, or role" });
    if (!VALID_ROLES.includes(role)) return res.status(400).json({ error: "Invalid role" });
    const registry = readUserRegistry();
    if (registry[username]) return res.status(409).json({ error: "That username already exists" });
    registry[username] = { password, role };
    fs.writeFileSync(USERS_FILE, JSON.stringify(registry, null, 4));
    res.json({ success: true });
});

app.post('/api/users/role', (req, res) => {
    if (!req.session || req.session.role !== 'owner') return res.status(403).json({ error: "Unauthorized" });
    const { username, role } = req.body;
    if (!VALID_ROLES.includes(role)) return res.status(400).json({ error: "Invalid role" });
    if (username === req.session.username) {
        // Prevents an owner from accidentally demoting/locking themselves out
        // via this endpoint -- that still has to be a deliberate edit to
        // users.json directly.
        return res.status(400).json({ error: "You can't change your own role from here" });
    }
    const registry = readUserRegistry();
    if (!registry[username]) return res.status(404).json({ error: "User not found" });
    registry[username].role = role;
    fs.writeFileSync(USERS_FILE, JSON.stringify(registry, null, 4));
    res.json({ success: true });
});

app.post('/api/users/delete', (req, res) => {
    if (!req.session || req.session.role !== 'owner') return res.status(403).json({ error: "Unauthorized" });
    const { username } = req.body;
    if (username === req.session.username) {
        return res.status(400).json({ error: "You can't delete your own account from here" });
    }
    const registry = readUserRegistry();
    if (!registry[username]) return res.status(404).json({ error: "User not found" });
    delete registry[username];
    fs.writeFileSync(USERS_FILE, JSON.stringify(registry, null, 4));
    // Any WebSocket connections currently authenticated as this user keep
    // whatever canEdit they were already granted until they reconnect --
    // acceptable for a small internal tool, but worth knowing.
    res.json({ success: true });
});

app.post('/api/auth', (req, res) => {
    const { username, password } = req.body;
    const registry = readUserRegistry();
    if (registry[username] && registry[username].password === password) {
        const role = registry[username].role;
        const token = createSession(username, role);
        res.json({ success: true, username, role, token });
    } else {
        res.status(401).json({ error: "Auth Failure" });
    }
});

app.post('/api/auth/logout', (req, res) => {
    destroySession(req.headers['x-session-token']);
    res.json({ success: true });
});

// --- WebSocket Engine ---
wss.on('connection', (ws) => {
    let internalCurrentDocId = null;
    ws.on('message', (message) => {
        let packet;
        try {
            packet = JSON.parse(message);
        } catch (err) {
            console.error('[-] Received malformed WebSocket message:', err);
            return;
        }
        try {
            if (packet.type === 'INITIALIZE_SESSION') {
                internalCurrentDocId = packet.docId;
                ws.joinDocId = internalCurrentDocId;
                const session = getSession(packet.token);
                ws.username = session ? session.username : null;
                ws.canEdit = computeCanEdit(ws.username, internalCurrentDocId);
                ws.send(JSON.stringify({ type: 'SESSION_INITIALIZED', payload: documentStorage[internalCurrentDocId] || "", canEdit: ws.canEdit }));
            } else if (packet.type === 'BROADCAST_MUTATION') {
                if (!internalCurrentDocId) return;
                if (!ws.canEdit) {
                    // Previously this just silently dropped the packet -- the
                    // client had no way to know its "save" never actually
                    // happened. Now it gets a real rejection instead.
                    ws.send(JSON.stringify({ type: 'MUTATION_ACK', mutationId: packet.mutationId, success: false }));
                    return;
                }
                try {
                    documentStorage[internalCurrentDocId] = packet.payload;
                    fs.writeFileSync(contentFilePath(internalCurrentDocId), packet.payload);
                } catch (writeErr) {
                    // A write failure (disk full, permissions, etc.) used to be
                    // an uncaught exception inside a WebSocket message handler,
                    // which could crash the entire process and drop every
                    // connected client's session -- explaining data loss for
                    // everyone, not just the one edit that triggered it.
                    console.error(`[-] Failed to persist document ${internalCurrentDocId}:`, writeErr);
                    ws.send(JSON.stringify({ type: 'MUTATION_ACK', mutationId: packet.mutationId, success: false }));
                    return;
                }
                ws.send(JSON.stringify({ type: 'MUTATION_ACK', mutationId: packet.mutationId, success: true }));
                wss.clients.forEach(client => {
                    if (client !== ws && client.joinDocId === internalCurrentDocId) {
                        client.send(JSON.stringify({ type: 'UPSTREAM_MUTATION_SYNC', payload: packet.payload }));
                    }
                });
            }
        } catch (err) {
            console.error('[-] Unexpected error handling WebSocket message:', err);
        }
    });
});

function broadcastDirectoryUpdate() {
    wss.clients.forEach(client => {
        if (client.readyState === 1) client.send(JSON.stringify({ type: 'DIRECTORY_STATE_UPDATE', payload: globalDirectory }));
    });
}

server.listen(PORT, () => {
    console.log(`[+] B-SOD DB online at http://localhost:${PORT}`);
});
