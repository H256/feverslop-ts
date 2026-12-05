import {removeHeld} from './previous-output.ts'
import {expect, spyOn, test} from 'bun:test'
import {captureProcess, runFfmpegProgress, runProcess} from './process.ts'
import {mkdtempSync, readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

test('child progress goes to its log file without leaking into the parent terminal', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'process-log-'))
    try {
        const file = join(dir, 'refinement.log')
        const script = `import {runProcess} from ${JSON.stringify(join(import.meta.dir, 'process.ts'))};
            await runProcess(['bun', '-e', 'console.error("Phoneme alignment 1/2"); console.error("model failed"); process.exit(1)'],
                {stderrFile: ${JSON.stringify(file)}, errorMessage: e => e}).catch(e => console.log(e.message));`
        const result = await captureProcess(['bun', '-e', script])
        expect(result.stderr).toBe('')
        expect(readFileSync(file, 'utf8')).toContain('Phoneme alignment 1/2')
        expect(result.stdout).toContain('model failed')
    } finally {
        removeHeld(dir)
    }
})

test('a missing executable names the tool and how to install it', async () => {
    const message = await captureProcess(['feverslop-audit-command-that-does-not-exist']).then(
        () => 'unexpected success',
        (error: Error) => error.message,
    )
    expect(message).toContain('feverslop-audit-command-that-does-not-exist was not found')
    expect(message).toContain('make sure it is on your PATH')
})

test('a timed out process is killed and reported', async () => {
    const started = Date.now()
    const message = await runProcess(['bun', '-e', 'setTimeout(() => {}, 60_000)'], {
        timeoutMs: 100,
        errorMessage: stderr => stderr,
    }).then(
        () => 'unexpected success',
        (error: Error) => error.message,
    )

    expect(message).toContain('bun did not finish within 0.1 s and was stopped')
    expect(Date.now() - started).toBeLessThan(5_000)
})

test('ffmpeg progress reads whole frame lines across stdout chunks', async () => {
    const encoder = new TextEncoder()
    const stdout = new ReadableStream<Uint8Array>({
        start(controller) {
            for (const part of ['fra', 'me=1', '28\r\nprogress=continue\nframe=256\n']) controller.enqueue(encoder.encode(part))
            controller.close()
        },
    })
    const spawn = spyOn(Bun, 'spawn').mockReturnValue({stdout, stderr: new Response('diagnostic').body, exited: Promise.resolve(1)} as never)
    try {
        const frames: number[] = []
        const result = await runFfmpegProgress(['output.mp4'], frame => frames.push(frame), 'subtitles')
        expect(frames).toEqual([128, 256])
        expect(result).toEqual({code: 1, stderr: 'diagnostic'})
        expect(spawn).toHaveBeenCalledWith(['ffmpeg', '-y', '-v', 'error', '-progress', 'pipe:1', '-nostats', 'output.mp4'], {
            stdout: 'pipe',
            stderr: 'pipe',
            cwd: 'subtitles',
        })
    } finally {
        spawn.mockRestore()
    }
})
