import { useId } from 'react';

interface CyloneLogoProps {
  size?: number;
  active?: boolean;
  showWordmark?: boolean;
  wordmarkClassName?: string;
}

export function CyloneLogo({
  size = 32,
  active = false,
  showWordmark = false,
  wordmarkClassName = 'text-lg',
}: CyloneLogoProps) {
  const uid = useId();
  const gradMain = `cylone-grad-${uid}`;
  const gradInner = `cylone-inner-${uid}`;
  const gradGlow = `cylone-glow-${uid}`;

  return (
    <span className="inline-flex items-center gap-2.5 select-none whitespace-nowrap shrink-0">
      <span
        className="relative inline-flex items-center justify-center shrink-0"
        style={{ width: size, height: size }}
      >
        <svg
          width={size}
          height={size}
          viewBox="0 0 48 48"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
          className={active ? 'cyclone-spin-active' : 'transition-transform duration-500 ease-out'}
          aria-hidden="true"
        >
          <defs>
            <linearGradient id={gradMain} x1="6" y1="6" x2="42" y2="42" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#22D3EE" />
              <stop offset="52%" stopColor="#3B82F6" />
              <stop offset="100%" stopColor="#1D4ED8" />
            </linearGradient>
            <linearGradient id={gradInner} x1="40" y1="10" x2="10" y2="38" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#67E8F9" />
              <stop offset="100%" stopColor="#2563EB" />
            </linearGradient>
            <radialGradient id={gradGlow} cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#22D3EE" stopOpacity="0.32" />
              <stop offset="100%" stopColor="#040812" stopOpacity="0" />
            </radialGradient>
          </defs>

          <circle cx="24" cy="24" r="22" fill={`url(#${gradGlow})`} />

          {/* Swept cyclone vortex arms — balanced 3-blade rotational symmetry */}
          <path
            d="M24 6.5C32.4 6.5 39.2 12.1 40.9 19.6C38.1 15.1 33.4 12.4 27.6 12.8C22.4 13.1 17.8 16.4 16.3 21.1C15.5 14.3 18.6 6.5 24 6.5Z"
            fill={`url(#${gradMain})`}
          />
          <path
            d="M39.2 32.7C35 40 26.8 43.1 19.4 40.8C24.7 40.6 29.4 37.9 32 32.7C34.3 28 33.8 22.3 30.5 18.7C36.8 21.4 41.9 28 39.2 32.7Z"
            fill={`url(#${gradInner})`}
          />
          <path
            d="M8.8 32.7C4.6 25.4 6 16.7 11.7 11.6C9.2 16.2 9.2 21.6 12.4 26.5C15.3 30.9 20.4 33.3 25.2 32.2C19.7 36.2 11.5 37.4 8.8 32.7Z"
            fill={`url(#${gradMain})`}
            fillOpacity="0.92"
          />

          {/* Calm luminous eye of the cyclone */}
          <circle cx="24" cy="24" r="4.2" fill="#040812" stroke="#67E8F9" strokeWidth="1.6" />
          <circle cx="24" cy="24" r="1.4" fill="#CFFAFE" />
        </svg>
      </span>

      {showWordmark && (
        <span
          className={`font-display font-semibold tracking-tight text-slate-50 ${wordmarkClassName}`}
        >
          Cylone<span className="text-cyan-400">.Ai</span>
        </span>
      )}
    </span>
  );
}
