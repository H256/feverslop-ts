import {existsSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname, join} from 'node:path'
import {expect, spyOn, test} from 'bun:test'
import {extractFrame} from './assemble.ts'
import {composeSheet} from './sequenceSheet.ts'

test.each([
    ['extracts a frame', (target: string) => extractFrame('input.mp4', 0, target)],
    ['composes a sheet', (target: string) => composeSheet(['one.png', 'two.png'], target, {width: 32, height: 32}, 2)],
] as const)('removes partial output when ffmpeg fails while it %s', async (_operation, run) => {
    const target = join(mkdtempSync(join(tmpdir(), 'partial-png-')), 'frame.png')
    let partial = ''
    const spawn = spyOn(Bun, 'spawn').mockImplementation(((args: string[]) => {
        partial = args.at(-1)!
        writeFileSync(partial, 'incomplete')
        return {stderr: new Response('encode failure').body, exited: Promise.resolve(1)}
    }) as typeof Bun.spawn)
    try {
        await expect(run(target)).rejects.toThrow('encode failure')
        expect(partial).not.toBe('')
        expect(existsSync(partial)).toBe(false)
        expect(existsSync(target)).toBe(false)
    } finally {
        spawn.mockRestore()
        rmSync(dirname(target), {recursive: true, force: true})
    }
})
