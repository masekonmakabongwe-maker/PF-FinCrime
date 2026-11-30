import { useCallback, useState } from 'react';

const STORAGE_KEY = 'cfd-theme';

function readSavedTheme() {
    try { return localStorage.getItem(STORAGE_KEY) === 'dark' ? 'dark' : 'light'; } catch (e) { return 'light'; }
}

/** Light/dark theme, saved to this browser. index.html applies it before first paint. */
export function useTheme() {
    const [theme, setThemeState] = useState(readSavedTheme);

    const setTheme = useCallback(next => {
        if (next === 'dark') document.documentElement.setAttribute('data-theme', 'dark');
        else document.documentElement.removeAttribute('data-theme');
        try { localStorage.setItem(STORAGE_KEY, next); } catch (e) { }
        setThemeState(next);
    }, []);

    return [theme, setTheme];
}
