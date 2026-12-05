import type {CommandSchema} from './command-schema.ts'

export const timingCommand = {
    command: 'timing',
    script: 'tools/timing.ts',
    positionals: '<project-id>',
    options: {
        json: {kind: 'flag', help: 'print timing or a refinement proposal as JSON'},
        set: {kind: 'text', shown: 'timing.json', help: 'read edited timing from a JSON file'},
        tighten: {kind: 'flag', help: 'move early line starts to where the vocals begin'},
        off: {kind: 'text', shown: '12,40', help: 'mark the listed lines as not sung'},
        on: {kind: 'text', shown: '12', help: 'mark the listed lines as sung'},
        reset: {kind: 'text', shown: '12,40|all', help: 'restore automatic timing for the listed lines or every line placed by hand'},
        refine: {kind: 'text', shown: 'de|en|fr', help: 'prepare a phoneme refinement proposal'},
        'refine-line': {kind: 'text', shown: 'N', help: 'refine around the given line, counted from 1'},
        'confirm-sung': {kind: 'flag', help: 'confirm that the selected line is sung'},
        'within-block': {kind: 'flag', help: 'refine the selected line within its current timing window'},
        'apply-refinement': {kind: 'text', shown: '<proposal-id>', help: 'apply a saved refinement proposal'},
        lines: {kind: 'text', shown: '3,5', help: 'apply only the listed lines of a refinement proposal'},
    },
} satisfies CommandSchema
