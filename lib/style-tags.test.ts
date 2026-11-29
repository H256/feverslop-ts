import {expect, test} from 'bun:test'
import {lookBriefPrompt} from './prompts.ts'
import {styleLine} from '../shared/style-tags.ts'

test('tags and free text join with commas, split on commas only, each once', () => {
    expect(styleLine(['noir', 'cyberpunk'], ' film noir,  rain-soaked 35mm , Noir,')).toBe('noir, cyberpunk, film noir, rain-soaked 35mm')
    expect(styleLine([], '')).toBe('')
})

test('without a style the look brief makes live action the default', () => {
    expect(lookBriefPrompt('', 'a story').input).toContain('Live action is the default')
})

test('the look leaves out people, props and story events - it goes into every shot', () => {
    expect(lookBriefPrompt('noir', 'a story').input).toContain('Leave out the people')
})

test('a style of tags is kept and spelled out', () => {
    const prompt = lookBriefPrompt('noir, cyberpunk', 'a story').input
    expect(prompt).toContain('noir, cyberpunk')
    expect(prompt).toContain('short tags')
})
