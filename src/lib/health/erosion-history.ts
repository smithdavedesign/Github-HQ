import { db } from '@/lib/db'
import { codeErosion } from '@/lib/db/schema'
import { desc, eq } from 'drizzle-orm'
import type { ErosionRow } from './erosion-trend'

/**
 * A repo's last weekly code-health scorecards, newest first. Call it only for a repo the signed-in owner has
 * already loaded. Empty until `npm run factory:migrate` creates the table, so the page works before then.
 */
export async function loadErosionRows(repoId: number, limit = 12): Promise<ErosionRow[]> {
  try {
    return await db.select({
      recordedDate: codeErosion.recordedDate,
      score: codeErosion.score,
      longFunctions: codeErosion.longFunctions,
      duplicateBlocks: codeErosion.duplicateBlocks,
      largeFiles: codeErosion.largeFiles,
      files: codeErosion.files,
      lines: codeErosion.lines,
      details: codeErosion.details,
    }).from(codeErosion).where(eq(codeErosion.repoId, repoId)).orderBy(desc(codeErosion.recordedDate)).limit(limit)
  } catch (err) {
    // A missing table means the migration hasn't run yet; anything else is worth a line in the logs. Either
    // way the rest of the repo page still loads.
    const message = err instanceof Error ? err.message : String(err)
    if (!/code_erosion.*does not exist/.test(message)) console.warn('[repo page] code health scorecards:', message)
    return []
  }
}
