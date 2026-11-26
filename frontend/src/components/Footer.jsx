import { LOGO_SRC } from './Brand.jsx';

const PRODUCT_LINKS = [
    ['Enterprise Knowledge Garden', 'https://purplefabric.ai/products/enterprise-knowledge-garden/'],
    ['Enterprise Governance', 'https://purplefabric.ai/products/enterprise-governance/'],
    ['LLM Optimization Hub', 'https://purplefabric.ai/products/llm-optimization-hub/'],
    ['Enterprise Digital Expert', 'https://purplefabric.ai/products/enterprise-digital-experts/'],
];

export default function Footer({ visible }) {
    return (
        <footer className="app-footer" id="appFooter" style={{ display: visible ? 'flex' : 'none' }}>
            <div className="footer-left"><img src={LOGO_SRC} alt="Purple Fabric" className="logo-mark" /><b>PURPLE FABRIC</b></div>
            <div className="footer-mid">
                {PRODUCT_LINKS.map(([label, href]) => (
                    <a key={href} href={href} target="_blank" rel="noopener noreferrer">{label}</a>
                ))}
            </div>
            <div className="footer-right">Card Fraud Dispute Management · Copyright © 2026,IntellectDesign Arena Ltd  </div>
        </footer>
    );
}
