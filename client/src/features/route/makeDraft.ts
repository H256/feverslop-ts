import type {Route, Skippable, Stop} from '../../../../shared/route'

export type MakeDraft = {stopAt: Stop[]; skip: Skippable[]; auto: boolean}
export const makeDraft = (route: Route): MakeDraft => ({stopAt: [...route.options.stopAt], skip: [...route.options.skip], auto: route.options.auto})
