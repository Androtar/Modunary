import { useEffect, useMemo, useState } from 'react'
import type { CompatibilityReport, CompatibilityStatus, ModProfile } from '../electron/types'

const statusLabels: Record<CompatibilityStatus, string> = {
  attention: 'Needs attention',
  unknown: 'Unknown',
  clear: 'No issues found',
  disabled: 'Disabled',
}

interface Props {
  profile: ModProfile
  gameInstallPath: string | null
  isActiveProfile: boolean
  paused: boolean
}

export function CompatibilityPanel({ profile, gameInstallPath, isActiveProfile, paused }: Props) {
  const [scanNumber, setScanNumber] = useState(0)
  const [filter, setFilter] = useState<CompatibilityStatus | 'all'>('all')
  const request = useMemo(
    () => ({ profile, gameInstallPath, isActiveProfile, paused, scanNumber }),
    [profile, gameInstallPath, isActiveProfile, paused, scanNumber],
  )
  const [response, setResponse] = useState<{
    request: typeof request
    result: { report: CompatibilityReport } | { error: string }
  } | null>(null)

  useEffect(() => {
    if (request.paused) return
    let cancelled = false
    window.bannerlord.scanCompatibility(request.profile.id).then(
      (report) => {
        if (!cancelled) setResponse({ request, result: { report } })
      },
      (err: unknown) => {
        const error = err instanceof Error ? err.message : String(err)
        if (!cancelled) setResponse({ request, result: { error } })
      },
    )
    return () => { cancelled = true }
  }, [request])

  const scan = response?.request === request ? response.result : null
  const report = scan && 'report' in scan ? scan.report : null
  const rows = report?.mods.filter((mod) => filter === 'all' || mod.status === filter) ?? []
  const counts = { attention: 0, unknown: 0, clear: 0, disabled: 0 }
  for (const mod of report?.mods ?? []) counts[mod.status]++

  return (
    <section className="panel" aria-labelledby="compatibility-heading">
      <h2 id="compatibility-heading">Mod compatibility</h2>
      <p className="sub">
        Checks this profile against declarations in each mod’s SubModule.xml. Runtime compatibility
        requires in-game testing.
      </p>
      <div className="toolbar-group compatibility-toolbar">
        <button
          className="btn primary"
          disabled={paused || !scan}
          onClick={() => setScanNumber((number) => number + 1)}
        >
          Recheck compatibility
        </button>
        {report && report.mods.length > 0 && (
          <label className="compatibility-filter">
            Filter by status
            <select value={filter} onChange={(event) => setFilter(event.target.value as typeof filter)}>
              <option value="all">All modules ({report.mods.length})</option>
              {(Object.keys(statusLabels) as CompatibilityStatus[]).map((status) => (
                <option key={status} value={status}>{statusLabels[status]} ({counts[status]})</option>
              ))}
            </select>
          </label>
        )}
      </div>

      {paused && <p role="status">Compatibility checks will resume when the current operation finishes.</p>}
      {!paused && !scan && <p role="status">Checking compatibility…</p>}
      {scan && 'error' in scan && <p className="callout error" role="alert">{scan.error}</p>}

      {!paused && report && (
        <>
          <div className={`callout compatibility-version ${report.gameVersionStatus === 'mismatch' ? 'warn' : ''}`} role="status">
            <strong>Bannerlord</strong>
            <span>Profile target <b>{report.targetGameVersion ?? 'Unknown'}</b></span>
            <span>Installed <b>{report.installedGameVersion ?? 'Unknown'}</b></span>
            {report.gameVersionStatus === 'mismatch' && <strong>Version mismatch</strong>}
          </div>
          {rows.length === 0 ? (
            <p className="empty">{report.mods.length ? 'No modules match this status.' : 'This profile has no modules to check.'}</p>
          ) : (
            <div className="mods-scroll">
              <table className="mods-table compatibility-table" aria-label="Module compatibility results">
                <thead>
                  <tr>
                    <th scope="col">Module</th>
                    <th scope="col">Version</th>
                    <th scope="col">Status</th>
                    <th scope="col">Findings</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((mod) => (
                    <tr key={mod.id}>
                      <td><strong>{mod.name}</strong><span className="compatibility-module-id">{mod.id}</span></td>
                      <td>{mod.version || 'Unknown'}</td>
                      <td><span className={`compatibility-status ${mod.status}`}>{statusLabels[mod.status]}</span></td>
                      <td>
                        {mod.findings.length ? (
                          <ul className="compatibility-findings">
                            {mod.findings.map((finding) => <li key={finding}>{finding}</li>)}
                          </ul>
                        ) : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </section>
  )
}
