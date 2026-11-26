/**
 * Commits the thesis cited before the development history was rewritten (about 6 Nov 2026), mapped
 * to the commit of the rewritten history with the same message and an identical tree, which is the
 * one the thesis prints. The published repository holds only the final version; both histories stay
 * with the author. Old identifiers stay as they are in the protocol records.
 */
const ON_MAIN = {
  a9d29df: '9617ef8',
  '2aac284': 'd34267b',
  c42f220: '74c6908',
  f17a302: '81dfb43',
  '7d109c7': 'ec41955',
  eb9dab80: '4b105ba',
  c8eec9b: '9867418',
  d40c8dc: 'f6ec505',
  cfb558a: '2e68d42',
}

/** The main-branch commit for a cited commit, in short or longer form; other commits unchanged. */
export function onMain(sha) {
  const key = Object.keys(ON_MAIN).find((old) => sha.startsWith(old) || old.startsWith(sha))
  return key ? ON_MAIN[key] : sha
}
