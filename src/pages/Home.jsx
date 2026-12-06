import { useEffect, useMemo, useRef, useState } from 'react';
import ApperIcon from '../components/ApperIcon';
import Hls from 'hls.js';
import { get, ref, push, set, update, remove, onDisconnect } from 'firebase/database';
import { createUserWithEmailAndPassword, onAuthStateChanged, signInWithEmailAndPassword, updateProfile } from 'firebase/auth';
import { auth, database, firebaseReady } from '../firebase';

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
  const values = Array.isArray(value) ? value : [value];
  const codes = values.flatMap((item) => String(item || '').split(/[;,|]/).map((part) => part.trim()).filter(Boolean));
  const map = {
    pan: 'Punjabi', pun: 'Punjabi', pa: 'Punjabi', punjabi: 'Punjabi',
    hin: 'Hindi', hi: 'Hindi', hindi: 'Hindi',
    eng: 'English', en: 'English', english: 'English'
  };
  return [...new Set(codes.map((code) => {
    const normalized = String(code).toLowerCase();
    return map[normalized] || map[normalized.split('-')[0]];
  }).filter(Boolean))];
}

function normalizeLogoName(value) {
  return String(value || '').toLowerCase().replace(/\\b(hd|uhd|4k|fhd)\\b/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
}

function getDisplayCategory(channel) {
  const text = `${channel.name} ${channel.category}`.toLowerCase();
  const isHindi = channel.language.split(', ').includes('Hindi');
  if (isHindi && /movie|cinema|film/.test(text)) return channel.isHd ? 'Hindi Movies HD' : 'Hindi Movies';
  if (isHindi && /business|business news|market|finance|stock|economy|money/.test(text)) return 'Hindi Business News';
  if (isHindi && /documentary|discovery|science|nature|wildlife|history/.test(text)) return 'Hindi Discovery / Documentary';
  if (isHindi && /news|समाचार|खबर/.test(text)) return 'Hindi News';
  if (isHindi && /serial|drama|series|entertainment|general|fiction/.test(text)) return 'Hindi Serials';
  if (isHindi) return 'Hindi Entertainment';
  if (/news/.test(text)) return 'News';
  if (/sport/.test(text)) return 'Sports';
  if (/music/.test(text)) return 'Music';
  if (/kids|cartoon|animation|children/.test(text)) return 'Kids';
  if (/religious|faith|worship|spiritual/.test(text)) return 'Religious';
  if (/documentary|science|nature/.test(text)) return 'Documentary';
  if (channel.language.split(', ').includes('Punjabi')) return 'Punjabi';
  return channel.category || 'General';
}

function normalizeChannel(item, index) {
  const name = pick(item, ['name', 'title', 'channel', 'display_name']) || 'Unnamed channel';
  const url = pick(item, ['url', 'stream', 'stream_url', 'src', 'playback_url', 'embed_url']) || item.sources?.streams?.[0] || item.sources?.youtube?.[0] || '';
  const logoValue = item.logo ?? item.logo_url ?? item['tvg-logo'] ?? item.tvg_logo ?? item.icon ?? item.image ?? item.image_url ?? item.thumbnail ?? item.branding?.logo ?? item.assets?.logo;
  const logo = typeof logoValue === 'string' ? logoValue : (logoValue && typeof logoValue === 'object' ? pick(logoValue, ['url', 'src', 'href', 'light', 'dark']) : '');
  const country = (pick(item, ['country', 'country_name', 'countryCode']) || 'Unknown').toUpperCase();
  const rawLanguages = item.languages || item.language || item.lang;
  const language = normalizeLanguage(rawLanguages).join(', ') || 'Other';
  const category = pick(item, ['category', 'group', 'genre', '_category']) || 'General';
  const quality = pick(item, ['quality', 'resolution', 'video_quality', 'definition']).toLowerCase();
  const qualityText = [quality, name, url].join(' ').toLowerCase();
  const is4k = /4k|2160|uhd/.test(qualityText);
  const isHd = is4k || /\bhd\b|1080|720|fhd/.test(qualityText);
  const stableId = item.id || item.nanoid || item.slug || `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${url.slice(0, 48)}`;
  return { id: String(stableId), name, url, logo, country, language, category, is4k, isHd };
}


function ChannelPlayer({ channel, analyticsConsent }) {
  const videoRef = useRef(null);
  const [playError, setPlayError] = useState('');
  const [playNotice, setPlayNotice] = useState('');
  const sessionRef = useRef({ uid: null, startedAt: Date.now(), bufferingMs: 0, bufferStartedAt: null, errors: 0, channelId: channel?.id, channelName: channel?.name });
  useEffect(() => {
    let hls;
    let cancelled = false;
    const video = videoRef.current;
    const session = sessionRef.current;
    session.startedAt = Date.now();
    session.channelId = channel?.id;
    session.channelName = channel?.name;
    session.bufferingMs = 0;
    session.bufferStartedAt = null;
    session.errors = 0;
    setPlayError('');
    setPlayNotice('');
    let presenceRef = null;
    let heartbeatTimer = null;
    let stopped = false;
    let authPromise = Promise.resolve(null);
    if (firebaseReady && auth && database) {
      authPromise = (auth.currentUser ? Promise.resolve(auth.currentUser) : Promise.resolve(null))
        .then(async (credential) => {
          session.uid = credential.user.uid;
          if (!stopped) {
            const presenceKey = push(ref(database, 'liveSessions')).key;
            presenceRef = ref(database, 'liveSessions/' + presenceKey);
            const presence = {
              uid: session.uid,
              channelId: session.channelId || '',
              channelName: session.channelName || 'Unknown',
              status: 'connecting',
              deviceType: /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent) ? 'Mobile' : 'TV / Desktop',
              lastSeen: Date.now()
            };
            if (!stopped) {
              await set(presenceRef, presence);
              await onDisconnect(presenceRef).remove();
              heartbeatTimer = window.setInterval(() => {
                if (presenceRef && !stopped) update(presenceRef, { lastSeen: Date.now() }).catch((error) => console.warn('Presence heartbeat failed:', error));
              }, 30000);
            }
          }
          return credential.user.uid;
        })
        .catch((error) => { console.warn('Playback sign-in or presence unavailable:', error); return null; });
    }
    const record = async (eventName, extra = {}) => {
      if (!firebaseReady || !database || localStorage.getItem('punjab-live-tv-analytics-consent') !== 'yes') return;
      const uid = session.uid || await authPromise;
      if (!uid) return;
      const eventRef = push(ref(database, 'playbackEvents/' + uid));
      await set(eventRef, {
        channelId: session.channelId || '',
        channelName: session.channelName || 'Unknown',
        event: eventName,
        at: Date.now(),
        durationSeconds: Math.max(0, Math.round((Date.now() - session.startedAt) / 1000)),
        bufferingSeconds: Math.round(session.bufferingMs / 1000),
        errorCount: session.errors,
        ...extra
      }).catch((error) => console.warn('Playback analytics write failed:', error));
    };
    if (!video || !channel?.url) {
      setPlayError('This channel has no playable stream link in the directory.');
      return undefined;
    }
    const setPresenceStatus = (status) => {
      if (presenceRef) update(presenceRef, {
        channelId: session.channelId || '',
        channelName: session.channelName || 'Unknown',
        status,
        lastSeen: Date.now()
      }).catch((error) => console.warn('Presence update failed:', error));
    };
    const onPlaying = () => {
      setPresenceStatus('playing');
      if (session.bufferStartedAt) {
        session.bufferingMs += Date.now() - session.bufferStartedAt;
        session.bufferStartedAt = null;
        record('buffer_end');
      } else record('playing');
    };
    const onWaiting = () => {
      if (!session.bufferStartedAt) {
        session.bufferStartedAt = Date.now();
        record('buffer_start');
      }
    };
    const onPause = () => { setPresenceStatus('paused'); record('paused'); };
    const onError = () => { session.errors += 1; record('playback_error'); };
    video.addEventListener('playing', onPlaying);
    video.addEventListener('waiting', onWaiting);
    video.addEventListener('stalled', onWaiting);
    video.addEventListener('pause', onPause);
    video.addEventListener('error', onError);
    record('channel_open');
    const tryAutoPlay = () => {
      if (!cancelled) video.play().catch(() => setPlayNotice('Auto-play was blocked. Press Play to start.'));
    };
    const start = () => {
      try {
        video.addEventListener('canplay', tryAutoPlay, { once: true });
        if (Hls.isSupported()) {
          hls = new Hls({ enableWorker: true });
          hls.loadSource(channel.url);
          hls.attachMedia(video);
          hls.on(Hls.Events.ERROR, (_event, data) => {
            if (data.fatal) {
              session.errors += 1;
              record('hls_fatal_error', { errorType: data.type || 'unknown', errorDetails: data.details || '' });
              setPlayError('Stream could not play. It may be offline, blocked, or unsupported.');
            }
          });
        } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
          video.src = channel.url;
          video.load();
        } else setPlayError('This browser does not support this stream format.');
      } catch (error) {
        session.errors += 1;
        record('player_setup_error');
        setPlayError(`Player setup failed: ${error?.message || 'unknown error'}`);
      }
    };
    start();
    return () => {
      cancelled = true;
      if (session.bufferStartedAt) session.bufferingMs += Date.now() - session.bufferStartedAt;
      record('channel_close');
      stopped = true;
      if (heartbeatTimer) window.clearInterval(heartbeatTimer);
      if (presenceRef) remove(presenceRef).catch((error) => console.warn('Presence cleanup failed:', error));
      video.removeEventListener('playing', onPlaying);
      video.removeEventListener('waiting', onWaiting);
      video.removeEventListener('stalled', onWaiting);
      video.removeEventListener('pause', onPause);
      video.removeEventListener('error', onError);
      if (hls) hls.destroy();
      video.pause();
      video.removeAttribute('src');
      video.load();
    };
  }, [channel?.id, channel?.url, analyticsConsent]);
  return (
    <div className="flex h-full w-full flex-col items-center justify-center">      <video ref={videoRef} controls playsInline className="h-full max-h-full w-full bg-black object-contain" />
      {playError && <p className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs leading-5 text-amber-200">{playError}</p>}
      {playNotice && <p className="mt-2 text-xs text-amber-200">{playNotice}</p>}
    </div>
  );
}

