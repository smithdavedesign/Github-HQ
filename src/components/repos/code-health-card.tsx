import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { AlertTriangle } from 'lucide-react'
import { changeLabel, sparklinePoints, type ErosionTrend } from '@/lib/health/erosion-trend'

const WIDTH = 160
const HEIGHT = 36

/** The factory's weekly code-health scorecard for one repo: the score, its trend and the worst spots. */
export function CodeHealthCard({ trend }: { trend: ErosionTrend }) {
  const { latest, change, worsening, scores, spots } = trend
  const changeColor = change === null || change === 0 ? 'text-muted-foreground'
    : change > 0 ? 'text-red-600 dark:text-red-400' : 'text-emerald-600 dark:text-emerald-400'
  const recorded = new Date(`${latest.recordedDate}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-medium">Code health</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <div className="flex items-end justify-between gap-4 flex-wrap">
          <div>
            <p className="text-2xl font-semibold tabular-nums">{latest.score}</p>
            <p className={`text-xs ${changeColor}`}>{changeLabel(change)}</p>
          </div>
          {scores.length > 1 && (
            <svg width={WIDTH} height={HEIGHT} viewBox={`-2 -2 ${WIDTH + 4} ${HEIGHT + 4}`} className="text-muted-foreground" role="img" aria-label={`Score over the last ${scores.length} weeks: ${scores.map(s => s.score).join(', ')}`}>
              <polyline points={sparklinePoints(scores.map(s => s.score), WIDTH, HEIGHT)} fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinejoin="round" />
            </svg>
          )}
        </div>

        {worsening && (
          <p className="flex items-center gap-1.5 text-xs text-amber-600 dark:text-amber-400">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            Worse two weeks running. The morning report suggests a refactor for the factory.
          </p>
        )}

        <div className="grid grid-cols-3 gap-3">
          <div>
            <p className="text-muted-foreground text-xs">Long functions</p>
            <p className="font-medium tabular-nums">{latest.longFunctions}</p>
          </div>
          <div>
            <p className="text-muted-foreground text-xs">Duplicated blocks</p>
            <p className="font-medium tabular-nums">{latest.duplicateBlocks}</p>
          </div>
          <div>
            <p className="text-muted-foreground text-xs">Large files</p>
            <p className="font-medium tabular-nums">{latest.largeFiles}</p>
          </div>
        </div>

        {spots.length > 0 && (
          <div>
            <p className="text-muted-foreground text-xs mb-1">Worst spots</p>
            <ul className="space-y-0.5">
              {spots.map(s => (
                <li key={s.where} className="text-xs"><code className="font-mono">{s.where}</code> <span className="text-muted-foreground">({s.what})</span></li>
              ))}
            </ul>
          </div>
        )}

        <p className="text-xs text-muted-foreground">
          Lower is better: functions over 80 lines, 6-line blocks that repeat, files over 500 lines. Measured by the factory on {recorded}, across {latest.files} source files.
        </p>
      </CardContent>
    </Card>
  )
}
