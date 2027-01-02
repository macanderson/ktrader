/** The items under each key, in the order they came, and the keys in the order of their first item. `Map.groupBy` once the `lib` of the packages has it. */
export function groupBy<T, K>(
  items: Iterable<T>,
  keyOf: (item: T) => K
): Map<K, T[]> {
  const groups = new Map<K, T[]>()
  for (const item of items) {
    const key = keyOf(item)
    const group = groups.get(key)
    if (group) group.push(item)
    else groups.set(key, [item])
  }
  return groups
}
