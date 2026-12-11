const shareWidth = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1;

/** Parts in the same column are ordered as in the page, because a part can be scrolled behind another one. */
function sideOf(areas, from, to) {
  if (shareWidth(areas[from].rect, areas[to].rect)) return to > from ? 'down' : 'up';
  return areas[to].rect.left > areas[from].rect.left ? 'right' : 'left';
}

/**
 * The name of the part next to areas[from] on that side, or null. "areas" are the visible { name, rect } in the order
 * of the page, and a part can have several of them. When several parts are next to it, the one that the user visited
 * last is taken. "visited" are names, the last visited one first.
 */
export default function findNeighbour(areas, from, direction, visited = []) {
  const onSide = areas.map((area, index) => index).filter(index => (
    areas[index].name !== areas[from].name && sideOf(areas, from, index) === direction
  ));
  const isBehindAnother = index => onSide.some(other => (
    areas[other].name !== areas[index].name && sideOf(areas, other, index) === direction
  ));
  const names = onSide.filter(index => !isBehindAnother(index)).map(index => areas[index].name);
  return visited.find(name => names.includes(name)) ?? names[0] ?? null;
}
