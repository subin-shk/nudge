/**
 * Pet settings: normalisation at the trust boundary and the v1 → v2 migration
 * that introduces the pet.
 */

import { describe, expect, it } from 'vitest'
import { createDefaultSettings, LIMITS, SCHEMA_VERSION } from '@shared/defaults'
import { normalizeSettings } from '@main/storage/settingsSchema'
import { migrateSettingsDocument } from '@main/storage/migrations'

describe('pet settings normalisation', () => {
  it('fills defaults', () => {
    const settings = normalizeSettings({})
    expect(settings.pet).toEqual(createDefaultSettings().pet)
    expect(settings.pet.enabled).toBe(true)
  })

  it('rejects unknown characters', () => {
    expect(normalizeSettings({ pet: { character: 'dragon' } }).pet.character).toBe('mochi')
    expect(normalizeSettings({ pet: { character: 'bobo' } }).pet.character).toBe('bobo')
  })

  it('clamps size and speed', () => {
    const settings = normalizeSettings({ pet: { size: 5000, speed: -3 } })
    expect(settings.pet.size).toBe(LIMITS.petSize.max)
    expect(settings.pet.speed).toBe(LIMITS.petSpeed.min)
  })

  it('keeps a valid saved position and drops a malformed one', () => {
    expect(normalizeSettings({ pet: { position: { x: 120.4, y: -300 } } }).pet.position).toEqual({ x: 120, y: -300 })
    expect(normalizeSettings({ pet: { position: { x: 'left', y: 3 } } }).pet.position).toBeNull()
    expect(normalizeSettings({ pet: { position: { x: Number.NaN, y: 3 } } }).pet.position).toBeNull()
    expect(normalizeSettings({ pet: { position: { x: 1e12, y: 3 } } }).pet.position).toBeNull()
  })
})

describe('migration v1 → v2 (desktop pet)', () => {
  it('moves an always-on classic mascot user over to the pet', () => {
    const { document } = migrateSettingsDocument({ schemaVersion: 1, mascot: { enabled: true, visibility: 'always', skin: 'peach' } })
    const settings = normalizeSettings(document)
    expect(settings.pet.enabled).toBe(true)
    expect(settings.mascot.enabled).toBe(false)
    // Their other mascot preferences survive.
    expect(settings.mascot.skin).toBe('peach')
    expect(settings.schemaVersion).toBe(SCHEMA_VERSION)
  })

  it('leaves an on-alert user with the classic mascot and no pet', () => {
    const { document } = migrateSettingsDocument({ schemaVersion: 1, mascot: { enabled: true, visibility: 'onAlert' } })
    const settings = normalizeSettings(document)
    expect(settings.pet.enabled).toBe(false)
    expect(settings.mascot.enabled).toBe(true)
  })

  it('does not force a companion on someone who had the mascot off', () => {
    const { document } = migrateSettingsDocument({ schemaVersion: 1, mascot: { enabled: false } })
    const settings = normalizeSettings(document)
    expect(settings.pet.enabled).toBe(false)
    expect(settings.mascot.enabled).toBe(false)
  })

  it('is a no-op for documents already at v2', () => {
    const outcome = migrateSettingsDocument({ schemaVersion: 2, pet: { enabled: false }, mascot: { enabled: true } })
    expect(outcome.changed).toBe(false)
    expect(normalizeSettings(outcome.document).mascot.enabled).toBe(true)
  })
})
