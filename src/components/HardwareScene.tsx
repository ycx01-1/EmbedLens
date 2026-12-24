import { useCallback, useEffect, useRef, useState } from 'react';
import { CarScene } from '../lib/CarScene';
import { MODULE_BY_ID, SCENARIOS } from '../data/hardware';
import { telemetryEngine } from '../lib/TelemetryEngine';
import { placementKey } from '../lib/packOverrides';
import { useAssemblyLayout } from '../store/useLayout';
import { pinPosition } from '../lib/assembly';
import { usePackOverrides } from '../store/usePackOverrides';
import { useTelemetry } from '../store/useTelemetry';
import { useWorkbench } from '../store/useWorkbench';
import { Box, Cube, Lightning, NavigationArrow } from './icons';

export function HardwareScene() {
  const containerRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<CarScene | null>(null);
  const [resetToken, setResetToken] = useState(0);
  const { frame, diagnostics, connection } = useTelemetry();
  const { selectedModuleId, setSelectedModule, scenario, setScenario, viewMode, setViewMode, focusedPin } = useWorkbench();
  const selected = MODULE_BY_ID.get(selectedModuleId);
  const layout = useAssemblyLayout();

  /** 拖动部件后写入位置覆盖；与输入框编辑走同一条状态通道。 */
  const movePart = useCallback((index: number, packId: string, x: number, z: number) => {
    const { presetId } = useWorkbench.getState();
    usePackOverrides.getState().setPlacement(placementKey(presetId, index, packId), { x, z });
  }, []);

  useEffect(() => {
    if (!containerRef.current) return;
    const scene = new CarScene(containerRef.current, setSelectedModule, movePart);
    sceneRef.current = scene;
    return () => {
      sceneRef.current = null;
      scene.dispose();
    };
  }, [setSelectedModule, movePart]);

  useEffect(() => {
    sceneRef.current?.setLayout(layout);
  }, [layout]);

  useEffect(() => {
    sceneRef.current?.setFocusedPin(focusedPin ? pinPosition(layout, focusedPin.packId, focusedPin.pinId) : null);
  }, [focusedPin, layout]);

  useEffect(() => {
    sceneRef.current?.update({ frame, diagnostics, selected: selectedModuleId, viewMode });
  }, [frame, diagnostics, selectedModuleId, viewMode]);

  useEffect(() => {
    sceneRef.current?.resetCamera();
  }, [resetToken]);

  return (
    <section className="scene-panel" aria-label="三维硬件数字样机">
      <header className="scene-toolbar">
        <div>
          <span className="eyebrow">DIGITAL TWIN / {layout.stats.parts.toString().padStart(2, '0')}</span>
          <strong>
            {selected?.name ?? layout.preset.name}
            <span>{selected?.model ?? `${layout.plate.width} × ${layout.plate.depth} mm · ${layout.stats.wires} 条接线`}</span>
          </strong>
        </div>
        <div className="segmented-control" aria-label="三维视图模式">
          <button className={viewMode === 'assembly' ? 'active' : ''} onClick={() => setViewMode('assembly')} title="装配视图"><Cube size={16} /><span>装配</span></button>
          <button className={viewMode === 'electrical' ? 'active' : ''} onClick={() => setViewMode('electrical')} title="电气连接视图"><Lightning size={16} /><span>电气</span></button>
          <button className={viewMode === 'pins' ? 'active' : ''} onClick={() => setViewMode('pins')} title="引脚视图"><NavigationArrow size={16} /><span>引脚</span></button>
        </div>
      </header>
      <div className="scene-canvas" ref={containerRef} role="img" aria-label={`可旋转缩放的 ${layout.preset.name} 三维模型`} />
      <div className="scene-bottom-bar">
        <div className="scene-legend"><span><i className="status-dot ok" />实测正常</span><span><i className="status-dot warning" />需要关注</span><span><i className="status-dot critical" />规则异常</span></div>
        <button className="text-button" onClick={() => setResetToken((value) => value + 1)}><Box size={15} />重置视角</button>
      </div>
      {connection.kind === 'simulation' && connection.state === 'connected' && (
        <div className="scenario-control">
          <label htmlFor="fault-scenario">故障注入</label>
          <select
            id="fault-scenario"
            value={scenario}
            onChange={(event) => {
              const value = event.target.value as typeof scenario;
              setScenario(value);
              telemetryEngine.setScenario(value);
            }}
          >
            {SCENARIOS.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
          <span>{SCENARIOS.find((item) => item.id === scenario)?.description}</span>
        </div>
      )}
      <div className="scene-help">拖动部件移动（显示 mm 坐标）· 空白处拖动旋转 · 滚轮缩放 · 点击查看</div>
    </section>
  );
}
