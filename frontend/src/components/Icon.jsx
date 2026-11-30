import { ICON_PATHS } from '../data/iconPaths.js';

/** Line icon from the app's icon set. Unknown names render an empty icon. */
export default function Icon({ name, size = 18 }) {
    return (
        <svg
            width={size}
            height={size}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            dangerouslySetInnerHTML={{ __html: ICON_PATHS[name] || '' }}
        />
    );
}
