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
  if (!files.length) throw new Error('Review missing license for ' + name)
  const texts = files.map(file => readFileSync(dir + '/' + file, 'utf8').trim())
  return [name + ' ' + manifest(dir).version, ...texts].join('\n\n')
})
writeFileSync('showcase/public/dependencies.txt', notices.join('\n\n---\n\n') + '\n')
