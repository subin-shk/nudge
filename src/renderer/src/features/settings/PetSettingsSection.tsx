/**
 * Settings for the 3D desktop pet.
 *
 * Every control writes through the normal `settings:patch` path, so the pet
 * window reacts immediately (main applies the change without recreating it) and
 * the preferences persist with everything else.
 */

import clsx from 'clsx'
import type { PetCharacterId } from '@shared/types'
import { PET_CHARACTERS } from '@shared/types/settings'
import { LIMITS } from '@shared/defaults'
import { Button, Card, CardHeader, Field, Slider, Switch } from '../../components/ui'
import { usePatchSettings, useSettings } from '../../store/useAppStore'
import { useTranslator } from '../../i18n/useTranslator'
import styles from './settings.module.css'

const CHARACTER_EMOJI: Record<PetCharacterId, string> = { mochi: '🐾', pip: '❄️', bobo: '🍊' }

export function PetSettingsSection(): JSX.Element {
  const t = useTranslator()
  const settings = useSettings()
  const patch = usePatchSettings()
  const pet = settings.pet
  const off = !pet.enabled

  return (
    <Card>
      <CardHeader title={t('settings.pet.title')} subtitle={t('settings.pet.desc')} icon="mascot" />

      <Field label={t('settings.pet.enabled')} hint={pet.enabled && settings.mascot.enabled ? t('settings.pet.bothOn') : undefined}>
        <Switch label={t('settings.pet.enabled')} checked={pet.enabled} onChange={(enabled) => void patch({ pet: { enabled } })} />
      </Field>

      <Field label={t('settings.pet.character')} stacked disabled={off}>
        <div className={styles.petCharacters} role="radiogroup" aria-label={t('settings.pet.character')}>
          {PET_CHARACTERS.map((id) => (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={pet.character === id}
              disabled={off}
              className={clsx(styles.petCharacter, pet.character === id && styles.petCharacterActive)}
              onClick={() => void patch({ pet: { character: id } })}
            >
              <span className={styles.petCharacterName}>
                <span aria-hidden="true">{CHARACTER_EMOJI[id]}</span> {t(`settings.pet.character.${id}`)}
              </span>
              <span className={styles.petCharacterDesc}>{t(`settings.pet.character.${id}.desc`)}</span>
            </button>
          ))}
        </div>
      </Field>

      <Field label={t('settings.pet.roaming')} hint={t('settings.pet.roaming.desc')} disabled={off}>
        <Switch label={t('settings.pet.roaming')} checked={pet.roaming} disabled={off} onChange={(roaming) => void patch({ pet: { roaming } })} />
      </Field>

      <Field label={t('settings.pet.follow')} hint={t('settings.pet.follow.desc')} disabled={off}>
        <Switch
          label={t('settings.pet.follow')}
          checked={pet.followCursor}
          disabled={off}
          onChange={(followCursor) => void patch({ pet: { followCursor } })}
        />
      </Field>

      <Field label={t('settings.pet.size')} disabled={off}>
        <Slider
          label={t('settings.pet.size')}
          value={pet.size}
          min={LIMITS.petSize.min}
          max={LIMITS.petSize.max}
          step={LIMITS.petSize.step}
          disabled={off}
          onChange={(size) => void patch({ pet: { size } })}
          format={(value) => `${value} px`}
        />
      </Field>

      <Field label={t('settings.pet.speed')} disabled={off || !(pet.roaming || pet.followCursor)}>
        <Slider
          label={t('settings.pet.speed')}
          value={pet.speed}
          min={LIMITS.petSpeed.min}
          max={LIMITS.petSpeed.max}
          step={LIMITS.petSpeed.step}
          disabled={off || !(pet.roaming || pet.followCursor)}
          onChange={(speed) => void patch({ pet: { speed } })}
          format={(value) => `${value.toFixed(1)}×`}
        />
      </Field>

      <Field label={t('settings.pet.speechBubbles')} disabled={off}>
        <Switch
          label={t('settings.pet.speechBubbles')}
          checked={pet.speechBubbles}
          disabled={off}
          onChange={(speechBubbles) => void patch({ pet: { speechBubbles } })}
        />
      </Field>

      <Field label={t('settings.pet.sleepAfter')} disabled={off}>
        <Slider
          label={t('settings.pet.sleepAfter')}
          value={pet.sleepAfterIdleMinutes}
          min={LIMITS.sleepAfterIdleMinutes.min}
          max={LIMITS.sleepAfterIdleMinutes.max}
          step={LIMITS.sleepAfterIdleMinutes.step}
          disabled={off}
          onChange={(sleepAfterIdleMinutes) => void patch({ pet: { sleepAfterIdleMinutes } })}
          format={(value) => `${value} ${t('common.minutesShort')}`}
        />
      </Field>

      <Field label={t('settings.pet.position')} disabled={off}>
        <Button size="sm" disabled={off} onClick={() => void patch({ pet: { position: null } })}>
          {t('settings.pet.resetPosition')}
        </Button>
      </Field>
    </Card>
  )
}
