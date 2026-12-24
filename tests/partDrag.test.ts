import { describe, expect, it } from 'vitest';
import { PartDragController, type DragPart, type DragPoint, type PartDragHooks, type PointerLike } from '../src/lib/partDrag';

const MCU: DragPart = { index: 0, packId: 'bluepill', moduleId: 'mcu', x: -40, z: 26 };

function pointer(overrides: Partial<PointerLike> = {}): PointerLike {
  return { button: 0, clientX: 100, clientY: 100, pointerId: 1, ...overrides };
}

function setup(part: DragPart | null = MCU) {
  const previews: DragPoint[] = [];
  const commits: Array<DragPoint & { index: number; packId: string }> = [];
  const selects: string[] = [];
  const locks: boolean[] = [];
  const hooks: PartDragHooks = {
    pick: () => part,
    plane: (event) => ({ x: event.clientX / 10, z: event.clientY / 10 }),
    preview: (_part, point) => previews.push({ ...point }),
    commit: (dragged, point) => commits.push({ index: dragged.index, packId: dragged.packId, ...point }),
    select: (moduleId) => selects.push(moduleId),
    lockCamera: (locked) => locks.push(locked),
  };
  return { controller: new PartDragController(hooks), previews, commits, selects, locks };
}

describe('三维拖拽控制器', () => {
  it('拖动后按 1 mm 提交新坐标，拖拽期间锁定相机', () => {
    const { controller, commits, selects, locks } = setup();
    expect(controller.pointerDown(pointer())).toBe(true);
    controller.pointerMove(pointer({ clientX: 400, clientY: 200 }));
    expect(controller.dragging?.current).toEqual({ x: -10, z: 36 });
    expect(controller.pointerUp(pointer({ clientX: 400, clientY: 200 }))).toBe('moved');
    expect(commits).toEqual([{ index: 0, packId: 'bluepill', x: -10, z: 36 }]);
    expect(selects).toEqual([]);
    expect(locks).toEqual([true, false]);
    expect(controller.dragging).toBeNull();
  });

  it('没有移动的按下抬起算点击，不写位置', () => {
    const { controller, commits, selects, locks } = setup();
    controller.pointerDown(pointer());
    expect(controller.pointerUp(pointer())).toBe('clicked');
    expect(selects).toEqual(['mcu']);
    expect(commits).toEqual([]);
    expect(locks).toEqual([true, false]);
  });

  it('拖出允许范围时被限幅', () => {
    const { controller, commits } = setup({ index: 0, packId: 'bluepill', moduleId: 'mcu', x: 0, z: 0 });
    controller.pointerDown(pointer());
    controller.pointerMove(pointer({ clientX: 9999, clientY: 100 }));
    controller.pointerUp(pointer({ clientX: 9999, clientY: 100 }));
    expect(commits[0]).toMatchObject({ x: 300, z: 0 });
  });

  it('取消拖拽会回到按下前的位置并解锁相机', () => {
    const { controller, previews, commits, locks } = setup();
    controller.pointerDown(pointer());
    controller.pointerMove(pointer({ clientX: 300, clientY: 300 }));
    controller.cancel();
    expect(previews.at(-1)).toEqual({ x: -40, z: 26 });
    expect(commits).toEqual([]);
    expect(locks).toEqual([true, false]);
    expect(controller.pointerUp(pointer())).toBe('none');
  });

  it('空白处按下既不锁相机也不提交', () => {
    const { controller, previews, commits, selects, locks } = setup(null);
    expect(controller.pointerDown(pointer())).toBe(false);
    controller.pointerMove(pointer({ clientX: 400 }));
    expect(controller.pointerUp(pointer())).toBe('none');
    expect(previews).toEqual([]);
    expect(commits).toEqual([]);
    expect(selects).toEqual([]);
    expect(locks).toEqual([]);
  });

  it('未绑定模块的部件点击不触发选中', () => {
    const { controller, selects } = setup({ index: 5, packId: 'wheel-65', moduleId: null, x: 0, z: 0 });
    controller.pointerDown(pointer());
    controller.pointerUp(pointer());
    expect(selects).toEqual([]);
  });
});
