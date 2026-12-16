import { scoreColor } from '../lib/scoring'
import { hourLabel, type HourPrediction } from '../lib/schedule'

export default function HourlyBars({ hours, now, onPick }: { hours: HourPrediction[]; now?: Date; onPick?: (h: HourPrediction) => void }) {
  const w = 12, gap = 2, H = 90
  return (
    <div className="overflow-x-auto">
      <svg width={hours.length * (w + gap)} height={H + 18} role="img" aria-label="Hourly demand forecast">
        {hours.map((h, i) => {
          const bh = Math.max(2, (h.demand / 100) * H)
          const isNow = now && h.at.toDateString() === now.toDateString() && h.hour === now.getHours()
          return (
            <g key={i} onClick={() => onPick?.(h)} style={{ cursor: onPick ? 'pointer' : undefined }}>
              <title>{`${hourLabel(h.hour)}: demand ${h.demand}${h.wxDesc ? ` · ${h.wxDesc}` : ''}`}</title>
              <rect x={i * (w + gap)} y={H - bh} width={w} height={bh} rx={2} fill={scoreColor(h.demand, h.confidence)} opacity={isNow ? 1 : 0.75} />
              {isNow && <rect x={i * (w + gap) - 1} y={0} width={w + 2} height={H} fill="none" stroke="white" strokeWidth={1} rx={3} />}
              {h.hour % 3 === 0 && <text x={i * (w + gap) + w / 2} y={H + 13} fontSize="9" fill="#9ca3af" textAnchor="middle">{hourLabel(h.hour)}</text>}
            </g>
          )
        })}
      </svg>
    </div>
  )
}
