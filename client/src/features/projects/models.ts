import type {ModelEntry, ModelServer} from '../../../../shared/workspace'

export const gigabytes = (bytes: number | undefined) =>
  bytes === undefined ? '' : bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`

/** Each file of a server once, with the workflows that use it - and what is on its disk. */
export function serverModels(server: ModelServer) {
  const files = new Map<string, ModelEntry & {used: string[]}>()
  for (const workflow of server.workflows)
    for (const entry of workflow.files) {
      const found = files.get(entry.path)
      if (found) found.used.push(workflow.name)
      else files.set(entry.path, {...entry, used: [workflow.name]})
    }
  const list = [...files.values()]
  const onDisk = list.reduce((sum, file) => sum + (file.bytes ?? 0), 0)
  const toFetch = list.filter(file => file.folder && (file.state === 'missing' || file.state === 'partial')).reduce((sum, file) => sum + (file.size ?? 0), 0)
  return {files: list, onDisk, toFetch}
}
