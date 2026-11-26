import { useSyncExternalStore } from 'react';

// Toasts can be raised from anywhere (components or the case store), so they
// live in a tiny external store rather than in a component's state.
const TOAST_LIFE_MS = 3600;
const TOAST_LEAVE_MS = 300;
const MAX_TOASTS = 4;

let toasts = [];
let nextId = 1;
const listeners = new Set();

function set(next) {
    toasts = next;
    listeners.forEach(l => l());
}

export function showToast(message, tone, iconName) {
    const id = nextId++;
    // Cap the stack so it never grows unbounded during a fast run.
    set([...toasts, { id, message, tone: tone || '', icon: iconName || 'check', leaving: false }].slice(-MAX_TOASTS));
    setTimeout(() => {
        set(toasts.map(t => (t.id === id ? { ...t, leaving: true } : t)));
        setTimeout(() => set(toasts.filter(t => t.id !== id)), TOAST_LEAVE_MS);
    }, TOAST_LIFE_MS);
}

function subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

export function useToasts() {
    return useSyncExternalStore(subscribe, () => toasts);
}
