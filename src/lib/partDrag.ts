import { dragToPlacement } from './assembly';

export interface DragPoint {
  x: number;
  z: number;
}

/** 被拖拽的部件：位置取场景里的当前坐标（mm）。 */
export interface DragPart {
  index: number;
  packId: string;
  moduleId: string | null;
  x: number;
  z: number;
}

/** 只依赖指针的这几个字段，方便在无 WebGL 的环境里测交互。 */
export interface PointerLike {
  button: number;
  clientX: number;
  clientY: number;
  pointerId: number;
}

export type PointerUpResult = 'none' | 'clicked' | 'moved';

export interface PartDragHooks {
  /** 射线命中部件；未命中返回 null。 */
  pick: (event: PointerLike) => DragPart | null;
  /** 屏幕上该点对应的底板平面坐标（mm）。 */
  plane: (event: PointerLike) => DragPoint | null;
  /** 拖拽过程中的视觉反馈，不入状态。 */
  preview: (part: DragPart, point: DragPoint) => void;
  /** 松手后写入位置覆盖。 */
  commit: (part: DragPart, point: DragPoint) => void;
  /** 没移动的按下抬起按点击处理。 */
  select: (moduleId: string) => void;
  /** 拖拽期间锁住轨道相机。 */
  lockCamera: (locked: boolean) => void;
  capture?: (event: PointerLike) => void;
  release?: (event: PointerLike) => void;
}

interface Session {
  part: DragPart;
  grab: DragPoint;
  current: DragPoint;
  moved: boolean;
}

/**
 * “在部件上按下 → 拖动 → 松手提交”的交互状态机。
 * 射线命中、坐标写入和相机锁定都由调用方注入，因此可以在没有 WebGL 的环境里完整单测。
 */
export class PartDragController {
  private session: Session | null = null;

  constructor(private readonly hooks: PartDragHooks) {}

  /** 当前拖拽中的部件与视觉坐标，供渲染循环显示实时 mm 标签。 */
  get dragging(): { index: number; packId: string; current: DragPoint } | null {
    if (!this.session) return null;
    const { part, current } = this.session;
    return { index: part.index, packId: part.packId, current };
  }

  pointerDown(event: PointerLike): boolean {
    if (event.button !== 0) return false;
    const part = this.hooks.pick(event);
    const grab = part ? this.hooks.plane(event) : null;
    if (!part || !grab) return false;
    this.session = { part, grab, current: { x: part.x, z: part.z }, moved: false };
    this.hooks.lockCamera(true);
    this.hooks.capture?.(event);
    return true;
  }

  pointerMove(event: PointerLike): void {
    const session = this.session;
    if (!session) return;
    const point = this.hooks.plane(event);
    if (!point) return;
    const next = dragToPlacement(
      { x: session.part.x, z: session.part.z },
      { x: point.x - session.grab.x, z: point.z - session.grab.z },
    );
    session.current = next;
    session.moved = session.moved || next.x !== session.part.x || next.z !== session.part.z;
    this.hooks.preview(session.part, next);
  }

  pointerUp(event: PointerLike): PointerUpResult {
    const session = this.session;
    if (!session) return 'none';
    this.session = null;
    this.hooks.release?.(event);
    this.hooks.lockCamera(false);
    if (session.moved) {
      this.hooks.commit(session.part, session.current);
      return 'moved';
    }
    if (session.part.moduleId) this.hooks.select(session.part.moduleId);
    return 'clicked';
  }

  /** 取消拖拽并回到按下前的位置（指针被系统打断或布局重建时调用）。 */
  cancel(): void {
    const session = this.session;
    if (!session) return;
    this.session = null;
    this.hooks.preview(session.part, { x: session.part.x, z: session.part.z });
    this.hooks.lockCamera(false);
  }
}
