import {expect, test} from 'bun:test'
import {labelProp} from './compose.ts'

test('a prop is labelled where its own one is meant, not as a kind of sound', () => {
    expect(labelProp('A dry rifle crack snaps across the mud.', 'rifle', '<Subject 7>')).toBe('A dry rifle crack snaps across the mud.')
    expect(labelProp('He takes the fallen rifle and his rifle sling.', 'rifle', '<Subject 7>')).toBe(
        'He takes the fallen <Subject 7> and his <Subject 7> sling.',
    )
    expect(labelProp("<Subject 3>'s rifle over his shoulder", 'rifle', '<Subject 7>')).toBe("<Subject 3>'s <Subject 7> over his shoulder")
    expect(labelProp('The steel helmet lies in the mud.', 'steel helmet', '<Subject 6>')).toBe('The <Subject 6> lies in the mud.')
})
