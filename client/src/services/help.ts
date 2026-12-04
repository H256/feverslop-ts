import markdown from '../../../docs/workspace-help.md?raw'
import {helpTextsOf} from '../lib/help'

const texts = helpTextsOf(markdown)
/** The help text of "Page/Name" (docs/workspace-help.md). */
export const helpText = (id: string) => texts.get(id) ?? ''
