import { useEffect, useRef, useState } from 'react';
import { Volume2, Pause, Play, Square, Loader2, AlertCircle } from 'lucide-react';
import { synthesizeSpeechApi } from '../services/api';
import type { ResponseLanguage, UILanguage } from '../types/cylone';
import { LOCALES } from '../data/locales';

interface SpeechPlayerProps {
  text: string;
  uiLanguage: UILanguage;
  responseLanguage: ResponseLanguage;
}

const SPEEDS = [0.75, 1, 1.25, 1.5, 2] as const;

export function SpeechPlayer({ text, uiLanguage, responseLanguage }: SpeechPlayerProps) {
  const t = LOCALES[uiLanguage].voice;
  const [status, setStatus] = useState<'idle' | 'loading' | 'playing' | 'paused' | 'error'>('idle');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [speed, setSpeed] = useState<number>(1);
  const [progress, setProgress] = useState(0);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const objectUrlRef = useRef<string | null>(null);

  const cleanupAudio = () => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.src = '';
      audioRef.current = null;
    }
    if (objectUrlRef.current) {
      URL.revokeObjectURL(objectUrlRef.current);
      objectUrlRef.current = null;
    }
    setProgress(0);
  };

  useEffect(() => {
    return () => {
      cleanupAudio();
    };
  }, []);

  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.playbackRate = speed;
    }
  }, [speed]);

  const handleListen = async () => {
    if (status === 'playing' && audioRef.current) {
      audioRef.current.pause();
      setStatus('paused');
      return;
    }
    if (status === 'paused' && audioRef.current) {
      await audioRef.current.play().catch(() => {});
      setStatus('playing');
      return;
    }

    setErrorMsg(null);
    setStatus('loading');
    try {
      cleanupAudio();
      const wavBlob = await synthesizeSpeechApi({ text, language: responseLanguage });
      const url = URL.createObjectURL(wavBlob);
      objectUrlRef.current = url;

      const audio = new Audio(url);
      audio.playbackRate = speed;
      audioRef.current = audio;

      audio.ontimeupdate = () => {
        if (audio.duration > 0) {
          setProgress(Math.min(100, (audio.currentTime / audio.duration) * 100));
        }
      };
      audio.onended = () => {
        setStatus('idle');
        setProgress(0);
      };
      audio.onerror = () => {
        setStatus('error');
        setErrorMsg('Audio playback failed in this browser.');
      };

      await audio.play();
      setStatus('playing');
    } catch (err) {
      setStatus('error');
      setErrorMsg(err instanceof Error ? err.message : 'Unable to generate speech.');
    }
  };

  const handleStop = () => {
    cleanupAudio();
    setStatus('idle');
    setErrorMsg(null);
  };

  const cycleSpeed = () => {
    const idx = SPEEDS.indexOf(speed as (typeof SPEEDS)[number]);
    const next = SPEEDS[(idx + 1) % SPEEDS.length];
    setSpeed(next);
  };

  return (
    <div className="inline-flex flex-wrap items-center gap-1.5">
      {status === 'idle' || status === 'error' ? (
        <button
          type="button"
          onClick={handleListen}
          aria-label={t.listen}
          className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-slate-400 transition-colors hover:bg-white/6 hover:text-cyan-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/50 cursor-pointer"
        >
          <Volume2 className="h-3.5 w-3.5" />
          <span>{t.listen}</span>
        </button>
      ) : status === 'loading' ? (
        <span className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs text-cyan-300">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          <span>{t.listen}</span>
        </span>
      ) : (
        <div className="inline-flex items-center gap-1 rounded-lg border border-cyan-400/25 bg-[#081326] px-2 py-1">
          <button
            type="button"
            onClick={handleListen}
            aria-label={status === 'playing' ? t.pause : t.resume}
            className="rounded p-1 text-cyan-300 transition-colors hover:bg-white/8 cursor-pointer"
          >
            {status === 'playing' ? (
              <Pause className="h-3.5 w-3.5" />
            ) : (
              <Play className="h-3.5 w-3.5" />
            )}
          </button>

          <button
            type="button"
            onClick={handleStop}
            aria-label={t.stopAudio}
            className="rounded p-1 text-slate-400 transition-colors hover:bg-white/8 hover:text-slate-100 cursor-pointer"
          >
            <Square className="h-3 w-3 fill-current" />
          </button>

          <div className="mx-1 h-1 w-14 overflow-hidden rounded-full bg-slate-800">
            <div
              className="h-full bg-gradient-to-r from-blue-500 to-cyan-400 transition-all duration-150"
              style={{ width: `${progress}%` }}
            />
          </div>

          <button
            type="button"
            onClick={cycleSpeed}
            title={t.speed}
            className="font-mono-code rounded px-1.5 py-0.5 text-[11px] text-slate-300 transition-colors hover:bg-white/8 hover:text-cyan-200 cursor-pointer"
          >
            {speed}x
          </button>
        </div>
      )}

      {status === 'error' && errorMsg && (
        <span
          role="alert"
          className="inline-flex items-center gap-1 text-[11px] text-amber-300"
          title={errorMsg}
        >
          <AlertCircle className="h-3 w-3 shrink-0" />
          <span className="max-w-[200px] truncate">{errorMsg}</span>
        </span>
      )}
    </div>
  );
}
