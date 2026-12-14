/**
 * Runs `fn` over `items` in ~`sliceMs` slices with a pause between them, so a long job (tens of
 * thousands of guide listings) never blocks the page for long: the remote stays responsive.
 */
export async function inSlices<T>(items: T[], fn: (item: T) => void, sliceMs = 10, cancelled?: () => boolean): Promise<void> {
  let i = 0;
  while (i < items.length) {
    if (cancelled?.()) return;
    const t0 = performance.now();
    while (i < items.length && performance.now() - t0 < sliceMs) fn(items[i++]);
    if (i < items.length) await new Promise<void>((r) => setTimeout(r, 0));
  }
}
