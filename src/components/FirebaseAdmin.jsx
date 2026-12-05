import { useEffect, useMemo, useState } from 'react';
import { onAuthStateChanged, signInWithEmailAndPassword, signOut } from 'firebase/auth';
import { onValue, push, ref, remove, set, update } from 'firebase/database';
import { auth, database, firebaseReady } from '../firebase';

const ADMIN_UID = 'ay7Kjmpa8SUc3LzfZhVCYmEtWPD3';
const blankChannel = { name: '', url: '', logo: '', language: 'Punjabi', category: 'Entertainment', country: 'IN' };
const blankCustomer = { name: '', email: '', uid: '', plan: 'Free', expiry: '', status: 'active', notes: '' };
const inputClass = 'w-full rounded-lg border border-white/10 bg-black/30 p-3 text-sm text-white placeholder:text-slate-500';
const buttonClass = 'rounded-lg border border-white/15 px-3 py-2 text-xs font-bold hover:bg-white/10';

function parseM3U(text) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const parsed = [];
  let meta = {};
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#EXTINF')) {
      const title = line.split(',').slice(1).join(',').trim();
      const attr = (key) => line.match(new RegExp(key + '="([^"]*)"', 'i'))?.[1] || '';
      meta = {
        name: title || attr('tvg-name') || 'Unnamed channel',
        logo: attr('tvg-logo'),
        category: attr('group-title') || 'General',
        language: /punjabi/i.test(attr('group-title') + ' ' + title) ? 'Punjabi' : /hindi/i.test(attr('group-title') + ' ' + title) ? 'Hindi' : 'Other',
        country: 'IN'
      };
    } else if (/^https?:\/\//i.test(line)) {
      parsed.push({ ...blankChannel, ...meta, url: line });
      meta = {};
    }
  }
  return parsed;
}

function asDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString();
}

