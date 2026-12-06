import {test, expect} from '@playwright/test'
import {startEditor} from './editor'
import {project, stubProject} from './fixtures'
import type {DirectionView} from '../../../shared/direction'

let editor: Awaited<ReturnType<typeof startEditor>>
test.beforeAll(async () => {
  editor = await startEditor()
})
test.afterAll(async () => {
  await editor?.stop()
})

function view(): DirectionView {
  return {
    rules: [],
    edits: [],
    editIssues: [],
    shots: [{id: 'b1:shot1', groupId: 'b1', characters: ['ann'], start: 0, end: 4, data: {action: 'Ann turns right'}}],
    characters: [{id: 'ann', name: 'Ann'}],
    groups: [{id: 'b1', label: 'Ann arrives'}],
    unresolved: [],
    inPlan: [],
    versions: [],
    pending: false,
    restored: false,
  }
}

test('direction: save a scoped instruction, edit it, and run the CLI preview', async ({page}) => {
  const posted = await stubProject(page)
  let state = view()
  await page.route('**/api/direction', async route => {
    if (route.request().method() === 'POST') {
      state = {...state, ...route.request().postDataJSON(), pending: true}
    }
    await route.fulfill({json: state})
  })
  await page.goto(`${editor.base}/p/music/demo/direction?shot=b1%3Ashot1`)
  await expect(page.getByRole('heading', {name: 'Direction', exact: true})).toBeVisible()
  await expect(page.getByRole('combobox', {name: 'Scope', exact: true})).toHaveValue('shot')
  await page.getByLabel('Instruction', {exact: true}).fill('Ann turns to her own left, ending with her back to the camera.')
  await page.getByRole('button', {name: 'Save instruction', exact: true}).click()
  await expect.poll(() => state.rules.length).toBe(1)
  expect(state.rules[0]?.scope).toEqual({kind: 'shot', id: 'b1:shot1'})
  await page.getByRole('button', {name: 'Edit instruction', exact: true}).click()
  await page.getByLabel('Instruction', {exact: true}).fill('Ann turns to her own left.')
  await page.getByRole('button', {name: 'Save instruction', exact: true}).click()
  await expect.poll(() => state.rules[0]?.text).toBe('Ann turns to her own left.')
  await page.getByRole('button', {name: 'Preview changes', exact: true}).click()
  await expect.poll(() => posted.find(p => p.path === 'run')?.body).toMatchObject({action: {type: 'direction'}})
})

test('direction: clearing old rules also clears the project review step', async ({page}) => {
  await stubProject(page)
  let state: DirectionView = {
    ...view(),
    rules: [{id: 'old', text: 'Ann turns left', scope: {kind: 'shot', id: 'b1:shot1'}, binding: 'old-plan'}],
    unresolved: [{ruleId: 'old', message: 'Made for a shot in the old plan', stale: true}],
    pending: true,
  }
  await page.route('**/api/direction', async route => {
    if (route.request().method() === 'POST') state = {...state, ...route.request().postDataJSON(), unresolved: [], pending: false}
    await route.fulfill({json: state})
  })
  await page.route('**/api/status', route =>
    route.fulfill({
      json: {
        steps: [],
        next: state.pending
          ? {page: 'direction', command: 'bun run direction demo --preview', why: 'direction needs review: a rule to rebind or remove'}
          : {command: 'bun index.ts demo --render=videos --only=clip-1', why: 'Render the first clip'},
      },
    }),
  )
  await page.goto(`${editor.base}/p/music/demo/direction`)
  const next = page.locator('[aria-label="Next step"]')
  await expect(next.getByRole('link', {name: 'Open direction'})).toBeVisible()
  await expect(page.getByRole('button', {name: 'Keep for the new shot'})).toBeVisible({timeout: 2000})
  await page.getByRole('button', {name: 'Clear them out'}).click()
  await expect(page.getByText('No instructions or edits yet.', {exact: false})).toBeVisible()
  await expect(next).toContainText('Render the first clip', {timeout: 2000})
})

