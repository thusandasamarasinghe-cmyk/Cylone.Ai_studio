import { useCallback, useEffect, useRef, useState } from 'react';
import { Mic, MicOff, PhoneOff, AlertCircle } from 'lucide-react';
import { CyloneLogo } from './CyloneLogo';
import type { ResponseLanguage, UILanguage } from '../types/cylone';
import { LOCALES } from '../data/locales';

interface VoiceModeModalProps {
  open: boolean;
  uiLanguage: UILanguage;
  responseLanguage: ResponseLanguage;
  onClose: () => void;
}

type VoicePhase = 'connecting' | 'listening' | 'thinking' | 'speaking' | 'error';

function float32ToPcm16Base64(float32: Float32Array): string {
  const int16 = new Int16Array(float32.length);
  for (let i = 0; i < float32.length; i += 1) {
    const s = Math.max(-1, Math.min(1, float32[i]));
    int16[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  const bytes = new Uint8Array(int16.buffer);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function pcm16Base64ToFloat32(base64: string): Float32Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  const int16 = new Int16Array(bytes.buffer);
  const float32 = new Float32Array(int16.length);
  for (let i = 0; i < int16.length; i += 1) {
    float32[i] = int16[i] / 0x8000;
  }
  return float32;
}

export function VoiceModeModal({
  open,
  uiLanguage,
  responseLanguage,
  onClose,
}: VoiceModeModalProps) {
  const t = LOCALES[uiLanguage].voice;
  const [phase, setPhase] = useState<VoicePhase>('connecting');
  const [muted, setMuted] = useState(false);
  const [liveLang, setLiveLang] = useState<ResponseLanguage>(responseLanguage);
  const [userTranscript, setUserTranscript] = useState('');
  const [assistantTranscript, setAssistantTranscript] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [audioLevel, setAudioLevel] = useState(0);

  const wsRef = useRef<WebSocket | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const inputCtxRef = useRef<AudioContext | null>(null);
  const outputCtxRef = useRef<AudioContext | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const nextStartTimeRef = useRef(0);
  const activeSourcesRef = useRef<AudioBufferSourceNode[]>([]);
  const mutedRef = useRef(false);
  const readyRef = useRef(false);
  const closingByUserRef = useRef(false);
  const speakingTimeoutRef = useRef<number | null>(null);

  useEffect(() => {
    mutedRef.current = muted;
  }, [muted]);

  useEffect(() => {
    setLiveLang(responseLanguage);
  }, [responseLanguage]);

  const stopPlaybackQueue = useCallback(() => {
    for (const src of activeSourcesRef.current) {
      try {
        src.stop();
      } catch {
        // ignore already stopped
      }
    }
    activeSourcesRef.current = [];
    if (outputCtxRef.current) {
      nextStartTimeRef.current = outputCtxRef.current.currentTime;
    } else {
      nextStartTimeRef.current = 0;
    }
  }, []);

  const teardown = useCallback(() => {
    readyRef.current = false;
    if (speakingTimeoutRef.current) {
      window.clearTimeout(speakingTimeoutRef.current);
      speakingTimeoutRef.current = null;
    }
    stopPlaybackQueue();

    if (processorRef.current) {
      processorRef.current.disconnect();
      processorRef.current.onaudioprocess = null;
      processorRef.current = null;
    }
    if (mediaStreamRef.current) {
      for (const track of mediaStreamRef.current.getTracks()) {
        track.stop();
      }
      mediaStreamRef.current = null;
    }
    if (inputCtxRef.current) {
      inputCtxRef.current.close().catch(() => {});
      inputCtxRef.current = null;
    }
    if (outputCtxRef.current) {
      outputCtxRef.current.close().catch(() => {});
      outputCtxRef.current = null;
    }
    if (wsRef.current) {
      const socket = wsRef.current;
      wsRef.current = null;
      socket.onopen = null;
      socket.onmessage = null;
      socket.onerror = null;
      socket.onclose = null;
      try {
        if (
          socket.readyState === WebSocket.CONNECTING ||
          socket.readyState === WebSocket.OPEN
        ) {
          socket.close();
        }
      } catch {
        // ignore
      }
    }
    setAudioLevel(0);
  }, [stopPlaybackQueue]);

  const scheduleAudioChunk = useCallback((base64Pcm: string) => {
    const outCtx = outputCtxRef.current;
    if (!outCtx) return;

    const floatData = pcm16Base64ToFloat32(base64Pcm);
    const buffer = outCtx.createBuffer(1, floatData.length, 24000);
    buffer.copyToChannel(new Float32Array(floatData), 0);

    const source = outCtx.createBufferSource();
    source.buffer = buffer;
    source.connect(outCtx.destination);

    const startAt = Math.max(outCtx.currentTime, nextStartTimeRef.current);
    source.start(startAt);
    nextStartTimeRef.current = startAt + buffer.duration;
    activeSourcesRef.current.push(source);

    source.onended = () => {
      activeSourcesRef.current = activeSourcesRef.current.filter((s) => s !== source);
      if (activeSourcesRef.current.length === 0) {
        setPhase((prev) => (prev === 'speaking' ? 'listening' : prev));
      }
    };
  }, []);

  const connectSession = useCallback(async () => {
    closingByUserRef.current = true;
    teardown();
    closingByUserRef.current = false;
    setErrorMsg(null);
    setUserTranscript('');
    setAssistantTranscript('');
    setPhase('connecting');

    if (!navigator.mediaDevices?.getUserMedia) {
      setPhase('error');
      setErrorMsg('Microphone access is not supported in this browser.');
      return;
    }

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      mediaStreamRef.current = stream;
    } catch {
      setPhase('error');
      setErrorMsg('Microphone permission was denied. Please allow microphone access to start Voice Mode.');
      return;
    }

    const inputCtx = new AudioContext({ sampleRate: 16000 });
    const outputCtx = new AudioContext({ sampleRate: 24000 });
    inputCtxRef.current = inputCtx;
    outputCtxRef.current = outputCtx;
    nextStartTimeRef.current = outputCtx.currentTime;

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${window.location.host}/ws/live?lang=${encodeURIComponent(liveLang)}`;
    let ws: WebSocket;
    try {
      ws = new WebSocket(wsUrl);
    } catch {
      setPhase('error');
      setErrorMsg('Could not establish a live voice connection. Please try again.');
      teardown();
      return;
    }
    wsRef.current = ws;

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data) as {
          type?: string;
          audio?: string;
          text?: string;
          error?: string;
        };
        if (msg.type === 'ready') {
          readyRef.current = true;
          setPhase('listening');
        } else if (msg.type === 'userTranscript' && msg.text) {
          setUserTranscript(msg.text);
          setPhase((prev) => (prev === 'speaking' ? prev : 'thinking'));
        } else if (msg.type === 'assistantTranscript' && msg.text) {
          setAssistantTranscript((prev) => prev + msg.text);
        } else if (msg.type === 'audio' && msg.audio) {
          setPhase('speaking');
          scheduleAudioChunk(msg.audio);
        } else if (msg.type === 'interrupted') {
          stopPlaybackQueue();
          setPhase('listening');
        } else if (msg.type === 'turnComplete') {
          if (speakingTimeoutRef.current) window.clearTimeout(speakingTimeoutRef.current);
          speakingTimeoutRef.current = window.setTimeout(() => {
            if (activeSourcesRef.current.length === 0) {
              setPhase('listening');
              setAssistantTranscript('');
            }
          }, 1200);
        } else if (msg.type === 'closed') {
          if (!closingByUserRef.current) {
            setPhase('error');
            setErrorMsg('The live voice session ended. Click Retry to reconnect.');
            teardown();
          }
        } else if (msg.type === 'error') {
          setPhase('error');
          setErrorMsg(msg.error || 'Live voice service encountered an error.');
          teardown();
        }
      } catch {
        // ignore invalid message
      }
    };

    ws.onerror = () => {
      if (!closingByUserRef.current) {
        setPhase('error');
        setErrorMsg('Could not establish a live voice connection. Please try again.');
        teardown();
      }
    };

    ws.onclose = () => {
      readyRef.current = false;
      if (!closingByUserRef.current) {
        setPhase('error');
        setErrorMsg((prev) => prev || 'Voice connection closed unexpectedly. Click Retry to reconnect.');
      }
    };

    const source = inputCtx.createMediaStreamSource(stream);
    const processor = inputCtx.createScriptProcessor(4096, 1, 1);
    processorRef.current = processor;

    processor.onaudioprocess = (e) => {
      const channel = e.inputBuffer.getChannelData(0);
      let sum = 0;
      for (let i = 0; i < channel.length; i += 1) {
        sum += channel[i] * channel[i];
      }
      const rms = Math.sqrt(sum / channel.length);
      setAudioLevel(mutedRef.current ? 0 : Math.min(1, rms * 6));

      if (!readyRef.current || mutedRef.current || ws.readyState !== WebSocket.OPEN) return;
      const base64Pcm = float32ToPcm16Base64(channel);
      try {
        ws.send(JSON.stringify({ audio: base64Pcm }));
      } catch {
        // Socket transitioned out of OPEN while sending an audio frame
      }
    };

    source.connect(processor);
    processor.connect(inputCtx.destination);
  }, [liveLang, scheduleAudioChunk, stopPlaybackQueue, teardown]);

  useEffect(() => {
    if (!open) {
      closingByUserRef.current = true;
      teardown();
      return;
    }
    connectSession().catch(() => {
      if (!closingByUserRef.current) {
        setPhase('error');
        setErrorMsg('Could not establish a live voice connection. Please try again.');
        teardown();
      }
    });
    return () => {
      closingByUserRef.current = true;
      teardown();
    };
  }, [open, liveLang, connectSession, teardown]);

  if (!open) return null;

  const statusLabel =
    phase === 'connecting'
      ? t.connecting
      : phase === 'listening'
        ? muted
          ? t.mute
          : t.listening
        : phase === 'thinking'
          ? t.thinking
          : phase === 'speaking'
            ? t.speaking
            : 'Unavailable';

  const orbScale =
    phase === 'speaking'
      ? 1.09
      : phase === 'listening' && !muted
        ? 1 + audioLevel * 0.14
        : 1;

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col justify-between bg-[#030711]/98 p-6 backdrop-blur-2xl sm:p-10"
      role="dialog"
      aria-modal="true"
      aria-label={t.voiceMode}
    >
      {/* Top Bar */}
      <div className="flex items-center justify-between">
        <CyloneLogo size={28} showWordmark wordmarkClassName="text-lg" />

        <div className="inline-flex items-center rounded-xl border border-slate-800/90 bg-[#071022] p-1">
          {(['auto', 'en', 'si'] as ResponseLanguage[]).map((opt) => (
            <button
              key={opt}
              type="button"
              onClick={() => setLiveLang(opt)}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                liveLang === opt
                  ? 'bg-blue-600/30 text-cyan-200'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {opt === 'auto' ? 'Auto' : opt === 'en' ? 'EN' : 'සිංහල'}
            </button>
          ))}
        </div>
      </div>

      {/* Central Reactive Cyclone Orb */}
      <div className="flex flex-1 flex-col items-center justify-center px-4 text-center">
        <div
          className="relative flex h-44 w-44 items-center justify-center rounded-full border border-cyan-400/25 bg-gradient-to-br from-blue-600/20 via-cyan-500/12 to-transparent shadow-[0_0_90px_-15px_rgba(34,211,238,0.35)] transition-transform duration-150 ease-out sm:h-52 sm:w-52"
          style={{ transform: `scale(${orbScale})` }}
        >
          <div className="absolute inset-4 rounded-full border border-blue-400/20 bg-[#061022]/80" />
          <div className="relative z-10">
            <CyloneLogo
              size={76}
              active={phase === 'connecting' || phase === 'thinking' || phase === 'speaking'}
            />
          </div>
        </div>

        <p className="mt-8 font-display text-2xl font-medium tracking-tight text-slate-50">
          {statusLabel}
        </p>

        <div className="mt-4 min-h-[68px] max-w-xl space-y-2">
          {userTranscript && (
            <p className="text-sm text-slate-400">{userTranscript}</p>
          )}
          {assistantTranscript && (
            <p className="text-base leading-relaxed text-cyan-100">{assistantTranscript}</p>
          )}
          {phase === 'error' && errorMsg && (
            <div className="mx-auto mt-3 flex max-w-md items-start gap-2.5 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3.5 text-left text-xs leading-relaxed text-amber-100">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
              <div className="space-y-2">
                <p>{errorMsg}</p>
                <button
                  type="button"
                  onClick={() => void connectSession()}
                  className="rounded-lg border border-amber-400/30 bg-amber-500/15 px-3 py-1 text-xs font-medium text-amber-100 hover:bg-amber-500/25 cursor-pointer"
                >
                  Retry
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Bottom Controls */}
      <div className="flex items-center justify-center gap-5">
        <button
          type="button"
          onClick={() => setMuted((prev) => !prev)}
          aria-label={muted ? t.unmute : t.mute}
          className={`inline-flex h-14 w-14 items-center justify-center rounded-full border transition-colors cursor-pointer ${
            muted
              ? 'border-amber-400/40 bg-amber-500/20 text-amber-200 hover:bg-amber-500/30'
              : 'border-slate-700/80 bg-[#0b1528] text-slate-100 hover:border-cyan-400/40 hover:bg-[#10203d]'
          }`}
        >
          {muted ? <MicOff className="h-6 w-6" /> : <Mic className="h-6 w-6" />}
        </button>

        <button
          type="button"
          onClick={() => {
            closingByUserRef.current = true;
            teardown();
            onClose();
          }}
          aria-label={t.endCall}
          className="inline-flex h-14 items-center justify-center gap-2.5 rounded-full bg-rose-600 px-7 text-sm font-semibold text-white transition-colors hover:bg-rose-500 cursor-pointer"
        >
          <PhoneOff className="h-5 w-5" />
          <span>{t.endCall}</span>
        </button>
      </div>
    </div>
  );
}
