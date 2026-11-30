export const LOGO_SRC = '/img/purple-fabric-logo.png';

export function BrandMark() {
    return (
        <>
            <img src={LOGO_SRC} alt="Purple Fabric" className="logo-mark" />
            <div className="logo-word"><b>PURPLE</b><b>FABRIC</b></div>
        </>
    );
}
