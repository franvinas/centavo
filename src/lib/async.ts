/**
 * Map over items with at most `limit` callbacks in flight, preserving order.
 * Used to overlap slow I/O (exchange-rate lookups) without flooding upstreams.
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  callback: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await callback(items[index], index);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(Math.max(1, limit), items.length) }, worker),
  );
  return results;
}
