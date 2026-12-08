import { describe, expect, it } from 'vitest';
import { inSafeTriangle } from '../../src/content/ui/safe-triangle';

describe('Safe Triangle 悬停指针走廊判定', () => {
  const apex = { x: 100, y: 50 };
  const leftCorner = { x: 20, y: 150 };
  const rightCorner = { x: 220, y: 150 };

  it('在触发器指向浮层顶边的三角形走廊内返回 true', () => {
    expect(inSafeTriangle({ x: 110, y: 100 }, apex, leftCorner, rightCorner)).toBe(true);
    expect(inSafeTriangle({ x: 70, y: 120 }, apex, leftCorner, rightCorner)).toBe(true);
    expect(inSafeTriangle({ x: 185, y: 145 }, apex, leftCorner, rightCorner)).toBe(true);
  });

  it('移出走廊左右两侧或上方后返回 false', () => {
    expect(inSafeTriangle({ x: 30, y: 70 }, apex, leftCorner, rightCorner)).toBe(false);
    expect(inSafeTriangle({ x: 210, y: 70 }, apex, leftCorner, rightCorner)).toBe(false);
    expect(inSafeTriangle({ x: 100, y: 40 }, apex, leftCorner, rightCorner)).toBe(false);
    expect(inSafeTriangle({ x: 120, y: 165 }, apex, leftCorner, rightCorner)).toBe(false);
  });

  it('退化共线三角形安全返回 false', () => {
    expect(inSafeTriangle({ x: 50, y: 50 }, { x: 0, y: 50 }, { x: 100, y: 50 }, { x: 200, y: 50 })).toBe(false);
  });
});
