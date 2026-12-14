export async function fetchAndParseNseXbrl(filing: XbrlFiling): Promise<ParsedXbrlMetrics | null> {
  if (!filing.officialFilingUrl || !filing.officialFilingUrl.startsWith('http')) return null;

  const res = await fetch(filing.officialFilingUrl, {
    headers: {
      'User-Agent': UA,
      Accept: 'application/xml,text/xml,*/*',
      Referer: 'https://www.nseindia.com/',
    },
    signal: AbortSignal.timeout(9000),
  });
  if (!res.ok) return null;
  const xml = await res.text();
  if (!xml || xml.length < 300) return null;
  // Resolve prefixes from their namespace URIs; XML prefix names are arbitrary.
  const declarations = Array.from(
    xml.matchAll(/\bxmlns:([A-Za-z_][\w.-]*)\s*=\s*["']([^"']+)["']/g),
    (match) => ({ prefix: match[1], uri: match[2] }),
  );
  const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const instancePrefixPattern = declarations
    .filter((item) => item.uri === 'http://www.xbrl.org/2003/instance')
    .map((item) => escapeRegex(item.prefix)).join('|');
  const conceptPrefixPattern = declarations
    .filter((item) => item.uri === 'http://www.nseindia.com/xbrl/capmkt'
    .map((item) => escapeRegex(item.prefix)).join('|');
  if (!instancePrefixPattern || !conceptPrefixPattern) return null;

  interface CtxSpan {
    id: string;