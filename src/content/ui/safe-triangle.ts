/**
 * Safe-triangle test (Amazon-style pointer corridor): half-plane checks whether the pointer is still inside the aim corridor, preventing hover menus from dropping unexpectedly on diagonal movement.
 * Used by hover menus such as user-menu.ts.
 */
export interface Point2D {
  x: number;
  y: number;
}

function edgeSign(p1: Point2D, p2: Point2D, p3: Point2D): number {
  return (p1.x - p3.x) * (p2.y - p3.y) - (p2.x - p3.x) * (p1.y - p3.y);
}

/** Pointer-corridor half-plane check (Amazon-style safe triangle) preventing diagonal hover drops. */
export function inSafeTriangle(p: Point2D, a: Point2D, b: Point2D, c: Point2D): boolean {
  const area2 = Math.abs((b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y));
  if (area2 < 1e-6) return false;
  const d1 = edgeSign(p, a, b);
  const d2 = edgeSign(p, b, c);
  const d3 = edgeSign(p, c, a);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}
