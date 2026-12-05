/** Optional relevance changes ordering only after the domain has projected eligible evidence. */
export type RecallPriority = (text: string, contextPriority: number, refineExcerpt?: true) => number;
