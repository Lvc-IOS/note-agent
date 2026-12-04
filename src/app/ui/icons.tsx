import type { ReactNode } from 'react';

type IconProps = {
  size?: number;
};

function IconSvg({ size = 24, children }: IconProps & { children: ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

export function IconBack({ size = 24 }: IconProps) {
  return (
    <IconSvg size={size}>
      <path d="M15 18l-6-6 6-6" />
    </IconSvg>
  );
}

export function IconSun({ size = 24 }: IconProps) {
  return (
    <IconSvg size={size}>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
    </IconSvg>
  );
}

export function IconMoon({ size = 24 }: IconProps) {
  return (
    <IconSvg size={size}>
      <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
    </IconSvg>
  );
}

export function IconAuto({ size = 24 }: IconProps) {
  return (
    <IconSvg size={size}>
      <path d="M12 3a9 9 0 1 0 9 9 7 7 0 0 1-9-9z" />
      <path d="M19 3v2M19 15v2M5 8h2M5 16h2M4 12h2M17 12h2" />
    </IconSvg>
  );
}

export function IconSend({ size = 24 }: IconProps) {
  return (
    <IconSvg size={size}>
      <path d="M22 2L11 13M22 2l-7 20-4-9-9-4 20-7z" />
    </IconSvg>
  );
}

export function IconChevronUp({ size = 24 }: IconProps) {
  return (
    <IconSvg size={size}>
      <path d="M18 15l-6-6-6 6" />
    </IconSvg>
  );
}

export function IconNote({ size = 24 }: IconProps) {
  return (
    <IconSvg size={size}>
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <path d="M14 2v6h6" />
      <path d="M16 13H8M16 17H8M10 9H8" />
    </IconSvg>
  );
}

export function IconWifiOff({ size = 24 }: IconProps) {
  return (
    <IconSvg size={size}>
      <path d="M1 1l22 22" />
      <path d="M16.72 11.06A10.94 10.94 0 0 1 19 12.55M5 12.55a10.94 10.94 0 0 1 5.17-2.39M10.71 5.05A16 16 0 0 1 22.58 9M1.42 9a16 16 0 0 1 4.7-2.88M8.53 16.11a6 6 0 0 1 6.95 0M12 20h.01" />
    </IconSvg>
  );
}
