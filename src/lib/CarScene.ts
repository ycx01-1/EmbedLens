import {
  AmbientLight,
  BoxGeometry,
  CanvasTexture,
  Color,
  CylinderGeometry,
  DirectionalLight,
  Fog,
  GridHelper,
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PerspectiveCamera,
  Plane,
  PlaneGeometry,
  Raycaster,
  Scene,
  SphereGeometry,
  Sprite,
  SpriteMaterial,
  SRGBColorSpace,
  Vector2,
  Vector3,
  WebGLRenderer,
} from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import type { Object3D } from 'three';
import { MILLIMETERS_PER_UNIT, type AssemblyLayout, type AssemblyPart, type Point3 } from './assembly';
import { PartDragController, type DragPart, type PointerLike } from './partDrag';
import { PACK_BY_ID } from '../data/boardPacks';
import type { BoardPack } from '../data/boardPacks';
import { MODULE_BY_ID } from '../data/hardware';
import type { Diagnostic, TelemetryFrame } from '../types/telemetry';

interface SceneUpdate {
  frame: TelemetryFrame | null;
  diagnostics: Diagnostic[];
  selected: string;
  viewMode: 'assembly' | 'electrical' | 'pins';
}

interface PartRecord {
  group: Group;
  label: Sprite;
  name: string;
  moduleId: string | null;
  index: number;
  packId: string;
}

const S = 1 / MILLIMETERS_PER_UNIT;
const NORMAL = '#65d6c2';
const WARNING = '#e5b86b';
const CRITICAL = '#ef746c';
const WIRE_RADIUS = 0.012;

const BODY_COLORS: Record<BoardPack['category'], string> = {
  controller: '#205a53',
  driver: '#713b32',
  sensor: '#1d4941',
  communication: '#244d63',
  power: '#273331',
  actuator: '#5f6c69',
  chassis: '#1d4941',
};

function material(color: string, metalness = 0.1, roughness = 0.65): MeshStandardMaterial {
  return new MeshStandardMaterial({ color, metalness, roughness });
}

function box(
  parent: Group,
  size: [number, number, number],
  position: [number, number, number],
  surface: MeshStandardMaterial,
  radius = 0,
): Mesh {
  const geometry = radius > 0
    ? new RoundedBoxGeometry(size[0], size[1], size[2], 2, radius)
    : new BoxGeometry(...size);
  const mesh = new Mesh(geometry, surface);
  mesh.position.set(...position);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

function cylinder(
  parent: Group,
  radius: number,
  length: number,
  position: [number, number, number],
  surface: MeshStandardMaterial,
  segments = 24,
): Mesh {
  const mesh = new Mesh(new CylinderGeometry(radius, radius, length, segments), surface);
  mesh.position.set(...position);
  mesh.castShadow = true;
  parent.add(mesh);
  return mesh;
}

function labelTexture(text: string, fault: boolean, small: boolean): CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 128;
  const context = canvas.getContext('2d')!;
  const color = fault ? '#ef8a82' : NORMAL;
  context.fillStyle = 'rgba(17, 24, 23, 0.94)';
  context.strokeStyle = color;
  context.lineWidth = 3;
  context.beginPath();
  context.roundRect(3, 3, 506, 122, 18);
  context.fill();
  context.stroke();
  context.fillStyle = color;
  context.font = `600 ${small ? 42 : 40}px "Microsoft YaHei UI", sans-serif`;
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.fillText(text, 256, 66, 460);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return texture;
}

function makeLabel(text: string, small = false): Sprite {
  const sprite = new Sprite(new SpriteMaterial({
    map: labelTexture(text, false, small),
    transparent: true,
    depthTest: false,
    toneMapped: false,
  }));
  sprite.scale.set(small ? 1.1 : 1.35, small ? 0.28 : 0.34, 1);
  sprite.renderOrder = 10;
  sprite.userData.text = text;
  return sprite;
}

