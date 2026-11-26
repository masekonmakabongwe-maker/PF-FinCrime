import { useEffect, useState } from 'react';

/** Re-renders the calling component every `intervalMs` (for live countdowns). */
export function useTick(intervalMs, enabled = true) {
    const [, setTick] = useState(0);
    useEffect(() => {
        if (!enabled) return undefined;
        const id = setInterval(() => setTick(t => t + 1), intervalMs);
        return () => clearInterval(id);
    }, [intervalMs, enabled]);
}
