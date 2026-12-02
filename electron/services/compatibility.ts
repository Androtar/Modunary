import fs from 'node:fs'
import path from 'node:path'
import {
  OFFICIAL_MODULE_IDS,
  type CompatibilityReport,
  type ModCompatibility,
  type ModEntry,
  type ModProfile,
} from '../types'
import { parseModuleDependencies } from './loadOrder'

interface ScanOptions {
  modulesPath: string | null
  vaultPath: string
  installedGameVersion: string | null
  isActiveProfile: boolean
  blseInstalled: boolean
}

const officialIds = new Set(OFFICIAL_MODULE_IDS.map((id) => id.toLowerCase()))
const blseIds = new Set(['blse.loadinginterceptor', 'blse.assemblyresolver'])

function versionBound(version: string, fill: number, allowWildcard = false): number[] | null {
  const match = /^([abevd]?)((?:\d+|\*)(?:\.(?:\d+|\*)){2,3})$/i.exec(version.trim())
  if (!match) return null
  const parts = match[2].split('.')
  const wildcardAt = parts.indexOf('*')
  if (wildcardAt !== -1 && (!allowWildcard || parts.slice(wildcardAt).some((part) => part !== '*'))) {
    return null
  }
  const bound = ['abevd'.indexOf(match[1].toLowerCase() || 'v')]
  for (let i = 0; i < 4; i++) {
    const useFill = i >= parts.length || (wildcardAt >= 0 && i >= wildcardAt)
    bound.push(useFill ? fill : Number(parts[i]))
  }
  return bound
}

function compareVersions(a: number[], b: number[]): number {
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1
  }
  return 0
}

// A single version is a minimum; a range or wildcard has an inclusive upper bound.
function satisfiesVersion(actual: string, requirement: string): boolean | null {
  const [floor, ceiling, extra] = requirement.split('-')
  if (extra !== undefined) return null
  const lower = versionBound(floor, 0, true)
  const upperText = ceiling ?? (floor.includes('*') ? floor : null)
  const upper = upperText === null ? null : versionBound(upperText, Infinity, true)
  const actualLow = versionBound(actual, 0)
  const actualHigh = versionBound(actual, Infinity)
  if (!lower || (upperText !== null && !upper) || !actualLow || !actualHigh) return null
  if (upper && compareVersions(lower, upper) > 0) return null

  if (compareVersions(actualHigh, lower) < 0 || (upper && compareVersions(actualLow, upper) > 0)) {
    return false
  }
  if (compareVersions(actualLow, lower) >= 0 && (!upper || compareVersions(actualHigh, upper) <= 0)) {
    return true
  }
  return null
}

function readManifest(mod: ModEntry, options: ScanOptions) {
  const folder = mod.folderName
  if (!folder || folder === '.' || folder === '..' || /[\\/:]/.test(folder)) return null
  const installed = options.modulesPath && path.join(options.modulesPath, folder, 'SubModule.xml')
  const vaulted = path.join(options.vaultPath, folder, 'SubModule.xml')
  const official = officialIds.has(mod.id.toLowerCase())
  const candidates = official
    ? [installed]
    : options.isActiveProfile ? [installed, vaulted] : [vaulted, installed]
  const file = candidates.find((candidate) => candidate && fs.existsSync(candidate))
  const manifest = file ? parseModuleDependencies(file) : null
  return manifest?.id.toLowerCase() === mod.id.toLowerCase() ? manifest : null
}

export function scanCompatibility(profile: ModProfile, options: ScanOptions): CompatibilityReport {
  const targetGameVersion = [profile.gameVersion, profile.steamBetaBranch].find(
    (version) => version && versionBound(version, 0),
  )?.trim() ?? null
  const installedGameVersion = options.installedGameVersion
  const target = targetGameVersion && versionBound(targetGameVersion, 0)
  const installed = installedGameVersion && versionBound(installedGameVersion, 0)
  const gameVersionStatus = !target || !installed
    ? 'unknown'
    : compareVersions(target.slice(0, 4), installed.slice(0, 4)) === 0 ? 'match' : 'mismatch'

  const ordered = [...profile.mods].sort((a, b) => a.order - b.order)
  const entries = ordered.map((mod, index) => {
    const manifest = mod.enabled ? readManifest(mod, options) : null
    const result: ModCompatibility = {
      id: mod.id,
      name: mod.name,
      version: manifest?.version || mod.version,
      status: !mod.enabled ? 'disabled' : manifest ? 'clear' : 'unknown',
      findings: mod.enabled && !manifest ? ['Could not read a matching SubModule.xml from Modules or the vault.'] : [],
    }
    return { mod, manifest, result, index }
  })
  const byId = new Map(entries.map((entry) => [entry.mod.id.toLowerCase(), entry]))
  const usesBlse = profile.settings.requiresBlse || profile.settings.preferredLauncher === 'blse'

  function addFinding(row: ModCompatibility, message: string, status: 'attention' | 'unknown' = 'attention') {
    if (status === 'attention' || row.status === 'clear') row.status = status
    if (!row.findings.includes(message)) row.findings.push(message)
  }

  for (const entry of entries) {
    if (!entry.manifest) continue
    const { result } = entry
    for (const requirement of entry.manifest.requirements) {
      const id = requirement.id.toLowerCase()
      if (blseIds.has(id) && !requirement.optional && !requirement.incompatible) {
        if (!options.blseInstalled || !usesBlse) {
          addFinding(result, 'Requires BLSE. Install BLSE and select it as this profile’s launcher.')
        }
        continue
      }
      const dependency = byId.get(id)
      const name = dependency?.mod.name || requirement.id

      if (requirement.incompatible) {
        if (dependency?.mod.enabled) {
          addFinding(result, `Conflicts with “${name}”.`)
          addFinding(dependency.result, `Conflicts with “${entry.mod.name}”.`)
        }
        continue
      }
      if (!dependency?.mod.enabled) {
        if (!requirement.optional) {
          const reason = dependency ? 'disabled' : 'missing from this profile'
          addFinding(result, `Required module “${name}” is ${reason}.`)
        }
        continue
      }

      if (!dependency.manifest && !requirement.optional) {
        addFinding(result, `Could not verify the files for required module “${name}”.`, 'unknown')
      }
      if (requirement.version && (dependency.manifest || id === 'native')) {
        let version = dependency.manifest?.version ?? ''
        let label = `“${name}”`
        if (id === 'native') {
          label = 'Bannerlord (Native)'
          version = (gameVersionStatus === 'match' && version) || targetGameVersion || ''
        } else if (officialIds.has(id) && gameVersionStatus !== 'match') {
          version = ''
        }
        const matches = satisfiesVersion(version, requirement.version)
        if (matches === false) {
          const prefix = requirement.optional ? 'Optional dependency expects' : 'Requires'
          addFinding(result, `${prefix} ${label} ${requirement.version}. Found ${version}.`)
        } else if (matches === null) {
          addFinding(result, `Could not verify ${label} against ${requirement.version}.`, 'unknown')
        }
      }

      if (requirement.order === 'before' && dependency.index >= entry.index) {
        addFinding(result, `“${name}” must load before this mod.`)
      } else if (requirement.order === 'after' && dependency.index <= entry.index) {
        addFinding(result, `“${name}” must load after this mod.`)
      }
    }
  }

  return { targetGameVersion, installedGameVersion, gameVersionStatus, mods: entries.map(({ result }) => result) }
}
