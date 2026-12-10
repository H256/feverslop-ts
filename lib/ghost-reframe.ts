import type {DirectionEdit, DirectionShot, DirectionSize} from '../shared/direction.ts'
import type {Finding} from './clip-qa.ts'

// A shot whose best take is still a ghost double (#1461): H3 blends frames into two faces most in a held close shot of one person
// against a plain background. The code - no language model - gives that one shot a direct edit: one size wider, and the camera
// pushing in slowly instead of holding. It is an edit like one made by hand: the shot panel shows it with Undo, the next run
// renders the shot so. Only once per shot: a ghost after the edit is left to the user.

const WIDER: Record<DirectionSize, DirectionSize> = {extreme: 'close', close: 'medium', medium: 'wide', wide: 'wide'}
export const REFRAME_CAMERA = 'the camera pushes in slowly'
export const reframeId = (shotId: string) => `ghost-reframe-${shotId}`

/** The edits for the shots the ghost findings of a clip fall in - none for a shot that had one already. */
export function ghostReframes(
    findings: Finding[],
    clipStart: number,
    shots: Pick<DirectionShot, 'id' | 'start' | 'end' | 'data'>[],
    edits: Pick<DirectionEdit, 'id'>[],
): DirectionEdit[] {
    const made = new Set(edits.map(e => e.id))
    const out: DirectionEdit[] = []
    for (const f of findings.filter(f => f.kind === 'ghost')) {
        const at = clipStart + f.at
        const shot = shots.find(s => s.start !== undefined && s.end !== undefined && s.start <= at && at < s.end)
        if (!shot || made.has(reframeId(shot.id))) continue
        made.add(reframeId(shot.id))
        const size = shot.data?.size as DirectionSize | undefined
        out.push({
            id: reframeId(shot.id),
            scope: {kind: 'shot', id: shot.id},
            ...(size && WIDER[size] !== size ? {size: WIDER[size]} : {}),
            camera: REFRAME_CAMERA,
        })
    }
    return out
}
