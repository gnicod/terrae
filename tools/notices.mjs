import { readFileSync, readdirSync, writeFileSync } from 'node:fs'

const manifest = path => JSON.parse(readFileSync(path + '/package.json', 'utf8'))
const dependencies = new Set()
function visit(name) {
  if (dependencies.has(name)) return
  dependencies.add(name)
  for (const dep of Object.keys(manifest('node_modules/' + name).dependencies ?? {})) visit(dep)
}
const root = manifest('.')
for (const name of Object.keys({ ...root.dependencies, ...root.peerDependencies })) visit(name)
const notices = [...dependencies].sort().map(name => {
  const dir = 'node_modules/' + name
  const files = readdirSync(dir).filter(path => /^(license|notice)\b/i.test(path))
  // The pmtiles 4.5.0 npm package omits the repository's BSD notice.
  if (name === 'pmtiles' && manifest(dir).version === '4.5.0' && !files.length) {
    return 'pmtiles 4.5.0\n\n' + readFileSync('tools/pmtiles-4.5.0.LICENSE', 'utf8').trim()
  }
  if (!files.length) throw new Error('Review missing license for ' + name)
  const texts = files.map(file => readFileSync(dir + '/' + file, 'utf8').trim())
  return [name + ' ' + manifest(dir).version, ...texts].join('\n\n')
})
writeFileSync('showcase/public/dependencies.txt', notices.join('\n\n---\n\n') + '\n')