test('direction: proposal conflicts are shown, taken only as Take anyway; drop remains available', async ({page}) => {
  await stubProject(page)
  const state = view()
  state.rules = [{id: 'r', text: 'Turn left', scope: {kind: 'global'}}]
  state.proposal = {
    id: 'p',
    sourceFingerprint: 'source',
    rulesFingerprint: 'rules',
    changes: [{shotId: 'b1:shot1', before: {action: 'Ann turns right'}, after: {action: 'Ann turns left'}}],
    conflicts: ['Next shot starts facing the wrong way.'],
  }
  let dropped = false
  await page.route('**/api/direction**', async route => {
    if (route.request().url().endsWith('/drop')) {
      dropped = true
      delete state.proposal
    }
    await route.fulfill({json: state})
  })
  await page.goto(`${editor.base}/p/music/demo/direction`)
  await expect(page.getByText('Ann turns right', {exact: false})).toBeVisible()
  await expect(page.getByText('Next shot starts facing the wrong way.')).toBeVisible()
  await expect(page.getByRole('button', {name: 'Take changes', exact: true})).toHaveCount(0)
  await expect(page.getByRole('button', {name: 'Take anyway', exact: true})).toBeEnabled()
  await page.getByRole('button', {name: 'Drop proposal', exact: true}).click()
  await expect.poll(() => dropped).toBe(true)
})

test('direction in the timeline: the cast lane, the shot dialog, a person taken out of the shot by code', async ({page}) => {
  const shot = {
    label: '[Shot 1]',
    at: 0,
    framing: 'wide',
    camera: 'static',
    subjects: ['ann'],
    people: [],
    directionId: 'b1:shot1',
    cast: [
      {id: 'ann', name: 'Ann', does: ['sings' as const]},
      {id: 'bob', name: 'Bob', does: []},
    ],
  }
  const posted = await stubProject(page, 'music', {clips: project.clips.map(c => ({...c, shots: [shot]}))})
  let state: DirectionView = {
    ...view(),
    characters: [
      {id: 'ann', name: 'Ann'},
      {id: 'bob', name: 'Bob'},
    ],
    shots: [
      {
        id: 'b1:shot1',
        groupId: 'b1',
        characters: ['ann', 'bob'],
        start: 0,
        end: 5,
        data: {
          action: '{Ann} sings while {Bob} leans on the bar',
          framing: 'wide shot',
          people: {ann: {singing: true, state: 'stands at the bar'}, bob: {state: 'leans on the bar'}},
        },
      },
    ],
  }
  await page.route('**/api/direction', route => route.fulfill({json: state}))
  await page.route('**/api/direction/edits', async route => {
    state = {...state, edits: route.request().postDataJSON().edits}
    await route.fulfill({json: state})
  })
  // people out of the shot and the run that follows: one request (#830)
  let people: unknown
  await page.route('**/api/direction/people', async route => {
    people = route.request().postDataJSON()
    state = {...state, edits: [{id: 'out', scope: {kind: 'shot', id: 'b1:shot1'}, remove: 'bob'}]}
    await route.fulfill({
      json: {...state, proposing: false, run: {source: 'here', command: 'bun index.ts demo', pid: 1, startedAt: new Date().toISOString(), running: true}},
    })
  })
  await page.goto(`${editor.base}/p/music/demo/`)
  // the cast lane: one per character, a click directs the shot under it
  await expect(page.locator('.labels .lane-cast', {hasText: 'Ann'})).toBeVisible()
  await page.locator('.lane.lane-cast .cast.sings').first().click()
  // the shot panel beside the player (#1278): no dialog, the shot's direction in view
  const panel = page.getByRole('complementary', {name: 'Shot panel'})
  await expect(panel.getByLabel('Direction of the shot')).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  // tokens shown as names; whoever sings stays in the shot
  await expect(panel.getByLabel('What happens')).toHaveValue('Ann sings while Bob leans on the bar')
  // marked first (#790), then taken out together
  const takeOut = panel.getByRole('checkbox', {name: 'Take out'})
  await expect(takeOut.first()).toBeDisabled()
  await takeOut.nth(1).check()
  await panel.getByRole('button', {name: 'Take Bob out of the shot'}).click()
  await expect.poll(() => people).toMatchObject({shotId: 'b1:shot1', remove: ['bob']})
  // the server built the clip prompts again in the same request: the page starts no run of its own
  await expect(panel.getByRole('button', {name: 'Take Bob out of the shot'})).toBeHidden()
  expect(posted.find(p => p.path === 'run')).toBeUndefined()
})

