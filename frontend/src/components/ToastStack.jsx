import Icon from './Icon.jsx';
import { useToasts } from '../store/toastStore.js';

export default function ToastStack() {
    const toasts = useToasts();
    return (
        <div id="toastStack">
            {toasts.map(t => (
                <div key={t.id} className={`toast ${t.tone}${t.leaving ? ' leaving' : ''}`.trim()}>
                    <div className="toast-ico"><Icon name={t.icon} size={14} /></div>
                    <div className="toast-text">{t.message}</div>
                </div>
            ))}
        </div>
    );
}
