export type WishStatus = "open" | "fulfilled" | "withdrawn" | "ended";

export type KnownWish = {
  wishId: string;
  text: string;
  at: string;
  status?: WishStatus;
  recollection?: { words: string; place?: string };
  facts: { id: string; text: string; at: string }[];
  details?: { id: string; kind: string; text: string }[];
};