function updateLabel(sprite: Sprite, text: string, fault: boolean, small = false): void {
  if (sprite.userData.text === text && sprite.userData.fault === fault) return;
  const spriteMaterial = sprite.material as SpriteMaterial;
  spriteMaterial.map?.dispose();
  spriteMaterial.map = labelTexture(text, fault, small);
  spriteMaterial.needsUpdate = true;
  sprite.userData.text = text;
  sprite.userData.fault = fault;
}

/** 把装配坐标（mm）换算为场景坐标：底板顶面为 y = 0。 */
function scenePoint(point: { x: number; y: number; z: number }, plateThickness: number): [number, number, number] {
  return [point.x * S, (point.y - plateThickness) * S, point.z * S];
}

export class CarScene {
  private readonly renderer: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly camera = new PerspectiveCamera(38, 1, 0.1, 100);
  private readonly controls: OrbitControls;
  private readonly car = new Group();
  private readonly parts: PartRecord[] = [];
  private readonly pinGroups: Group[] = [];
  private readonly irLights: MeshStandardMaterial[] = [];
  private readonly wheels: Array<{ group: Group; direction: 1 | -1 }> = [];
  private readonly pinMaterial = material('#b9a86f', 0.75, 0.3);
  private readonly mcuLight = new MeshStandardMaterial({ color: NORMAL, emissive: NORMAL, emissiveIntensity: 2 });
  private readonly driverLight = new MeshStandardMaterial({ color: '#3f5c56', emissive: '#3f5c56', emissiveIntensity: 0.5 });
  private readonly leftMotorMaterial = material('#5f6c69', 0.55, 0.4);
  private readonly rightMotorMaterial = material('#5f6c69', 0.55, 0.4);
  private readonly wires = new Group();
  private readonly pinHighlight = new Mesh(new SphereGeometry(0.14, 18, 14), material('#e5b86b', 0.9, 0.15));
  private readonly raycaster = new Raycaster();
  private readonly pointer = new Vector2();
  private readonly ground = new Plane(new Vector3(0, 1, 0), 0);
  private readonly groundHit = new Vector3();
  private readonly dragController: PartDragController;
  private readonly observer: ResizeObserver;
  private readonly onSelect: (id: string) => void;
  private readonly onMovePart: (index: number, packId: string, x: number, z: number) => void;
  private plateThickness = 3;
  private extent = { width: 120, depth: 160 };
  private layout: AssemblyLayout | null = null;
  private powerLabel: Sprite | null = null;
  private animation = 0;
  private previousTime = performance.now();
  private leftSpeed = 0;
  private rightSpeed = 0;

  constructor(
    private readonly container: HTMLElement,
    onSelect: (id: string) => void,
    onMovePart: (index: number, packId: string, x: number, z: number) => void,
  ) {
    this.onSelect = onSelect;
    this.onMovePart = onMovePart;
    this.renderer = new WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
    this.renderer.shadowMap.enabled = true;
    this.renderer.setClearColor('#111817');
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.touchAction = 'none';
    container.appendChild(this.renderer.domElement);

    this.scene.background = new Color('#111817');
    this.scene.fog = new Fog('#111817', 13, 30);
    this.camera.position.set(4.9, 4.1, 5.6);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.minDistance = 3;
    this.controls.maxDistance = 18;
    this.controls.maxPolarAngle = Math.PI / 2.05;

    this.scene.add(new AmbientLight('#e7f1ed', 1.35));
    const key = new DirectionalLight('#e7f1ed', 2.5);
    key.position.set(5, 9, 5);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    this.scene.add(key);
    const rim = new DirectionalLight('#74a9b7', 0.8);
    rim.position.set(-4, 3, -5);
    this.scene.add(rim);
    const grid = new GridHelper(14, 28, '#35534c', '#263b37');
    this.scene.add(grid);

    this.scene.add(this.car);
    this.pinHighlight.visible = false;
    this.scene.add(this.pinHighlight);

    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(container);
    this.resize();

    this.dragController = new PartDragController({
      pick: (event) => {
        const record = this.pickPart(event);
        if (!record) return null;
        return {
          index: record.index,
          packId: record.packId,
          moduleId: record.moduleId,
          x: record.group.position.x / S,
          z: record.group.position.z / S,
        };
      },
      plane: (event) => this.planePoint(event),
      preview: (part, point) => this.previewDrag(part, point),
      commit: (part, point) => this.onMovePart(part.index, part.packId, point.x, point.z),
      select: (moduleId) => this.onSelect(moduleId),
      lockCamera: (locked) => {
        this.controls.enabled = !locked;
      },
      capture: (event) => {
        try {
          this.renderer.domElement.setPointerCapture(event.pointerId);
        } catch {
          // 合成的指针事件可能没有真实 pointerId，忽略即可。
        }
      },
      release: (event) => {
        if (this.renderer.domElement.hasPointerCapture(event.pointerId)) {
          this.renderer.domElement.releasePointerCapture(event.pointerId);
        }
      },
    });

    this.renderer.domElement.addEventListener('pointerdown', this.onPointerDown);
    this.renderer.domElement.addEventListener('pointermove', this.onPointerMove);
    this.renderer.domElement.addEventListener('pointerup', this.onPointerUp);
    this.renderer.domElement.addEventListener('pointercancel', this.onPointerCancel);
    this.animate();
  }

