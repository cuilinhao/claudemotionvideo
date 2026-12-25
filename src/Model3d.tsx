import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUpRight, LoaderCircle } from 'lucide-react';
import { MODEL3D_COST, parseScene, type Model3dJob } from '../shared/model3d';
import { ApiRequestError, request, type User } from './lib/api';
import examples from './lib/model3d-samples.json';
import Model3dPreview from './Model3dPreview';
import './model3d.css';

const samples = examples.map(item => ({ ...item, scene: parseScene(item.scene) }));
const path = '/api/models3d';
const guestKey = 'cmv-model3d-prompt';
const pending = (j: Model3dJob) => j.status === 'running' || j.status === 'queued';
function draft() {
  try {
    const stored = JSON.parse(sessionStorage.getItem(guestKey) ?? 'null');
    const index = samples.findIndex(sample => sample.id === stored?.sample);
    if (index >= 0 && typeof stored?.text === 'string') return { index, text: stored.text.slice(0, 800) };
  } catch { /* 浏览器可能禁用了会话存储 */ }
  return { index: 0, text: samples[0].prompt };
}
type Props = { user: User | null; signIn: () => void; refresh: () => Promise<User | null> };

export default function Model3d({ user, signIn, refresh }: Props) {
  const [initial] = useState(draft);
  const [index, setIndex] = useState(initial.index);
  const [prompt, setPrompt] = useState<string>(initial.text);
  const [history, setHistory] = useState<Model3dJob[]>([]);
  const [design, setDesign] = useState<Model3dJob>();
  const [editing, setEditing] = useState(false);
  const [posting, setPosting] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState('');
  const [historyError, setHistoryError] = useState(false);
  const active = useRef(true);
  const requestKey = useRef<{text: string; key: string} | null>(null);
  const fetching = useRef(0);
  const follow = useRef<string | null>(null);
  const sending = useRef(false);
  const [reload, setReload] = useState(0);
  const sample = samples[index];
  const cost = editing ? MODEL3D_COST.edit : MODEL3D_COST.create;
  const insufficient = !!user && user.credits < cost;
  const ongoing = history.some(pending);
  const locked = posting || exporting || ongoing;
  const open = useCallback((job: Model3dJob) => {
    if (!job.scene) return;
    setDesign(job);
    setEditing(true);
    setPrompt('');
    setError('');
  }, []);

  useEffect(() => {
    // 直接打开案例链接时，工作台异步加载后会撑高页面，按实际高度重新定位一次。
    const target = document.getElementById(location.hash.slice(1));
    if (target?.closest('.model3d-page')) target.scrollIntoView?.({ block: 'start', behavior: 'instant' });
  }, []);

  useEffect(() => {
    active.current = true;
    if (user) { try { sessionStorage.removeItem(guestKey); } catch { /* 无本地存储 */ } }
    return () => { active.current = false; };
  }, [user?.id]);

  useEffect(() => {
    if (!user || posting) return;
    const epoch = ++fetching.current;
    let timer: ReturnType<typeof setTimeout>;
    const abort = new AbortController();
    const load = async () => {
      try {
        const {jobs} = await request<{ jobs: Model3dJob[] }>(path, { signal: abort.signal });
        if (epoch !== fetching.current || abort.signal.aborted) return;
        setHistoryError(false);
        setHistory(jobs);
        const selected = jobs.find(j => j.id === follow.current);
        if (selected && !pending(selected)) {
          follow.current = null;
          if (selected.scene) open(selected);
          else setError(selected.error || 'Generation failed. Check your credits.');
          void refresh();
        }
        if (jobs.some(pending)) {
          if (!follow.current) follow.current = jobs.find(pending)!.id;
          timer = setTimeout(load, 4000);
        }
      } catch {
        if (!abort.signal.aborted && epoch === fetching.current) {
          setHistoryError(true);
          if (follow.current) timer = setTimeout(load, 8000);
        }
      }
    };
    void load();
    return () => { abort.abort(); clearTimeout(timer); };
  }, [user?.id, posting, reload, open, refresh]);

  function choose(i: number) {
    setIndex(i);
    setPrompt(samples[i].prompt);
    setEditing(false);
    setDesign(undefined);
    setError('');
  }

  async function generate() {
    const text = prompt.trim();
    if (locked || sending.current || text.length < 3) return;
    if (!user) {
      try { sessionStorage.setItem(guestKey, JSON.stringify({sample: sample.id, text})); } catch { /* 保留当前输入 */ }
      signIn();
      return;
    }
    if (insufficient) return;
    setError('');
    sending.current = true;
    setPosting(true);
    ++fetching.current;
    const previousId = editing ? design?.id : undefined;
    // 网络断开后重试同一输入时复用请求键，避免重复扣分。
    const fingerprint = JSON.stringify([text, previousId]);
    if (requestKey.current?.text !== fingerprint) requestKey.current = {text: fingerprint, key: crypto.randomUUID()};
    try {
      const job = await request<Model3dJob>(path, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ prompt: text, previousId, idempotencyKey: requestKey.current.key }),
      });
      if (!active.current) return;
      requestKey.current = null;
      follow.current = job.id;
      setHistory(items => [job, ...items.filter(j => j.id !== job.id)].slice(0,30));
      void refresh();
    } catch (err) {
      if (!active.current) return;
      if (err instanceof ApiRequestError && (err.status < 500 || err.code === 'GENERATION_UNAVAILABLE')) requestKey.current = null;
      setError(err instanceof ApiRequestError ? err.message : 'Connection interrupted. Check recent models before retrying.');
      void refresh();
    } finally {
      sending.current = false;
      if (active.current) setPosting(false);
    }
  }

  return <>
    {samples.map((item, i) => {
      const target = document.querySelector(`[data-model-example="${item.id}"]`);
      if (!target) return null;
      return createPortal(<button type="button" disabled={locked} aria-label={'Try ' + item.name + ' in the viewer'} onClick={() => {
        choose(i);
        const viewer = document.getElementById('cmv-model3d');
        viewer?.scrollIntoView?.({ block: 'start' });
        viewer?.focus({ preventScroll: true });
      }}>Try sample</button>, target, item.id);
    })}
    <div className="m3-workbench">
      <div className="m3-input">
        <h2>Try {samples.length} free samples</h2>
        <div className="m3-samples">{samples.map((item, i) =>
          <button type="button" key={item.id} aria-pressed={!design && index === i} disabled={locked} onClick={() => choose(i)}>
            <img src={'/model3d/' + item.id + '.png'} alt="" width="192" height="160" />{item.name}
          </button>)}</div>
        <div className="m3-line">
          <label htmlFor="m3-prompt">{editing ? 'Describe your changes' : 'Describe your model'}</label>
          {design && <button type="button" disabled={locked} onClick={() => {setEditing(!editing); setPrompt('');}}>{editing ? 'Start new' : 'Edit model'}</button>}
        </div>
        <textarea id="m3-prompt" rows={5} maxLength={800} disabled={posting || ongoing} value={prompt}
          placeholder={editing ? 'Add a footrest in the same oak finish.' : 'A desk lamp with a brass shade and a weighted green base.'}
          onChange={e => setPrompt(e.target.value)} />
        <div className="m3-caption"><span>Claude Opus 5.6</span><span>{prompt.length} / 800</span></div>
        {editing && <p>AI edits start from your saved model. Local colors and size only apply to downloads.</p>}
        {user && <div className="m3-caption"><span>{user.credits} credits available</span><a href="/pricing">Get credits</a></div>}
        {insufficient && !ongoing && !posting ?
          <a className="m3-action" href="/pricing">Get credits · {cost} needed <ArrowUpRight /></a> :
          <button type="button" className="m3-action" disabled={locked || prompt.trim().length < 3} onClick={() => void generate()}>
            {posting || ongoing ? <><LoaderCircle className="m3-loader"/> Creating your model…</> :
              <>{editing ? 'Apply AI edit' : 'Generate model'} · {cost} credits <ArrowUpRight /></>}
          </button>}
        <p role="status">{ongoing ? 'You can leave this page. Find your result in Recent models.' : 'Rotate, recolor, resize and export for free.'}</p>
        {error && <p role="alert">{error}</p>}
      </div>
      <Model3dPreview key={design?.id ?? sample.id} sample={design ? undefined : sample.id} scene={design?.scene ?? sample.scene} onBusy={setExporting} />
    </div>
    {user && (historyError || history.length > 0) && <div className="m3-history">
      <h2>Recent models</h2>
      {historyError && <p role="alert">Could not load models. <button type="button" onClick={() => setReload(n => n + 1)}>Refresh</button></p>}
      {history.map(job => <button key={job.id} type="button" onClick={() => open(job)} aria-pressed={job.id === design?.id} disabled={locked || !job.scene}>
        <strong>{job.scene?.title ?? (job.status === 'failed' ? 'Failed · refunded' : 'Creating…')}</strong>
        <span>{job.prompt}</span><time dateTime={job.createdAt}>{new Date(job.createdAt).toLocaleString()}</time>
      </button>)}
    </div>}
  </>;
}
