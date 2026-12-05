import type {ConfigChange, ConfigImpact, SettingView} from '../../../../shared/workspace'
import {plural} from '../../lib/format'

export const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/** What a text field holds as the setting: 1.2 and -1 are numbers (a size), 16:9 and 1280x720 stay text. */
export const valueOfText = (text: string): unknown => (text.trim() !== '' && /^-?\d+(\.\d+)?$/.test(text.trim()) ? Number(text) : text)
export const textOfValue = (value: unknown) => (typeof value === 'string' ? value : (JSON.stringify(value) ?? ''))
/** A value as the person reads it: by the label of the choice it is (on, off, mild), else as it is. */
export const labelOf = (setting: SettingView, value: unknown) =>
  setting.auto && same(setting.auto.value, value) ? setting.auto.label : (setting.choices?.find(c => same(c.value, value))?.label ?? textOfValue(value))
/** A field's text: empty where the value means "not set by you" (-1) - the field shows that as its placeholder (#834). */
export const fieldTextOf = (setting: SettingView, value: unknown) => (setting.auto && same(setting.auto.value, value) ? '' : textOfValue(value))
/** A field's text as the setting: an empty field is the value that means "not set by you". */
export const valueOfField = (setting: SettingView, text: string): unknown => {
  if (setting.auto && text.trim() === '') return setting.auto.value
  // a text setting that is a string stays one: "007" is not 7
  if (setting.control === 'text' && typeof setting.default === 'string') return text
  return valueOfText(text)
}

/**
 * What to send for the settings as they are in the form: only what differs from what the project has. A value that is the default
 * takes the key out of config.json (`null`) - it was written there, or it would not differ.
 */
export function changesOf(settings: SettingView[], draft: Record<string, unknown>): ConfigChange {
  const change: ConfigChange = {}
  for (const setting of settings) {
    const entered = draft[setting.key]
    const value = typeof entered === 'string' ? entered.trim() : entered
    if (same(value, setting.value)) continue
    change[setting.key] = same(value, setting.default) ? null : value
  }
  return change
}

/** The groups in the order the settings come, each with its settings. */
export function groupsOf(settings: SettingView[]) {
  const groups: {name: SettingView['group']; settings: SettingView[]}[] = []
  for (const setting of settings) {
    const group = groups.find(g => g.name === setting.group)
    if (group) group.settings.push(setting)
    else groups.push({name: setting.group, settings: [setting]})
  }
  return groups
}

/** What a change costs, in the words of the question before it is saved. */
export function costOf(impact: ConfigImpact): string[] {
  const {clips, pictures} = impact.stale
  const parts = [
    clips.length > 0 && `${clips.length} of ${plural(impact.rendered.clips, 'rendered clip')}`,
    pictures.length > 0 && `${pictures.length} of ${plural(impact.rendered.pictures, 'rendered picture')}`,
  ].filter(Boolean)
  return parts.length ? [`${parts.join(' and ')} would be made from something else then: they are stale, and nothing is rendered on its own.`] : []
}

/**
 * What the finish of these settings does, in a few words: "grade, sharpen 0.4, grain 3". A refinish finishes with the mild one
 * when the project has it off - the fields then show the mild one's values.
 */
export function finishSummary(settings: SettingView[]): string {
  const value = (key: string) => settings.find(s => s.key === key)?.value
  const amount = (field: string) => Number(value(`finish.${field}`)) || 0
  const reference = value('finish.colorReference')
  const parts = [
    'grade',
    amount('sharpen') > 0 && `sharpen ${amount('sharpen')}`,
    amount('colorMatch') > 0 && `colour match ${amount('colorMatch')}${typeof reference === 'string' && reference ? ` to ${reference}` : ''}`,
    amount('grain') > 0 && `grain ${amount('grain')}`,
  ].filter(Boolean)
  return `${parts.join(', ')}${value('finish') === true ? '' : ' - the mild one, as Finish is off in Settings'}`
}
