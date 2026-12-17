/** A smaller optional history may satisfy an enclosing capture. Other validation failures must propagate. */
export class RecallCapacityError extends Error {}

export function fitOptionalRecall<T>(build: (share: number) => T): T {
  for (const share of [1, 0.75, 0.5, 0.25]) {
    try {
      return build(share);
    } catch (error) {
      if (!(error instanceof RecallCapacityError)) throw error;
    }
  }
  return build(0);
}
