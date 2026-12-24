import { useEffect, useState } from 'react';
import { ArrowRight, CheckCircle, ClockCounterClockwise, DownloadSimple, FirstAid, Lightning, SlidersHorizontal, Warning, XCircle } from './icons';
import { DEFAULT_PARAMETERS, PARAMETER_DEFINITIONS } from '../data/hardware';
import { telemetryEngine } from '../lib/TelemetryEngine';
import { downloadText } from '../lib/download';
import { buildDiagnosticReport } from '../lib/report';
import { useAssemblyLayout } from '../store/useLayout';
import { useTelemetry } from '../store/useTelemetry';
import { useWorkbench } from '../store/useWorkbench';
import { WEB_DEMO } from '../lib/webDemo';
import { FlashPanel } from './FlashPanel';
import { RecordPanel } from './RecordPanel';

function ParametersPanel() {
  const { frame, pendingParameters, commit } = useTelemetry();
  const [values, setValues] = useState<Record<string, number>>({ ...DEFAULT_PARAMETERS });
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!dirty && frame && Object.keys(frame.parameters).length > 0) setValues({ ...DEFAULT_PARAMETERS, ...frame.parameters });
  }, [dirty, frame]);

  const apply = async () => {
    setError('');
    try {
      await telemetryEngine.writeParameters(values);
      setDirty(false);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  };

  const commitToFlash = async () => {
    setError('');
    try {
      await telemetryEngine.commitParameters();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  };

  return (
    <div className="parameters-panel">
      <div className="parameter-intro">
        <strong>安全参数通道</strong>
        <p>主机先限幅，设备端仍必须二次校验。只有设备遥测回显一致，才显示“已生效”。</p>
      </div>
      {PARAMETER_DEFINITIONS.map((parameter) => (
        <div className="parameter-field" key={parameter.key}>
          <div className="parameter-label">
            <label htmlFor={`parameter-${parameter.key}`}>{parameter.label}</label>
            <span className="number-input"><input
              id={`parameter-${parameter.key}`}
              type="number"
              min={parameter.min}
              max={parameter.max}
              step={parameter.step}
              value={values[parameter.key]}
              onChange={(event) => {
                setValues((current) => ({ ...current, [parameter.key]: Number(event.target.value) }));
                setDirty(true);
              }}
            /><small>{parameter.unit}</small></span>
          </div>
          <input
            aria-label={`${parameter.label}滑块`}
            type="range"
            min={parameter.min}
            max={parameter.max}
            step={parameter.step}
            value={values[parameter.key]}
            onChange={(event) => {
              setValues((current) => ({ ...current, [parameter.key]: Number(event.target.value) }));
              setDirty(true);
            }}
          />
          <div className="parameter-range"><span>{parameter.min}</span><p>{parameter.description}</p><span>{parameter.max} {parameter.unit}</span></div>
        </div>
      ))}
      {error && <div className="inline-error" role="alert">{error}</div>}
      <button className="primary-button apply-button" disabled={!dirty || pendingParameters} onClick={apply}>
        {pendingParameters ? '等待设备回显' : dirty ? '应用参数到设备' : '参数已与设备同步'}
      </button>
      <div className="commit-block">
        <button className="secondary-button" disabled={commit.state === 'pending'} onClick={commitToFlash}>
          {commit.state === 'pending' ? '正在写入设备 Flash' : '保存到设备 Flash'}
        </button>
        {commit.state !== 'idle' && (
          <p className={`commit-note ${commit.state}`} role="status">
            {commit.state === 'saved' ? '已保存：' : commit.state === 'pending' ? '写入中：' : '未保存：'}
            {commit.detail}
          </p>
        )}
      </div>
      <p className="safety-note">保存到 Flash 后断电重启仍保留，适合现场标定；改回参数只需重新写入一次。</p>
      <p className="safety-note">运动设备请先架空驱动轮。无线控制失效时，安全停车必须由设备端独立完成。</p>
    </div>
  );
}

export function RightPanel() {
  const { diagnostics, frame } = useTelemetry();
  const { rightTab, setRightTab, setSelectedModule, presetId, bridgeUrl, scenario } = useWorkbench();
  const layout = useAssemblyLayout();
  const criticalCount = diagnostics.filter((item) => item.severity === 'critical').length;

  const exportReport = () => {
    const text = buildDiagnosticReport({
      presetId,
      presetName: layout.preset.name,
      plate: layout.plate,
      parts: layout.stats.parts,
      wires: layout.stats.wires,
      layoutIssues: layout.issues,
      diagnostics,
      frame,
      parameters: frame?.parameters ?? {},
      connection: `${bridgeUrl || '本地仿真'}（${scenario}）`,
    });
    downloadText(`embedlens-report-${presetId}.md`, text, 'text/markdown;charset=utf-8');
  };

  return (
    <aside className="side-panel right-panel" aria-label="诊断与参数">
      <header className="panel-tabs" aria-label="调试工具">
        <button className={rightTab === 'diagnostics' ? 'active' : ''} onClick={() => setRightTab('diagnostics')}><FirstAid size={16} />诊断 {diagnostics.length > 0 && <span>{diagnostics.length}</span>}</button>
        <button className={rightTab === 'parameters' ? 'active' : ''} onClick={() => setRightTab('parameters')}><SlidersHorizontal size={16} />参数</button>
        {!WEB_DEMO && <button className={rightTab === 'records' ? 'active' : ''} onClick={() => setRightTab('records')}><ClockCounterClockwise size={16} />录制</button>}
        {!WEB_DEMO && <button className={rightTab === 'flash' ? 'active' : ''} onClick={() => setRightTab('flash')}><Lightning size={16} />烧录</button>}
      </header>

      {rightTab === 'flash' ? <FlashPanel /> : rightTab === 'records' ? <RecordPanel /> : rightTab === 'diagnostics' ? (
        <div className="diagnostics-panel">
          <div className="diagnostic-summary">
            <div>
              <span className="eyebrow">EVIDENCE ENGINE</span>
              <strong>{criticalCount > 0 ? `${criticalCount} 项优先处理` : diagnostics.length > 0 ? '有需要关注的信号' : '当前信号链正常'}</strong>
            </div>
            <span className={`health-score ${criticalCount > 0 ? 'bad' : ''}`}>{Math.max(0, 100 - criticalCount * 24 - (diagnostics.length - criticalCount) * 8)}<small>/100</small></span>
          </div>
          <div className="evidence-notice">
            规则诊断 · 实测与推断分开呈现
            <button className="report-button" onClick={exportReport} title="把装配校验与运行诊断导出为 Markdown">
              <DownloadSimple size={14} />导出报告
            </button>
          </div>
          {diagnostics.length === 0 ? (
            <div className="diagnostic-empty">
              <CheckCircle size={34} weight="thin" />
              <strong>未发现规则异常</strong>
              <p>这表示当前已接入的信号均通过规则检查，不代表未测量的物理线路已被证明正常。</p>
              <span>序列 #{frame?.sequence ?? '—'}</span>
            </div>
          ) : diagnostics.map((diagnostic) => (
            <article className={`diagnostic-item ${diagnostic.severity}`} key={diagnostic.id}>
              <button className="diagnostic-heading" onClick={() => setSelectedModule(diagnostic.moduleId)}>
                {diagnostic.severity === 'critical' ? <XCircle size={20} weight="fill" /> : <Warning size={20} weight="fill" />}
                <span><strong>{diagnostic.title}</strong><small>{diagnostic.ruleId}</small></span>
                <ArrowRight size={16} />
              </button>
              <p>{diagnostic.summary}</p>
              <details>
                <summary>证据与排查步骤 <span>{Math.round(diagnostic.confidence * 100)}% 规则置信度</span></summary>
                <div className="evidence-block">
                  <strong>当前证据</strong>
                  <ul>{diagnostic.evidence.map((item) => <li key={item}>{item}</li>)}</ul>
                  <strong>建议按顺序检查</strong>
                  <ol>{diagnostic.nextSteps.map((item) => <li key={item}>{item}</li>)}</ol>
                </div>
              </details>
            </article>
          ))}
        </div>
      ) : <ParametersPanel />}
    </aside>
  );
}
