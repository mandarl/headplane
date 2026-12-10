import { renderSVG } from "uqr";

interface QrCodeProps {
  alt: string;
  /** Omit while the value is still loading, to reserve the space. */
  value?: string;
}

/** Always black on white: many scanners can't read inverted codes. */
export default function QrCode({ alt, value }: QrCodeProps) {
  return (
    <div className="mx-auto aspect-square w-full max-w-60 rounded-md bg-white">
      {value ? (
        <img
          alt={alt}
          className="size-full rounded-md"
          src={`data:image/svg+xml,${encodeURIComponent(renderSVG(value, { ecc: "M", border: 4 }))}`}
        />
      ) : undefined}
    </div>
  );
}
