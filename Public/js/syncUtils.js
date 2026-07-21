import { state } from './state.js';

// Previously every editor called state.socket.send(...) directly and then
// immediately marked the save indicator "Saved" -- regardless of whether the
// socket was even open, or whether the server actually accepted and wrote
// the mutation. That made data loss invisible: a dropped connection or a
// server-side rejection looked identical to a successful save. This module
// gives every save a real round trip: the server acknowledges each mutation
// by its id, and the indicator only says "Saved" once that ack arrives.

let mutationCounter = 0;
const pendingAcks = new Map(); // mutationId -> timeoutId

function generateMutationId() {
    mutationCounter += 1;
    return `m${Date.now()}_${mutationCounter}`;
}

function setIndicator(text, isError) {
    const indicator = document.getElementById('save-indicator');
    if (!indicator) return;
    indicator.textContent = text;
    indicator.style.color = isError ? '#ff5555' : '';
}

export function sendMutation(payload) {
    if (!state.socket || state.socket.readyState !== WebSocket.OPEN) {
        setIndicator('Not connected -- change NOT saved', true);
        return;
    }

    const mutationId = generateMutationId();
    setIndicator('Saving...', false);

    try {
        state.socket.send(JSON.stringify({ type: 'BROADCAST_MUTATION', payload, mutationId }));
    } catch (err) {
        console.error('[-] Failed to send mutation:', err);
        setIndicator('Save failed -- connection error', true);
        return;
    }

    // If the server never acknowledges within a few seconds (dropped
    // connection mid-flight, server hiccup, etc.), surface that instead of
    // leaving a stale "Saving..." the person might not notice.
    const timeoutId = setTimeout(() => {
        if (pendingAcks.has(mutationId)) {
            pendingAcks.delete(mutationId);
            setIndicator('Save failed -- no response from server', true);
        }
    }, 8000);
    pendingAcks.set(mutationId, timeoutId);
}

export function handleMutationAck(packet) {
    const timeoutId = pendingAcks.get(packet.mutationId);
    if (timeoutId) clearTimeout(timeoutId);
    pendingAcks.delete(packet.mutationId);

    if (packet.success) {
        setIndicator(`Saved: ${new Date().toLocaleTimeString()}`, false);
    } else {
        setIndicator('Save rejected -- you may not have edit access to this document', true);
    }
}

// Called when the socket reconnects -- any saves that were in flight when the
// old connection died will never get their ack now, so stop waiting on them.
export function clearPendingAcks() {
    pendingAcks.forEach(timeoutId => clearTimeout(timeoutId));
    pendingAcks.clear();
}