test('timeline Rewrite keeps the submitted brief until the proposal is taken', async ({page}) => {
  const shot = {label: '[Shot 1]', at: 0, framing: 'wide', camera: 'static', subjects: [], people: [], directionId: 'b1:shot1'}
  const posted = await stubProject(page, 'music', {clips: project.clips.map(c => ({...c, shots: [shot]}))})
  const state = view()
  const draft = 'Ann kneels and picks up a key.'
  const action = 'Ann kneels to pick up the key.'
  const running = {source: 'here', command: 'direction', pid: 1, startedAt: '2026-11-03T00:00:00Z', running: true}
  let ended = false
  await page.route('**/api/run-events*', route => {
    const run = ended ? {...running, running: false, code: 0} : posted.some(p => p.path === 'run') ? running : null
    return route.fulfill({contentType: 'text/event-stream', body: `retry: 100\nevent: state\ndata: ${JSON.stringify(run)}\n\n`})
  })
  await page.route('**/api/direction', route => {
    if (route.request().method() === 'POST') state.rules = route.request().postDataJSON().rules
    return route.fulfill({json: state})
  })
  await page.route('**/api/direction/take', route => {
    state.activeVersion = state.proposal!.id
    state.shots[0]!.data.action = action
    delete state.proposal
    return route.fulfill({json: state})
  })

  await page.goto(`${editor.base}/p/music/demo/#clip-1`)
  const panel = page.getByRole('complementary', {name: 'Shot panel'})
  const brief = panel.getByLabel('What happens')
  await expect(brief).toHaveValue('Ann turns right')
  await brief.fill(draft)
  await panel.getByRole('button', {name: 'Rewrite', exact: true}).click()
  await expect.poll(() => state.rules[0]?.text).toContain(draft)
  await expect.poll(() => posted.find(p => p.path === 'run')?.body).toMatchObject({action: {type: 'direction', shotId: 'b1:shot1'}})
  await expect(panel.locator('#brief-hint')).toHaveText('A run is going on…')

  state.proposal = {
    id: 'rewrite-proposal',
    shotId: 'b1:shot1',
    sourceFingerprint: 'source',
    rulesFingerprint: 'rules',
    changes: [{shotId: 'b1:shot1', before: {action: 'Ann turns right'}, after: {action}}],
    conflicts: [],
  }
  ended = true
  const take = panel.getByRole('button', {name: 'Take and build the prompts'})
  await expect(take).toBeEnabled()
  await expect(brief).toHaveValue(draft, {timeout: 1000})
  await take.click()
  await expect(brief).toHaveValue(action)
})

for (const name of ['Improve', 'Another version']) {
  test(`timeline ${name} requests a proposal for the selected shot`, async ({page}) => {
    const shot = {label: '[Shot 1]', at: 0, framing: 'wide', camera: 'static', subjects: [], people: [], directionId: 'b1:shot1'}
    const posted = await stubProject(page, 'music', {clips: project.clips.map(c => ({...c, shots: [shot]}))})
    await page.route('**/api/direction', route => route.fulfill({json: view()}))
    await page.goto(`${editor.base}/p/music/demo/#clip-1`)
    const panel = page.getByRole('complementary', {name: 'Shot panel'})
    await panel.getByRole('button', {name, exact: true}).click()
    await expect.poll(() => posted.find(p => p.path === 'run')?.body).toMatchObject({action: {type: 'direction', shotId: 'b1:shot1'}})
  })
}