export default function FirebaseAdmin() {
  const [user, setUser] = useState(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [channels, setChannels] = useState([]);
  const [customers, setCustomers] = useState([]);
  const [events, setEvents] = useState([]);
  const [liveSessions, setLiveSessions] = useState([]);
  const [form, setForm] = useState(blankChannel);
  const [customerForm, setCustomerForm] = useState(blankCustomer);
  const [editing, setEditing] = useState('');
  const [editingCustomer, setEditingCustomer] = useState('');
  const [message, setMessage] = useState('');
  const [tab, setTab] = useState('overview');
  const [uploading, setUploading] = useState(false);
  const [eventFilter, setEventFilter] = useState('');

  useEffect(() => onAuthStateChanged(auth, setUser), []);
  useEffect(() => {
    if (!user || user.uid !== ADMIN_UID) return undefined;
    const stopChannels = onValue(ref(database, 'channels'), snap => {
      const value = snap.val() || {};
      setChannels(Object.entries(value).map(([id, item]) => ({ id, ...item })));
    });
    const stopCustomers = onValue(ref(database, 'customers'), snap => {
      const value = snap.val() || {};
      setCustomers(Object.entries(value).map(([id, item]) => ({ id, ...item })).sort((a,b) => (b.createdAt || 0) - (a.createdAt || 0)));
    });
    const stopPresence = onValue(ref(database, 'liveSessions'), snap => {
      const value = snap.val() || {};
      setLiveSessions(Object.entries(value).map(([id, item]) => ({ id, ...item })));
    });
    const stopEvents = onValue(ref(database, 'playbackEvents'), snap => {
      const value = snap.val() || {};
      const rows = [];
      Object.entries(value).forEach(([uid, userEvents]) => Object.entries(userEvents || {}).forEach(([id, event]) => rows.push({ id, uid, ...event })));
      rows.sort((a,b) => (b.at || 0) - (a.at || 0));
      setEvents(rows.slice(0, 1000));
    });
    return () => { stopChannels(); stopCustomers(); stopEvents(); stopPresence(); };
  }, [user]);

  const activeLiveSessions = liveSessions.filter(s => s.lastSeen && Date.now() - Number(s.lastSeen) < 90000);
  const liveChannelStats = useMemo(() => {
    const map = new Map();
    activeLiveSessions.forEach(s => {
      const key = s.channelName || 'Unknown channel';
      const row = map.get(key) || { name: key, viewers: 0, playing: 0, paused: 0, errors: 0 };
      row.viewers += 1;
      if (s.status === 'playing') row.playing += 1;
      if (s.status === 'paused') row.paused += 1;
      map.set(key, row);
    });
    return [...map.values()].sort((a,b) => b.viewers - a.viewers);
  }, [liveSessions]);
  const activeCustomers = customers.filter(c => c.status === 'active' && (!c.expiry || new Date(c.expiry + 'T23:59:59').getTime() >= Date.now())).length;
  const filteredEvents = useMemo(() => events.filter(e => !eventFilter || e.uid === eventFilter || e.channelName?.toLowerCase().includes(eventFilter.toLowerCase())), [events, eventFilter]);
  const channelStats = useMemo(() => {
    const map = new Map();
    events.forEach(e => {
      const key = e.channelName || 'Unknown';
      const old = map.get(key) || { name: key, opens: 0, errors: 0, buffering: 0, sessions: 0 };
      if (e.event === 'channel_open') old.opens += 1;
      if (String(e.event || '').includes('error')) old.errors += 1;
      if (e.event === 'channel_close') { old.sessions += 1; old.buffering += Number(e.bufferingSeconds || 0); }
      map.set(key, old);
    });
    return [...map.values()].sort((a,b) => b.opens - a.opens);
  }, [events]);

  async function login(event) {
    event.preventDefault();
    try {
      const credential = await signInWithEmailAndPassword(auth, email.trim(), password);
      if (credential.user.uid !== ADMIN_UID) { await signOut(auth); setMessage('This account is not authorized as the administrator.'); }
      else setMessage('Admin login successful.');
    } catch (error) { setMessage(error.message || 'Login failed.'); }
  }

  async function saveChannel(event) {
    event.preventDefault();
    if (!form.name.trim() || !/^https?:\/\//i.test(form.url.trim())) { setMessage('Channel name and valid http/https stream URL are required.'); return; }
    const payload = { ...form, name: form.name.trim(), url: form.url.trim(), logo: form.logo.trim(), enabled: true, updatedAt: Date.now() };
    try {
      if (editing) await update(ref(database, 'channels/' + editing), payload);
      else await set(push(ref(database, 'channels')), { ...payload, createdAt: Date.now() });
      setForm(blankChannel); setEditing(''); setMessage('Channel saved successfully.');
    } catch (error) { setMessage(error.message || 'Could not save channel.'); }
  }

  async function importFile(event) {
    const file = event.target.files?.[0];
    if (!file) return;
    setUploading(true); setMessage('');
    try {
      const text = await file.text();
      const items = file.name.toLowerCase().endsWith('.json') ? JSON.parse(text) : parseM3U(text);
      const list = Array.isArray(items) ? items : items.channels || [];
      if (!list.length) throw new Error('No channels found. Use a valid M3U/M3U8 or JSON channel list.');
      const valid = list.map(item => ({
        ...blankChannel,
        name: String(item.name || item.title || item['tvg-name'] || '').trim(),
        url: String(item.url || item.stream || item.stream_url || '').trim(),
        logo: String(item.logo || item['tvg-logo'] || item.logo_url || '').trim(),
        category: String(item.category || item.group || item['group-title'] || 'General'),
        language: String(item.language || 'Other'),
        country: String(item.country || 'IN'),
        enabled: item.enabled !== false,
        createdAt: Date.now(),
        updatedAt: Date.now()
      })).filter(item => item.name && /^https?:\/\//i.test(item.url));
      if (!valid.length) throw new Error('No valid channel name + URL pairs found in the file.');
      const batch = {};
      valid.forEach(item => { const key = push(ref(database, 'channels')).key; batch[key] = item; });
      await update(ref(database, 'channels'), batch);
      setMessage(valid.length + ' channels imported. Please verify that you have permission to distribute each stream.');
    } catch (error) { setMessage(error.message || 'File import failed.'); }
    finally { setUploading(false); event.target.value = ''; }
  }

  async function saveCustomer(event) {
    event.preventDefault();
    if (!customerForm.name.trim()) { setMessage('Customer name is required.'); return; }
    const payload = { ...customerForm, name: customerForm.name.trim(), updatedAt: Date.now() };
    try {
      if (editingCustomer) await update(ref(database, 'customers/' + editingCustomer), payload);
      else await set(push(ref(database, 'customers')), { ...payload, createdAt: Date.now() });
      setCustomerForm(blankCustomer); setEditingCustomer(''); setMessage('Customer subscription record saved.');
    } catch (error) { setMessage(error.message || 'Could not save customer.'); }
  }

  async function toggleCustomer(item) {
    await update(ref(database, 'customers/' + item.id), { status: item.status === 'active' ? 'disabled' : 'active', updatedAt: Date.now() });
  }
  async function toggleChannel(item) {
    await update(ref(database, 'channels/' + item.id), { enabled: item.enabled === false, updatedAt: Date.now() });
  }
  async function deleteChannel(item) {
    if (window.confirm('Delete ' + item.name + '?')) await remove(ref(database, 'channels/' + item.id));
  }

  if (!firebaseReady) return <main className="min-h-screen bg-[#050914] p-6 text-white">Firebase is not configured.</main>;
  if (!user || user.uid !== ADMIN_UID) return <main className="min-h-screen bg-[#050914] p-5 text-white"><form onSubmit={login} className="mx-auto mt-16 max-w-sm rounded-2xl border border-white/10 bg-[#111827] p-6"><h1 className="text-2xl font-black">Punjab Live TV Admin</h1><p className="my-4 text-sm text-slate-400">Administrator sign in</p><input className={inputClass + ' mb-3'} type="email" placeholder="Admin email" value={email} onChange={e=>setEmail(e.target.value)} required/><input className={inputClass + ' mb-4'} type="password" placeholder="Password" value={password} onChange={e=>setPassword(e.target.value)} required/><button className="w-full rounded-lg bg-red-600 p-3 font-bold">Login</button>{message && <p className="mt-3 text-xs text-amber-300">{message}</p>}</form></main>;

  return <main className="min-h-screen bg-[#050914] p-4 text-white md:p-8"><div className="mx-auto max-w-6xl">
    <header className="flex flex-wrap items-center justify-between gap-3"><div><h1 className="text-2xl font-black">Punjab Live TV · Admin</h1><p className="text-xs text-slate-400">Customers · Subscriptions · Channels · Playback quality</p></div><button onClick={()=>signOut(auth)} className={buttonClass}>Logout</button></header>
    <nav className="my-6 flex flex-wrap gap-2">{[['overview','Overview'],['live','Live Monitoring'],['customers','Customers & Plans'],['channels','Channel Manager'],['monitor','Playback Monitor']].map(([id,label])=><button key={id} onClick={()=>setTab(id)} className={tab===id?'rounded-lg bg-red-600 px-4 py-2 text-xs font-bold':buttonClass}>{label}</button>)}</nav>
    {message && <p className="mb-4 rounded-lg border border-amber-400/20 bg-amber-400/10 p-3 text-sm text-amber-200">{message}</p>}
    {tab==='overview' && <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">{[['Total customers',customers.length],['Active customers',activeCustomers],['Live devices',activeLiveSessions.length],['Channels',channels.length]].map(([label,value])=><div key={label} className="rounded-xl border border-white/10 bg-[#111827] p-5"><p className="text-xs text-slate-400">{label}</p><p className="mt-2 text-3xl font-black">{value}</p></div>)}<div className="rounded-xl border border-white/10 bg-[#111827] p-5 sm:col-span-2 lg:col-span-4"><h2 className="mb-2 font-bold">Most played channels</h2>{channelStats.slice(0,8).map(s=><div key={s.name} className="flex flex-wrap justify-between gap-2 border-t border-white/5 py-2 text-sm"><span>{s.name}</span><span className="text-slate-400">{s.opens} opens · {s.errors} errors · {s.buffering}s buffering (recorded sessions)</span></div>)}</div></section>}
    {tab==='customers' && <section className="grid gap-5 lg:grid-cols-[minmax(280px,380px)_1fr]"><form onSubmit={saveCustomer} className="h-fit rounded-2xl border border-white/10 bg-[#111827] p-4"><h2 className="mb-3 text-lg font-bold">{editingCustomer?'Edit customer':'Add customer / subscription'}</h2><input className={inputClass+' mb-2'} placeholder="Customer name" value={customerForm.name} onChange={e=>setCustomerForm({...customerForm,name:e.target.value})} required/><input className={inputClass+' mb-2'} placeholder="Email (optional)" type="email" value={customerForm.email} onChange={e=>setCustomerForm({...customerForm,email:e.target.value})}/><input className={inputClass+' mb-2'} placeholder="Firebase UID (optional, link account)" value={customerForm.uid} onChange={e=>setCustomerForm({...customerForm,uid:e.target.value})}/><select className={inputClass+' mb-2'} value={customerForm.plan} onChange={e=>setCustomerForm({...customerForm,plan:e.target.value})}>{['Free','Trial','Monthly','Quarterly','Annual'].map(x=><option key={x}>{x}</option>)}</select><label className="mb-1 block text-xs text-slate-400">Subscription expiry</label><input className={inputClass+' mb-2'} type="date" value={customerForm.expiry} onChange={e=>setCustomerForm({...customerForm,expiry:e.target.value})}/><select className={inputClass+' mb-2'} value={customerForm.status} onChange={e=>setCustomerForm({...customerForm,status:e.target.value})}><option value="active">Active</option><option value="disabled">Disabled</option></select><textarea className={inputClass+' mb-3'} placeholder="Notes" value={customerForm.notes} onChange={e=>setCustomerForm({...customerForm,notes:e.target.value})}/><button className="w-full rounded-lg bg-red-600 p-3 font-bold">{editingCustomer?'Update customer':'Save customer'}</button>{editingCustomer&&<button type="button" onClick={()=>{setEditingCustomer('');setCustomerForm(blankCustomer)}} className={buttonClass + " mt-2 w-full"}>Cancel</button>}<p className="mt-3 text-[11px] leading-5 text-amber-200">This stores customer and subscription records. It does not yet create a Firebase login/password or enforce expiry at playback; secure account provisioning is a separate server-side step.</p></form><div><h2 className="mb-3 font-bold">Customers ({customers.length})</h2><div className="space-y-2">{customers.map(c=><article key={c.id} className="rounded-xl border border-white/10 bg-[#111827] p-3"><div className="flex flex-wrap items-start justify-between gap-2"><div><p className="font-bold">{c.name}</p><p className="text-xs text-slate-400">{c.email||'No email'} · {c.plan} · expires {asDate(c.expiry)}</p><p className="mt-1 break-all text-[10px] text-slate-500">UID: {c.uid||'Not linked'} · {c.status}</p></div><div className="flex gap-2"><button className={buttonClass} onClick={()=>toggleCustomer(c)}>{c.status==='active'?'Disable':'Enable'}</button><button className={buttonClass} onClick={()=>{setEditingCustomer(c.id);setCustomerForm({name:c.name||'',email:c.email||'',uid:c.uid||'',plan:c.plan||'Free',expiry:c.expiry||'',status:c.status||'active',notes:c.notes||''})}}>Edit</button></div></div></article>)}{!customers.length&&<p className="text-sm text-slate-400">No customers added yet.</p>}</div></div></section>}
    {tab==='channels' && <section className="grid gap-5 lg:grid-cols-[minmax(280px,380px)_1fr]"><div className="space-y-4"><form onSubmit={saveChannel} className="rounded-2xl border border-white/10 bg-[#111827] p-4"><h2 className="mb-3 text-lg font-bold">{editing?'Edit channel':'Add one channel'}</h2><input className={inputClass+' mb-2'} placeholder="Channel name" value={form.name} onChange={e=>setForm({...form,name:e.target.value})} required/><input className={inputClass+' mb-2'} placeholder="Stream URL (authorized HLS/M3U8)" value={form.url} onChange={e=>setForm({...form,url:e.target.value})} required/><input className={inputClass+' mb-2'} placeholder="Logo URL" value={form.logo} onChange={e=>setForm({...form,logo:e.target.value})}/><select className={inputClass+' mb-2'} value={form.language} onChange={e=>setForm({...form,language:e.target.value})}>{['Punjabi','Hindi','English','Other'].map(x=><option key={x}>{x}</option>)}</select><select className={inputClass+' mb-3'} value={form.category} onChange={e=>setForm({...form,category:e.target.value})}>{['Hindi Serials','Hindi Movies','Hindi Movies HD','Hindi Entertainment','Hindi News','Hindi Business News','Hindi Documentary / Discovery','Punjabi Entertainment','Entertainment','Movies','News','Business','Sports','Music','Kids','Religious','Documentary','Education','General'].map(x=><option key={x}>{x}</option>)}</select><button className="w-full rounded-lg bg-red-600 p-3 font-bold">{editing?'Update channel':'Save channel'}</button>{editing&&<button type="button" onClick={()=>{setEditing('');setForm(blankChannel)}} className={buttonClass+' mt-2 w-full'}>Cancel edit</button>}</form><div className="rounded-2xl border border-white/10 bg-[#111827] p-4"><h2 className="font-bold">Bulk channel import</h2><p className="my-2 text-xs leading-5 text-slate-400">Upload .m3u, .m3u8, .txt or JSON channel list. The app will parse channel names, logos, groups and stream URLs.</p><input type="file" accept=".m3u,.m3u8,.txt,.json,application/json,audio/x-mpegurl" onChange={importFile} className="w-full text-xs text-slate-300"/>{uploading&&<p className="mt-2 text-xs text-amber-200">Importing…</p>}</div></div><div><h2 className="mb-3 font-bold">Channels ({channels.length})</h2><div className="space-y-2">{channels.map(c=><article key={c.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/10 bg-[#111827] p-3"><div className="min-w-0"><p className="font-bold">{c.name}</p><p className="text-xs text-slate-400">{c.category} · {c.language} · {c.enabled===false?'OFF':'ON'}</p><p className="max-w-[520px] truncate text-[10px] text-slate-500">{c.url}</p></div><div className="flex gap-2"><button className={buttonClass} onClick={()=>toggleChannel(c)}>{c.enabled===false?'Turn ON':'Turn OFF'}</button><button className={buttonClass} onClick={()=>{setEditing(c.id);setForm({name:c.name||'',url:c.url||'',logo:c.logo||'',language:c.language||'Other',category:c.category||'General',country:c.country||'IN'})}}>Edit</button><button className={buttonClass+' text-red-300'} onClick={()=>deleteChannel(c)}>Delete</button></div></article>)}</div></div></section>}
    {tab==='live' && <section>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div><h2 className="text-lg font-bold">Live device & channel monitoring</h2><p className="text-xs text-slate-400">Updates in real time · sessions expire after 90 seconds without a heartbeat</p></div>
        <span className="rounded-full border border-emerald-400/30 bg-emerald-500/10 px-3 py-2 text-xs font-bold text-emerald-300">● {activeLiveSessions.length} live devices</span>
      </div>
      <div className="mb-5 grid gap-3 sm:grid-cols-3">
        <div className="rounded-xl border border-white/10 bg-[#111827] p-4"><p className="text-xs text-slate-400">Currently connected devices</p><p className="mt-2 text-3xl font-black">{activeLiveSessions.length}</p></div>
        <div className="rounded-xl border border-white/10 bg-[#111827] p-4"><p className="text-xs text-slate-400">Playing now</p><p className="mt-2 text-3xl font-black">{activeLiveSessions.filter(s=>s.status==='playing').length}</p></div>
        <div className="rounded-xl border border-white/10 bg-[#111827] p-4"><p className="text-xs text-slate-400">Different channels playing</p><p className="mt-2 text-3xl font-black">{liveChannelStats.length}</p></div>
      </div>
      <div className="mb-5 rounded-xl border border-white/10 bg-[#111827] p-4">
        <h3 className="mb-3 font-bold">Which channels are being watched?</h3>
        {liveChannelStats.length ? <div className="space-y-2">{liveChannelStats.map(row=><div key={row.name} className="flex flex-wrap items-center justify-between gap-2 border-t border-white/5 py-2 text-sm"><span className="font-semibold">{row.name}</span><span className="text-slate-300">{row.viewers} device(s) · {row.playing} playing · {row.paused} paused</span></div>)}</div> : <p className="text-sm text-slate-400">No active playback sessions. A viewer must open the app, accept playback diagnostics and play a channel.</p>}
      </div>
      <div className="overflow-x-auto rounded-xl border border-white/10">
        <table className="w-full min-w-[720px] text-left text-xs"><thead className="bg-[#111827] text-slate-300"><tr>{['Channel','Device','Status','Anonymous App ID','Last heartbeat'].map(x=><th key={x} className="p-3">{x}</th>)}</tr></thead>
          <tbody>{activeLiveSessions.sort((a,b)=>(b.lastSeen||0)-(a.lastSeen||0)).map(s=><tr key={s.id} className="border-t border-white/5"><td className="p-3 font-bold">{s.channelName||'Unknown'}</td><td className="p-3">{s.deviceType||'Device'}</td><td className="p-3"><span className={s.status==='playing'?'text-emerald-300':'text-amber-300'}>{s.status||'connecting'}</span></td><td className="max-w-40 truncate p-3 text-slate-400">{s.uid||'—'}</td><td className="p-3">{s.lastSeen?new Date(s.lastSeen).toLocaleTimeString():'—'}</td></tr>)}</tbody>
        </table>
        {!activeLiveSessions.length && <p className="p-4 text-sm text-slate-400">No live devices yet.</p>}
      </div>
      <p className="mt-3 text-[11px] leading-5 text-slate-500">Only channel playback sessions are counted, not people who merely open the home page. The app records anonymous app ID, device type and current channel only after the viewer accepts diagnostics. Counts can differ if multiple tabs are open on one device.</p>
    </section>}
    {tab==='monitor' && <section><div className="mb-4 flex flex-wrap items-center justify-between gap-3"><div><h2 className="text-lg font-bold">Customer playback monitor</h2><p className="text-xs text-slate-400">Latest playback events from app sessions</p></div><input className={inputClass+' max-w-xs'} placeholder="Filter by customer UID or channel" value={eventFilter} onChange={e=>setEventFilter(e.target.value)}/></div><div className="overflow-x-auto rounded-xl border border-white/10"><table className="w-full min-w-[760px] text-left text-xs"><thead className="bg-[#111827] text-slate-300"><tr>{['Time','Customer UID','Channel','Event','Buffering','Errors'].map(x=><th key={x} className="p-3">{x}</th>)}</tr></thead><tbody>{filteredEvents.slice(0,250).map(e=><tr key={e.uid+e.id} className="border-t border-white/5"><td className="p-3">{e.at?new Date(e.at).toLocaleString():'—'}</td><td className="max-w-36 truncate p-3">{e.uid}</td><td className="p-3">{e.channelName}</td><td className="p-3">{e.event}</td><td className="p-3">{e.bufferingSeconds||0}s</td><td className="p-3">{e.errorCount||0}</td></tr>)}</tbody></table>{!filteredEvents.length&&<p className="p-5 text-sm text-slate-400">No playback data yet. Enable Anonymous sign-in in Firebase Authentication and play a channel in the app.</p>}</div><p className="mt-3 text-[11px] leading-5 text-slate-500">Playback events show app-level playback, buffering and errors. They cannot prove the exact reason for a stall (for example broadcaster CDN, weak Wi-Fi or mobile network). Data is limited to the latest 1,000 events in this panel.</p></section>}
  </div></main>;
}