  /** 装配尺寸或位置改变时原地重建模型，保留当前视角。 */
  setLayout(layout: AssemblyLayout): void {
    const presetChanged = this.layout?.preset.id !== layout.preset.id;
    this.dragController.cancel();
    this.layout = layout;
    this.plateThickness = layout.plate.thickness;
    this.extent = { width: Math.max(layout.plate.width, 156), depth: layout.plate.depth };
    this.clearCar();
    this.buildLayout(layout);
    this.car.add(this.wires);
    if (presetChanged) this.fitCamera();
  }

  private clearCar(): void {
    for (const child of [...this.car.children]) {
      this.car.remove(child);
      this.disposeContent(child);
    }
    this.parts.length = 0;
    this.pinGroups.length = 0;
    this.irLights.length = 0;
    this.wheels.length = 0;
    this.powerLabel = null;
    this.wires.clear();
    this.car.position.y = 0;
  }

  /** 释放重建时产生的几何与材质，但保留跨重建复用的状态材质。 */
  private disposeContent(object: Object3D): void {
    const shared = new Set<unknown>([this.mcuLight, this.driverLight, this.pinMaterial, this.leftMotorMaterial, this.rightMotorMaterial]);
    object.traverse((child) => {
      if (child instanceof Mesh) {
        child.geometry.dispose();
        const materials = Array.isArray(child.material) ? child.material : [child.material];
        materials.forEach((item) => { if (!shared.has(item)) item.dispose(); });
      }
      if (child instanceof Sprite) {
        child.material.map?.dispose();
        child.material.dispose();
      }
    });
  }

