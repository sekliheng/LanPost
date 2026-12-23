const pattern = /\(request:([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\)/g;

/** A link from a document to a request, in Markdown. */
export const linkToRequest = (id: string, name: string): string =>
  `[${name.replace(/[\\[\]]/g, '\\$&')}](request:${id})`;

/** Points links at copies of the requests they were for. */
export const replaceLinks = (content: string, copies: ReadonlyMap<string, string>): string =>
  content.replace(pattern, (link, id: string) => {
    const copy = copies.get(id);
    return copy === undefined ? link : `(request:${copy})`;
  });
