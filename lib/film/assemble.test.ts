import {expect, test} from 'bun:test'
import {join} from 'node:path'
import {inTemp} from '../test-temp.ts'
import {addScore} from './assemble.ts'

test(
    'the score mix reports the FFmpeg diagnostic when it fails',
    inTemp('film-score', async dir => {
        await expect(addScore(join(dir, 'missing-input.mp4'), join(dir, 'score.wav'), -12)).rejects.toThrow('missing-input.mp4')
    }),
)