  update({ frame, diagnostics, selected, viewMode }: SceneUpdate): void {
    this.leftSpeed = frame?.signals['motor.leftSpeed'] ?? 0;
    this.rightSpeed = frame?.signals['motor.rightSpeed'] ?? 0;
    this.wires.visible = viewMode !== 'assembly';
    for (const group of this.pinGroups) group.visible = viewMode === 'pins';
    this.pinMaterial.color.set(viewMode === 'pins' ? NORMAL : '#b9a86f');

    const dragging = this.dragController.dragging;
    for (const part of this.parts) {
      if (dragging && dragging.index === part.index && dragging.packId === part.packId) {
        part.label.visible = true;
        updateLabel(part.label, `${dragging.current.x} / ${dragging.current.z} mm`, false);
        continue;
      }
      if (!part.moduleId) {
        part.label.visible = false;
        continue;
      }
      const related = diagnostics.filter((item) => item.moduleId === part.moduleId);
      const active = selected === part.moduleId || related.length > 0;
      part.label.visible = active;
      if (active) updateLabel(part.label, part.name, related.some((item) => item.severity === 'critical'));
    }

    const mcuFault = diagnostics.some((item) => item.moduleId === 'mcu');
    this.mcuLight.color.set(mcuFault ? CRITICAL : selected === 'mcu' ? NORMAL : '#3f5c56');
    this.mcuLight.emissive.copy(this.mcuLight.color);
    const driverFault = diagnostics.find((item) => item.moduleId === 'motor-driver');
    this.driverLight.color.set(driverFault?.severity === 'critical' ? CRITICAL : driverFault ? WARNING : '#3f5c56');
    this.driverLight.emissive.copy(this.driverLight.color);

    for (let index = 0; index < this.irLights.length; index += 1) {
      const invalid = (frame?.signals[`sensor.ir${index + 1}`] ?? 0) < 0;
      this.irLights[index].color.set(invalid ? CRITICAL : NORMAL);
      this.irLights[index].emissive.copy(this.irLights[index].color);
      this.irLights[index].emissiveIntensity = invalid ? 3 : 0.7;
    }
    const stalled = (frame?.signals['motor.leftPwm'] ?? 0) > 45 && this.leftSpeed < 0.04;
    this.leftMotorMaterial.color.set(stalled ? '#753c38' : '#5f6c69');
    if (this.powerLabel) updateLabel(this.powerLabel, `${frame?.signals['power.voltage']?.toFixed(1) ?? '—'} V`, false, true);
  }

  /** 点亮引脚视图里选中的引脚；point 为装配 mm 坐标，null 表示取消。 */
  setFocusedPin(point: Point3 | null): void {
    if (!point) {
      this.pinHighlight.visible = false;
      return;
    }
    const [x, y, z] = scenePoint(point, this.plateThickness);
    this.pinHighlight.position.set(x, y + 0.1, z);
    this.pinHighlight.visible = true;
  }

  resetCamera(): void {    this.fitCamera();
  }

  /** 按装配外廓与画布比例自动取景，保证整车完整入镜。 */
  private fitCamera(): void {
    const radius = Math.hypot(this.extent.width / 2, this.extent.depth / 2) * S + 0.2;
    const verticalFov = (this.camera.fov * Math.PI) / 180;
    const horizontalFov = Math.atan(Math.tan(verticalFov / 2) * this.camera.aspect);
    const distance = Math.max(radius / Math.sin(verticalFov / 2), radius / Math.sin(horizontalFov)) * 1.24;
    const direction = new Vector3(0.52, 0.5, 0.7).normalize();
    this.controls.target.set(0, 0.3, 0);
    this.camera.position.copy(this.controls.target).add(direction.multiplyScalar(distance));
    this.controls.minDistance = distance * 0.35;
    this.controls.maxDistance = distance * 2.2;
    this.camera.updateProjectionMatrix();
    this.controls.update();
  }

  dispose(): void {
    cancelAnimationFrame(this.animation);
    this.observer.disconnect();
    this.controls.dispose();
    this.renderer.domElement.removeEventListener('pointerdown', this.onPointerDown);
    this.renderer.domElement.removeEventListener('pointermove', this.onPointerMove);
    this.renderer.domElement.removeEventListener('pointerup', this.onPointerUp);
    this.renderer.domElement.removeEventListener('pointercancel', this.onPointerCancel);
    this.scene.traverse((object) => {
      if (object instanceof Mesh) {
        object.geometry.dispose();
        const materials = Array.isArray(object.material) ? object.material : [object.material];
        materials.forEach((item) => item.dispose());
      }
      if (object instanceof Sprite) {
        object.material.map?.dispose();
        object.material.dispose();
      }
    });
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }

