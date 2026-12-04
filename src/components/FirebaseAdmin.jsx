import { useEffect, useState } from 'react';
import { onAuthStateChanged, signInWithEmailAndPassword, signOut } from 'firebase/auth';
import { onValue, push, ref, remove, set, update } from 'firebase/database';
import { auth, database, firebaseReady } from '../firebase';

const blank = { name: '', url: '', logo: '', language: 'Punjabi', category: 'Entertainment', country: 'IN' };

export default function FirebaseAdmin() {
  const [user, setUser] = useState(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [channels, setChannels] = useState([]);
  const [form, setForm] = useState(blank);
  const [editing, setEditing] = useState('');
  const [message, setMessage] = useState('');

  useEffect(() => {
    if (!auth) return undefined;
    return onAuthStateChanged(auth, setUser);
  }, []);

  useEffect(() => {
    if (!user || !database) return undefined;
    return onValue(ref(database, 'channels'), (snapshot) => {
      const value = snapshot.val() || {};
      setChannels(Object.entries(value).map(([id, item]) => ({ id, ...item })));
    });
  }, [user]);

  async function login(event) {
    event.preventDefault();
    try { await signInWithEmailAndPassword(auth, email.trim(), password); setMessage('Admin login successful.'); }
    catch (error) { setMessage(error.message || 'Login failed.'); }
  }

  async function save(event) {
    event.preventDefault();
    if (!form.name.trim() || !/^https?:\/\//i.test(form.url.trim())) {
      setMessage('Channel name and a valid http/https stream URL are required.');
      return;
    }
    const payload = { ...form, name: form.name.trim(), url: form.url.trim(), logo: form.logo.trim(), enabled: true, updatedAt: Date.now() };
    try {
      if (editing) await update(ref(database, 'channels/' + editing), payload);
      else await set(push(ref(database, 'channels')), { ...payload, createdAt: Date.now() });
      setForm(blank); setEditing(''); setMessage('Channel saved. Connected apps will receive the updated list.');
    } catch (error) { setMessage(error.message || 'Could not save channel.'); }
  }

  async function toggle(item) {
    await update(ref(database, 'channels/' + item.id), { enabled: item.enabled === false });
  }

  async function erase(item) {
    if (window.confirm('Delete ' + item.name + '?')) await remove(ref(database, 'channels/' + item.id));
  }

  if (!firebaseReady) return <div className="min-h-screen bg-[#050914] p-6 text-white"><h1 className="text-2xl font-bold">Punjab Live TV Admin</h1><p className="mt-3 text-amber-300">Firebase is not configured yet. Follow FIREBASE_SETUP.md and add the VITE_FIREBASE values.</p></div>;

  if (!user) return <main className="min-h-screen bg-[#050914] p-5 text-white"><form onSubmit={login} className="mx-auto mt-16 max-w-sm rounded-2xl border border-white/10 bg-[#111827] p-6"><h1 className="text-2xl font-black">Punjab Live TV Admin</h1><p className="my-4 text-sm text-slate-400">Administrator sign in</p><input className="mb-3 w-full rounded-lg bg-black/30 p-3" type="email" placeholder="Admin email" value={email} onChange={e=>setEmail(e.target.value)} required/><input className="mb-4 w-full rounded-lg bg-black/30 p-3" type="password" placeholder="Password" value={password} onChange={e=>setPassword(e.target.value)} required/><button className="w-full rounded-lg bg-red-600 p-3 font-bold">Login</button>{message && <p className="mt-3 text-xs text-amber-300">{message}</p>}</form></main>;

  return <main className="min-h-screen bg-[#050914] p-4 text-white md:p-8"><div className="mx-auto max-w-4xl"><div className="flex items-center justify-between"><h1 className="text-2xl font-black">Punjab Live TV · Admin</h1><button onClick={()=>signOut(auth)} className="rounded-lg border border-white/20 px-3 py-2 text-sm">Logout</button></div><form onSubmit={save} className="mt-6 grid gap-3 rounded-2xl border border-white/10 bg-[#111827] p-4 md:grid-cols-2"><h2 className="md:col-span-2 text-lg font-bold">{editing ? 'Edit channel' : 'Add channel'}</h2><input className="rounded-lg bg-black/30 p-3" placeholder="Channel name" value={form.name} onChange={e=>setForm({...form,name:e.target.value})} required/><input className="rounded-lg bg-black/30 p-3" placeholder="Stream URL (.m3u8)" value={form.url} onChange={e=>setForm({...form,url:e.target.value})} required/><input className="rounded-lg bg-black/30 p-3" placeholder="Logo URL (optional)" value={form.logo} onChange={e=>setForm({...form,logo:e.target.value})}/><select className="rounded-lg bg-[#080d18] p-3" value={form.language} onChange={e=>setForm({...form,language:e.target.value})}><option>Punjabi</option><option>Hindi</option><option>English</option><option>Other</option></select><select className="rounded-lg bg-[#080d18] p-3" value={form.category} onChange={e=>setForm({...form,category:e.target.value})}>{['Entertainment','News','Sports','Music','Kids','Religious','Documentary','General'].map(x=><option key={x}>{x}</option>)}</select><input className="rounded-lg bg-black/30 p-3" placeholder="Country code (IN)" value={form.country} onChange={e=>setForm({...form,country:e.target.value})}/><button className="rounded-lg bg-red-600 p-3 font-bold md:col-span-2">{editing ? 'Update channel' : 'Save channel'}</button>{editing && <button type="button" onClick={()=>{setForm(blank);setEditing('')}} className="rounded-lg border border-white/20 p-3 md:col-span-2">Cancel edit</button>}</form>{message && <p className="mt-3 text-sm text-amber-300">{message}</p>}<h2 className="mb-3 mt-8 text-lg font-bold">Channels ({channels.length})</h2><div className="space-y-2">{channels.map(item=><div key={item.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/10 bg-[#111827] p-3"><div className="min-w-0"><p className="font-bold">{item.name}</p><p className="truncate text-xs text-slate-400">{item.category} · {item.language} · {item.enabled === false ? 'OFF' : 'ON'}</p></div><div className="flex gap-2"><button onClick={()=>toggle(item)} className="rounded-lg border border-white/20 px-3 py-2 text-xs">{item.enabled === false ? 'Turn ON' : 'Turn OFF'}</button><button onClick={()=>{setEditing(item.id);setForm({name:item.name||'',url:item.url||'',logo:item.logo||'',language:item.language||'Other',category:item.category||'General',country:item.country||'IN'})}} className="rounded-lg border border-white/20 px-3 py-2 text-xs">Edit</button><button onClick={()=>erase(item)} className="rounded-lg border border-red-500/40 px-3 py-2 text-xs text-red-300">Delete</button></div></div>)}</div></div></main>;
}
