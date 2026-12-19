import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Activity, ArrowLeft, CircleHelp, Layers, Link2, Menu, Moon, Pencil, Plus, RefreshCw, Search, ShieldAlert, SlidersHorizontal, Sun, Trash2, X } from 'lucide-react';
import { Approval, SessionSnapshot, Snapshot } from '../protocol';
import { formatSessionActivity } from './sessionActivity';
import { SessionPanel } from './SessionPanel';
import { NewChatForm } from './NewChatForm';
import { ThreadComposer } from './ThreadComposer';
import { FOLLOW_UP_DEMO_HINT, FOLLOW_UP_OFFLINE_HINT } from './threadComposerModel';
import { ApprovalCard, GraphPanel as GraphSteps } from './RunDetails';
import { pairRelay, RelayClient } from '../client/RelayClient';
import { canSaveHosts, readSavedHosts, saveHosts, type SavedHost } from '../client/deviceVault';

type View = 'sessions' | 'approvals' | 'graph';
type Connection = { id: string; name: string; alias?: string; client: RelayClient; snapshot: Snapshot | null; status: 'connecting'|'online'|'offline' };
const connectionLabels = { connecting: 'Łączenie…', online: 'Online', offline: 'Offline' } as const;
const awaitingDecisionNotice = 'Wysłano decyzję. Oczekiwanie na potwierdzenie Kalio.';
const previewClient = { sendMessage: () => Promise.reject(new Error(FOLLOW_UP_DEMO_HINT)) };
const fixture: Snapshot = { instance: { id: 'preview-instance', name: 'Studio workstation' }, sessions: [
 { id: 's1', title: 'Review authentication flow', active: true, project: 'kalio-web', persona: 'Architect', updatedAt: '2026-11-08T12:22:00Z' },
 { id: 's2', title: 'Mobile relay design', active: false, project: 'remote-client', persona: 'Developer', updatedAt: '2026-11-08T11:41:00Z' },
 { id: 's3', title: 'Inspect child task', active: true, project: 'kalio-api', persona: 'Researcher', parentSessionId: 's1', updatedAt: '2026-11-08T11:35:00Z' }
], approvals: [] };
const previewSession: SessionSnapshot = { sessionId: 's1', title: 'Przegląd uwierzytelniania', active: true, messages: [
 { id:'m1', role:'user', content:'Trace the refresh flow and identify where the session expires.', createdAt:'2026-11-08T12:20:00Z' },
 { id:'m2', role:'assistant', content:'I’m following the token refresh path and checking its expiration handling.', createdAt:'2026-11-08T12:21:00Z' },
 { id:'m3', role:'assistant', content:'The session module is open for read-only inspection.', createdAt:'2026-11-08T12:22:00Z' }
], graph:{ available:true, runId:'preview-run', nodes:[{id:'n1',type:'prompt',label:'User request',status:'complete'},{id:'n2',type:'agent',label:'Trace refresh flow',status:'running'},{id:'n3',type:'tool',label:'Read session.ts',status:'waiting'}], edges:[{id:'e1',source:'n1',target:'n2',type:'flow'},{id:'e2',source:'n2',target:'n3',type:'tool'}] } };

