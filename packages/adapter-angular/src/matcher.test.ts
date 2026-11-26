import { describe, it, expect } from 'vitest'
import { EMPTY_SEGMENT, HOLE, firstMatches, matchAll, matchLiteral, matchPrefix, urlPath, type RouteLike } from './matcher'

const routes: RouteLike[] = [
  { fullPath: '/', nodeId: 'n_root' },
  { fullPath: '/products', nodeId: 'n_products' },
  { fullPath: '/products/:id', nodeId: 'n_products_id' },
  { fullPath: '/checkout', nodeId: 'n_checkout' },
]

describe('matchLiteral', () => {
  it('matches an exact path', () => {
    expect(matchLiteral('/checkout', routes)?.nodeId).toBe('n_checkout')
  })

  it('matches a parameterized pattern for a concrete path', () => {
    expect(matchLiteral('/products/42', routes)?.nodeId).toBe('n_products_id')
  })

  it('ignores query and hash', () => {
    expect(matchLiteral('/checkout?step=1', routes)?.nodeId).toBe('n_checkout')
  })

  it('returns null for an undeclared target', () => {
    expect(matchLiteral('/nope', routes)).toBeNull()
  })
})

describe('matchPrefix', () => {
  it('over-approximates a static prefix to longer routes', () => {
    expect(matchPrefix('/products/', routes).map((r) => r.nodeId)).toEqual(['n_products_id'])
  })

  it('returns nothing when no route extends the prefix', () => {
    expect(matchPrefix('/orders/', routes)).toEqual([])
  })
})

describe('urlPath', () => {
  it('leaves a URL that names no auxiliary outlet unchanged, and drops query, fragment and matrix parameters', () => {
    expect(urlPath('/inbox/42')).toEqual({ path: '/inbox/42', aux: false })
    expect(urlPath('/inbox?tab=2#top')).toEqual({ path: '/inbox', aux: false })
    expect(urlPath('/inbox;a=1/42')).toEqual({ path: '/inbox/42', aux: false })
  })
  it('drops the auxiliary groups, keeps the primary path, and says an outlet was named', () => {
    expect(urlPath('/inbox(popup:compose)')).toEqual({ path: '/inbox', aux: true })
    expect(urlPath('/inbox/(popup:compose//side:help)')).toEqual({ path: '/inbox/', aux: true })
  })
  it('marks a trailing slash as an empty segment, as Angular parses it', () => {
    expect(urlPath('///about')).toEqual({ path: `/${EMPTY_SEGMENT}/about`, aux: false })
    expect(urlPath('///clients/5')).toEqual({ path: `/${EMPTY_SEGMENT}/clients/5`, aux: false })
    expect(urlPath('////about')).toEqual({ path: `/${EMPTY_SEGMENT}`, aux: false })
    expect(urlPath('/;a=1/about')).toEqual({ path: '/', aux: false })
    expect(urlPath('/clients/;a=1/edit')).toEqual({ path: '/', aux: false })
    expect(urlPath('//')).toEqual({ path: `/${EMPTY_SEGMENT}`, aux: false })
    expect(urlPath('/about/')).toEqual({ path: `/about/${EMPTY_SEGMENT}`, aux: false })
    expect(urlPath('/clients/5/')).toEqual({ path: `/clients/5/${EMPTY_SEGMENT}`, aux: false })
    expect(urlPath('/about/?q=1')).toEqual({ path: `/about/${EMPTY_SEGMENT}`, aux: false })
  })
  it('keeps the root, the empty URL and a slash before an auxiliary group', () => {
    expect(urlPath('/')).toEqual({ path: '/', aux: false })
    expect(urlPath('')).toEqual({ path: '', aux: false })
    expect(urlPath('/?q=1')).toEqual({ path: '/', aux: false })
  })
  it('gives up on a group that also carries the primary outlet', () => {
    expect(urlPath('/a/(b//popup:c)')).toBeNull()
    expect(urlPath('/(primary:inbox//popup:x)')).toBeNull()
  })
})

describe('an empty segment of a URL', () => {
  it('ends the path at a doubled slash and drops one of two leading ones', () => {
    expect(urlPath('/clients//5')).toEqual({ path: '/clients', aux: false })
    expect(urlPath('/clients//edit?x=1')).toEqual({ path: '/clients', aux: false })
    expect(urlPath('//about')).toEqual({ path: '/about', aux: false })
  })
  it('is matched by a route parameter, as defaultUrlMatcher does, but by no literal segment', () => {
    const routes = [{ fullPath: '/clients/:id/edit', nodeId: 'e' }, { fullPath: '/about', nodeId: 'a' }]
    expect(matchLiteral(`/clients/${EMPTY_SEGMENT}/edit`, routes)?.nodeId).toBe('e')
    expect(matchLiteral(`/${EMPTY_SEGMENT}/edit`, routes)).toBeNull()
    expect(matchLiteral('/clients/5/edit', routes)?.nodeId).toBe('e')
  })
})

describe('matchAll and matchLiteral on a command', () => {
  it('lists every route an address can reach', () => {
    expect(matchAll('/products/new', [...routes, { fullPath: '/products/new', nodeId: 'n_new' }]).map((r) => r.nodeId).sort()).toEqual(['n_new', 'n_products_id'])
    expect(matchAll('/checkout', routes).map((r) => r.nodeId)).toEqual(['n_checkout'])
  })
  it('keeps a query mark in a command as part of the segment, as Angular does', () => {
    expect(matchLiteral('/checkout?x=1', routes, false)).toBeNull()
    expect(matchLiteral('/checkout?x=1', routes)?.nodeId).toBe('n_checkout')
  })
})

describe('holes and empty prefixes (D3 D5 D6)', () => {
  const rs: RouteLike[] = [
    { fullPath: '/clients/:id/edit', nodeId: 'edit' },
    { fullPath: '/groups/edit', nodeId: 'groups_edit' },
    { fullPath: '/:kind/edit', nodeId: 'kind_edit' },
    { fullPath: '/:kind/:id', nodeId: 'kind_id' },
  ]
  it('D5: a hole matches a literal route segment as well as a parameter', () => {
    expect(matchLiteral(`/${HOLE}/${HOLE}/edit`, rs, false)?.nodeId).toBe('edit')
    expect(firstMatches(`/${HOLE}/${HOLE}/edit`, rs).map((m) => m.route.nodeId)).toEqual(['edit'])
  })
  it('D5: firstMatches keeps the routes that are first for some instance and drops a shadowed one', () => {
    expect(firstMatches(`/${HOLE}/edit`, rs).map((m) => m.route.nodeId)).toEqual(['groups_edit', 'kind_edit'])
    expect(firstMatches(`/${HOLE}/edit`, [rs[3]!, rs[1]!]).map((m) => m.route.nodeId)).toEqual(['kind_id'])
  })
  it('D3: an empty prefix reaches nothing', () => {
    expect(matchPrefix('', routes)).toEqual([])
    expect(matchPrefix('/', routes)).toEqual([])
  })
  it('D6: a static prefix segment matches a route parameter', () => {
    expect(matchPrefix('/groups/', [{ fullPath: '/:kind/:id', nodeId: 'k' }]).map((r) => r.nodeId)).toEqual(['k'])
  })
  it('D5: a hole in a prefix matches any one segment', () => {
    expect(matchPrefix(`/${HOLE}/edit/`, [{ fullPath: '/clients/edit/x', nodeId: 'x' }]).map((r) => r.nodeId)).toEqual(['x'])
  })
})
