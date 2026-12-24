import { useState } from 'react';
import { CheckCircle, Chip, CircuitBoard, Cube, ListBullets, Warning, XCircle } from './icons';
import { ASSEMBLY_PRESETS, BOARD_PACKS, PACK_BY_ID } from '../data/boardPacks';
import { HARDWARE_MODULES } from '../data/hardware';
import { findFreeSpot, type AssemblyPart } from '../lib/assembly';
import { buildBom, buildDrillTemplate, formatBomCsv, formatDrillCsv } from '../lib/bom';
import { buildDrillSvg } from '../lib/drillSvg';
import { printDrillSheet } from '../lib/drillPrint';
import { formatNetlist, parseNetlist } from '../lib/netlist';
import { parseKiCadNetlist } from '../lib/kicad';
import { downloadText } from '../lib/download';
import { countPackOverrides, placementKey } from '../lib/packOverrides';
import { useAssemblyLayout, usePinPlan } from '../store/useLayout';
import { usePackOverrides } from '../store/usePackOverrides';
import { useTelemetry } from '../store/useTelemetry';
import { useWorkbench } from '../store/useWorkbench';

const SOURCE_LABEL: Record<string, string> = {
  datasheet: '厂商图纸',
  typical: '常见实测',
  measured: '本机实测',
};

const AXES: Array<{ key: 'width' | 'depth' | 'height'; label: string }> = [
  { key: 'width', label: '宽 x' },
  { key: 'depth', label: '深 z' },
  { key: 'height', label: '高 y' },
];