  private buildLayout(layout: AssemblyLayout): void {
    const chassis = PACK_BY_ID.get(layout.preset.plate.packId);
    box(
      this.car,
      [layout.plate.width * S, layout.plate.thickness * S, layout.plate.depth * S],
      [0, (-layout.plate.thickness / 2) * S, 0],
      material('#1d4941', 0.12, 0.55),
      0.035,
    );
    for (const hole of chassis?.mountingHoles ?? []) {
      cylinder(this.car, 0.028, 0.02, [hole.x * S, 0.004, hole.z * S], material('#0e1413', 0.2, 0.8), 14);
    }

    for (const part of layout.parts) this.buildPart(part);
    this.buildWheels(layout);
    this.buildWires(layout, this.plateThickness);

    // 让车轮底部落在网格平面上。
    const motor = layout.parts.find((part) => part.wheelPackId);
    const wheelPack = motor?.wheelPackId ? PACK_BY_ID.get(motor.wheelPackId) : undefined;
    if (motor && wheelPack) {
      const wheelRadius = (wheelPack.size.width / 2) * S;
      this.car.position.y = wheelRadius - (motor.center.y - layout.plate.thickness) * S;
    }
  }

  private buildPart(part: AssemblyPart): void {
    const pack = part.pack;
    const group = new Group();
    group.position.set(part.center.x * S, (part.center.y - this.plateThickness) * S, part.center.z * S);
    group.rotation.y = (part.rotation * Math.PI) / 180;
    if (part.moduleId) group.userData.moduleId = part.moduleId;
    this.car.add(group);

    const width = part.footprint.width * S;
    const depth = part.footprint.depth * S;
    const height = pack.size.height * S;

    if (pack.id === 'motor-ga25') {
      const body = cylinder(group, (pack.size.width / 2) * S, depth, [0, 0, 0], part.moduleId === 'motor-left' ? this.leftMotorMaterial : this.rightMotorMaterial, 24);
      body.rotation.z = Math.PI / 2;
      box(group, [depth * 0.32, height * 0.9, height * 0.9], [0, 0, 0], material('#8f9895', 0.6, 0.35));
      cylinder(group, 0.045, 0.22, [depth / 2 + 0.1, 0, 0], material('#b7c2bf', 0.8, 0.25), 12).rotation.z = Math.PI / 2;
    } else {
      box(group, [width, height, depth], [0, 0, 0], material(BODY_COLORS[pack.category], 0.1, 0.58), 0.02);
      this.decorate(group, part, width, height, depth);
    }

    const name = part.moduleId ? MODULE_BY_ID.get(part.moduleId)?.name ?? pack.name : pack.name;
    const label = makeLabel(name);
    label.position.set(0, height / 2 + 0.34, 0);
    label.visible = false;
    group.add(label);
    this.parts.push({ group, label, name, moduleId: part.moduleId, index: part.index, packId: pack.id });
  }

