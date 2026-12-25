// Single entry point for the web app: registers every instrument and re-exports core.
import '@instrum-music/instruments';

export * from '@instrum-music/core';
export { instruments } from '@instrum-music/instruments';