function PackRow({ part, presetId, onSelect }: { part: AssemblyPart; presetId: string; onSelect: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const {
    packs, placements, setPackSize, setPackSource, clearPackSource, setPlacement, resetPack, resetPlacement, removePlacement,
  } = usePackOverrides();
  const key = placementKey(presetId, part.index, part.pack.id);
  const measured = part.pack.dimensionSource === 'measured';
  const hasPackOverride = Boolean(packs[part.pack.id]);
  const hasPlacementOverride = Boolean(placements[key]);

  return (
    <div className={`pack-row ${open ? 'open' : ''}`}>
      <button className="pack-main" onClick={() => setOpen((value) => !value)} aria-expanded={open}>
        <span className={`pack-icon ${part.pack.category}`}><Cube size={16} /></span>
        <span className="pack-copy">
          <strong>{part.pack.name}</strong>
          <small>{part.pack.model}</small>
          <span>
            {part.footprint.width} × {part.footprint.depth} × {part.pack.size.height} mm · x {part.center.x} / z {part.center.z}
          </span>
        </span>
        <span className={`pack-source ${part.pack.dimensionSource}`}>{SOURCE_LABEL[part.pack.dimensionSource]}</span>
      </button>

      {open && (
        <div className="pack-editor">
          <div className="editor-grid">
            {AXES.map((axis) => (
              <label key={axis.key}>
                <span>{axis.label}</span>
                <input
                  type="number"
                  step="0.5"
                  min="4"
                  max="400"
                  value={part.pack.size[axis.key]}
                  onChange={(event) => setPackSize(part.pack.id, axis.key, Number(event.target.value), part.pack.size[axis.key])}
                />
              </label>
            ))}
            <label>
              <span>位置 x</span>
              <input
                type="number"
                step="1"
                value={part.center.x}
                onChange={(event) => setPlacement(key, { x: Number(event.target.value) })}
              />
            </label>
            <label>
              <span>位置 z</span>
              <input
                type="number"
                step="1"
                value={part.center.z}
                onChange={(event) => setPlacement(key, { z: Number(event.target.value) })}
              />
            </label>
            <label>
              <span>旋转</span>
              <select
                value={part.rotation}
                onChange={(event) => setPlacement(key, { rotation: Number(event.target.value) as 0 | 90 | 180 | 270 })}
              >
                {[0, 90, 180, 270].map((angle) => <option key={angle} value={angle}>{angle}°</option>)}
              </select>
            </label>
          </div>
          <div className="editor-actions">
            <button onClick={() => (measured ? clearPackSource(part.pack.id) : setPackSource(part.pack.id, 'measured'))}>
              {measured ? '取消实测标记' : '标记为本机实测'}
            </button>
            {hasPackOverride && <button onClick={() => resetPack(part.pack.id)}>恢复尺寸</button>}
            {hasPlacementOverride && <button onClick={() => resetPlacement(key)}>恢复位置</button>}
            <button className="danger" onClick={() => removePlacement(presetId, part.index)}>从装配中移除</button>
            <button onClick={() => setOpen(false)}>收起</button>
          </div>
          <p className="editor-hint">卡尺量出实际外形后填入，三维模型与几何/电气校验会立即按新尺寸重算。尺寸单位 mm，位置相对底板中心；也可以直接在三维视图里拖动部件，松手即写入坐标。</p>
        </div>
      )}

      {part.moduleId && (
        <button className="pack-focus" onClick={() => onSelect(part.moduleId!)}>在三维视图中定位</button>
      )}
    </div>
  );
}

function WiringSection({ presetId }: { presetId: string }) {
  const layout = useAssemblyLayout();
  const { connections, setConnections, resetConnections } = usePackOverrides();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [issues, setIssues] = useState<string[]>([]);
  const custom = Boolean(connections[presetId]);
  const list = layout.preset.connections;

  const apply = () => {
    // 以 “(” 开头按 KiCad .net 处理，否则按 JSON 接线表处理。
    if (text.trim().startsWith('(')) {
      const result = parseKiCadNetlist(text);
      if (result.connections.length === 0) {
        setIssues(result.issues.length > 0 ? result.issues : ['KiCad 网络表里没有可导入的两端网络']);
        return;
      }
      setIssues(result.issues);
      setConnections(presetId, result.connections);
      setText('');
      if (result.issues.length === 0) setOpen(false);
      return;
    }
    const result = parseNetlist(text);
    if (result.issues.length > 0) {
      setIssues(result.issues);
      return;
    }
    setIssues([]);
    setConnections(presetId, result.connections);
    setText('');
    setOpen(false);
  };

  const download = () => {
    downloadText(`embedlens-netlist-${presetId}.json`, formatNetlist(list), 'application/json;charset=utf-8');
  };

  return (
    <div className="assembly-section">
      <div className="list-caption">
        <span>接线表 {list.length} 条{custom ? ' · 自定义' : ''}</span>
        <span className="wiring-actions">
          <button onClick={() => setOpen((value) => !value)}>{open ? '收起' : '导入'}</button>
          <button onClick={download}>导出</button>
          {custom && <button onClick={() => { resetConnections(presetId); setIssues([]); }}>恢复默认</button>}
        </span>
      </div>

      {open && (
        <div className="wiring-form">
          <textarea
            value={text}
            spellCheck={false}
            placeholder={'[{"net":"NET_IR_1","from":{"packId":"bluepill","pin":"PA0"},"to":{"packId":"ir5-tcrt5000","pin":"OUT1"},"kind":"analog","mode":"ADC1_IN0","signal":"sensor.ir1"}]'}
            onChange={(event) => setText(event.target.value)}
          />
          <div className="wiring-form-actions">
            <button onClick={apply} disabled={text.trim().length === 0}>应用接线表</button>
            <button onClick={() => { setText(''); setIssues([]); }}>清空</button>
          </div>
          {issues.length > 0 && (
            <ul className="wiring-issues" role="alert">
              {issues.map((issue) => <li key={issue}>{issue}</li>)}
            </ul>
          )}
          <p className="editor-hint">支持 JSON 数组或 {"{ connections: [...] }"}；也可以直接粘贴 KiCad 导出的 .net（S 表达式）。KiCad 里只自动导入两端网络，GND / 5V 这类多节点网络会列出来由你手动补；两端写清 packId 与 pin，可选 mode / signal / kind。应用后三维走线、校验与引脚计划同步更新。</p>
        </div>
      )}

      {list.map((connection) => (
        <div className="wiring-row" key={connection.id}>
          <span>
            <strong>{connection.net}</strong>
            <small>{connection.from.packId}.{connection.from.pin} → {connection.to.packId}.{connection.to.pin}</small>
          </span>
          <span>
            <b>{connection.mode ?? '—'}</b>
            <small>{connection.kind}</small>
          </span>
        </div>
      ))}
    </div>
  );
}

function AssemblyPanel() {
  const { presetId, setPresetId, setSelectedModule } = useWorkbench();
  const { packs, placements, placementLists, resetAll, addPlacement, resetPlacements, undo, redo, past, future } = usePackOverrides();
  const layout = useAssemblyLayout();
  const preset = layout.preset;
  const overrideCount = countPackOverrides({ packs, placements });
  const bom = buildBom(layout);
  const holes = buildDrillTemplate(layout);
  const [pendingPack, setPendingPack] = useState('');
  const customList = Boolean(placementLists[presetId]);

  const addPart = () => {
    const pack = PACK_BY_ID.get(pendingPack);
    if (!pack) return;
    const spot = findFreeSpot(layout, pack);
    addPlacement(presetId, { packId: pack.id, x: spot.x, z: spot.z });
    setPendingPack('');
  };

  return (
    <div className="assembly-panel">
      <label className="assembly-preset">
        <span>装配方案</span>
        <select value={presetId} onChange={(event) => setPresetId(event.target.value)}>
          {ASSEMBLY_PRESETS.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
        <small>{preset.description}</small>
      </label>

      <div className="assembly-stats">
        <span><b>{layout.plate.width} × {layout.plate.depth}</b><small>底板 mm</small></span>
        <span><b>{layout.stats.parts}</b><small>部件</small></span>
        <span><b>{layout.stats.wires}</b><small>接线</small></span>
        <span className={layout.stats.critical > 0 ? 'bad' : layout.stats.warning > 0 ? 'warn' : 'ok'}>
          <b>{layout.stats.critical > 0 ? layout.stats.critical : layout.stats.warning > 0 ? layout.stats.warning : '通过'}</b>
          <small>{layout.stats.critical > 0 ? '阻断问题' : layout.stats.warning > 0 ? '待确认' : '尺寸与接线'}</small>
        </span>
      </div>

      <div className="assembly-history">
        <button onClick={undo} disabled={past.length === 0}>撤销</button>
        <button onClick={redo} disabled={future.length === 0}>重做</button>
        <span>{past.length > 0 ? `可撤销 ${past.length} 步 · Ctrl+Z` : '尚无可撤销的装配修改'}</span>
      </div>

      <div className="assembly-export">
        <button
          onClick={() => downloadText(
            `embedlens-bom-${presetId}.csv`,
            `\uFEFF${formatBomCsv(bom)}`,
            'text/csv;charset=utf-8',
          )}
        >
          导出物料清单
        </button>
        <button
          onClick={() => downloadText(
            `embedlens-drill-${presetId}.csv`,
            `\uFEFF${formatDrillCsv(holes)}`,
            'text/csv;charset=utf-8',
          )}
        >
          导出钻孔模板
        </button>
        <button
          onClick={() => downloadText(
            `embedlens-drill-${presetId}.svg`,
            buildDrillSvg(layout),
            'image/svg+xml;charset=utf-8',
          )}
        >
          导出钻孔图 SVG
        </button>
        <button onClick={() => { if (!printDrillSheet(layout)) window.alert('打印窗口被浏览器拦截，请允许弹窗后重试。'); }}>
          打印 1:1 / 存 PDF
        </button>
        <span>{bom.length} 种物料 · {holes.length} 个孔位</span>
      </div>

      <div className="assembly-section">
        <div className="list-caption"><span>几何与电气校验</span><span>{layout.issues.length} 条</span></div>
        {layout.issues.length === 0 ? (
          <div className="assembly-clean">
            <CheckCircle size={16} weight="fill" />
            <span>所有部件在底板内、互不重叠，接线引脚与供电范围一致。</span>
          </div>
        ) : layout.issues.map((issue) => (
          <details className={`assembly-issue ${issue.severity}`} key={issue.id}>
            <summary>
              {issue.severity === 'critical' ? <XCircle size={15} weight="fill" /> : issue.severity === 'warning' ? <Warning size={15} weight="fill" /> : <Warning size={15} />}
              <span>{issue.title}</span>
              <small>{issue.ruleId}</small>
            </summary>
            <div>
              <p>{issue.summary}</p>
              <strong>证据</strong>
              <ul>{issue.evidence.map((item) => <li key={item}>{item}</li>)}</ul>
              <strong>处理建议</strong>
              <ol>{issue.nextSteps.map((item) => <li key={item}>{item}</li>)}</ol>
            </div>
          </details>
        ))}
      </div>

      <WiringSection presetId={presetId} />

      <div className="assembly-section">
        <div className="list-caption">
          <span>装配清单 {layout.parts.length} 件{customList ? ' · 已增删' : ''}</span>
          <span className="wiring-actions">
            {customList && <button onClick={() => resetPlacements(presetId)}>恢复默认清单</button>}
            <span>点击展开编辑</span>
          </span>
        </div>
        {overrideCount > 0 && (
          <div className="override-note">
            <span>已按本机实测修改 {overrideCount} 项</span>
            <button onClick={resetAll}>全部恢复</button>
          </div>
        )}
        <div className="assembly-add">
          <select value={pendingPack} onChange={(event) => setPendingPack(event.target.value)} aria-label="选择要加入装配的部件">
            <option value="">选择模型库中的部件…</option>
            {BOARD_PACKS.map((pack) => (
              <option key={pack.id} value={pack.id}>{pack.name} · {pack.model}</option>
            ))}
          </select>
          <button onClick={addPart} disabled={pendingPack === ''}>加入装配</button>
        </div>
        {layout.parts.map((part) => (
          <PackRow key={part.key} part={part} presetId={presetId} onSelect={setSelectedModule} />
        ))}
      </div>

      <div className="library-note">
        <strong>模型库共 {BOARD_PACKS.length} 种板卡</strong>
        <p>板卡包保存尺寸、排针位置与供电范围，三维模型和校验规则共用同一份数据。展开任意部件填入实测尺寸并标记“本机实测”，模型与校验会立即对齐手上的实物。</p>
      </div>
    </div>
  );
}

export function LeftPanel() {
  const { frame, diagnostics } = useTelemetry();
  const { selectedModuleId, setSelectedModule, leftTab, setLeftTab, setFocusedPin } = useWorkbench();
  const layout = useAssemblyLayout();
  const pinPlan = usePinPlan(layout);
  const missingPins = pinPlan.filter((pin) => pin.expectedMode && !frame?.pins.some((sample) => sample.id === pin.id)).length;

  return (
    <aside className="side-panel left-panel" aria-label="模块与引脚">
      <header className="panel-tabs" aria-label="硬件视图">
        <button className={leftTab === 'modules' ? 'active' : ''} onClick={() => setLeftTab('modules')}><CircuitBoard size={16} />模块 <span>{HARDWARE_MODULES.length}</span></button>
        <button className={leftTab === 'pins' ? 'active' : ''} onClick={() => setLeftTab('pins')}><ListBullets size={16} />引脚 <span>{pinPlan.length}</span></button>
        <button className={leftTab === 'assembly' ? 'active' : ''} onClick={() => setLeftTab('assembly')}><Cube size={16} />装配 <span>{BOARD_PACKS.length}</span></button>
      </header>

      {leftTab === 'assembly' ? <AssemblyPanel /> : leftTab === 'modules' ? (
        <div className="module-list">
          <div className="list-caption"><span>当前装配</span><span>参数化模型库</span></div>
          {HARDWARE_MODULES.map((module) => {
            const related = diagnostics.filter((item) => item.moduleId === module.id);
            const severity = related.some((item) => item.severity === 'critical') ? 'critical' : related.length > 0 ? 'warning' : 'ok';
            return (
              <button
                key={module.id}
                className={`module-row ${selectedModuleId === module.id ? 'selected' : ''}`}
                onClick={() => setSelectedModule(module.id)}
              >
                <span className={`module-icon ${module.kind}`}><Chip size={18} weight={module.kind === 'controller' ? 'fill' : 'regular'} /></span>
                <span className="module-copy">
                  <strong>{module.name}</strong>
                  <small>{module.model}</small>
                  <span className="module-metrics">
                    {module.metrics.map((metric) => {
                      const value = frame?.signals[metric.signal];
                      return <span key={metric.signal}>{metric.label} <b>{value === undefined ? '—' : value.toFixed(metric.precision ?? 2)} {metric.unit}</b></span>;
                    })}
                  </span>
                </span>
                <i className={`status-dot ${severity}`} title={severity === 'ok' ? '当前规则未发现异常' : `${related.length} 条活动诊断`} />
              </button>
            );
          })}
          <div className="library-note">
            <strong>模型与实物如何对齐</strong>
            <p>当前模型由尺寸、部件位置和引脚映射参数生成。后续可导入 Circuit JSON / KiCad，或添加经卡尺测量的 GLB 模型。</p>
          </div>
        </div>
      ) : (
        <div className="pin-list">
          <div className="pin-list-head"><span>{layout.preset.name} · 引脚 / 功能</span><span>当前模式</span></div>
          {pinPlan.map((pin) => {
            const sample = frame?.pins.find((item) => item.id === pin.id);
            const mismatch = sample !== undefined && pin.expectedMode !== null && sample.mode !== pin.expectedMode;
            const missing = sample === undefined && pin.expectedMode !== null;
            return (
              <button
                key={`${pin.id}-${pin.connectionId}`}
                className={`pin-row ${mismatch ? 'mismatch' : missing ? 'unreported' : ''}`}
                onClick={() => {
                  setSelectedModule(pin.moduleId);
                  setFocusedPin({ packId: pin.controllerPackId, pinId: pin.id });
                }}
              >
                <span><strong>{pin.id}</strong><small>{pin.moduleName} · {pin.function}</small></span>
                <span><b>{sample?.mode ?? (missing ? '未上报' : '等待数据')}</b><small>{pin.net}{pin.expectedMode ? ` · 期望 ${pin.expectedMode}` : ''}</small></span>
              </button>
            );
          })}
          <div className="pin-legend">
            <span><i className="status-dot ok" />符合预期</span>
            <span><i className="status-dot warning" />{missingPins} 路未上报</span>
            <span><i className="status-dot critical" />配置冲突</span>
          </div>
        </div>
      )}
    </aside>
  );
}