  private decorate(group: Group, part: AssemblyPart, width: number, height: number, depth: number): void {
    const pack = part.pack;
    const top = height / 2;
    if (pack.category === 'controller') {
      const chipSize = Math.min(width * 0.42, depth * 0.3);
      box(group, [chipSize, height * 0.32, chipSize * 0.62], [0, top + height * 0.14, 0], material('#17201f', 0.15, 0.5));
      const led = new Mesh(new SphereGeometry(0.045, 12, 12), this.mcuLight);
      led.position.set(width / 2 - 0.11, top + 0.03, depth / 2 - 0.08);
      group.add(led);
      const headers = new Group();
      group.add(headers);
      for (const pin of pack.pins) {
        const position = this.pinLocal(pack, pin.side, pin.offset);
        box(headers, [0.04, 0.045, 0.04], [position.x, top + 0.02, position.z], this.pinMaterial);
      }
      this.pinGroups.push(headers);
    } else if (pack.category === 'driver') {
      box(group, [width * 0.42, height * 0.3, depth * 0.5], [0, top + height * 0.1, 0], material('#1a201f'));
      box(group, [0.1, height * 0.16, 0.14], [width * 0.32, top + 0.01, -depth * 0.1], this.driverLight);
    } else if (pack.category === 'communication') {
      box(group, [width * 0.55, height * 0.35, depth * 0.45], [0, top + height * 0.12, 0], material('#a7b0aa', 0.6, 0.38));
      const traceMaterial = new MeshBasicMaterial({ color: '#c5a75e' });
      for (const [x, z, traceWidth, traceDepth] of [[-width * 0.24, depth * 0.28, 0.012, depth * 0.18], [width * 0.24, depth * 0.28, 0.012, depth * 0.18], [0, depth * 0.34, width * 0.42, 0.012]]) {
        const trace = new Mesh(new BoxGeometry(traceWidth, 0.008, traceDepth), traceMaterial);
        trace.position.set(x, top + 0.005, z);
        group.add(trace);
      }
    } else if (pack.category === 'power' && pack.id === 'battery-3s') {
      const stripe = new Mesh(new PlaneGeometry(0.05, depth * 0.82), new MeshBasicMaterial({ color: NORMAL, side: 2 }));
      stripe.rotation.x = -Math.PI / 2;
      stripe.position.set(-width * 0.26, top + 0.002, 0);
      group.add(stripe);
      const label = makeLabel('— V', true);
      label.position.set(0, height / 2 + 0.02, depth / 2 + 0.12);
      group.add(label);
      this.powerLabel = label;
    } else if (part.moduleId === 'ir-array') {
      const sensorWidth = Math.min(width * 0.16, 0.42);
      for (let index = 0; index < 5; index += 1) {
        const x = -width * 0.36 + index * (width * 0.72) / 4;
        box(group, [sensorWidth, height * 0.5, depth * 0.55], [x, -height * 0.2, -depth * 0.12], material('#18201f'));
        const light = new MeshStandardMaterial({ color: NORMAL, emissive: NORMAL, emissiveIntensity: 0.7 });
        this.irLights.push(light);
        const led = new Mesh(new SphereGeometry(0.04, 12, 12), light);
        led.position.set(x, -height * 0.48, -depth * 0.2);
        group.add(led);
      }
    }
  }

  private pinLocal(pack: BoardPack, side: string, offset: number): { x: number; z: number } {
    const halfWidth = (pack.size.width / 2) * S;
    const halfDepth = (pack.size.depth / 2) * S;
    switch (side) {
      case 'left':
        return { x: -halfWidth + 0.03, z: offset * S };
      case 'right':
        return { x: halfWidth - 0.03, z: offset * S };
      case 'front':
        return { x: offset * S, z: -halfDepth + 0.03 };
      case 'back':
        return { x: offset * S, z: halfDepth - 0.03 };
      default:
        return { x: offset * S, z: 0 };
    }
  }

  private buildWheels(layout: AssemblyLayout): void {
    for (const motor of layout.parts.filter((part) => part.wheelPackId)) {
      const wheelPack = PACK_BY_ID.get(motor.wheelPackId!);
      if (!wheelPack) continue;
      const radius = (wheelPack.size.width / 2) * S;
      const thickness = wheelPack.size.height * S;
      const direction = motor.center.x >= 0 ? 1 : -1;
      const edge = direction > 0 ? motor.bounds.maxX : motor.bounds.minX;
      const centerX = (edge + direction * (wheelPack.size.height / 2)) * S;
      const centerY = (motor.center.y - this.plateThickness) * S;
      const holder = new Group();
      holder.position.set(centerX, centerY, motor.center.z * S);
      holder.rotation.z = Math.PI / 2;
      const wheel = new Group();
      holder.add(wheel);
      cylinder(wheel, radius, thickness, [0, 0, 0], material('#17201f', 0.05, 0.82), 32);
      cylinder(wheel, radius * 0.55, thickness * 1.02, [0, 0, 0], material('#71817e', 0.65, 0.35), 20);
      for (const angle of [0, Math.PI / 2]) {
        const spoke = box(wheel, [0.05, thickness * 0.7, radius * 1.5], [0, 0, 0], material('#b7c2bf', 0.7, 0.3));
        spoke.rotation.y = angle;
      }
      // 麦轮的 45° 辊子：用交错倾斜的小圆柱近似，左右轮镜像才能看出装反。
      if (wheelPack.id.includes('mecanum')) {
        const rollerCount = 8;
        for (let index = 0; index < rollerCount; index += 1) {
          const angle = (index / rollerCount) * Math.PI * 2;
          const tilt = index % 2 === 0 ? Math.PI / 4 : -Math.PI / 4;
          const roller = cylinder(
            wheel,
            radius * 0.22,
            thickness * 0.9,
            [Math.cos(angle) * radius * 0.78, 0, Math.sin(angle) * radius * 0.78],
            material('#c8d2cf', 0.45, 0.35),
            10,
          );
          roller.rotation.y = angle + tilt * direction;
        }
      }
      this.car.add(holder);
      this.wheels.push({ group: wheel, direction });
    }
  }

