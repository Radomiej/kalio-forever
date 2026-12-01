export interface DuckDuckGoResult {
  title: string;
  url: string;
  snippet: string;
}

export class DuckDuckGoBlockedError extends Error {}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, body: string) => {
    if (body[0] === '#') {
      const code = body[1].toLowerCase() === 'x' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    return ENTITIES[body.toLowerCase()] ?? match;
  });
}

function toText(html: string): string {
  return decodeEntities(html.replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();
}

/** DuckDuckGo wraps result links as //duckduckgo.com/l/?uddg=<encoded target>. */
export function unwrapDuckDuckGoUrl(href: string): string {
  const decoded = decodeEntities(href);
  if (!/duckduckgo\.com\/l\//.test(decoded)) return decoded;
  try {
    const target = new URL(decoded, 'https://duckduckgo.com').searchParams.get('uddg');
    return target ?? decoded;
  } catch {
    return decoded;
  }
}

const RESULT_LINK = /<a\s[^>]*class="[^"]*\bresult__a\b[^"]*"[^>]*>([\s\S]*?)<\/a>/gi;
const SNIPPET = /<a\s[^>]*class="[^"]*\bresult__snippet\b[^"]*"[^>]*>([\s\S]*?)<\/a>/i;

export function parseDuckDuckGoHtml(html: string, limit: number): DuckDuckGoResult[] {
  const matches = [...html.matchAll(RESULT_LINK)];
  const results: DuckDuckGoResult[] = [];
  for (let i = 0; i < matches.length && results.length < limit; i += 1) {
    const match = matches[i];
    const href = /href="([^"]*)"/i.exec(match[0].slice(0, match[0].indexOf('>') + 1))?.[1];
    if (!href) continue;
    const start = (match.index ?? 0) + match[0].length;
    const end = matches[i + 1]?.index ?? html.length;
    const snippet = SNIPPET.exec(html.slice(start, end))?.[1] ?? '';
    results.push({ title: toText(match[1]), url: unwrapDuckDuckGoUrl(href), snippet: toText(snippet) });
  }
  return results;
}