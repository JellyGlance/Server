// Home widgets keep their chosen width, but a row that ends early leaves a hole on the right.
// Given each visible widget's box (in DOM order), return the indexes of widgets that end a row
// short of the container's right edge, so they can be stretched to fill it.
export function rowEndsToFill(boxes, containerRight, tolerance = 8) {
  const rows = [];
  for (let index = 0; index < boxes.length; index += 1) {
    const box = boxes[index];
    if (!box || !(box.width > 0)) continue;
    const row = rows.find((candidate) => Math.abs(candidate.top - box.top) <= tolerance);
    if (row) row.items.push({ index, ...box });
    else rows.push({ top: box.top, items: [{ index, ...box }] });
  }
  const fill = [];
  for (const row of rows) {
    const last = row.items.reduce((best, item) => (item.right > best.right ? item : best));
    if (containerRight - last.right > tolerance) fill.push(last.index);
  }
  return fill.sort((a, b) => a - b);
}
