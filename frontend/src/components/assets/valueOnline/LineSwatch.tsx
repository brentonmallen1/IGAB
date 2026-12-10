/**
 * The sample of a line or a shaded band in a chart's hand-built key, drawn
 * with SVG attributes so the colour stays a token. Shared by the house and
 * car value charts, whose keys are their own controls rather than recharts'
 * Legend.
 */
export function LineSwatch({
  color,
  dashed,
  thick,
}: {
  color: string
  dashed?: boolean
  thick?: boolean
}) {
  return (
    <svg aria-hidden width="16" height="6" viewBox="0 0 16 6" className="shrink-0">
      <line
        x1="0"
        y1="3"
        x2="16"
        y2="3"
        stroke={color}
        strokeWidth={thick ? 3 : 2}
        strokeDasharray={dashed ? '4 3' : undefined}
      />
    </svg>
  )
}

export function BandSwatch({ color, opacity }: { color: string; opacity: number }) {
  return (
    <svg aria-hidden width="16" height="8" viewBox="0 0 16 8" className="shrink-0">
      <rect width="16" height="8" fill={color} fillOpacity={opacity} />
    </svg>
  )
}
