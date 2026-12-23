/*
 * QR Code, imported from 21st.dev.
 * Author: kevingirelli. Source: https://21st.dev/@kevingirelli/components/qr-code (demo id 35184), retrieved 23 Dec 2026.
 * Licence: 21st.dev, owner's Pro licence. Encoder: qrcode 1.5.4 (MIT).
 * Edits: only the "squares" drawing is kept (best for scanning), margin 4 by default, the optional reveal animation left out;
 * "server-only", so the encoder can never reach a browser bundle; one path instead of a rect per module, because a payment
 * address is long and the drawing travels in the page; the default name no longer reads the encoded address aloud.
 */
import "server-only";
import { create } from "qrcode";
import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

interface QRCodeProps extends Omit<ComponentProps<"svg">, "children"> {
  /** The text or URL to encode. */
  value: string;
  size?: number;
  errorCorrection?: "L" | "M" | "Q" | "H";
  /** Quiet zone around the code, in modules. The standard asks for 4. */
  margin?: number;
  color?: string;
  background?: string;
}

function QRCode({ value, size = 200, errorCorrection = "M", margin = 4, color = "#0b0b0c", background = "#ffffff", className, "aria-label": label, ...props }: QRCodeProps) {
  let modules: ReturnType<typeof create>["modules"];
  try {
    modules = create(value, { errorCorrectionLevel: errorCorrection }).modules;
  } catch {
    // Too much data for a QR code at this level.
    return null;
  }
  const count = modules.size;
  const quiet = Math.max(0, margin);
  const total = count + quiet * 2;
  let path = "";
  for (let row = 0; row < count; row++) {
    for (let column = 0; column < count; column++) {
      if (!modules.get(row, column)) continue;
      path += `M${column + quiet} ${row + quiet}h1v1h-1z`;
    }
  }
  return (
    <svg
      role="img"
      aria-label={label ?? "QR code"}
      data-slot="qr-code"
      width={size}
      height={size}
      viewBox={`0 0 ${total} ${total}`}
      shapeRendering="crispEdges"
      className={cn("block h-auto max-w-full", className)}
      {...props}
    >
      <rect width={total} height={total} fill={background} />
      <path d={path} fill={color} />
    </svg>
  );
}

export { QRCode, type QRCodeProps };
