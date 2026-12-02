import { useEffect, useRef } from "react"
import { cn } from "./lib"
import { type Rgb, rgb } from "./palette"
import {
  BAYER4,
  fillOf,
  type PixelBloom,
  type PixelColor,
  pixelBloomStyle,
} from "./pixel"

// Backing-resolution caps — a background wash never needs more cells than this.
const MAX_COLS = 960
const MAX_ROWS = 600

export type GradientDirection = "up" | "down" | "left" | "right"

export type DitherGradientProps = {
  /** The colour the gradient starts solid as — a palette name, a hue, or "currentColor" to take the element's own CSS
   * colour (local change: inflight's stage colours live in CSS variables, not the kit's palette). */
  from: PixelColor | "currentColor"
  /** What it dissolves into: another colour for a two-tone dither blend, or
   * "transparent" (default) so the background shows through. */
  to?: PixelColor | "transparent"
  /** Where `to` ends up — "up" reads as a glow rising from the bottom edge. */
  direction?: GradientDirection
  /** CSS px per dither cell — bigger is chunkier. */
  cell?: number
  /** Overall opacity multiplier. */
  opacity?: number
  /** Glow on the dither fill. */
  bloom?: PixelBloom
  /** Local change: every lit cell at full colour, the density alone making the fade, so the ramp reads as the same
   * colour as a solid it continues. Off keeps the kit's soft falloff. */
  crisp?: boolean
  className?: string
}

type PaintSpec = {
  from: Rgb
  to: Rgb | "transparent"
  crisp: boolean
  direction: GradientDirection
  cell: number
  opacity: number
}

/**
 * Paint the ordered-dither ramp onto a low-res backing canvas sized from the
 * wrapper's box. Static — one paint per prop/size change, no animation loop,
 * so it's free to use as a page-wide background.
 */
function paintGradient(
  canvas: HTMLCanvasElement,
  bloomCanvas: HTMLCanvasElement | null,
  width: number,
  height: number,
  spec: PaintSpec
): void {
  const ctx = canvas.getContext("2d")
  if (!ctx || width <= 0 || height <= 0) return
  // Local change: paint at device resolution with each cell a whole number of device pixels. A cells-sized canvas
  // stretched to a box that is not a whole number of cells gives rows of uneven height, which read as stripes.
  const dpr = window.devicePixelRatio || 1
  const cellPx = Math.max(1, Math.round(spec.cell * dpr))
  const pxW = Math.max(1, Math.round(width * dpr))
  const pxH = Math.max(1, Math.round(height * dpr))
  const cols = Math.min(MAX_COLS, Math.ceil(pxW / cellPx))
  const rows = Math.min(MAX_ROWS, Math.ceil(pxH / cellPx))
  canvas.width = pxW
  canvas.height = pxH

  const fromFill = spec.from
  const toFill = spec.to === "transparent" ? null : spec.to
  const o = spec.opacity

  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      // t runs 0 at the `from` edge → 1 at the `to` edge.
      const t =
        spec.direction === "up"
          ? 1 - (y + 0.5) / rows
          : spec.direction === "down"
            ? (y + 0.5) / rows
            : spec.direction === "left"
              ? 1 - (x + 0.5) / cols
              : (x + 0.5) / cols
      const density = 1 - t
      const lit = density > BAYER4[y & 3][x & 3]
      if (toFill) {
        // Two-tone: every cell is painted, the dither decides which colour.
        ctx.fillStyle = rgb(lit ? fromFill : toFill, 1, o)
        ctx.fillRect(x * cellPx, y * cellPx, cellPx, cellPx)
      } else {
        // Dissolve to transparent: lit cells carry the ramp, off cells keep a
        // faint tint that also fades out, so the falloff reads smooth.
        const alpha = spec.crisp ? (lit ? o : 0) : (lit ? 0.35 + 0.65 * density : 0.12 * density) * o
        if (alpha <= 0.004) continue
        ctx.fillStyle = rgb(fromFill, 1, alpha)
        ctx.fillRect(x * cellPx, y * cellPx, cellPx, cellPx)
      }
    }
  }

  const bloomCtx = bloomCanvas?.getContext("2d") ?? null
  if (bloomCanvas && bloomCtx) {
    bloomCanvas.width = pxW
    bloomCanvas.height = pxH
    bloomCtx.drawImage(canvas, 0, 0)
  }
}

/** A computed CSS colour ("rgb(…)", or "color(srgb …)" for a mixed one) as an rgb triple. */
function cssRgb(color: string): Rgb {
  const srgb = /color\(srgb ([\d.]+) ([\d.]+) ([\d.]+)/.exec(color)
  if (srgb) return [Number(srgb[1]) * 255, Number(srgb[2]) * 255, Number(srgb[3]) * 255]
  const m = /rgba?\(([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/.exec(color)
  if (!m) throw new Error(`DitherGradient cannot read the colour "${color}"`)
  return [Number(m[1]), Number(m[2]), Number(m[3])]
}

/**
 * Dithered gradient wash — the charts' ordered-dither texture as a background.
 * Fills its nearest positioned ancestor (footer glows, section fades, card
 * backdrops). Dissolves to transparent by default, or dither-blends between
 * two colours when `to` is set.
 */
export function DitherGradient({
  from,
  to = "transparent",
  direction = "up",
  cell = 3,
  opacity = 1,
  bloom = "off",
  crisp = false,
  className,
}: DitherGradientProps) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const bloomRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const wrap = wrapRef.current
    const canvas = canvasRef.current
    if (!wrap || !canvas) return
    const paint = () => {
      const box = wrap.getBoundingClientRect()
      paintGradient(canvas, bloomRef.current, box.width, box.height, {
        from: from === "currentColor" ? cssRgb(getComputedStyle(wrap).color) : fillOf(from),
        to: to === "transparent" ? to : fillOf(to),
        direction,
        cell,
        opacity,
        crisp,
      })
    }
    paint()
    if (typeof ResizeObserver === "undefined") return
    const ro = new ResizeObserver(paint)
    ro.observe(wrap)
    return () => ro.disconnect()
  }, [from, to, direction, cell, opacity, bloom, crisp])

  const bloomStyle = pixelBloomStyle(bloom)

  return (
    <div
      ref={wrapRef}
      aria-hidden
      className={cn(
        "pointer-events-none absolute inset-0 overflow-hidden",
        className
      )}
    >
      <canvas
        ref={canvasRef}
        className="absolute inset-0 h-full w-full"
        style={{ imageRendering: "pixelated" }}
      />
      {bloomStyle && (
        <canvas
          ref={bloomRef}
          className="absolute inset-0 h-full w-full"
          style={bloomStyle}
        />
      )}
    </div>
  )
}
