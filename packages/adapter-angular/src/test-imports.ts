/**
 * The import lines and `imports` metadata for the `x-<name>` components template `tpl` renders, as a
 * standalone template must import them for Angular to match them (a rendering condition): each class `Name` in
 * `./name.component`, and `RouterLink`, so a link in the template has its directive in scope. Test fixtures only.
 */
export const rendered = (tpl: string) => {
  const names = [...new Set([...tpl.matchAll(/<x-([a-z0-9]+)/g)].map((m) => m[1]!))].map((n) => n[0]!.toUpperCase() + n.slice(1))
  return { head: `import { RouterLink } from '@angular/router'; ${names.map((n) => `import { ${n} } from './${n.toLowerCase()}.component'\n`).join('')}`, imports: `imports: [${['RouterLink', ...names].join(', ')}], ` }
}