  private buildWires(layout: AssemblyLayout, plateThickness: number): void {
    for (const wire of layout.wires) {
      const start = new Vector3(...scenePoint(wire.from, plateThickness));
      const end = new Vector3(...scenePoint(wire.to, plateThickness));
      const direction = end.clone().sub(start);
      const surface = material(wire.connection.color, 0.1, 0.5);
      const segment = new Mesh(new CylinderGeometry(WIRE_RADIUS, WIRE_RADIUS, direction.length(), 8), surface);
      segment.position.copy(start).add(end).multiplyScalar(0.5);
      segment.quaternion.setFromUnitVectors(new Vector3(0, 1, 0), direction.clone().normalize());
      this.wires.add(segment);
    }
    this.wires.visible = false;
  }

  private resize(): void {
    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height, false);
  }

  private animate = (): void => {
    const now = performance.now();
    const delta = Math.min((now - this.previousTime) / 1000, 0.1);
    this.previousTime = now;
    for (const wheel of this.wheels) {
      wheel.group.rotation.y += (wheel.direction > 0 ? this.rightSpeed : this.leftSpeed) * delta * 4;
    }
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
    this.animation = requestAnimationFrame(this.animate);
  };

  /** 屏幕坐标 → 射线 → 底板顶面所在水平面的交点（mm）；同时刷新射线状态。 */
  private planePoint(event: PointerLike): { x: number; z: number } | null {
    const bounds = this.renderer.domElement.getBoundingClientRect();
    if (bounds.width === 0 || bounds.height === 0) return null;
    this.pointer.set(
      ((event.clientX - bounds.left) / bounds.width) * 2 - 1,
      -((event.clientY - bounds.top) / bounds.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(this.pointer, this.camera);
    this.ground.constant = -this.car.position.y;
    if (!this.raycaster.ray.intersectPlane(this.ground, this.groundHit)) return null;
    return { x: this.groundHit.x / S, z: this.groundHit.z / S };
  }

  /** 命中部件时返回对应记录，点击选中与拖拽共用。 */
  private pickPart(event: PointerLike): PartRecord | null {
    if (!this.planePoint(event)) return null;
    for (const hit of this.raycaster.intersectObject(this.car, true)) {
      let object: Object3D | null = hit.object;
      while (object) {
        const found = this.parts.find((part) => part.group === object);
        if (found) return found;
        object = object.parent;
      }
    }
    return null;
  }

  /** 拖动中的视觉反馈：只移动模型和标签，松手才写状态。 */
  private previewDrag(part: DragPart, point: { x: number; z: number }): void {
    const record = this.parts.find((item) => item.index === part.index && item.packId === part.packId);
    if (!record) return;
    record.group.position.x = point.x * S;
    record.group.position.z = point.z * S;
    record.label.visible = true;
    updateLabel(record.label, `${point.x} / ${point.z} mm`, false);
  }

  private onPointerDown = (event: PointerEvent): void => {
    this.dragController.pointerDown(event);
  };

  private onPointerMove = (event: PointerEvent): void => {
    this.dragController.pointerMove(event);
  };

  private onPointerCancel = (): void => {
    this.dragController.cancel();
  };

  private onPointerUp = (event: PointerEvent): void => {
    // 空白处的点击不会选中任何部件；部件上的点击由控制器转成选中。
    this.dragController.pointerUp(event);
  };
}
