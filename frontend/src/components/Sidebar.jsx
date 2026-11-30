import Icon from './Icon.jsx';
import { useCaseStore, visiblePersonas, visibleFiller } from '../store/caseStore.js';
import { isCaseRunning } from '../lib/caseSelectors.js';

const NAV_ITEMS = [
    { id: 'dashboard', label: 'Dashboard', icon: 'grid' },
    { id: 'cases', label: 'Cases', icon: 'list', badge: true },
    { id: 'live', label: 'Live', icon: 'radio' },
    { id: 'settings', label: 'Settings', icon: 'gear' },
];

export default function Sidebar({ page, onNavigate }) {
    useCaseStore();
    const PERSONAS = visiblePersonas(), FILLER = visibleFiller();
    const anyRunning = PERSONAS.some(isCaseRunning);

    return (
        <nav className="sidebar">
            <div className="nav-eyebrow">Navigation</div>
            {NAV_ITEMS.map(item => (
                <div
                    key={item.id}
                    className={`nav-item${page === item.id ? ' active' : ''}${item.id === 'live' && anyRunning ? ' has-live' : ''}`}
                    data-page={item.id}
                    onClick={() => onNavigate(item.id)}
                >
                    <Icon name={item.icon} size={17} />
                    <span>{item.label}</span>
                    {item.badge && <span className="nav-badge" id="navCaseBadge">{PERSONAS.length + FILLER.length}</span>}
                    {item.id === 'live' && <span className="live-glow"></span>}
                </div>
            ))}
        </nav>
    );
}
