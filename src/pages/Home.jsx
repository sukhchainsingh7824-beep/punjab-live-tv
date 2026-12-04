import { useEffect, useMemo, useRef, useState } from 'react';
import ApperIcon from '../components/ApperIcon';

const DATA_URL = 'https://raw.githubusercontent.com/famelack/famelack-data/main/tv/categories/all.json';

function pick(obj, keys) {
  for (const key of keys) {
    const value = obj?.[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

function getRows(payload) {
  if (Array.isArray(payload)) return payload;
  if (!payload || typeof payload !== 'object') return [];
  for (const key of ['channels', 'items', 'data', 'results', 'streams']) {
    if (Array.isArray(payload[key])) return payload[key];
  }
  return Object.values(payload).find(Array.isArray) || [];
}

function normalizeLanguage(value) {
  const codes = Array.isArray(value) ? value : [value];
  const map = { pan: 'Punjabi', pun: 'Punjabi', pa: 'Punjabi', hin: 'Hindi', hi: 'Hindi', eng: 'English', en: 'English' };
  return [...new Set(codes.map((code) => map[String(code).toLowerCase()] || map[String(code).toLowerCase().split('-')[0]]).filter(Boolean))];
}

function normalizeChannel(item, index) {
  const name = pick(item, ['name', 'title', 'channel', 'display_name']) || 'Unnamed channel';
  const url = pick(item, ['url', 'stream', 'stream_url', 'src', 'playback_url', 'embed_url']) || item.sources?.streams?.[0] || item.sources?.youtube?.[0] || '';
  const logo = pick(item, ['logo', 'logo_url', 'icon', 'image']);
  const country = (pick(item, ['country', 'country_name', 'countryCode']) || 'Unknown').toUpperCase();
  const rawLanguages = item.languages || item.language || item.lang;
  const language = normalizeLanguage(rawLanguages).join(', ') || 'Other';
  const category = pick(item, ['category', 'group', 'genre', '_category']) || 'General';
  const quality = pick(item, ['quality', 'resolution', 'video_quality', 'definition']).toLowerCase();
  const is4k = /4k|2160|uhd/.test([quality, name, url].join(' ').toLowerCase());
  return { id: String(item.id || item.nanoid || item.slug || index), name, url, logo, country, language, category, is4k };
}


function ChannelPlayer({ channel }) {
  const videoRef = useRef(null);
  const [playError, setPlayError] = useState('');
  const [playNotice, setPlayNotice] = useState('');
  useEffect(() => {
    let hls;
    let cancelled = false;
    setPlayError('');
    setPlayNotice('');
    const video = videoRef.current;
    if (!video || !channel?.url) {
      setPlayError('This channel has no playable stream link in the directory.');
      return undefined;
    }
    const tryAutoPlay = () => {
      if (cancelled) return;
      video.play().catch(() => {
        setPlayNotice('Auto-play was blocked by your browser. Press Play once to start the channel.');
      });
    };
    const start = async () => {
      try {
        const HlsModule = await import('hls.js');
        const Hls = HlsModule.default;
        if (cancelled) return;
        video.addEventListener('canplay', tryAutoPlay, { once: true });
        if (Hls.isSupported()) {
          hls = new Hls({ enableWorker: true });
          hls.loadSource(channel.url);
          hls.attachMedia(video);
          hls.on(Hls.Events.ERROR, (_event, data) => {
            if (data.fatal) setPlayError('Stream could not play. It may be offline, blocked, or unsupported.');
          });
        } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
          video.src = channel.url;
          video.load();
        } else {
          setPlayError('This browser does not support this stream format.');
        }
      } catch {
        setPlayError('Player could not load. Please refresh and try again.');
      }
    };
    start();
    return () => {
      cancelled = true;
      if (hls) hls.destroy();
      video.pause();
      video.removeAttribute('src');
      video.load();
    };
  }, [channel?.url]);
  return (
    <div className="mt-5">
      <video ref={videoRef} controls playsInline className="aspect-video w-full rounded-xl bg-black" />
      {playError && <p className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs leading-5 text-amber-200">{playError}</p>}
      {playNotice && <p className="mt-2 text-xs text-amber-200">{playNotice}</p>}
      {!playError && !playNotice && <p className="mt-2 text-xs text-slate-500">Trying to start automatically. Playback depends on stream availability and broadcaster permissions.</p>}
    </div>
  );
}

export default function Home() {
  const [channels, setChannels] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [language, setLanguage] = useState('All');
  const [category, setCategory] = useState('All');
  const [selected, setSelected] = useState(null);
  const [showAll, setShowAll] = useState(true);
  const [lastSync, setLastSync] = useState(null);
  const [adminOpen, setAdminOpen] = useState(false);

  async function syncChannels() {
    setLoading(true);
    setError('');
    try {
      const response = await fetch(DATA_URL, { cache: 'no-store' });
      if (!response.ok) throw new Error('Channel directory is temporarily unavailable.');
      const payload = await response.json();
      const categoryNames = ['news', 'top-news', 'sports', 'entertainment', 'movies', 'music', 'kids', 'religious', 'documentary', 'education', 'business', 'lifestyle', 'weather', 'animation', 'auto', 'classic', 'comedy', 'cooking', 'culture', 'family', 'science', 'travel', 'public', 'general'];
      const allResponse = await fetch(DATA_URL, { cache: 'no-store' });
      if (!allResponse.ok) throw new Error('Channel directory is temporarily unavailable.');
      const allChannels = getRows(await allResponse.json()).filter((item) => normalizeLanguage(item.languages || item.language || item.lang).length > 0).map((item, index) => normalizeChannel(item, index));
      const categoryResults = await Promise.all(categoryNames.map(async (name) => {
        try {
          const res = await fetch(`https://raw.githubusercontent.com/famelack/famelack-data/main/tv/categories/${name}.json`, { cache: 'no-store' });
          if (!res.ok) return [];
          return getRows(await res.json()).filter((item) => name === 'sports' || normalizeLanguage(item.languages || item.language || item.lang).length > 0).map((item, index) => normalizeChannel({ ...item, _category: name.replace(/-/g, ' ') }, index));
        } catch { return []; }
      }));
      const categorized = [...allChannels, ...categoryResults.flat()];
      const byId = new Map();
      categorized.forEach((channel) => {
        const key = channel.id || channel.name;
        const existing = byId.get(key);
        if (existing) existing.category = [...new Set([...existing.category.split(', '), channel.category])].join(', ');
        else byId.set(key, channel);
      });
      const parsed = Array.from(byId.values()).filter((channel) => {
        const text = `${channel.name} ${channel.category} ${channel.url}`.toLowerCase();
        const nonLiveTerms = /movie|movies|trailer|video on demand|\bvod\b|web series|short film|film promo/;
        return !nonLiveTerms.test(text);
      });
      if (!parsed.length) throw new Error('No live TV channels are available in the directory right now.');
      setChannels(parsed);
      setLastSync(new Date());
    } catch (err) {
      setError(err.message || 'Could not load channel data.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    syncChannels();
    const interval = window.setInterval(syncChannels, 24 * 60 * 60 * 1000);
    return () => window.clearInterval(interval);
  }, []);

  const languages = ['All', 'Punjabi', 'Hindi', 'English'];
  const categories = ['All', 'News', 'Sports', 'Entertainment', 'Movies', 'Music', 'Kids', 'Religious', 'Documentary', 'Education', 'Business', 'Lifestyle', 'Weather', 'General'];
  const visible = useMemo(() => channels.filter((channel) => {
    const matchesQuality = showAll || channel.is4k;
    const matchesSearch = channel.name.toLowerCase().includes(query.toLowerCase());
    const matchesLanguage = language === 'All' || channel.language.split(', ').includes(language);
    const matchesCategory = category === 'All' || channel.category.toLowerCase().includes(category.toLowerCase());
    return matchesQuality && matchesSearch && matchesLanguage && matchesCategory;
  }), [channels, showAll, query, language, category]);

  return (
    <main className="min-h-screen bg-[#080b10] text-white">
      <header className="sticky top-0 z-30 border-b border-white/10 bg-[#080b10]/95 backdrop-blur-xl">
        <div className="mx-auto flex max-w-[1440px] items-center justify-between gap-4 px-4 py-4 lg:px-8">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-red-600 text-lg font-black tracking-tight">P</div>
            <div>
              <p className="text-lg font-bold tracking-tight">PUNJAB <span className="text-red-500">LIVE</span></p>
              <p className="text-[10px] font-semibold uppercase tracking-[0.28em] text-slate-400">Ultra HD television</p>
            </div>
          </div>
          <nav className="hidden items-center gap-7 text-sm text-slate-300 md:flex">
            <a href="#channels" className="transition hover:text-white">Channels</a>
            <a href="#languages" className="transition hover:text-white">Languages</a>
            <a href="#about" className="transition hover:text-white">About</a>
          </nav>
          <button onClick={() => setAdminOpen(true)} className="rounded-lg border border-white/15 px-3 py-2 text-xs font-semibold text-slate-200 transition hover:border-red-500 hover:text-white">Admin tools</button>
        </div>
      </header>

      <section className="relative overflow-hidden border-b border-white/10">
        <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_75%_15%,rgba(190,30,45,0.24),transparent_45%),radial-gradient(ellipse_at_10%_90%,rgba(18,90,72,0.16),transparent_42%)]" />
        <div className="relative mx-auto grid max-w-[1440px] gap-10 px-4 py-16 lg:grid-cols-[1.2fr_0.8fr] lg:px-8 lg:py-24">
          <div className="max-w-3xl">
            <div className="mb-6 inline-flex items-center gap-2 rounded-full border border-red-500/30 bg-red-500/10 px-3 py-1.5 text-[11px] font-bold uppercase tracking-[0.2em] text-red-300">
              <span className="h-2 w-2 rounded-full bg-red-500 shadow-[0_0_12px_#ef4444]" /> Live channel directory
            </div>
            <h1 className="text-5xl font-black leading-[0.98] tracking-tight sm:text-6xl lg:text-7xl">Your world.<br /><span className="text-red-500">One screen.</span></h1>
            <p className="mt-6 max-w-xl text-base leading-7 text-slate-300">Discover Punjabi, Hindi and English television streams. Browse verified channel metadata and play compatible live sources.</p>
            <div className="mt-8 flex flex-wrap gap-3">
              <a href="#channels" className="rounded-lg bg-red-600 px-5 py-3 text-sm font-bold text-white shadow-lg shadow-red-950/40 transition hover:bg-red-500">Explore channels <span aria-hidden="true">→</span></a>
              <button onClick={syncChannels} className="rounded-lg border border-white/15 px-5 py-3 text-sm font-semibold text-slate-200 transition hover:bg-white/5"><ApperIcon name="RefreshCw" size={15} className="mr-2 inline" /> Sync directory</button>
            </div>
          </div>
          <div className="flex items-center justify-center">
            <div className="relative w-full max-w-md rounded-2xl border border-white/10 bg-gradient-to-br from-[#1b202b] to-[#0c1018] p-6 shadow-2xl shadow-black/50">
              <div className="flex items-center justify-between border-b border-white/10 pb-4">
                <span className="text-xs font-bold uppercase tracking-[0.2em] text-slate-400">Picture quality</span>
                <span className="rounded-md bg-emerald-500/15 px-2 py-1 text-[10px] font-bold text-emerald-300">UHD MODE</span>
              </div>
              <div className="py-8 text-center">
                <div className="text-7xl font-black tracking-tighter text-white">4K</div>
                <div className="mt-2 text-xs font-bold uppercase tracking-[0.32em] text-red-400">Ultra high definition</div>
                <p className="mt-5 text-sm leading-6 text-slate-400">Only channels with explicit 4K / UHD metadata are included in the 4K filter.</p>
              </div>
              <div className="grid grid-cols-3 gap-2 border-t border-white/10 pt-4 text-center">
                <div><p className="text-lg font-bold">{channels.filter((c) => c.is4k).length}</p><p className="text-[10px] uppercase tracking-wider text-slate-500">4K tagged</p></div>
                <div><p className="text-lg font-bold">{channels.length}</p><p className="text-[10px] uppercase tracking-wider text-slate-500">Directory</p></div>
                <div><p className="text-lg font-bold">24h</p><p className="text-[10px] uppercase tracking-wider text-slate-500">Sync cycle</p></div>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section id="channels" className="mx-auto max-w-[1440px] px-4 py-12 lg:px-8">
        <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.25em] text-red-400">Browse television</p>
            <h2 className="mt-2 text-3xl font-bold tracking-tight">Channel directory</h2>
            <p className="mt-2 text-sm text-slate-400">Famelack public dataset · refreshed when this app opens and every 24 hours while open</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button onClick={() => setShowAll(false)} className={`rounded-lg px-3 py-2 text-xs font-bold ${!showAll ? 'bg-red-600 text-white' : 'border border-white/15 text-slate-300'}`}>4K only</button>
            <button onClick={() => setShowAll(true)} className={`rounded-lg px-3 py-2 text-xs font-bold ${showAll ? 'bg-red-600 text-white' : 'border border-white/15 text-slate-300'}`}>All resolutions</button>
          </div>
        </div>

        <div className="mb-6 grid gap-3 md:grid-cols-[1fr_220px]">
          <div className="relative">
            <ApperIcon name="Search" size={18} className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-500" />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search channels..." className="h-12 w-full rounded-xl border border-white/10 bg-[#111722] pl-11 pr-4 text-sm text-white outline-none transition placeholder:text-slate-500 focus:border-red-500" />
          </div>
          <select value={language} onChange={(e) => setLanguage(e.target.value)} className="h-12 rounded-xl border border-white/10 bg-[#111722] px-4 text-sm text-white outline-none focus:border-red-500" aria-label="Filter by language">
            {languages.map((item) => <option key={item} value={item}>{item === 'All' ? 'All languages' : item}</option>)}
          </select>
        </div>

        <div id="languages" className="mb-7 flex flex-wrap gap-2">
          {categories.map((item) => <button key={item} onClick={() => setCategory(item)} className={`rounded-full px-4 py-2 text-xs font-semibold transition ${category === item ? 'bg-white text-black' : 'border border-white/10 bg-white/[0.03] text-slate-300 hover:bg-white/10'}`}>{item}</button>)}
        </div>

        {loading && <div className="rounded-xl border border-white/10 bg-white/[0.03] p-8 text-center text-sm text-slate-400">Loading channel directory…</div>}
        {!loading && error && <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-6 text-sm text-red-200">{error} <button onClick={syncChannels} className="ml-2 underline">Try again</button></div>}
        {!loading && !error && visible.length === 0 && <div className="rounded-xl border border-white/10 bg-white/[0.03] px-6 py-14 text-center"><div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-white/5"><ApperIcon name="Tv" size={25} className="text-slate-400" /></div><h3 className="text-lg font-bold">No matching verified 4K channels</h3><p className="mx-auto mt-2 max-w-lg text-sm leading-6 text-slate-400">The public directory may not label resolution consistently. Try “All resolutions” to browse available entries; that does not mean they are 4K.</p></div>}
        {!loading && visible.length > 0 && <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {visible.map((channel) => <button key={channel.id} onClick={() => setSelected(channel)} className="group flex min-h-[112px] items-center gap-4 rounded-xl border border-white/10 bg-[#111722] p-4 text-left transition hover:-translate-y-0.5 hover:border-red-500/50 hover:bg-[#171f2c]">
            <div className="flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-white/10 bg-[#080b10]">
              {channel.logo ? <img src={channel.logo} alt="" className="h-full w-full object-contain p-2" loading="lazy" /> : <ApperIcon name="Tv" size={24} className="text-slate-500" />}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2"><p className="truncate font-bold text-white">{channel.name}</p>{channel.is4k && <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[9px] font-black text-emerald-300">4K</span>}</div>
              <p className="mt-1 truncate text-xs text-slate-400">{channel.language} · {channel.country}</p>
              <p className="mt-2 text-[10px] font-semibold uppercase tracking-wider text-slate-500">{channel.category}</p>
            </div>
            <ApperIcon name="PlayCircle" size={21} className="shrink-0 text-slate-500 transition group-hover:text-red-400" />
          </button>)}
        </div>}
        <div className="mt-6 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-500">
          <span>Showing {visible.length} of {channels.length} directory entries</span>
          <span>{lastSync ? `Last synced ${lastSync.toLocaleTimeString()}` : 'Not synced yet'}</span>
        </div>
      </section>

      <section id="punjabi-movies" className="border-t border-white/10 bg-[#0b1018]">
        <div className="mx-auto max-w-[1440px] px-4 py-12 lg:px-8">
          <p className="text-xs font-bold uppercase tracking-[0.25em] text-red-400">Punjabi cinema worldwide</p>
          <h2 className="mt-2 text-3xl font-bold tracking-tight">Punjabi Movies & Trailers</h2>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-400">Explore Punjabi films, official trailers and legal streaming platforms. Availability and free viewing depend on the rights holder and your country.</p>
          <div className="mt-7 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <a href="https://www.youtube.com/results?search_query=official+Punjabi+full+movie+producer+channel" target="_blank" rel="noreferrer" className="rounded-xl border border-white/10 bg-[#111722] p-5 transition hover:border-red-500/50">
              <p className="text-lg font-bold">Free Punjabi Movies</p>
              <p className="mt-2 text-sm text-slate-400">Find full films uploaded by official production houses and rights holders on YouTube.</p>
              <span className="mt-4 inline-block text-sm font-semibold text-red-400">Browse official uploads ↗</span>
            </a>
            <a href="https://www.youtube.com/results?search_query=latest+Punjabi+movie+official+trailer" target="_blank" rel="noreferrer" className="rounded-xl border border-white/10 bg-[#111722] p-5 transition hover:border-red-500/50">
              <p className="text-lg font-bold">Latest Movie Trailers</p>
              <p className="mt-2 text-sm text-slate-400">Discover new Punjabi film announcements, teasers and official trailers.</p>
              <span className="mt-4 inline-block text-sm font-semibold text-red-400">Watch trailers ↗</span>
            </a>
            <a href="https://www.chaupal.tv/" target="_blank" rel="noreferrer" className="rounded-xl border border-white/10 bg-[#111722] p-5 transition hover:border-red-500/50">
              <p className="text-lg font-bold">Chaupal</p>
              <p className="mt-2 text-sm text-slate-400">Punjabi-focused movies and series on an official streaming service.</p>
              <span className="mt-4 inline-block text-sm font-semibold text-red-400">Visit Chaupal ↗</span>
            </a>
            <a href="https://www.zee5.com/" target="_blank" rel="noreferrer" className="rounded-xl border border-white/10 bg-[#111722] p-5 transition hover:border-red-500/50">
              <p className="text-lg font-bold">ZEE5</p>
              <p className="mt-2 text-sm text-slate-400">Browse Punjabi movies and regional entertainment where available.</p>
              <span className="mt-4 inline-block text-sm font-semibold text-red-400">Visit ZEE5 ↗</span>
            </a>
            <a href="https://www.primevideo.com/" target="_blank" rel="noreferrer" className="rounded-xl border border-white/10 bg-[#111722] p-5 transition hover:border-red-500/50">
              <p className="text-lg font-bold">Prime Video</p>
              <p className="mt-2 text-sm text-slate-400">Search for Punjabi films and check availability in your region.</p>
              <span className="mt-4 inline-block text-sm font-semibold text-red-400">Visit Prime Video ↗</span>
            </a>
          </div>
        </div>
      </section>

      <section id="about" className="border-t border-white/10 bg-[#0c1119]">
        <div className="mx-auto grid max-w-[1440px] gap-6 px-4 py-10 text-sm text-slate-400 md:grid-cols-2 lg:px-8">
          <div><p className="font-bold text-white">Punjab Live TV</p><p className="mt-2 max-w-lg leading-6">A channel discovery interface for Punjabi, Hindi and English audiences. Stream availability, quality and playback depend on each broadcaster's source.</p></div>
          <div><p className="font-semibold text-slate-200">Data attribution</p><p className="mt-2 leading-6">Channel metadata sourced from Famelack public dataset. Dataset licence does not grant rights to third-party broadcasts, logos or trademarks. Use streams only where you have permission.</p><a className="mt-2 inline-block text-red-400 hover:text-red-300" href="https://github.com/famelack/famelack-data" target="_blank" rel="noreferrer">View Famelack dataset ↗</a></div>
        </div>
      </section>

      {selected && <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4" onClick={() => setSelected(null)}>
        <div className="w-full max-w-xl rounded-2xl border border-white/10 bg-[#111722] p-6 shadow-2xl" onClick={(e) => e.stopPropagation()}>
          <div className="flex items-start justify-between gap-4"><div><p className="text-xs font-bold uppercase tracking-widest text-red-400">Channel details</p><h3 className="mt-2 text-2xl font-bold">{selected.name}</h3><p className="mt-1 text-sm text-slate-400">{selected.language} · {selected.country} · {selected.category}</p></div><button onClick={() => setSelected(null)} aria-label="Close" className="rounded-lg p-2 text-slate-400 hover:bg-white/10"><ApperIcon name="X" size={20} /></button></div>
          <div className="mt-5 rounded-xl border border-white/10 bg-black/30 p-4 text-sm leading-6 text-slate-300">
            {selected.is4k ? 'The dataset contains a 4K/UHD indicator for this entry; actual resolution is not verified.' : 'This entry is not marked as 4K in the dataset.'}
          </div>
          {selected.url ? <ChannelPlayer channel={selected} /> : <p className="mt-4 text-sm text-amber-200">No stream link is available for this channel.</p>}
          <button onClick={() => setSelected(null)} className="mt-5 w-full rounded-lg bg-red-600 px-4 py-3 text-sm font-bold text-white hover:bg-red-500">Close</button>
        </div>
      </div>}

      {adminOpen && <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4" onClick={() => setAdminOpen(false)}>
        <div className="w-full max-w-lg rounded-2xl border border-white/10 bg-[#111722] p-6" onClick={(e) => e.stopPropagation()}>
          <div className="flex items-center justify-between"><h3 className="text-xl font-bold">Admin tools</h3><button onClick={() => setAdminOpen(false)} aria-label="Close" className="rounded-lg p-2 text-slate-400 hover:bg-white/10"><ApperIcon name="X" size={20} /></button></div>
          <p className="mt-3 text-sm leading-6 text-slate-400">This first version includes public directory sync. A secure shared admin panel for adding, editing and removing channels needs a protected database and administrator sign-in; this preview does not store shared channel changes.</p>
          <button onClick={() => { setAdminOpen(false); syncChannels(); }} className="mt-5 w-full rounded-lg bg-red-600 px-4 py-3 text-sm font-bold text-white hover:bg-red-500">Sync public directory</button>
        </div>
      </div>}
    </main>
  );
}

export const route = { path: '/', layout: 'public', access: 'public' };
