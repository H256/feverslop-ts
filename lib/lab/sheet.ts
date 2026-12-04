import type {LabEntry} from '../../shared/lab.ts'

// compare.html of a Lab run (#1276): the same input on several workflows or servers side by side, each with its settings, the
// prompt below. A file of its own, opened from the folder: nothing is loaded from elsewhere.

const esc = (text: string) => text.replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'})[c]!)

export function compareSheet(entry: LabEntry): string {
    const {input} = entry
    const rows = Object.entries({...input, seed: entry.seed}).filter(([, value]) => value !== '')
    const cards = entry.results.map(r => {
        const media = r.file
            ? `<video src="${esc(r.file)}" controls loop preload="metadata"></video>`
            : `<p class="none">${r.error ? esc(r.error) : 'not rendered'}</p>`
        const facts = [r.server, r.size, r.took !== undefined ? `${Math.round(r.took)} s` : undefined, `seed ${entry.seed}`, input.quality]
            .filter(Boolean)
            .join(' · ')
        return `<figure><figcaption><b>${esc(r.workflow)}</b><span>${esc(facts)}</span></figcaption>${media}</figure>`
    })
    return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Lab ${esc(entry.name)}</title>
<style>
body{font:14px/1.5 system-ui,sans-serif;margin:24px;background:#111;color:#eee}
main{display:grid;grid-template-columns:repeat(auto-fit,minmax(360px,1fr));gap:16px}
figure{margin:0;background:#1c1c1c;border:1px solid #333;border-radius:8px;padding:12px}
figcaption{display:flex;flex-direction:column;margin-bottom:8px}figcaption span{color:#aaa;font-size:12px}
video{width:100%;background:#000;border-radius:4px}.none{color:#f2a;white-space:pre-wrap}
table{border-collapse:collapse;margin-top:24px}td{border:1px solid #333;padding:4px 10px;vertical-align:top;white-space:pre-wrap}
pre{white-space:pre-wrap;background:#1c1c1c;padding:12px;border-radius:8px}
button{margin-bottom:12px;font:inherit}
</style></head><body>
<h1>Lab ${esc(entry.name)}</h1>
<button type="button" onclick="document.querySelectorAll('video').forEach(v=>{v.currentTime=0;v.play()})">Play all from the start</button>
<main>${cards.join('\n')}</main>
<table>${rows.map(([key, value]) => `<tr><td>${esc(key)}</td><td>${esc(String(value))}</td></tr>`).join('')}</table>
<h2>Prompt</h2><pre>${esc(entry.prompt)}</pre>
</body></html>
`
}