test('a multi-shot proposal in the timeline links to its full review', async ({page}) => {
  const shot = {label: '[Shot 1]', at: 0, framing: 'wide', camera: 'static', subjects: [], people: [], directionId: 'b1:shot1'}
  await stubProject(page, 'music', {clips: project.clips.map(c => ({...c, shots: [shot]}))})
  const state = view()
  state.proposal = {
    id: 'existing',
    sourceFingerprint: 'source',
    rulesFingerprint: 'rules',
    changes: [
      {shotId: 'b1:shot1', before: {action: 'Ann turns right'}, after: {action: 'Ann turns left'}},
      {shotId: 'b1:shot2', before: {action: 'Ann waits'}, after: {action: 'Ann waves'}},
    ],
    conflicts: [],
  }
  await page.route('**/api/direction', route => route.fulfill({json: state}))
  await page.goto(`${editor.base}/p/music/demo/#clip-1`)
  const panel = page.getByRole('complementary', {name: 'Shot panel'})
  await expect(panel.getByRole('link', {name: 'Review all 2 shots in Direction'})).toHaveAttribute('href', '/p/music/demo/direction')
  await expect(panel.getByRole('button', {name: 'Take and build the prompts'})).toHaveCount(0)
})

test('a failure stays until closed or until the same action works - a notice does not take it away; reached by keyboard (#940)', async ({page}) => {
  await stubProject(page)
  let state = view()
  let refuse = true
  await page.route('**/api/direction', async route => {
    if (route.request().method() === 'POST') {
      if (refuse) return route.fulfill({status: 500, json: {error: 'the disk is full', kind: 'failed'}})
      state = {...state, ...route.request().postDataJSON(), pending: true}
    }
    await route.fulfill({json: state})
  })
  // time of the page is the test's own: the seconds a toast used to last pass at once, not by waiting
  await page.clock.install()
  await page.goto(`${editor.base}/p/music/demo/direction?shot=b1%3Ashot1`)
  await page.getByLabel('Instruction', {exact: true}).fill('Ann turns to her own left.')
  await page.getByRole('button', {name: 'Save instruction', exact: true}).click()
  const failure = page.getByRole('alert').filter({hasText: 'the disk is full'})
  await expect(failure).toBeVisible()
  // long past the time a toast used to go
  await page.clock.fastForward(7500)
  await expect(failure).toBeVisible()
  await expect(failure.getByRole('button', {name: /^Close/})).toBeEnabled()
  // tried again and it works: the failure goes, the notice of the success comes
  refuse = false
  await page.getByRole('button', {name: 'Save instruction', exact: true}).click()
  await expect(page.getByRole('status').filter({hasText: 'Instruction saved'})).toBeVisible()
  await expect(failure).toHaveCount(0)
  // another failure: closed from the keyboard
  refuse = true
  await page.getByRole('button', {name: 'Edit instruction', exact: true}).click()
  await page.getByLabel('Instruction', {exact: true}).fill('Ann turns right.')
  await page.getByRole('button', {name: 'Save instruction', exact: true}).click()
  await expect(failure).toBeVisible()
  await failure.getByRole('button', {name: /^Close/}).focus()
  await page.keyboard.press('Enter')
  await expect(failure).toHaveCount(0)
})

test('direction: adding an instruction preserves the text of existing instructions', async ({page}) => {
  await stubProject(page)
  const state = view()
  const existing = {id: 'existing', text: '  Turn left.  ', scope: {kind: 'global' as const}}
  state.rules = [existing]
  await page.route('**/api/direction', async route => {
    if (route.request().method() === 'POST') state.rules = route.request().postDataJSON().rules
    await route.fulfill({json: state})
  })
  await page.goto(`${editor.base}/p/music/demo/direction?shot=b1%3Ashot1`)
  await page.getByLabel('Instruction', {exact: true}).fill('  Walk away.\n')
  await page.getByRole('button', {name: 'Save instruction', exact: true}).click()
  await expect.poll(() => state.rules.length).toBe(2)
  expect(state.rules.find(rule => rule.id === existing.id)).toEqual(existing)
  expect(state.rules.find(rule => rule.id !== existing.id)?.text).toBe('Walk away.')
})
