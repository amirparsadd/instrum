// Single entry point for the web app: registers every instrument and re-exports core.
import '@instrum/instruments';

export * from '@instrum/core';
export { instruments } from '@instrum/instruments';
