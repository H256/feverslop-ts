import type {PlanStage, ProjectKind} from './workspace.ts'

/** Song preparation steps that the route counts with story and cast, before preproduction proper. */
export const MUSIC_ROUTE_SONG_STEPS = {
    story: ['songStyle', 'music', 'stems', 'transcript', 'lyricsTiming'],
    cast: ['instrumentStems'],
}

/**
 * The steps of each stage, by kind - the steps before the story are the song's. A step a changed input or setting makes again (`redo` in
 * `bun run status`) marks its stage as changed since it was planned (#833).
 */
export const PLAN_STAGE_STEPS: Record<ProjectKind, Record<PlanStage, string[]>> = {
    music: {
        story: ['story', 'summary'],
        cast: ['cast', 'props', 'singing'],
        // the beats come before the looks: only who and what they show gets a look and a picture
        look: [
            // the band parts before the beats (#1428): the beats are written for them
            'timeline',
            'bandParts',
            'beats',
            'lookBrief',
            'characterLooks',
            'characterLookVariants',
            'characterDescriptionVariants',
            'locationLooks',
            'characterDescriptions',
            'locationDescriptions',
            'locationAnchors',
            'locationLayouts',
        ],
        plan: ['mapping', 'propActivity', 'shotActivity', 'blocking', 'shotMoments', 'shotViews', 'wan2gpPrompts'],
    },
    film: {
        story: ['brief', 'outline', 'screenplay', 'scriptNotes', 'scriptFixes'],
        cast: ['cast', 'summary'],
        look: ['lookBrief', 'characterLooks', 'characterDescriptions', 'locationLooks', 'locationDescriptions', 'locationViews', 'props'],
        plan: ['coverage'],
    },
}
