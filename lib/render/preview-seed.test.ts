import {afterAll, expect, test} from 'bun:test'
import {mkdirSync, mkdtempSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {removeHeld} from '../previous-output.ts'
import {previewSeed} from './clips.ts'

const dir = mkdtempSync(join(tmpdir(), 'preview-seed-test-'))
afterAll(() => removeHeld(dir))

// a preview take that passed the content check is the clip's seed - only while the preview is of the same request
test('the clip renders with the seed of its current preview', () => {
    expect(previewSeed(dir, 'slot-001', 'req')).toBeUndefined()
    mkdirSync(join(dir, 'previews'))
    writeFileSync(join(dir, 'previews/slot-001.mp4.json'), JSON.stringify({preview: true, seed: 8042, fingerprint: 'req'}))
    expect(previewSeed(dir, 'slot-001', 'req')).toBe(8042)
    expect(previewSeed(dir, 'slot-001', 'other plan')).toBeUndefined()
})
