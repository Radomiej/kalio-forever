import { defaultSchema, type Options as Schema } from 'rehype-sanitize';

const { attributes, clobber, tagNames } = defaultSchema;

/**
 * What HTML inside a message may contain: GitHub's list plus our thinking block and three text marks. Message text
 * comes from models, web pages and files, so scripts, frames, forms and styles never reach the page
 * (docs/spec/request-origin-policy.md).
 */
export const markdownSchema: Schema = {
  ...defaultSchema,
  tagNames: [...(tagNames ?? []), 'mark', 'small', 'u'],
  // Footnote ids are already prefixed, and a second prefix would break their links. Other ids are dropped.
  clobber: clobber?.filter((name) => name === 'name'),
  // Removed together with their text; for other tags only the tag goes.
  strip: ['script', 'style'],
  attributes: {
    ...attributes,
    details: [...(attributes?.['details'] ?? []), ['className', 'think-block']],
    '*': [...(attributes?.['*'] ?? []).filter((name) => name !== 'id'), ['id', /^(?:user-content-|footnote-label$)/]],
  },
};
