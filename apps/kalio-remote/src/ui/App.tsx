import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CircleCheck, CircleHelp, CloudOff, Link2, LoaderCircle, Menu, MessageSquare, Pencil, Plus, RefreshCw, Search, ShieldAlert, SlidersHorizontal, Trash2, Unplug, X } from 'lucide-react';
import { describeRejection, type Approval, type SessionSnapshot, type Snapshot } from '../protocol';
import { SessionPanel } from './SessionPanel';
import { SessionList } from './SessionList';
import { NewChatForm } from './NewChatForm';
import { ThreadComposer } from './ThreadComposer';
import { FOLLOW_UP_DEMO_HINT, FOLLOW_UP_OFFLINE_HINT } from './threadComposerModel';
import { ApprovalCard, GraphPanel as GraphSteps } from './RunDetails';
import { GraphCanvas } from './GraphCanvas';
import { EmptyState } from './EmptyState';
import { RemoteSheet } from './RemoteSheet';
import { applyTheme, readTheme, THEMES, type Theme } from './theme';
import { useBackNavigation } from './useBackNavigation';
import { previewClient, previewSessionFor, previewSnapshot } from './previewData';
import { pairRelay, RelayClient } from '../client/RelayClient';
import { canSaveHosts, readSavedHosts, saveHosts, type SavedHost } from '../client/deviceVault';

