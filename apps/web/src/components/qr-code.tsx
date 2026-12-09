import { QR_QUIET_ZONE, qrModules, qrPath } from "@/lib/qr-svg";

// A QR code as inline SVG, drawn on the server: dark on white with the standard quiet zone, and crisp
// edges so no hairlines show between the modules.
export function QrCode({ text, label, className = "" }: { text: string; label: string; className?: string }) {
  const modules = qrModules(text);
  const box = modules.length + QR_QUIET_ZONE * 2;
  return (
    <svg xmlns="http://www.w3.org/2000/svg" role="img" aria-label={label} viewBox={`0 0 ${box} ${box}`} shapeRendering="crispEdges" className={className}>
      <rect width={box} height={box} fill="#ffffff" />
      <path d={qrPath(modules)} transform={`translate(${QR_QUIET_ZONE} ${QR_QUIET_ZONE})`} fill="#0f172a" />
    </svg>
  );
}
