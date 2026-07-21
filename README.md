# B-SOD DB

Internal document/sheet/diagram collaboration system for the Blackstar Special Operations Division.

## Structure
- `server.js` -- Express + WebSocket backend (auth/sessions, document storage, real-time sync)
- `Public/index.html` -- app shell
- `Public/js/` -- frontend modules (text editor, sheet editor, diagram editor, auth, sync)
- `Public/assets/` -- logo/branding assets

## Running
```
npm install express ws multer
node server.js
```
Requires a `users.json` in the project root (not committed) in the form:
```json
{
  "username": { "password": "...", "role": "admin" }
}
```