type View = 'sessions' | 'approvals' | 'graph';
type Connection = { id: string; name: string; alias?: string; client: RelayClient; snapshot: Snapshot | null; names?: Record<string, string>; status: 'connecting'|'online'|'offline'|'revoked' };
const connectionLabels = { connecting: 'Connecting…', online: 'Online', offline: 'Offline', revoked: 'Access removed' } as const;
const awaitingDecisionNotice = 'Decision sent. Waiting for Kalio to confirm.';
const SETTLED = 'Settled';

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
 const [theme, setTheme] = useState<Theme>(readTheme);
 const namedHosts = useRef(new Set<string>());
 const persistHosts = useCallback(() => {
  writeQueue.current = writeQueue.current.then(() => saveHosts([...savedHosts.current.values()])).catch(() => {
   setNotice('The pairing could not be saved on this device.');
  });
 }, []);
 const active = connections.find(c => c.id === selected);
 latest.current.selected = selected;
 const data = preview ? previewSnapshot : active?.snapshot ?? null;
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
 useEffect(() => { applyTheme(theme); }, [theme]);
 useEffect(() => {
  const wake = () => { if (document.visibilityState === 'visible') clients.current.forEach(client => client.wake()); };
  document.addEventListener('visibilitychange', wake);
  window.addEventListener('online', wake);
  return () => { document.removeEventListener('visibilitychange', wake); window.removeEventListener('online', wake); };
 }, []);
 const sessions = data?.sessions ?? [];
 const projects = useMemo(()=>Array.from(new Set(sessions.flatMap(s=>s.project?[s.project]:[]))),[data]);
 const personas = useMemo(()=>Array.from(new Set(sessions.flatMap(s=>s.persona?[s.persona]:[]))),[data]);
 const filtered = sessions.filter(s => (s.title+' '+(s.project??'')+' '+(s.persona??'')).toLowerCase().includes(query.toLowerCase()) && (project==='all'||s.project===project) && (persona==='all'||s.persona===persona) && (statusFilter==='all'||(statusFilter==='active')===s.active));

 /** Snapshots carry ids only; the option list has their display names. Ids stay visible if it fails. */
 const loadNames = useCallback((id: string, client: RelayClient) => {
  if (namedHosts.current.has(id)) return;
  namedHosts.current.add(id);
  client.requestCreateOptions().then(options => {
   const names = Object.fromEntries([...options.projects, ...options.personas].map(option => [option.id, option.label]));
   setConnections(items => items.map(item => item.id === id ? { ...item, names } : item));
  }, (error: unknown) => console.warn('[remote] Could not load project and persona names.', error));
 }, []);
 const registerHost = useCallback((client: RelayClient, saved?: SavedHost) => {
  const id = client.connectionKey;
  subscriptions.current.get(id)?.();
  clients.current.get(id)?.disconnect();
  const connection: Connection = { id, name: saved?.name ?? client.instanceId, alias: saved?.alias, client, snapshot: null, status: 'connecting' };
  subscriptions.current.set(id, client.subscribe(event => {
   if (event.kind === 'snapshot') {
    const name = event.value.instance.name;
    setConnections(items => items.map(item => item.id === id ? { ...item, snapshot: event.value, status: 'online', name } : item));
    loadNames(id, client);
    const stored = savedHosts.current.get(id);
    if (stored && stored.name !== name) {
     savedHosts.current.set(id, { ...stored, name });
     persistHosts();
    }
   }
   if (event.kind === 'offline' || event.kind === 'hydrating' || event.kind === 'revoked') {
    const status = event.kind === 'hydrating' ? 'connecting' : event.kind;
    namedHosts.current.delete(id);
    setConnections(items => items.map(item => item.id === id ? { ...item, status, ...(status === 'revoked' ? { snapshot: null } : {}) } : item));
    setDecisions(state => ({ ...state, pending: Object.fromEntries(Object.entries(state.pending).filter(([key]) => !key.startsWith(id+'|'))) }));
    if (latest.current.selected === id) {
     // The open chat stays readable as last known state; the next hydration replaces it.
     if (status === 'revoked') setSession(null);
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
    const message = event.reason !== undefined ? 'Decision not delivered. ' + describeRejection(event.reason)
     : event.status === 'settled' ? SETTLED : event.status === 'stale' ? 'No longer waiting' : 'Decision rejected';
    setDecisions(state => {
     if (state.pending[key] !== event.requestId) return state;
     const pending = { ...state.pending };
     delete pending[key];
     return { pending, results: { ...state.results, [key]: message } };
    });
    if (latest.current.selected === id) setNotice(current => event.reason !== undefined ? message : current === awaitingDecisionNotice ? '' : current);
   }
   if (event.kind === 'error') setNotice(event.message);
  }));
  clients.current.set(id, client);
  setConnections(items => [...items.filter(item => item.id !== id), connection]);
  client.connect();
  return id;
 }, [persistHosts, loadNames]);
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
   if (!cancelled) setNotice('The saved pairing could not be read. Pair this Kalio again.');
  }).finally(() => { if (!cancelled) setRestoring(false); });
  return () => { cancelled = true; };
 }, [registerHost]);
 async function doPair() {
  try {
   setPairing(true); setPairError('');
   const client = await pairRelay(relayUrl.trim(), code.replace(/\s/g, ''));
   const previous = savedHosts.current.get(client.connectionKey);
   if (!previous && savedHosts.current.size >= 64) throw new Error('This device already has 64 paired computers.');
   const saved = { ...client.credentials(), name: previous?.name, alias: previous?.alias };
   savedHosts.current.set(client.connectionKey, saved);
   persistHosts();
   selectInstance(registerHost(client, saved));
   setCode('');
  } catch (error) {
   setPairError(error instanceof Error ? error.message : 'Pairing failed. Check the internet connection and the relay address.');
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
    setForgetError('The change could not be saved. This computer is still paired.');
    return;
   }
   savedHosts.current.delete(id);
   subscriptions.current.get(id)?.();
   subscriptions.current.delete(id);
   const accessRemoved = clients.current.get(id)?.unpair() || active.status === 'revoked';
   clients.current.get(id)?.disconnect();
   clients.current.delete(id);
   setConnections(items => items.filter(item => item.id !== id));
   setDecisions(({ pending, results }) => ({
    pending: Object.fromEntries(Object.entries(pending).filter(([key]) => !key.startsWith(id+'|'))),
    results: Object.fromEntries(Object.entries(results).filter(([key]) => !key.startsWith(id+'|'))),
   }));
   selectInstance(clients.current.keys().next().value ?? '');
   setNotice(accessRemoved ? 'Computer removed. This device no longer has access.' : 'Computer removed from this device. The relay was not reachable, so the old access stays valid there.');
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
 function clearFilters() { setProject('all'); setPersona('all'); setStatusFilter('all'); setQuery(''); }
 function selectInstance(id: string) {
  setPreview(false);
  resetSession();
  setSelected(id);
  latest.current.selected = id;
  setNotice(message => message === awaitingDecisionNotice ? '' : message);
  clearFilters();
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
   setSession(previewSessionFor(id));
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
   setNotice(error instanceof Error ? error.message : 'The decision could not be sent.');
  }
 }
 const activeCount = sessions.filter(item => item.active).length;
 const approvals = canDecide ? (data?.approvals ?? []).filter(approval => results[active.id+'|'+approval.id] !== SETTLED) : [];
 const approvalCount = approvals.length;
 const connectionLabel = preview ? 'Demo' : active ? connectionLabels[active.status] : restoring ? 'Loading…' : 'Not paired';
 const watchNotice = view !== 'approvals' && !sessionError?.dismissed ? sessionError?.message : undefined;
 const detailError = sessionError?.message ?? (active?.status === 'offline' ? 'Kalio is offline.' : undefined);
 const visibleNotice = watchNotice ?? notice;
 const names = active?.names ?? {};
 const filterCount = [project, persona, statusFilter].filter(value => value !== 'all').length + (query ? 1 : 0);
 const threadApprovals = approvals.filter(approval => approval.sessionId === selectedSessionId).length;
 const inThread = view === 'graph' || (view === 'sessions' && selectedSessionId !== '');
 const openPairing = () => {
  setPairError('');
  const { protocol, hostname, origin } = window.location;
  setRelayUrl(url => url || (connections[0]?.client.credentials().relayUrl ?? (protocol === 'https:' && hostname !== 'localhost' ? origin : '')));
  setSheet('pair');
 };
 const closeSheet = () => { if (!forgetting) setSheet(sheet === 'forget' ? 'instances' : null); };
 useBackNavigation((sheet ? 1 : 0) + (view === 'graph' ? 1 : 0) + (selectedSessionId ? 1 : 0), () => {
  if (sheet) closeSheet();
  else if (view === 'graph') setView('sessions');
  else resetSession();
 });
 return <main className="app-shell">
  <header className="topbar">
   <div className="brand"><span className="brand-mark">K</span><div><strong>Kalio Remote</strong><small>{preview ? 'Sample data' : active?.alias ?? active?.name ?? 'Your Kalio, on the go'}</small></div></div>
   <div className="header-actions">
    <span className="connection-status"><span className={'dot ' + (preview ? 'dot-warning' : active?.status === 'online' ? 'dot-success' : active?.status === 'revoked' ? 'dot-error' : '')}/>{connectionLabel}</span>
    <button className="icon-button" aria-label="Menu" aria-haspopup="dialog" onClick={()=>setSheet('instances')}><Menu size={20}/></button>
   </div>
  </header>
  <section className={'content' + (inThread && data ? ' content-focused' : '')} aria-label="Kalio activity">
   {visibleNotice&&<div className="notice" role="status"><ShieldAlert size={16} aria-hidden/><span>{visibleNotice}</span><button className="icon-button" aria-label="Dismiss message" onClick={()=>{
    if (watchNotice && sessionError) setSessionError({ ...sessionError, dismissed: true });
    else setNotice('');
   }}><X size={16}/></button></div>}
   {preview&&<div className="preview-banner"><span className="chip chip-warning">Demo</span> Sample data. Nothing is connected.</div>}
   {!preview&&active?.snapshot&&!canDecide&&<div className="stale-banner"><CloudOff size={16} aria-hidden/> Last known state. Approvals are paused until Kalio reconnects.</div>}
   {!data?(restoring ? <EmptyState heading="h1" icon={LoaderCircle} title="Loading your computers"/>
    : !active ? <EmptyState heading="h1" icon={Link2} title="Pair your Kalio"><p>Follow chats, start new ones and approve tools from this device.</p><button className="primary-button" onClick={openPairing}><Link2 size={16} aria-hidden/> Pair a computer</button></EmptyState>
    : active.status === 'revoked' ? <EmptyState heading="h1" icon={Unplug} title="Access removed"><p>This pairing no longer works. Create a new code in Kalio and pair again.</p><button className="primary-button" onClick={openPairing}><Link2 size={16} aria-hidden/> Pair again</button></EmptyState>
    : active.status === 'offline' ? <EmptyState heading="h1" icon={CloudOff} title="Kalio is offline"><p>Check that Kalio is running on your computer. This page reconnects by itself.</p><button className="primary-button" onClick={refreshHosts}><RefreshCw size={16} aria-hidden/> Try now</button></EmptyState>
    : <EmptyState heading="h1" icon={LoaderCircle} title="Connecting to Kalio"><p>Waiting for the current state.</p></EmptyState>):<>
    {view==='sessions'&&<>
     <div className="page-heading session-heading">
      <div><h1>Chats</h1><p>{activeCount ? activeCount+' running' : 'Nothing is running'}</p></div>
      <div className="heading-actions">
       <button className="icon-button filter-button" aria-label={filterCount ? `Filter chats, ${filterCount} active` : 'Filter chats'} aria-haspopup="dialog" onClick={()=>setSheet('filters')}><SlidersHorizontal size={20}/>{filterCount>0&&<b className="count">{filterCount}</b>}</button>
       <button className="primary-button" onClick={()=>{setNotice('');setSheet('newchat')}} disabled={!canCreate} data-testid="new-chat-button"><Plus size={16} aria-hidden/> New chat</button>
      </div>
     </div>
     {!canCreate&&<p className="form-hint new-chat-hint" role="status">{preview?'New chats are not available in the demo.':'Kalio must be online to start a chat.'}</p>}
     <div className={'split'+(selectedSessionId?' has-session':'')}>
      <div className="session-groups">
       <SessionList sessions={filtered} selectedId={selectedSessionId} names={names} now={activityNow} onOpen={watchSession}/>
       {filtered.length===0&&<EmptyState icon={sessions.length?Search:MessageSquare} title={sessions.length?'No chats match these filters':'No chats yet'}>{sessions.length>0&&<button className="subtle-button" onClick={clearFilters}>Clear filters</button>}</EmptyState>}
      </div>
      {selectedSessionId&&<div className="session-detail">
       <SessionPanel key={selectedSessionId} session={session} live={preview || active?.status === 'online'} error={detailError} onBack={resetSession} onGraph={()=>setView('graph')}/>
       {threadApprovals>0&&<button className="approval-banner" onClick={()=>setView('approvals')}><ShieldAlert size={16} aria-hidden/><span>{threadApprovals===1?'This chat waits for your approval':`This chat waits for ${threadApprovals} approvals`}</span><strong>Review</strong></button>}
       {(preview||active)&&<ThreadComposer key={(preview?'preview':active?.id)+'|'+selectedSessionId} client={active?.client ?? previewClient} sessionId={selectedSessionId} online={Boolean(canCreate)} hint={preview?FOLLOW_UP_DEMO_HINT:FOLLOW_UP_OFFLINE_HINT}/>}
      </div>}
     </div>
    </>}
    {view==='approvals'&&<><div className="page-heading"><div><h1>Approvals</h1>{approvalCount>0&&<p>{approvalCount} waiting for you</p>}</div></div>
     {approvalCount===0&&(preview||canDecide?<EmptyState icon={CircleCheck} title="Nothing is waiting for you"/>:<EmptyState icon={CloudOff} title="Approvals are paused"><p>They come back when Kalio is online.</p></EmptyState>)}
     <div className="approval-list">{approvals.map(a=><ApprovalCard key={a.id} approval={a} disabled={!canDecide||a.decisionAvailable!==true||Boolean(pending[active?.id+'|'+a.id])} pending={pending[active?.id+'|'+a.id]} result={results[active?.id+'|'+a.id]} sessionTitle={sessions.find(item=>item.id===a.sessionId)?.title} onOpen={()=>watchSession(a.sessionId)} onDecide={(choice,optionId)=>decide(a,choice,optionId)}/>)}</div></>}
    {view==='graph'&&<><button className="subtle-button back-button" onClick={()=>setView('sessions')}>Back to chat</button><div className="remote-graph-desktop"><GraphCanvas session={session} error={detailError}/></div><div className="remote-graph-mobile"><GraphSteps session={session} error={detailError}/></div></>}
   </>}
  </section>
  <nav className="bottom-tabs" aria-label="Remote views">
   <button className={view!=='approvals'?'active':''} aria-current={view!=='approvals'?'page':undefined} onClick={resetSession}><MessageSquare size={20} aria-hidden/>Chats</button>
   <button className={view==='approvals'?'active':''} aria-current={view==='approvals'?'page':undefined} onClick={()=>setView('approvals')} disabled={!data}><ShieldAlert size={20} aria-hidden/>Approvals{approvalCount>0&&<b className="count">{approvalCount}</b>}</button>
  </nav>
  {sheet==='instances'&&<RemoteSheet title="Menu" onClose={closeSheet}>
   {connections.length>0&&<div className="instance-menu"><h3>Computers</h3>{connections.map(c=>{
    const waiting = c.status==='online' ? c.snapshot?.approvals.length ?? 0 : 0;
    return <button key={c.id} className={'instance '+(!preview&&selected===c.id?'selected':'')} aria-pressed={!preview&&selected===c.id} onClick={()=>selectInstance(c.id)}><span className={'dot '+(c.status==='online'?'dot-success':c.status==='revoked'?'dot-error':'')}/><span>{c.alias ?? c.name}</span>{waiting>0?<span className="chip chip-warning">{waiting} waiting</span>:<small>{connectionLabels[c.status]}</small>}</button>;
   })}</div>}
   <button className="menu-action" disabled={restoring} onClick={openPairing}><Link2 size={16} aria-hidden/> Pair a computer</button>
   {connections.length>0&&<button className="menu-action" onClick={()=>{refreshHosts();setSheet(null)}}><RefreshCw size={16} aria-hidden/> Reconnect</button>}
   {active&&!preview&&<button className="menu-action" onClick={()=>{setAliasDraft(active.alias??'');setSheet('rename')}}><Pencil size={16} aria-hidden/> Rename computer</button>}
   {active&&!preview&&<button className="menu-action" onClick={()=>{setForgetError('');setSheet('forget')}}><Trash2 size={16} aria-hidden/> Remove computer</button>}
   <button className="menu-action" onClick={enterPreview}><CircleHelp size={16} aria-hidden/> Demo</button>
   <div className="theme-choice"><h3>Theme</h3><div className="mode-switch" role="group" aria-label="Theme">{THEMES.map(item=><button key={item.id} type="button" className={theme===item.id?'active':''} aria-pressed={theme===item.id} onClick={()=>setTheme(item.id)}>{item.label}</button>)}</div></div>
  </RemoteSheet>}
  {sheet==='rename'&&<RemoteSheet title="Rename computer" onClose={closeSheet}>
   <form className="pair-form" onSubmit={event=>{event.preventDefault();saveAlias()}}>
    <label>Name on this device<input maxLength={80} value={aliasDraft} placeholder={active?.name} onChange={event=>setAliasDraft(event.target.value)}/></label>
    <button className="primary-button" type="submit">Save name</button>
   </form>
  </RemoteSheet>}
  {sheet==='forget'&&active&&<RemoteSheet key="forget" title="Remove computer" onClose={closeSheet}>
   <div className="pair-form">
    <p>Remove <strong>{active.alias ?? active.name}</strong> from this device?</p>
    <p className="form-hint">You will need a new pairing code to connect again. {active.status==='revoked'||active.client.relayConnected()?'The relay also deletes the access of this device.':'The relay is not reachable now, so the access of this device stays valid there.'}</p>
    {forgetError&&<p className="form-error" role="alert">{forgetError}</p>}
    <div className="decision-actions">
     <button type="button" className="subtle-button" autoFocus disabled={forgetting} onClick={closeSheet}>Cancel</button>
     <button type="button" className="deny-button" disabled={forgetting} onClick={forgetActiveHost}>{forgetting?'Removing…':'Remove'}</button>
    </div>
   </div>
  </RemoteSheet>}
  {sheet==='newchat'&&active&&<RemoteSheet title="New chat" onClose={closeSheet}>
   <NewChatForm client={active.client} onError={setNotice} onCreated={sessionId=>{setSheet(null);setNotice('');watchSession(sessionId)}}/>
  </RemoteSheet>}
  {sheet==='pair'&&<RemoteSheet title="Pair a computer" onClose={closeSheet}>
   <form className="pair-form" onSubmit={event=>{event.preventDefault();void doPair()}}>
    <p className="form-hint">Create a pairing code on the computer that runs Kalio. It works once and expires after 2 minutes.</p>
    <label>Relay address<input type="url" autoComplete="off" placeholder="https://relay.example.com" value={relayUrl} onChange={event=>setRelayUrl(event.target.value)}/></label>
    <label>Pairing code<input className="code-input" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={code} onChange={event=>setCode(event.target.value)}/></label>
    {pairError&&<p className="form-error" role="alert">{pairError}</p>}
    <button className="primary-button" type="submit" disabled={pairing||!relayUrl.trim()||!code.trim()}>{pairing?'Pairing…':'Pair'}</button>
   </form>
  </RemoteSheet>}
  {sheet==='filters'&&<RemoteSheet title="Filter chats" onClose={closeSheet}>
   <div className="pair-form">
    <label className="search"><Search size={16} aria-hidden/><input aria-label="Search chats" value={query} placeholder="Search chats" onChange={e=>setQuery(e.target.value)}/></label>
    <label>Project<select value={project} onChange={e=>setProject(e.target.value)}><option value="all">All projects</option>{projects.map(x=><option key={x} value={x}>{x==='system:none'?'No project':names[x]??x}</option>)}</select></label>
    <label>State<select value={statusFilter} onChange={e=>setStatusFilter(e.target.value)}><option value="all">Any state</option><option value="active">Running</option><option value="ended">Idle</option></select></label>
    <label>Persona<select value={persona} onChange={e=>setPersona(e.target.value)}><option value="all">All personas</option>{personas.map(x=><option key={x} value={x}>{names[x]??x}</option>)}</select></label>
    <button className="primary-button" onClick={()=>setSheet(null)}>Show {filtered.length} {filtered.length===1?'chat':'chats'}</button>
   </div>
  </RemoteSheet>}
 </main>;
}