export function App() {
 const [connections, setConnections] = useState<Connection[]>([]);
 const subscriptions = useRef(new Map<string, () => void>());
 const clients = useRef(new Map<string, RelayClient>());
 const savedHosts = useRef(new Map<string, SavedHost>());
 const writeQueue = useRef(Promise.resolve());
 const latest = useRef({ selected: '', sessionId: '' });
 useEffect(() => () => { subscriptions.current.forEach(unsubscribe => unsubscribe()); subscriptions.current.clear(); clients.current.forEach(client => client.disconnect()); clients.current.clear(); }, []);
 const [selected, setSelected] = useState<string>('');
 const [view, setView] = useState<View>('sessions');
 const [sheet, setSheet] = useState<'instances'|'pair'|'filters'|'rename'|'forget'|'newchat'|null>(null);
 const [forgetting, setForgetting] = useState(false);
 const [forgetError, setForgetError] = useState('');
 const [aliasDraft, setAliasDraft] = useState('');
 const [selectedSessionId, setSelectedSessionId] = useState('');
 const [session, setSession] = useState<SessionSnapshot | null>(null);
 const [sessionError, setSessionError] = useState<{ message: string; dismissed: boolean } | null>(null);
 const [query, setQuery] = useState('');
 const [project, setProject] = useState('all');
 const [statusFilter, setStatusFilter] = useState('all');
 const [persona, setPersona] = useState('all');
 const [relayUrl, setRelayUrl] = useState('');
 const [code, setCode] = useState('');
 const [notice, setNotice] = useState('');
 const [pairing, setPairing] = useState(false);
 const [pairError, setPairError] = useState('');
 const [restoring, setRestoring] = useState(canSaveHosts);
 const [preview, setPreview] = useState(false);
 const [{ pending, results }, setDecisions] = useState<{ pending: Record<string, string>; results: Record<string, string> }>({ pending: {}, results: {} });
 const [, refreshActivity] = useState(0);
 useEffect(() => {
  const ticker = window.setInterval(() => refreshActivity(tick => tick + 1), 30_000);
  return () => window.clearInterval(ticker);
 }, []);
 const activityNow = Date.now();
 const [theme, setTheme] = useState<'dark'|'light'>('dark');
 const persistHosts = useCallback(() => {
  writeQueue.current = writeQueue.current.then(() => saveHosts([...savedHosts.current.values()])).catch(() => {
   setNotice('Nie udało się zapisać parowania na tym urządzeniu.');
  });
 }, []);
 const active = connections.find(c => c.id === selected);
 latest.current.selected = selected;
 const data = preview ? fixture : active?.snapshot ?? null;
 const [approvalSnapshotFresh, setApprovalSnapshotFresh] = useState(false);
 useEffect(() => {
  const refresh = () => setApprovalSnapshotFresh(active?.status === 'online' && active.client.canDecide());
  refresh();
  if (!active?.snapshot?.approvals.length || active.status !== 'online') return;
  const timer = window.setInterval(refresh, 1000);
  return () => window.clearInterval(timer);
 }, [active]);
 const canCreate = !preview && active?.status === 'online' && active.client.canCommand();
 const canDecide = !preview && active?.status === 'online' && approvalSnapshotFresh && active.client.canDecide();
 useEffect(() => { document.documentElement.dataset.theme = theme; }, [theme]);
 const sessions = data?.sessions ?? [];
 const projects = useMemo(()=>Array.from(new Set(sessions.flatMap(s=>s.project?[s.project]:[]))),[data]);
 const personas = useMemo(()=>Array.from(new Set(sessions.flatMap(s=>s.persona?[s.persona]:[]))),[data]);
 const filtered = sessions.filter(s => (s.title+' '+(s.project??'')+' '+(s.persona??'')).toLowerCase().includes(query.toLowerCase()) && (project==='all'||s.project===project) && (persona==='all'||s.persona===persona) && (statusFilter==='all'||(statusFilter==='active')===s.active));

 const registerHost = useCallback((client: RelayClient, saved?: SavedHost) => {
  const id = client.connectionKey;
  subscriptions.current.get(id)?.();
  clients.current.get(id)?.disconnect();
  const connection: Connection = { id, name: saved?.name ?? client.instanceId, alias: saved?.alias, client, snapshot: null, status: 'connecting' };
  subscriptions.current.set(id, client.subscribe(event => {
   if (event.kind === 'snapshot') {
    const name = event.value.instance.name;
    setConnections(items => items.map(item => item.id === id ? { ...item, snapshot: event.value, status: 'online', name } : item));
    const stored = savedHosts.current.get(id);
    if (stored && stored.name !== name) {
     savedHosts.current.set(id, { ...stored, name });
     persistHosts();
    }
   }
   if (event.kind === 'offline' || event.kind === 'hydrating') {
    const status = event.kind === 'offline' ? 'offline' : 'connecting';
    setConnections(items => items.map(item => item.id === id ? { ...item, status } : item));
    setDecisions(state => ({ ...state, pending: Object.fromEntries(Object.entries(state.pending).filter(([key]) => !key.startsWith(id+'|'))) }));
    if (latest.current.selected === id) {
     setSession(null);
     setSessionError(null);
     setNotice(message => message === awaitingDecisionNotice ? '' : message);
    }
   }
   if (latest.current.selected === id) {
    if (event.kind === 'session' && event.value.sessionId === latest.current.sessionId) {
     setSession(event.value);
     setSessionError(null);
    }
    if (event.kind === 'session-error' && event.sessionId === latest.current.sessionId) {
     setSession(null);
     setSessionError({ message: event.message, dismissed: false });
    }
   }
   if (event.kind === 'result') {
    const key = id+'|'+event.approvalId;
    const message = event.reason !== undefined ? 'Decyzja odrzucona: ' + event.reason
     : event.status === 'settled' ? 'Rozstrzygnięto' : event.status === 'stale' ? 'Decyzja nieaktualna' : 'Decyzja odrzucona';
    setDecisions(state => {
     if (state.pending[key] !== event.requestId) return state;
     const pending = { ...state.pending };
     delete pending[key];
     return { pending, results: { ...state.results, [key]: message } };
    });
    if (event.reason !== undefined && latest.current.selected === id) setNotice(message);
   }
   if (event.kind === 'error') setNotice(event.message);
  }));
  clients.current.set(id, client);
  setConnections(items => [...items.filter(item => item.id !== id), connection]);
  client.connect();
  return id;
 }, [persistHosts]);
 useEffect(() => {
  let cancelled = false;
  void readSavedHosts().then(hosts => {
   if (cancelled) return;
   const keys = hosts.map(host => {
    const client = new RelayClient(host.relayUrl, { ...host.pair });
    savedHosts.current.set(client.connectionKey, host);
    return registerHost(client, host);
   });
   if (keys[0]) setSelected(keys[0]);
  }).catch(() => {
   if (!cancelled) setNotice('Nie udało się odczytać zapisanego parowania. Połącz instancję ponownie.');
  }).finally(() => { if (!cancelled) setRestoring(false); });
  return () => { cancelled = true; };
 }, [registerHost]);
 async function doPair() {
  try {
   setPairing(true); setPairError('');
   const client = await pairRelay(relayUrl.trim(), code.trim());
   const previous = savedHosts.current.get(client.connectionKey);
   if (!previous && savedHosts.current.size >= 64) throw new Error('Osiągnięto limit 64 instancji.');
   const saved = { ...client.credentials(), name: previous?.name, alias: previous?.alias };
   savedHosts.current.set(client.connectionKey, saved);
   persistHosts();
   selectInstance(registerHost(client, saved));
   setCode('');
  } catch (error) {
   setPairError(error instanceof Error ? error.message : 'Nie udało się połączyć.');
  } finally {
   setPairing(false);
  }
 }
 function saveAlias() {
  if (!active) return;
  const alias = aliasDraft.trim() || undefined;
  const stored = savedHosts.current.get(active.id);
  if (stored) {
   savedHosts.current.set(active.id, { ...stored, alias });
   persistHosts();
  }
  setConnections(items => items.map(item => item.id === active.id ? { ...item, alias } : item));
  setSheet(null);
 }
 function forgetActiveHost() {
  if (!active || forgetting) return;
  const id = active.id;
  setForgetting(true);
  setForgetError('');
  writeQueue.current = writeQueue.current.then(async () => {
   try {
    await saveHosts([...savedHosts.current].filter(([key]) => key !== id).map(([, host]) => host));
   } catch {
    setForgetError('Nie udało się zapisać zmiany. Instancja nadal jest zapisana.');
    return;
   }
   savedHosts.current.delete(id);
   subscriptions.current.get(id)?.();
   subscriptions.current.delete(id);
   clients.current.get(id)?.disconnect();
   clients.current.delete(id);
   setConnections(items => items.filter(item => item.id !== id));
   setDecisions(({ pending, results }) => ({
    pending: Object.fromEntries(Object.entries(pending).filter(([key]) => !key.startsWith(id+'|'))),
    results: Object.fromEntries(Object.entries(results).filter(([key]) => !key.startsWith(id+'|'))),
   }));
   selectInstance(clients.current.keys().next().value ?? '');
   setNotice('Usunięto instancję z tego urządzenia.');
  }).finally(() => setForgetting(false));
 }
 function refreshHosts() {
  setConnections(items => items.map(item => ({ ...item, status: 'connecting' })));
  setDecisions(state => ({ ...state, pending: {} }));
  setNotice(message => message === awaitingDecisionNotice ? '' : message);
  setSession(null);
  setSessionError(null);
  clients.current.forEach(client => client.connect());
 }
 function resetSession() {
  clients.current.get(latest.current.selected)?.watch('');
  latest.current.sessionId = '';
  setSelectedSessionId('');
  setSession(null);
  setSessionError(null);
  setView('sessions');
 }
 function selectInstance(id: string) {
  setPreview(false);
  resetSession();
  setSelected(id);
  latest.current.selected = id;
  setNotice(message => message === awaitingDecisionNotice ? '' : message);
  setProject('all'); setPersona('all'); setStatusFilter('all'); setQuery('');
  setSheet(null);
 }
 function enterPreview() {
  selectInstance('');
  setPreview(true);
 }
 function watchSession(id: string) {
  setSelectedSessionId(id);
  setView('sessions');
  setSessionError(null);
  if (preview) {
   const previewItem = fixture.sessions.find(item => item.id === id);
   setSession(id === previewSession.sessionId ? previewSession : previewItem
    ? { sessionId: id, title: previewItem.title, active: previewItem.active, messages: [],
      graph: { available: false, reason: 'no_architecture_run', nodes: [], edges: [] } } : null);
   return;
  }
  if (!active) return;
  latest.current = { selected: active.id, sessionId: id };
  setSession(null);
  active.client.watch(id);
 }
 function decide(approval: Approval, choice: 'approve' | 'deny', optionId?: string) {
  if (!active || !canDecide) return;
  const key = active.id+'|'+approval.id;
  if (pending[key]) return;
  try {
   const requestId = active.client.decide(approval, choice, optionId);
   setDecisions(state => {
    const results = { ...state.results };
    delete results[key];
    return { pending: { ...state.pending, [key]: requestId }, results };
   });
   setNotice(awaitingDecisionNotice);
  } catch (error) {
   setNotice(error instanceof Error ? error.message : 'Nie udało się wysłać decyzji.');
  }
 }
 const activeCount = sessions.filter(item => item.active).length;
 const approvals = canDecide ? (data?.approvals ?? []).filter(approval => results[active.id+'|'+approval.id] !== 'Rozstrzygnięto') : [];
 const approvalCount = approvals.length;
 const connectionLabel = preview ? 'Demo' : active ? connectionLabels[active.status] : restoring ? 'Wczytywanie…' : 'Niepołączono';
 const watchNotice = view !== 'approvals' && !sessionError?.dismissed ? sessionError?.message : undefined;
 const detailError = sessionError?.message ?? (active?.status === 'offline' ? 'Instancja niedostępna.' : undefined);
 const visibleNotice = watchNotice ?? notice;
 return <main className="app-shell">
  <header className="topbar">
   <div className="brand"><span className="brand-mark">K</span><div><strong>Kalio Remote</strong><small>{preview ? 'Dane demonstracyjne' : active?.alias ?? active?.name ?? 'Podgląd instancji'}</small></div></div>
   <div className="header-actions">
    <span className="connection-status"><span className={preview ? 'preview-dot' : active?.status === 'online' ? 'live-dot' : 'offline-dot'} />{connectionLabel}</span>
    <button className="icon-button" aria-label="Menu Remote" aria-haspopup="dialog" onClick={()=>setSheet('instances')}><Menu size={22}/></button>
   </div>
  </header>
  <section className={`content${view === 'graph' || (view === 'sessions' && selectedSessionId) ? ' content-focused' : ''}`} aria-label="Aktywność Kalio">
   {visibleNotice&&<div className="notice" role="status"><ShieldAlert size={16}/>{visibleNotice}<button aria-label="Zamknij komunikat" onClick={()=>{
    if (watchNotice && sessionError) setSessionError({ ...sessionError, dismissed: true });
    else setNotice('');
   }}><X size={15}/></button></div>}
   {preview&&<div className="preview-banner"><span>DEMO</span> Przykładowe dane bez połączenia z Kalio.</div>}
   {!preview&&active?.snapshot&&!canDecide&&<div className="stale-banner"><span className="offline-dot"/> Ostatni zapisany stan. Zgody są chwilowo niedostępne.</div>}
   {(!data&&!preview)?<div className="empty">
    <div className="empty-icon"><Link2/></div><h1>{restoring ? 'Wczytywanie instancji' : active?.status === 'offline' ? 'Instancja niedostępna' : active ? 'Łączenie z Kalio' : 'Połącz Kalio'}</h1>
    {!restoring&&<p>{active ? 'Czekam na aktualny stan instancji.' : 'Zobacz aktywność i oczekujące zgody z komputera.'}</p>}
    {!active&&!restoring&&<button className="primary-button" onClick={()=>{setPairError('');setSheet('pair')}}>Połącz instancję</button>}
    {active?.status === 'offline'&&<button className="primary-button" onClick={refreshHosts}>Odśwież połączenie</button>}
   </div>:<>
    {view==='sessions'&&<>
     <div className="page-heading session-heading">
      <div><h1>Sesje</h1><p>{activeCount ? 'W toku: '+activeCount : 'Brak aktywnych sesji'}</p></div>
      <div className="heading-actions">
       <button className="primary-button new-chat-button" onClick={()=>{setNotice('');setSheet('newchat')}} disabled={!canCreate} title={canCreate?undefined:'Nowy czat wymaga połączenia z Kalio'} data-testid="new-chat-button"><Plus size={16}/> Nowy czat</button>
       <button className="icon-button filter-button" aria-label="Filtry sesji" aria-haspopup="dialog" onClick={()=>setSheet('filters')}><SlidersHorizontal size={20}/></button>
      </div>
     </div>
     {!canCreate&&<p className="form-hint new-chat-hint" role="status">{preview?'Nowy czat nie jest dostępny w trybie demo.':'Nowy czat wymaga połączenia z Kalio.'}</p>}
     <div className={'split'+(selectedSessionId?' has-session':'')}>
      <div className="session-list">
       {filtered.map(s => {
        const activity = formatSessionActivity(s.updatedAt, activityNow);
        return <button key={s.id} className={'session-row '+(selectedSessionId===s.id?'chosen':'')} onClick={()=>watchSession(s.id)}>
         <span className={s.active?'active-mark':'idle-mark'}/>
         <span className="session-copy">
          <strong>{s.parentSessionId?'↳ ':''}{s.title}</strong>
          <small>{s.project??'Bez projektu'} · {s.persona??'Domyślna persona'}</small>
          <small className="session-activity">
           {activity ? <><time dateTime={activity.dateTime}>{activity.absolute}</time><span>{activity.elapsed}</span></>
            : <span>Brak danych o aktywności</span>}
          </small>
         </span>
         <span className="row-status">{s.active?'W toku':'Zakończona'}</span>
        </button>;
       })}
       {filtered.length===0&&<div className="empty-list">{sessions.length?'Brak wyników dla wybranych filtrów.':'Nie ma jeszcze sesji.'}</div>}
      </div>
      {selectedSessionId&&<div className="session-detail"><button className="subtle-button back-button" onClick={resetSession}><ArrowLeft size={16}/> Wróć do sesji</button><SessionPanel session={session} error={detailError} onGraph={()=>setView('graph')}/>{(preview||active)&&<ThreadComposer key={(preview?'preview':active?.id)+'|'+selectedSessionId} client={active?.client ?? previewClient} sessionId={selectedSessionId} online={Boolean(canCreate)} hint={preview?FOLLOW_UP_DEMO_HINT:FOLLOW_UP_OFFLINE_HINT}/>}</div>}
     </div>
    </>}
    {view==='approvals'&&<><div className="page-heading"><div><h1>Zgody</h1><p>{approvalCount ? 'Oczekujące: '+approvalCount : 'Nic nie czeka na Twoją decyzję'}</p></div></div><div className="approval-list">{approvals.map(a=><ApprovalCard key={a.id} approval={a} disabled={!canDecide||a.decisionAvailable!==true||Boolean(pending[active?.id+'|'+a.id])} pending={pending[active?.id+'|'+a.id]} result={results[active?.id+'|'+a.id]} onDecide={(choice,optionId)=>decide(a,choice,optionId)}/>)}</div></>}
    {view==='graph'&&<><button className="subtle-button back-button" onClick={()=>setView('sessions')}><ArrowLeft size={16}/> Wróć do rozmowy</button><div className="remote-graph-desktop"><GraphPanel session={session} error={detailError}/></div><div className="remote-graph-mobile"><GraphSteps session={session} error={detailError}/></div></>}
   </>}
  </section>
  <nav className="tabs bottom-tabs" aria-label="Widoki Remote">
   <button className={view==='sessions'||view==='graph'?'active':''} aria-current={view==='sessions'||view==='graph'?'page':undefined} onClick={resetSession}><Activity size={18}/>Sesje</button>
   <button className={view==='approvals'?'active':''} aria-current={view==='approvals'?'page':undefined} onClick={()=>setView('approvals')} disabled={!data}><ShieldAlert size={18}/>Zgody{approvalCount>0&&<b>{approvalCount}</b>}</button>
  </nav>
  {sheet==='instances'&&<RemoteSheet title="Menu Remote" onClose={()=>setSheet(null)}>
   {connections.length>0&&<div className="instance-menu"><h3>Instancje</h3>{connections.map(c=><button key={c.id} className={'instance '+(!preview&&selected===c.id?'selected':'')} aria-pressed={!preview&&selected===c.id} onClick={()=>selectInstance(c.id)}><span className={c.status==='online'?'live-dot':'offline-dot'}/>{c.alias ?? c.name}<small>{connectionLabels[c.status]}</small></button>)}</div>}
   {connections.length>0&&<button className="menu-action" onClick={()=>{refreshHosts();setSheet(null)}}><RefreshCw size={18}/> Odśwież połączenia</button>}
   {active&&!preview&&<button className="menu-action" onClick={()=>{setAliasDraft(active.alias??'');setSheet('rename')}}><Pencil size={18}/> Zmień nazwę instancji</button>}
   {active&&!preview&&<button className="menu-action" onClick={()=>{setForgetError('');setSheet('forget')}}><Trash2 size={18}/> Zapomnij instancję</button>}
   <button className="menu-action" disabled={restoring} onClick={()=>{setPairError('');setSheet('pair')}}><Link2 size={18}/> Połącz instancję</button>
   <button className="menu-action" onClick={enterPreview}><CircleHelp size={18}/> Podgląd demo</button>
   <button className="menu-action" onClick={()=>{setTheme(theme==='dark'?'light':'dark');setSheet(null)}}>{theme==='dark'?<Sun size={18}/>:<Moon size={18}/>} {theme==='dark'?'Jasny motyw':'Ciemny motyw'}</button>
  </RemoteSheet>}
  {sheet==='rename'&&<RemoteSheet title="Zmień nazwę instancji" onClose={()=>setSheet(null)}>
   <form className="pair-form" onSubmit={event=>{event.preventDefault();saveAlias()}}>
    <label>Nazwa w tej aplikacji<input maxLength={80} value={aliasDraft} placeholder={active?.name} onChange={event=>setAliasDraft(event.target.value)}/></label>
    <button className="primary-button" type="submit">Zapisz nazwę</button>
   </form>
  </RemoteSheet>}
  {sheet==='forget'&&active&&<RemoteSheet key="forget" title="Zapomnij instancję" onClose={()=>{if(!forgetting)setSheet('instances')}}>
   <div className="pair-form">
    <p>Usunąć <strong>{active.alias ?? active.name}</strong> z tego urządzenia?</p>
    <p>Połączenie zostanie zamknięte, a ponowne połączenie będzie wymagało parowania. Ta operacja nie cofa uprawnień po stronie Relay.</p>
    {forgetError&&<p className="form-error" role="alert">{forgetError}</p>}
    <div className="decision-actions">
     <button type="button" className="subtle-button" autoFocus disabled={forgetting} onClick={()=>setSheet('instances')}>Anuluj</button>
     <button type="button" className="deny-button" disabled={forgetting} onClick={forgetActiveHost}>{forgetting?'Usuwanie…':'Usuń z urządzenia'}</button>
    </div>
   </div>
  </RemoteSheet>}
  {sheet==='newchat'&&active&&<RemoteSheet title="Nowy czat" onClose={()=>setSheet(null)}>
   <NewChatForm client={active.client} onError={setNotice} onCreated={sessionId=>{setSheet(null);setNotice('');watchSession(sessionId)}}/>
  </RemoteSheet>}
  {sheet==='pair'&&<RemoteSheet title="Połącz instancję" onClose={()=>setSheet(null)}>
   <form className="pair-form" onSubmit={event=>{event.preventDefault();void doPair()}}>
    <label>Adres Relay<input type="url" autoComplete="off" placeholder="https://kalio-remote.nekko.software" value={relayUrl} onChange={event=>setRelayUrl(event.target.value)}/></label>
    <label>Kod jednorazowy<input autoComplete="off" autoCapitalize="none" spellCheck={false} value={code} onChange={event=>setCode(event.target.value)}/></label>
    {pairError&&<p className="form-error" role="alert">{pairError}</p>}
    <button className="primary-button" type="submit" disabled={pairing||!relayUrl.trim()||!code.trim()}>{pairing?'Łączenie…':'Połącz'}</button>
   </form>
  </RemoteSheet>}
  {sheet==='filters'&&<RemoteSheet title="Filtry sesji" onClose={()=>setSheet(null)}>
   <div className="pair-form">
    <label className="search"><Search size={16}/><input aria-label="Szukaj sesji" value={query} placeholder="Szukaj sesji" onChange={e=>setQuery(e.target.value)}/></label>
    <label>Projekt<select value={project} onChange={e=>setProject(e.target.value)}><option value="all">Wszystkie projekty</option>{projects.map(x=><option key={x}>{x}</option>)}</select></label>
    <label>Stan<select value={statusFilter} onChange={e=>setStatusFilter(e.target.value)}><option value="all">Każdy stan</option><option value="active">Aktywna</option><option value="ended">Zakończona</option></select></label>
    <label>Persona<select value={persona} onChange={e=>setPersona(e.target.value)}><option value="all">Wszystkie persony</option>{personas.map(x=><option key={x}>{x}</option>)}</select></label>
    <button className="primary-button" onClick={()=>setSheet(null)}>Pokaż wyniki</button>
   </div>
  </RemoteSheet>}
 </main>;
}
function RemoteSheet({title,children,onClose}:{title:string;children:ReactNode;onClose:()=>void}) {
 const dialog = useRef<HTMLDialogElement>(null);
 useEffect(()=>{const element=dialog.current; if(element&&!element.open)element.showModal();},[]);
 return <dialog ref={dialog} className="remote-sheet" aria-label={title} onCancel={event=>{event.preventDefault();onClose()}}>
  <div className="sheet-heading"><h2>{title}</h2><button className="icon-button" aria-label="Zamknij" onClick={onClose}><X size={20}/></button></div>
  {children}
 </dialog>;
}
function GraphPanel({session,error}:{session:SessionSnapshot|null;error?:string}) {
 const [zoom,setZoom]=useState(1);
 const graph=session?.graph;
 if(!session||!graph?.available||graph.nodes.length===0) return <div className="graph-panel"><div className="graph-heading"><Layers size={17}/><div><strong>Execution trace</strong><small>Graf tylko do odczytu</small></div></div><div className="detail-empty">{error ?? (!session ? 'Wczytywanie grafu…' : graph?.reason==='no_architecture_run'?'Ta sesja nie ma grafu architektury.':graph?.reason==='projection_unavailable'?'Graf wykonania jest chwilowo niedostępny.':'Graf wykonania jest niedostępny.')}</div>{session&&<ol className="graph-list">{session.messages.map(m=><li key={m.id}><span className="node-dot">{m.role==='user'?'U':'K'}</span><div><strong>{m.role==='user'?'You':'Kalio'}</strong><small>{m.content}</small></div></li>)}</ol>}</div>;
 const width=Math.max(720,graph.nodes.length*210), height=Math.max(420,Math.ceil(graph.nodes.length/3)*125+100);
 const positions=new Map(graph.nodes.map((node,index)=>[node.id,{x:90+(index%3)*220,y:80+Math.floor(index/3)*125}]));
 return <div className="graph-panel"><div className="graph-heading"><Layers size={17}/><div><strong>Execution trace</strong><small>Uruchomienie {graph.runId} · pan and zoom · read-only</small></div><button className="subtle-button" onClick={()=>setZoom(z=>Math.max(.6,z-.2))} aria-label="Zoom out">−</button><button className="subtle-button" onClick={()=>setZoom(z=>Math.min(1.8,z+.2))} aria-label="Zoom in">+</button></div><div className="graph-canvas" tabIndex={0} aria-label="Pannable execution graph"><svg width={width*zoom} height={height*zoom} viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Graf wykonania with nodes and connections"><defs><marker id="arrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><path d="M0,0 L8,4 L0,8 z" fill="var(--primary)"/></marker></defs>{graph.edges.map(edge=>{const a=positions.get(edge.source),b=positions.get(edge.target);return a&&b?<g key={edge.id}><path d={`M ${a.x+65} ${a.y+25} C ${(a.x+b.x)/2} ${a.y+25}, ${(a.x+b.x)/2} ${b.y+25}, ${b.x-65} ${b.y+25}`} fill="none" stroke="var(--primary)" strokeWidth="2" markerEnd="url(#arrow)"/><text x={(a.x+b.x)/2} y={(a.y+b.y)/2+16} fill="var(--muted)" fontSize="10" textAnchor="middle">{edge.type}</text></g>:null})}{graph.nodes.map(node=>{const p=positions.get(node.id);return p?<g key={node.id}><rect x={p.x-65} y={p.y} width="130" height="52" rx="10" fill="var(--surface2)" stroke={node.status==='running'?'var(--primary)':'var(--line)'} strokeWidth="2"/><text x={p.x} y={p.y+21} fill="var(--text)" fontSize="12" textAnchor="middle">{node.label.slice(0,18)}</text><text x={p.x} y={p.y+39} fill="var(--muted)" fontSize="10" textAnchor="middle">{node.type} · {node.status??'unknown'}</text></g>:null})}</svg></div><details className="graph-accessible"><summary>Lista węzłów grafu</summary><ol>{graph.nodes.map(n=><li key={n.id}>{n.label} — {n.type}, {n.status??'unknown'}</li>)}</ol></details></div>;
}
