import type {DirectionEdit} from '../../../../../shared/direction'
import {useToasts} from '../../../services/toasts'
import {usePending} from '../../../composables/usePending'
import {useProject} from '../../project/session'

/**
 * A direct edit of shots from a storyboard view (#1275), as Direction makes it: saved, and the clip prompts built again in the same
 * request. An edit of the same kind on the same shot replaces the one before.
 */
export function useShotChange() {
  const {api, changing, busy} = useProject()
  const toasts = useToasts()
  const {pending, during} = usePending()
  const kindOf = (e: DirectionEdit) => (['remove', 'add', 'size', 'camera', 'type'] as const).find(k => e[k] !== undefined)
  const change = toasts.guard((shots: string[], edit: Pick<DirectionEdit, 'size' | 'camera' | 'type'>) =>
    during(async () => {
      const view = await api.direction()
      const added: DirectionEdit[] = shots.map(id => ({id: crypto.randomUUID(), scope: {kind: 'shot', id}, ...edit}))
      const wanted = kindOf(added[0]!)
      const kept = view.edits.filter(e => !(e.scope.kind === 'shot' && shots.includes(e.scope.id) && kindOf(e) === wanted))
      const saved = await changing(rebuild => api.saveDirectionEdits([...kept, ...added], rebuild))
      const issues = saved.editIssues.filter(i => i.shotId && shots.includes(i.shotId))
      toasts.show(
        issues.length
          ? issues.map(i => i.message).join(' · ')
          : `Changed: ${shots.length === 1 ? 'the shot' : `${shots.length} shots`}. The clip prompts are built again.`,
      )
    }),
  )
  return {change, pending, busy}
}