function ChannelLogo({ channel, className = '' }) {
  const [failed, setFailed] = useState(false);
  const initials = channel.name.split(/\\s+/).filter(Boolean).slice(0, 2).map((word) => word[0]).join('').toUpperCase();
  if (channel.logo && !failed) {
    return <img src={channel.logo} alt={channel.name} onError={() => setFailed(true)} className={className || "h-14 w-14 object-contain"} loading="lazy"/>;
  }
  return <div aria-label={channel.name} className={`flex h-14 w-14 items-center justify-center rounded-xl bg-slate-800 text-base font-black text-white ${className}`}>{initials || 'TV'}</div>;
}

function ChannelRow({ title, items, onSelect }) {
  if (!items.length) return null;  return (
    <section className="border-t border-white/10 px-4 py-7 lg:px-8">
      <div className="mb-4 flex items-end justify-between">
        <div><p className="text-[10px] font-black uppercase tracking-[.25em] text-red-400">Punjab Live TV</p><h2 className="mt-1 text-xl font-black text-white">{title}</h2></div>
        <span className="text-[11px] text-slate-400">{items.length} channels</span>
      </div>
      <div className="flex snap-x gap-3 overflow-x-auto pb-3">
        {items.slice(0, 30).map((channel) => (
          <button key={channel.id} onClick={() => onSelect(channel)} className="w-40 shrink-0 snap-start overflow-hidden rounded-xl border border-white/10 bg-[#111827] text-left transition hover:border-red-500 sm:w-48">
            <div className="relative flex aspect-video items-center justify-center bg-gradient-to-br from-[#1e293b] to-[#050914] p-4">
              <ChannelLogo channel={channel} />
              <span className="absolute left-2 top-2 rounded bg-red-600 px-2 py-0.5 text-[9px] font-black">LIVE</span>
            </div>
            <div className="p-3"><p className="truncate text-xs font-bold text-white">{channel.name}</p><p className="mt-1 truncate text-[10px] text-slate-400">{channel.country}</p></div>
          </button>
        ))}
      </div>
    </section>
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
  const [favorites, setFavorites] = useState(() => { try { return JSON.parse(localStorage.getItem('punjab-live-tv-favorites') || '[]'); } catch { return []; } });
  const [recentIds, setRecentIds] = useState(() => { try { return JSON.parse(localStorage.getItem('punjab-live-tv-recent') || '[]'); } catch { return []; } });
  const [showAll, setShowAll] = useState(true);
  const [channelNumberInput, setChannelNumberInput] = useState('');
  const [remoteFocusIndex, setRemoteFocusIndex] = useState(0);
  const [remoteListActive, setRemoteListActive] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [lastSync, setLastSync] = useState(null);
  const [adminOpen, setAdminOpen] = useState(false);
  const [voiceStatus, setVoiceStatus] = useState('');
  const [installPrompt, setInstallPrompt] = useState(null);
  const [analyticsConsent, setAnalyticsConsent] = useState(() => localStorage.getItem('punjab-live-tv-analytics-consent') || '');
  const [accountUser, setAccountUser] = useState(auth.currentUser);
  const [authReady, setAuthReady] = useState(false);
  const [authMode, setAuthMode] = useState('signup');
  const [accountName, setAccountName] = useState('');
  const [accountEmail, setAccountEmail] = useState('');
  const [accountPassword, setAccountPassword] = useState('');
  const [authMessage, setAuthMessage] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  useEffect(() => onAuthStateChanged(auth, (user) => { setAccountUser(user); setAuthReady(true); }), []);
  async function submitAccount(event) {
    event.preventDefault(); setAuthBusy(true); setAuthMessage('');
    try {
      if (authMode === 'signup') {
        if (accountPassword.length < 6) throw new Error('Password ਘੱਟੋ-ਘੱਟ 6 ਅੱਖਰਾਂ ਦਾ ਹੋਣਾ ਚਾਹੀਦਾ ਹੈ।');
        const credential = await createUserWithEmailAndPassword(auth, accountEmail.trim(), accountPassword);
        if (accountName.trim()) await updateProfile(credential.user, { displayName: accountName.trim() });
      } else await signInWithEmailAndPassword(auth, accountEmail.trim(), accountPassword);
    } catch (error) {
      const messages = {'auth/email-already-in-use':'ਇਹ ਈਮੇਲ ਪਹਿਲਾਂ ਹੀ ਰਜਿਸਟਰ ਹੈ। Login ਕਰੋ।','auth/invalid-email':'ਈਮੇਲ ਠੀਕ ਨਹੀਂ ਹੈ।','auth/weak-password':'ਪਾਸਵਰਡ ਘੱਟੋ-ਘੱਟ 6 ਅੱਖਰਾਂ ਦਾ ਰੱਖੋ।','auth/invalid-credential':'ਈਮੇਲ ਜਾਂ ਪਾਸਵਰਡ ਗਲਤ ਹੈ।','auth/network-request-failed':'ਇੰਟਰਨੈੱਟ ਕਨੈਕਸ਼ਨ ਚੈੱਕ ਕਰੋ।'};
      setAuthMessage(messages[error.code] || error.message || 'ਖਾਤਾ ਖੋਲ੍ਹਣ ਵਿੱਚ ਸਮੱਸਿਆ ਆਈ।');
    } finally { setAuthBusy(false); }
  }

  useEffect(() => { try { localStorage.setItem('punjab-live-tv-favorites', JSON.stringify(favorites)); } catch (error) { console.warn('Could not save favorites:', error); } }, [favorites]);
  useEffect(() => { try { localStorage.setItem('punjab-live-tv-recent', JSON.stringify(recentIds)); } catch (error) { console.warn('Could not save recent channels:', error); } }, [recentIds]);

  function openChannel(channel) {
    setRecentIds((current) => [channel.id, ...current.filter((id) => id !== channel.id)].slice(0, 20));
    setSelected(channel);
  }

  function toggleFavorite(channel) {
    setFavorites((current) => current.includes(channel.id) ? current.filter((id) => id !== channel.id) : [...current, channel.id]);
  }

  function startVoiceControl() {
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) {
      setVoiceStatus('Voice search is not supported in this TV browser. Use Android TV voice search or the remote arrows.');
      return;
    }
    const recognition = new SpeechRecognition();
    recognition.lang = 'pa-IN';
    recognition.interimResults = false;
    recognition.maxAlternatives = 3;
    setVoiceStatus('Listening… say a channel name');
    recognition.onresult = (event) => {
      const alternatives = Array.from(event.results?.[0] || []).map((item) => item.transcript?.toLowerCase().trim()).filter(Boolean);
      const spoken = alternatives[0] || '';
      if (!spoken) return;
      if (/next channel|ਅਗਲਾ ਚੈਨਲ|अगला चैनल|next|ਅਗਲਾ|अगला/.test(spoken)) {
        setSelected((current) => {
          const list = visible.filter((item) => item.url);
          const index = list.findIndex((item) => item.id === current?.id);
          return list[(index + 1 + list.length) % list.length] || current;
        });
      } else if (/previous channel|ਪਿਛਲਾ ਚੈਨਲ|पिछला चैनल|previous|ਪਿਛਲਾ|पिछला/.test(spoken)) {
        setSelected((current) => {
          const list = visible.filter((item) => item.url);
          const index = list.findIndex((item) => item.id === current?.id);
          return list[(index - 1 + list.length) % list.length] || current;
        });
      } else {
        const cleanVoice = (value) => value
          .toLowerCase()
          .replace(/^(please\\s+)?(play|open|watch|tune to|show me|start)\\s+/i, '')
          .replace(/^(ਚਲਾਓ|ਚਲਾ|ਲਗਾਓ|ਖੋਲ੍ਹੋ|ਦਿਖਾਓ|ਚੈਨਲ)\\s*/u, '')
          .replace(/\\s+(channel|tv|ਚੈਨਲ|ਟੀਵੀ)$/u, '')
          .replace(/[^a-z0-9\\u0A00-\\u0A7F]+/gu, ' ')
          .trim();
        const candidates = alternatives.map(cleanVoice).filter(Boolean);
        const available = channels.filter((item) => item.url);
        let match = null;
        for (const phrase of candidates) {
          match = available.find((item) => cleanVoice(item.name) === phrase)
            || available.find((item) => cleanVoice(item.name).includes(phrase) || phrase.includes(cleanVoice(item.name)));
          if (match) break;
        }
        if (!match && candidates.length) {
          const ranked = available.map((item) => {
            const name = cleanVoice(item.name);
            const nameTokens = new Set(name.split(' '));
            const phraseTokens = new Set(candidates[0].split(' '));
            const overlap = [...phraseTokens].filter((token) => nameTokens.has(token)).length;
            return { item, score: overlap / Math.max(phraseTokens.size, 1) };
          }).sort((a, b) => b.score - a.score);
          if (ranked[0]?.score >= 0.75 && ranked[0].score > (ranked[1]?.score || 0)) match = ranked[0].item;
        }
        if (match) {
          openChannel(match);
          setVoiceStatus(`Playing ${match.name}`);
          return;
        }
        setQuery(candidates[0] || spoken);
        setVoiceStatus(`Channel not found: “${spoken}”. Just say the channel name.`);
        return;
      }
      setVoiceStatus(`Heard: ${spoken}`);
    };
    recognition.onerror = () => setVoiceStatus('Could not hear that. Check microphone permission and try again.');
    recognition.onend = () => setVoiceStatus((current) => current === 'Listening… say a channel name' ? '' : current);
    try { recognition.start(); } catch { setVoiceStatus('Microphone is busy. Try again.'); }
  }

  async function syncChannels() {
    setLoading(true);
    setError('');
    try {
      const response = await fetch(DATA_URL, { cache: 'no-store' });
      if (!response.ok) throw new Error('Channel directory is temporarily unavailable.');
      const allPayload = await response.json();
      let logoByName = new Map();
      try {
        const [channelRes, logoRes] = await Promise.all([
          fetch('https://iptv-org.github.io/api/channels.json', { cache: 'force-cache' }),
          fetch('https://iptv-org.github.io/api/logos.json', { cache: 'force-cache' })
        ]);
        if (channelRes.ok && logoRes.ok) {
          const [channelCatalog, logoCatalog] = await Promise.all([channelRes.json(), logoRes.json()]);
          const logoById = new Map(logoCatalog.filter((entry) => entry.in_use && entry.url).map((entry) => [entry.channel, entry.url]));
          logoByName = new Map(channelCatalog.map((entry) => [normalizeLogoName(entry.name), logoById.get(entry.id)]).filter(([name, url]) => name && url));
        }
      } catch (logoError) {
        console.warn('Channel logo directory unavailable:', logoError);
      }
      const categoryNames = ['news', 'top-news', 'sports', 'entertainment', 'movies', 'music', 'kids', 'religious', 'documentary', 'education', 'business', 'lifestyle', 'weather', 'animation', 'auto', 'classic', 'comedy', 'cooking', 'culture', 'family', 'science', 'travel', 'public', 'general'];
      const allChannels = getRows(allPayload).filter((item) => normalizeLanguage(item.languages || item.language || item.lang).length > 0).map((item, index) => normalizeChannel(item, index));
      let customChannels = [];
      try {
        const customRes = await fetch('/custom-channels.json', { cache: 'no-store' });
        if (customRes.ok) {
          const customPayload = await customRes.json();
          customChannels = getRows(customPayload)
            .filter((item) => pick(item, ['name', 'title']) && pick(item, ['url', 'stream', 'stream_url']))
            .map((item, index) => normalizeChannel({ ...item, _category: item.category || 'General' }, index));
        }
      } catch (customError) {
        console.warn('GitHub custom channel list unavailable:', customError);
      }
      const categoryResults = await Promise.all(categoryNames.map(async (name) => {
        try {
          const res = await fetch(`https://raw.githubusercontent.com/famelack/famelack-data/main/tv/categories/${name}.json`, { cache: 'no-store' });
          if (!res.ok) return [];
          return getRows(await res.json()).filter((item) => name === 'sports' || name === 'kids' || name === 'animation' || normalizeLanguage(item.languages || item.language || item.lang).length > 0).map((item, index) => normalizeChannel({ ...item, _category: name.replace(/-/g, ' ') }, index));
        } catch { return []; }
      }));
      let firebaseChannels = [];
      let hasAdminCatalog = false;
      if (firebaseReady && database) {
        try {
          const snapshot = await get(ref(database, 'channels'));
          const value = snapshot.val() || {};
          hasAdminCatalog = Object.keys(value).length > 0;
          firebaseChannels = Object.values(value)
            .filter((item) => item.enabled !== false && pick(item, ['name']) && pick(item, ['url']))
            .map((item, index) => normalizeChannel(item, index));
        } catch (firebaseError) {
          console.warn('Firebase channel list unavailable:', firebaseError);
        }
      }
      // Once an admin channel catalog exists, it is the source of truth.
      // Disabled channels stay hidden; an intentionally empty enabled list stays empty.
      const categorized = hasAdminCatalog
        ? firebaseChannels
        : [...allChannels, ...categoryResults.flat(), ...customChannels];
      const byId = new Map();
      categorized.forEach((channel) => {
        const key = channel.url || `${channel.name.toLowerCase()}-${channel.country}`;
        const existing = byId.get(key);
        if (existing) existing.category = [...new Set([...existing.category.split(', '), channel.category])].join(', ');
        else byId.set(key, channel);      });
      const parsed = Array.from(byId.values()).map((channel) => ({
        ...channel,
        logo: channel.logo || logoByName.get(normalizeLogoName(channel.name)) || ''
      })).filter((channel) => {
        const text = `${channel.name} ${channel.category} ${channel.url}`.toLowerCase();
        const nonLiveTerms = /trailer|video on demand|\bvod\b|web series|short film|film promo/;
        return !nonLiveTerms.test(text);
      });
      if (!parsed.length) throw new Error('No live TV channels are available in the directory right now.');
      setChannels(parsed.sort((a, b) => a.name.localeCompare(b.name)).map((channel, index) => ({
        ...channel,
        channelNumber: String(index + 1).padStart(3, '0')
      })));
      setLastSync(new Date());
    } catch (err) {
      setError(err.message || 'Could not load channel data.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch((error) => console.warn('Offline shell registration failed:', error));
    const captureInstall = (event) => { event.preventDefault(); setInstallPrompt(event); };
    window.addEventListener('beforeinstallprompt', captureInstall);
    return () => window.removeEventListener('beforeinstallprompt', captureInstall);
  }, []);

  useEffect(() => {
    syncChannels();
    const interval = window.setInterval(syncChannels, 24 * 60 * 60 * 1000);
    return () => window.clearInterval(interval);
  }, []);

  const languages = ['All', 'Punjabi', 'Hindi', 'English'];
  const categories = ['All', 'Hindi Serials', 'Hindi Movies HD', 'Hindi Movies', 'Hindi Entertainment', 'Hindi News', 'Hindi Business News', 'Hindi Discovery / Documentary', 'Punjabi', 'News', 'Sports', 'Music', 'Kids', 'Religious', 'Documentary', 'English', 'Entertainment', 'Movies', 'Education', 'Business', 'Lifestyle', 'Weather', 'General'];
  const visible = useMemo(() => channels.filter((channel) => {
    const matchesQuality = showAll || channel.isHd;
    const searchText = `${channel.channelNumber || ''} ${channel.name} ${channel.language} ${channel.country} ${channel.category} ${getDisplayCategory(channel)}`.toLowerCase();
    const matchesSearch = searchText.includes(query.trim().toLowerCase());
    const matchesLanguage = language === 'All' || channel.language === language;
    const matchesCategory = category === 'All' || getDisplayCategory(channel) === category || (language === 'All' && channel.category.toLowerCase().includes(category.toLowerCase()));
    return matchesQuality && matchesSearch && matchesLanguage && matchesCategory;
  }), [channels, showAll, query, language, category]);

  useEffect(() => {
    if (!selected) return undefined;
    window.history.pushState({ playerOpen: true }, '', '#player');
    const handleBrowserBack = () => setSelected(null);
    window.addEventListener('popstate', handleBrowserBack);
    return () => window.removeEventListener('popstate', handleBrowserBack);
  }, [Boolean(selected)]);

  useEffect(() => {
    if (!selected) return undefined;
    const handleRemoteKeys = (event) => {
      const list = visible.filter((item) => item.url);
      if (!list.length) return;
      if (event.key === 'Escape' || event.key === 'Backspace' || event.key === 'BrowserBack') {
        event.preventDefault();
        setSelected(null);
        setRemoteListActive(false);
        return;
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        setRemoteListActive(true);
        setRemoteFocusIndex((index) => event.key === 'ArrowDown'
          ? (index + 1) % list.length
          : (index - 1 + list.length) % list.length);
        return;
      }
      if ((event.key === 'Enter' || event.key === ' ' || event.key === 'OK' || event.key === 'Select') && remoteListActive) {
        event.preventDefault();
        const item = list[remoteFocusIndex] || selected;
        if (item) openChannel(item);
        setRemoteListActive(false);
        return;
      }
      if (event.key === 'ArrowRight' || event.key === 'ChannelUp' || event.key === 'PageUp') {
        event.preventDefault();
        setRemoteListActive(false);
        setSelected((current) => {
          const index = list.findIndex((item) => item.id === current?.id);
          return list[(index + 1 + list.length) % list.length] || current;
        });
      }
      if (event.key === 'ArrowLeft' || event.key === 'ChannelDown' || event.key === 'PageDown') {
        event.preventDefault();
        setRemoteListActive(false);
        setSelected((current) => {
          const index = list.findIndex((item) => item.id === current?.id);
          return list[(index - 1 + list.length) % list.length] || current;
        });
      }
    };
    window.addEventListener('keydown', handleRemoteKeys);
    return () => window.removeEventListener('keydown', handleRemoteKeys);
  }, [selected, visible, remoteListActive, remoteFocusIndex]);

  const liveChannels = visible;
  function tuneChannelNumber(value = channelNumberInput) {
    const digits = String(value).replace(/\\D/g, '').slice(0, 3);
    if (!digits) return;
    const match = channels.find((item) => Number(item.channelNumber) === Number(digits));
    if (match && (language === 'All' || match.language.split(', ').includes(language))) { openChannel(match); setChannelNumberInput(''); setVoiceStatus(''); }
    else setVoiceStatus(`Channel number ${digits} is not available in the selected language.`);
  }
  const featuredMovies = [
    { title: 'Punjabi Cinema', subtitle: 'Explore official Punjabi films', query: 'Punjabi movies' },
    { title: 'Hindi Cinema', subtitle: 'Explore official Hindi films', query: 'Hindi movies' },
    { title: 'World Sports', subtitle: 'Live sports channels', query: 'Sports' },
    { title: 'Movie Trailers', subtitle: 'Official trailers and previews', query: 'Trailers' },
  ];

  if (!authReady) return <main className="min-h-screen grid place-items-center bg-[#050914] text-white"><p className="text-sm text-slate-300">Punjab Live TV ਲੋਡ ਹੋ ਰਿਹਾ ਹੈ…</p></main>;
  if (!accountUser) return <main className="min-h-screen bg-[#050914] px-4 py-10 text-white"><div className="mx-auto mt-8 max-w-md rounded-3xl border border-white/10 bg-[#111827] p-6 shadow-2xl"><div className="mb-6 text-center"><div className="mx-auto mb-3 grid h-16 w-16 place-items-center rounded-2xl bg-red-600"><ApperIcon name="Tv" size={30}/></div><p className="text-xs font-black uppercase tracking-[.25em] text-red-400">Punjab Live TV</p><h1 className="mt-2 text-2xl font-black">{authMode === 'signup' ? 'Create your account' : 'Welcome back'}</h1><p className="mt-2 text-sm text-slate-400">ਚੈਨਲ ਦੇਖਣ ਲਈ ਇੱਕ ਵਾਰ ਖਾਤਾ ਬਣਾਓ ਜਾਂ Login ਕਰੋ। ਅਗਲੀ ਵਾਰ ਆਮ ਤੌਰ 'ਤੇ ਆਪਣੇ ਆਪ Login ਰਹੋਗੇ।</p></div><div className="mb-4 grid grid-cols-2 rounded-xl bg-black/30 p-1"><button type="button" onClick={()=>{setAuthMode('signup');setAuthMessage('')}} className={authMode==='signup'?'rounded-lg bg-red-600 p-2 text-sm font-bold':'p-2 text-sm text-slate-400'}>Sign Up</button><button type="button" onClick={()=>{setAuthMode('login');setAuthMessage('')}} className={authMode==='login'?'rounded-lg bg-red-600 p-2 text-sm font-bold':'p-2 text-sm text-slate-400'}>Login</button></div><form onSubmit={submitAccount} className="space-y-3">{authMode==='signup'&&<input autoComplete="name" value={accountName} onChange={e=>setAccountName(e.target.value)} placeholder="Your name (optional)" className="w-full rounded-xl border border-white/10 bg-black/30 p-3 text-sm" maxLength={60}/>}<input type="email" autoComplete="email" required value={accountEmail} onChange={e=>setAccountEmail(e.target.value)} placeholder="Email address" className="w-full rounded-xl border border-white/10 bg-black/30 p-3 text-sm"/><input type="password" autoComplete={authMode==='signup'?'new-password':'current-password'} required minLength={6} value={accountPassword} onChange={e=>setAccountPassword(e.target.value)} placeholder="Password (minimum 6 characters)" className="w-full rounded-xl border border-white/10 bg-black/30 p-3 text-sm"/><button disabled={authBusy} className="w-full rounded-xl bg-red-600 p-3 font-bold disabled:opacity-50">{authBusy?'Please wait…':authMode==='signup'?'Create Account':'Login & Watch'}</button></form>{authMessage&&<p className="mt-3 rounded-lg bg-amber-500/10 p-3 text-sm text-amber-200">{authMessage}</p>}<p className="mt-5 text-center text-[11px] leading-5 text-slate-500">ਤੁਹਾਡਾ ਖਾਤਾ ਇਸ ਡਿਵਾਈਸ 'ਤੇ Login ਰੱਖਿਆ ਜਾਵੇਗਾ। Shared device ਹੋਵੇ ਤਾਂ ਵਰਤੋਂ ਤੋਂ ਬਾਅਦ Logout ਕਰੋ।</p></div></main>;

  return (
    <main className="min-h-screen bg-[#050914] text-white">
      <div className="flex min-h-screen">
        <aside className="hidden w-[230px] shrink-0 flex-col border-r border-white/10 bg-[#070d1a] px-5 py-7 md:flex">
          <div className="mb-12 text-2xl font-black italic tracking-tight">Punjab <span className="text-red-500">Live TV</span></div>
          <nav className="flex flex-col gap-2 text-[15px] font-semibold">
            {[
              ['Home', 'Home'],
              ['Live TV', 'Tv'],
              ['Movies', 'Clapperboard'],
              ['Sports', 'Trophy'],
              ['My List', 'Bookmark'],
              ['Settings', 'Settings'],
            ].map(([label, icon], index) => (
              <a key={label} href={index === 1 ? '#channels' : index === 2 ? '#movies' : index === 3 ? '#sports' : index === 4 ? '#my-list' : '#home'} className={`flex items-center gap-4 rounded-xl px-4 py-3 transition ${index === 0 ? 'bg-red-600 text-white' : 'text-slate-300 hover:bg-white/10 hover:text-white'}`}>
                <ApperIcon name={icon} size={19} /> {label}
              </a>
            ))}
          </nav>
        </aside>

        <div className="min-w-0 flex-1">
          <header className="sticky top-0 z-30 flex items-center justify-between border-b border-white/10 bg-[#070d1a]/95 px-4 py-4 backdrop-blur-xl lg:px-8">
            <div className="text-xl font-black italic md:hidden">Punjab <span className="text-red-500">Live TV</span></div>
            <div className="hidden text-sm font-semibold text-slate-300 md:block">Stream entertainment from Punjab and beyond</div>
            <div className="flex flex-wrap items-center justify-end gap-2 sm:gap-3">
              <a href="tel:+919803234408" aria-label="Call 9803234408 for subscription packages" className="rounded-full border border-emerald-400/40 bg-emerald-500/10 px-3 py-2 text-[11px] font-bold text-emerald-300 hover:bg-emerald-500/20 sm:text-xs">📞 Packages: 9803234408</a>
              <div className="relative hidden sm:block"><input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search name, language, country…" aria-label="Search channels by name, language, country or category" className="w-40 rounded-full border border-white/15 bg-white/5 px-4 py-2 pr-8 text-xs outline-none focus:border-red-500 sm:w-64" />{query && <button onClick={() => setQuery("")} aria-label="Clear search" className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white">×</button>}</div>
              <button onClick={async () => { if (!installPrompt) { setVoiceStatus("Install: open your browser menu and choose Add to Home screen."); return; } await installPrompt.prompt(); setInstallPrompt(null); }} className="rounded-full border border-white/20 px-3 py-2 text-xs font-bold hover:bg-white/10">{installPrompt ? "Install App" : "Add App"}</button><button onClick={startVoiceControl} className="rounded-full border border-white/20 px-4 py-2 text-xs font-bold hover:bg-white/10"><ApperIcon name="Mic" size={14} className="mr-1 inline"/> Voice</button>
            </div>
          </header>

          <nav className="flex gap-2 overflow-x-auto border-b border-white/10 bg-[#080d18] px-4 py-3 md:hidden">
            {['Home', 'Live TV', 'Movies', 'Sports'].map((item, i) => <a key={item} href={['#home', '#channels', '#movies', '#sports'][i]} className={`shrink-0 rounded-full px-4 py-2 text-xs font-bold ${i === 0 ? 'bg-red-600 text-white' : 'bg-white/5 text-slate-300'}`}>{item}</a>)}
          </nav>

          <section id="home" className="relative mx-3 mt-4 flex min-h-[330px] items-end overflow-hidden rounded-2xl border border-white/10 bg-[#090d17] sm:mx-4 sm:min-h-[410px] sm:rounded-3xl lg:mx-8">
            <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_76%_42%,rgba(220,38,38,.48),transparent_24%),radial-gradient(ellipse_at_65%_70%,rgba(30,64,175,.38),transparent_32%),linear-gradient(110deg,#050914_4%,#111827_48%,#34101b_100%)]" />
            <div className="absolute inset-y-0 right-0 hidden w-[48%] sm:block">
              <div className="absolute right-[12%] top-[12%] h-[72%] w-[54%] rotate-3 rounded-[28px] border border-white/15 bg-gradient-to-br from-amber-200/30 via-red-900/80 to-slate-950 shadow-2xl" />
              <div className="absolute right-[18%] top-[18%] flex h-[65%] w-[48%] -rotate-3 flex-col justify-end rounded-[24px] border border-white/20 bg-[radial-gradient(circle_at_55%_25%,rgba(251,191,36,.55),transparent_22%),linear-gradient(145deg,#334155,#111827_48%,#7f1d1d)] p-5 shadow-2xl">
                <span className="text-xs font-black uppercase tracking-[.25em] text-amber-200">Punjabi Cinema</span>
                <span className="mt-2 text-3xl font-black leading-none text-white">PUNJAB<br/><span className="text-red-400">ENTERTAINMENT</span></span>
                <span className="mt-2 text-[10px] text-white/70">Movies · Music · Live TV</span>
              </div>
            </div>
            <div className="absolute inset-0 bg-gradient-to-r from-[#050914] via-[#050914]/90 to-transparent" />
            <div className="relative z-10 max-w-2xl p-6 sm:p-10 lg:p-12">
              <div className="mb-4 flex items-center gap-2"><span className="rounded bg-red-600 px-2 py-1 text-[10px] font-black tracking-widest">PUNJAB LIVE</span><span className="text-[10px] font-bold uppercase tracking-[.25em] text-slate-300">Ultra HD Television</span></div>
              <p className="mb-3 text-xs font-black uppercase tracking-[.3em] text-red-400">Your favourite entertainment</p>
              <h1 className="text-4xl font-black leading-[1.02] sm:text-6xl">Punjab da<br/><span className="text-red-500">Entertainment</span></h1>
              <p className="mt-4 max-w-md text-sm leading-6 text-slate-300">Live channels, Punjabi favourites and sports — all together on one screen.</p>
              <div className="mt-6 flex flex-wrap gap-3">
                <a href="#channels" className="rounded-full bg-red-600 px-6 py-3 text-sm font-bold shadow-lg shadow-red-950/40 hover:bg-red-500"><ApperIcon name="Play" size={15} className="mr-2 inline"/> Watch Live</a>
                <a href="#movies" className="rounded-full border border-white/25 bg-white/10 px-6 py-3 text-sm font-bold hover:bg-white/20">Explore Movies</a>
              </div>
            </div>
            <div className="absolute bottom-5 right-6 hidden items-center gap-2 rounded-full border border-white/15 bg-black/40 px-4 py-2 text-[10px] font-bold tracking-widest text-white/80 backdrop-blur sm:flex"><span className="h-2 w-2 rounded-full bg-red-500"/> LIVE ENTERTAINMENT</div>
          </section>

          {voiceStatus && <div className="mx-4 mt-3 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-2 text-xs text-red-100 lg:mx-8">{voiceStatus}</div>}
          <section id="channels" className="px-4 py-9 lg:px-8">
            <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
              <div><p className="text-xs font-bold uppercase tracking-[.25em] text-red-400">Watch now</p><h2 className="mt-1 text-2xl font-bold">Live TV Channels</h2></div>
              <div className="flex flex-wrap gap-2">
                <select value={language} onChange={(e) => setLanguage(e.target.value)} className="rounded-lg border border-white/15 bg-[#111827] px-3 py-2 text-xs text-white">{languages.map((x) => <option key={x}>{x}</option>)}</select>
                <button onClick={() => setShowAll((value) => !value)} aria-pressed={!showAll} className={`rounded-lg border px-3 py-2 text-xs font-bold transition ${!showAll ? 'border-amber-400 bg-amber-400/15 text-amber-200' : 'border-white/15 hover:bg-white/10'}`}>HD Only</button>
                <input inputMode="numeric" maxLength={3} value={channelNumberInput} onChange={(e) => setChannelNumberInput(e.target.value.replace(/\\D/g, '').slice(0,3))} onKeyDown={(e) => e.key === 'Enter' && tuneChannelNumber()} placeholder="No. 001" aria-label="Enter channel number" className="w-20 rounded-lg border border-white/15 bg-[#111827] px-2 py-2 text-xs text-white"/><button onClick={() => tuneChannelNumber()} className="rounded-lg bg-red-600 px-3 py-2 text-xs font-bold">GO</button><button onClick={() => setGuideOpen(true)} className="rounded-lg border border-white/15 px-3 py-2 text-xs font-bold">All Channels / EPG</button><button onClick={syncChannels} className="rounded-lg border border-white/15 px-3 py-2 text-xs font-bold hover:bg-white/10"><ApperIcon name="RefreshCw" size={14} className="mr-1 inline"/> Refresh</button>
              </div>
            </div>
            <div className="mb-5 flex gap-2 overflow-x-auto pb-2">
              {categories.map((item) => <button key={item} onClick={() => setCategory(item)} className={`shrink-0 rounded-full px-4 py-2 text-xs font-bold ${category === item ? 'bg-red-600 text-white' : 'border border-white/10 bg-white/5 text-slate-300'}`}>{item}</button>)}
            </div>            {loading && <p className="py-10 text-center text-sm text-slate-400">Loading channels…</p>}
            {error && <p className="rounded-xl bg-red-500/10 p-4 text-sm text-red-200">{error} <button onClick={syncChannels} className="underline">Try again</button></p>}
            {!loading && !error && liveChannels.length === 0 && <p className="py-10 text-sm text-slate-400">No channels match this filter. Try another category or language.</p>}
            <div className="flex snap-x gap-4 overflow-x-auto pb-4">
              {liveChannels.map((channel) => <button key={channel.id} onClick={() => openChannel(channel)} className="group w-[190px] shrink-0 snap-start overflow-hidden rounded-xl border border-white/10 bg-[#111827] text-left transition hover:border-red-500/70 hover:bg-[#182235] sm:w-[220px]">
                <div className="relative flex aspect-video items-center justify-center overflow-hidden bg-gradient-to-br from-[#18243a] to-[#050914] p-5">
                  <ChannelLogo channel={channel} />
                    </div>
                <div className="p-3"><div className="mb-1 flex items-center justify-between gap-2"><span className="rounded bg-white/10 px-2 py-0.5 text-[10px] font-black tracking-wider text-amber-200">{channel.channelNumber}</span>{channel.isHd && <span className="rounded bg-emerald-500/15 px-2 py-0.5 text-[9px] font-black text-emerald-300">HD</span>}</div><p className="truncate text-sm font-bold">{channel.name}</p><p className="mt-1 truncate text-[11px] text-slate-400">{getDisplayCategory(channel)} · {channel.country}</p></div>
              </button>)}
            </div>
            <p className="mt-4 text-xs text-slate-500">Showing {liveChannels.length} of {visible.length} channels · {channels.length} in directory</p>
          </section>

          <ChannelRow title="Recently Watched" items={recentIds.map((id) => channels.find((ch) => ch.id === id)).filter((ch) => ch?.url)} onSelect={openChannel} />
          <section id="my-list"><ChannelRow title="My List · Saved Channels" items={channels.filter((ch) => favorites.includes(ch.id) && ch.url)} onSelect={openChannel} /></section>
          <ChannelRow title="Cartoon Channels" items={channels.filter((ch) => /kids|cartoon|animation|anime|children|family/i.test(ch.category + ' ' + ch.name) && ch.url)} onSelect={setSelected} />
          <ChannelRow title="Punjabi Channels" items={channels.filter((ch) => ch.language.split(', ').includes('Punjabi') && ch.url)} onSelect={setSelected} />
          <ChannelRow title="Hindi Channels" items={channels.filter((ch) => ch.language.split(', ').includes('Hindi') && ch.url)} onSelect={setSelected} />          <ChannelRow title="English Channels" items={channels.filter((ch) => ch.language.split(', ').includes('English') && ch.url)} onSelect={setSelected} />

          <ChannelRow title="News Channels" items={channels.filter((ch) => /news/i.test(ch.category + ' ' + ch.name) && ch.url)} onSelect={setSelected} />
          <ChannelRow title="Music Channels" items={channels.filter((ch) => /music/i.test(ch.category + ' ' + ch.name) && ch.url)} onSelect={setSelected} />
          <ChannelRow title="Religious Channels" items={channels.filter((ch) => /religious|faith|worship|spiritual/i.test(ch.category + ' ' + ch.name) && ch.url)} onSelect={setSelected} />
          <ChannelRow title="Documentary Channels" items={channels.filter((ch) => /documentary|documentaries|science|nature/i.test(ch.category + ' ' + ch.name) && ch.url)} onSelect={setSelected} />

          <section id="sports" className="border-t border-white/10 bg-[#080e1b] px-4 py-9 lg:px-8">
            <p className="text-xs font-bold uppercase tracking-[.25em] text-red-400">Action and live events</p>
            <h2 className="mt-1 text-2xl font-bold">Sports Channels</h2>
            <div className="mt-5 flex gap-3 overflow-x-auto pb-2">
              {channels.filter((ch) => ch.category.toLowerCase().includes('sport')).slice(0, 12).map((ch) => <button key={ch.id} onClick={() => openChannel(ch)} className="w-44 shrink-0 rounded-2xl border border-white/10 bg-[#111827] p-4 text-left hover:border-red-500/60"><div className="flex h-20 items-center justify-center rounded-xl bg-[#070d1a]"><ChannelLogo channel={ch} /></div><p className="mt-3 truncate text-sm font-bold">{ch.name}</p><span className="mt-1 inline-block text-[10px] text-red-300">Open channel →</span></button>)}
              {channels.filter((ch) => ch.category.toLowerCase().includes('sport')).length === 0 && <p className="text-sm text-slate-400">Sports channels will appear here when available in the live directory.</p>}
            </div>
          </section>

          <section id="movies" className="px-4 py-10 lg:px-8">
            <p className="text-xs font-bold uppercase tracking-[.25em] text-red-400">Discover more</p><h2 className="mt-1 text-2xl font-bold">Movies & Entertainment</h2>
            <div className="mt-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
              {featuredMovies.map((item, i) => <div key={item.title} className={`min-h-36 rounded-2xl border border-white/10 p-5 ${['bg-gradient-to-br from-red-950 to-[#111827]','bg-gradient-to-br from-indigo-950 to-[#111827]','bg-gradient-to-br from-emerald-950 to-[#111827]','bg-gradient-to-br from-amber-950 to-[#111827]'][i]}`}><p className="text-lg font-bold">{item.title}</p><p className="mt-2 text-xs text-slate-300">{item.subtitle}</p><p className="mt-5 text-[10px] font-bold uppercase tracking-widest text-red-300">{i === 2 ? 'Sports category above' : 'Coming soon'}</p></div>)}
            </div>
            <p className="mt-4 text-xs text-slate-500">Movies will be shown here after authorized movie sources or uploads are added by the admin.</p>
          </section>

          {!analyticsConsent && <section className="mx-4 my-5 rounded-xl border border-white/10 bg-[#111827] p-4 text-xs text-slate-300 lg:mx-8"><p className="font-bold text-white">Live channel and playback diagnostics (optional)</p><p className="mt-1 leading-5">ਜਦੋਂ ਤੁਸੀਂ Login ਕਰਕੇ ਚੈਨਲ ਦੇਖਦੇ ਹੋ, Admin ਨੂੰ ਤੁਹਾਡੀ Account ID, ਡਿਵਾਈਸ ਦੀ ਕਿਸਮ ਅਤੇ ਮੌਜੂਦਾ ਚੈਨਲ Live Monitoring ਵਿੱਚ ਦਿਖੇਗਾ। Allow ਕਰਨ ਨਾਲ ਵਾਧੂ playback start/stop, buffering ਅਤੇ error ਰਿਕਾਰਡ ਵੀ ਹੋਣਗੇ।</p><div className="mt-3 flex flex-wrap gap-2"><button onClick={() => { localStorage.setItem('punjab-live-tv-analytics-consent','yes'); setAnalyticsConsent('yes'); }} className="rounded-lg bg-red-600 px-3 py-2 font-bold text-white">Allow diagnostics</button><button onClick={() => { localStorage.setItem('punjab-live-tv-analytics-consent','no'); setAnalyticsConsent('no'); }} className="rounded-lg border border-white/20 px-3 py-2">No thanks</button></div></section>}
          <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-white/10 px-4 py-7 text-xs text-slate-500 lg:px-8"><span>Punjab Live TV · Stream availability depends on broadcaster permissions.</span><button onClick={()=>signOut(auth)} className="rounded-lg border border-white/15 px-3 py-2 font-bold text-slate-300">Logout</button></footer>
        </div>
      </div>

      {selected && <div className="player-overlay fixed inset-0 z-50 flex flex-col bg-black" onClick={(e) => e.stopPropagation()}>
        <div className="player-header flex items-center justify-between bg-[#080d18] px-3 py-2">
          <div className="flex min-w-0 items-center gap-2">
            {selected.logo && <img src={selected.logo} alt="" className="h-7 w-10 rounded bg-white object-contain p-1"/>}
            <div className="min-w-0"><p className="truncate text-sm font-bold">{selected.name}</p><p className="text-[10px] text-slate-400">LIVE · {selected.language}</p></div>
          </div>
          <div className="player-header-actions flex items-center gap-1.5"><button onClick={() => toggleFavorite(selected)} aria-label={favorites.includes(selected.id) ? 'Remove from My List' : 'Save to My List'} className={`rounded-full px-3 py-2 text-xs font-bold ${favorites.includes(selected.id) ? 'bg-amber-400 text-black' : 'bg-white/10 text-white'}`}>{favorites.includes(selected.id) ? '★ Saved' : '☆ My List'}</button><button onClick={async () => { const shareData = { title: selected.name + ' · Punjab Live TV', text: 'Watch ' + selected.name + ' on Punjab Live TV', url: window.location.href.split('#')[0] }; try { if (navigator.share) await navigator.share(shareData); else if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(shareData.text + ' — ' + shareData.url); setVoiceStatus('Channel link copied.'); } else setVoiceStatus('Sharing is not supported in this browser.'); } catch (error) { if (error?.name !== 'AbortError') setVoiceStatus('Could not share this channel.'); } }} aria-label="Share channel" className="rounded-full bg-white/10 px-3 py-2 text-xs font-bold">Share</button><button onClick={() => { if (window.history.state?.playerOpen) window.history.back(); else setSelected(null); }} aria-label="Close player" className="rounded-full bg-white/10 p-2"><ApperIcon name="X" size={20}/></button></div>
        </div>
        <div className="player-video-area flex min-h-0 flex-1 items-center justify-center bg-black">
          {selected.url ? <ChannelPlayer channel={selected} analyticsConsent={analyticsConsent}/> : <p className="p-6 text-center text-sm text-amber-200">This channel has no stream link.</p>}
        </div>
        <div className="player-controls border-t border-white/10 bg-[#080d18] px-3 py-2">
          <div className="player-controls-top mb-1 flex items-center justify-between gap-2">
            <p className="text-xs font-bold uppercase tracking-widest text-slate-300">Live channels</p>
            <div className="flex gap-2">
              <button onClick={() => setSelected((current) => { const list = visible.filter((item) => item.url); const i = list.findIndex((item) => item.id === current?.id); return list[(i - 1 + list.length) % list.length] || current; })} className="rounded-lg border border-white/15 px-3 py-2 text-xs font-bold">CH −</button>
              <button onClick={() => setSelected((current) => { const list = visible.filter((item) => item.url); const i = list.findIndex((item) => item.id === current?.id); return list[(i + 1) % list.length] || current; })} className="rounded-lg border border-white/15 px-3 py-2 text-xs font-bold">CH +</button>
              <button onClick={startVoiceControl} className="rounded-lg bg-red-600 px-3 py-2 text-xs font-bold"><ApperIcon name="Mic" size={14} className="mr-1 inline"/> Voice</button>
            </div>
          </div>
          <p className="player-remote-hint mb-1 text-[9px] text-slate-400">TV Remote: UP/DOWN to move through channels · OK to play · CH+/CH− to change channel</p>
          <div className="player-channel-list flex gap-2 overflow-x-auto pb-1" id="player-channel-list">
            {visible.filter((item) => item.url).map((item, index) => <button key={item.id} onFocus={() => { setRemoteFocusIndex(index); setRemoteListActive(true); }} onClick={() => { openChannel(item); setRemoteListActive(false); }} className={`flex w-20 shrink-0 flex-col items-center gap-0.5 rounded-lg border p-1.5 outline-none transition ${item.id === selected.id ? 'border-red-500 bg-red-500/15' : 'border-white/10 bg-white/5'} ${remoteListActive && index === remoteFocusIndex ? 'ring-2 ring-amber-300 bg-amber-300/15' : 'focus:ring-2 focus:ring-amber-300'}`}>
              <div className="flex h-7 w-full items-center justify-center">{item.logo ? <img src={item.logo} alt="" className="max-h-full max-w-full object-contain"/> : <ApperIcon name="Tv" size={20}/>}</div>
              <span className="text-[9px] font-black text-amber-200">{item.channelNumber}</span><span className="w-full truncate text-center text-[10px]">{item.name}</span>
            </button>)}
          </div>
          <div className="player-number-entry mt-1.5 flex items-center gap-2"><input inputMode="numeric" maxLength={3} value={channelNumberInput} onChange={(e) => setChannelNumberInput(e.target.value.replace(/\\D/g, '').slice(0,3))} onKeyDown={(e) => e.key === 'Enter' && tuneChannelNumber()} placeholder="Channel number" className="min-w-0 flex-1 rounded-lg border border-white/15 bg-white/5 px-3 py-2 text-xs text-white"/><button onClick={() => tuneChannelNumber()} className="rounded-lg bg-red-600 px-4 py-2 text-xs font-bold">GO</button><button onClick={() => setGuideOpen(true)} className="rounded-lg border border-white/15 px-3 py-2 text-xs font-bold">Guide</button></div>
          {voiceStatus && <p className="mt-2 text-center text-[11px] text-amber-200">{voiceStatus}</p>}
        </div>
      </div>}

      {guideOpen && <div className="fixed inset-0 z-[60] flex flex-col bg-[#050914] p-3 sm:p-6"><header className="mb-3 flex items-center justify-between"><div><h2 className="text-xl font-black">Channel Guide</h2><p className="text-xs text-slate-400">{visible.length} channels · {language} · Official programme schedule appears when supplied</p></div><button onClick={() => setGuideOpen(false)} className="rounded-lg bg-white/10 px-4 py-2 text-sm">Close</button></header><div className="mb-3 flex gap-2 overflow-x-auto">{languages.map((item) => <button key={item} onClick={() => setLanguage(item)} className={`shrink-0 rounded-lg px-3 py-2 text-xs font-bold ${language === item ? 'bg-red-600' : 'bg-white/10'}`}>{item}</button>)}</div><div className="min-h-0 flex-1 overflow-y-auto rounded-xl border border-white/10"><div className="grid grid-cols-[52px_1fr_100px] gap-2 bg-white/5 px-3 py-3 text-[10px] font-bold uppercase text-slate-400"><span>No.</span><span>Channel</span><span>EPG / Schedule</span></div>{visible.filter((item) => item.url).map((item) => <button key={item.id} onClick={() => { setGuideOpen(false); openChannel(item); }} className="grid w-full grid-cols-[52px_1fr_100px] items-center gap-2 border-t border-white/5 px-3 py-3 text-left hover:bg-white/5"><span className="text-xs font-black text-amber-200">{item.channelNumber}</span><span className="flex min-w-0 items-center gap-2">{item.logo ? <img src={item.logo} alt="" className="h-8 w-10 object-contain"/> : <ApperIcon name="Tv" size={20}/>}<span className="min-w-0"><span className="block truncate text-xs font-bold">{item.name}</span><span className="block truncate text-[10px] text-slate-400">{item.language} · {getDisplayCategory(item)}</span></span></span><span className="text-[10px] text-slate-400">{item.nowPlaying || item.epg?.now?.title || 'Schedule unavailable'}</span></button>)}</div></div>}

      {adminOpen && <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4" onClick={() => setAdminOpen(false)}>
        <div className="w-full max-w-lg rounded-2xl border border-white/10 bg-[#111722] p-6" onClick={(e) => e.stopPropagation()}>
          <div className="flex items-center justify-between"><h3 className="text-xl font-bold">Admin tools</h3><button onClick={() => setAdminOpen(false)} aria-label="Close" className="rounded-lg p-2 text-slate-400 hover:bg-white/10"><ApperIcon name="X" size={20}/></button></div>
          <p className="mt-3 text-sm leading-6 text-slate-400">This is a preview-only placeholder. Secure shared channel and movie management requires administrator sign-in and a protected database.</p>
          <button onClick={() => { setAdminOpen(false); syncChannels(); }} className="mt-5 w-full rounded-lg bg-red-600 px-4 py-3 text-sm font-bold">Sync public directory</button>
        </div>
      </div>}
    </main>
  );
}

export const route = { path: '/', layout: 'public', access: 'public' };