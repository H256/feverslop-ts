// The Lab (#1276): one clip by hand, the same shapes for the command, the server and the page.
export type LabInput = {
    style: string
    place: string
    person: string // '' = no person
    personName: string
    voice: string
    size: string
    camera: string
    action: string // lines "0-2.5: …", or one line without times; {person} stands for the person
    say: string // a line the person speaks
    sound: string
    seconds: number
    seed: number // -1 = a random one, the same for every workflow of a run
    quality: 'draft' | 'final'
    start: string // a picture the clip begins on - '' = none
    personPicture: string // a reference picture of the person - '' = drawn from the description
    placePicture: string // ... of the place
}
export type LabResult = {workflow: string; server?: string; file?: string; error?: string; took?: number; size?: string}
export type LabEntry = {name: string; made: string; input: LabInput; seed: number; prompt: string; results: LabResult[]; sheet?: string}
export type LabRun = {running: boolean; name?: string; lines: string[]; exit?: number; waiting: string[]}
export type LabView = {
    presets: {id: string; title: string; input: Partial<LabInput>}[]
    defaults: LabInput
    workflows: string[]
    servers: string[]
    labs: LabEntry[]
    run: LabRun
    projects: string[]
}
export type LabAsk = {input: Partial<LabInput>; workflows: string[]; servers?: string[]}
