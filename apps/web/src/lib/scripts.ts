import type { Composition, InstrumentDefinition } from './instrum';

export interface GeneratedScripts {
  json: string;
  typescript: string;
  cli: string;
  prompt: string;
  wavName: string;
  jsonName: string;
  tsName: string;
  promptText: string;
}

function wavFileName(def: InstrumentDefinition): string {
  return `${def.id}.wav`;
}

/** A JSON composition file. */
export function compositionJson(composition: Composition): string {
  return JSON.stringify(composition, null, 2) + '\n';
}

/** A standalone Node/TypeScript script that renders the composition to WAV. */
export function compositionTypeScript(composition: Composition, def: InstrumentDefinition): string {
  const wav = wavFileName(def);
  return `import { writeFileSync } from 'node:fs';
import { encodeWav, renderComposition, type Composition } from '@instrum-music/core';
import '@instrum-music/instruments';

// Instrum song script for "${composition.title ?? def.name}".
// Setup:  npm install @instrum-music/core @instrum-music/instruments
// Run:    npx tsx ${def.id}-song.ts
const song: Composition = ${JSON.stringify(composition, null, 2)};

const audio = renderComposition(song, { sampleRate: 48000 });
const wav = encodeWav(audio, { bitDepth: 16 });
writeFileSync(${JSON.stringify(wav)}, wav);
console.log(\`Rendered "\${song.title ?? 'Untitled'}" — \${audio.duration.toFixed(2)}s → ${wav}\`);
`;
}

/** A self-contained bash snippet: writes song.json then renders it with npx instrum. */
export function compositionCli(composition: Composition, def: InstrumentDefinition): string {
  const wav = wavFileName(def);
  const json = JSON.stringify(composition, null, 2);
  return `cat > song.json <<'JSON'
${json}
JSON

npx instrum render song.json -o ${wav} --stats`;
}

/** A ready-to-paste prompt for an agent that has the instrum skills installed. */
export function compositionPrompt(composition: Composition, def: InstrumentDefinition): string {
  const wav = wavFileName(def);
  const json = JSON.stringify(composition, null, 2);
  return `Use the instrum-music skill to render this composition, then review the result and suggest two concrete improvements.

Goal: a demo of the ${def.name} ("${def.id}") using this sound design and space.

Save this as song.json:
\`\`\`json
${json}
\`\`\`

Render it with: npx instrum render song.json -o ${wav} --stats

After rendering, check the duration and levels, listen to ${wav} if you can, and propose specific arrangement or sound-design tweaks (keeping the same instrument unless something sounds wrong). If you make changes, re-render and keep the better version.`;
}

/** A compact one-line prompt users can paste without the whole composition. */
export function shortPrompt(def: InstrumentDefinition, envId: string, patternName: string): string {
  return `Use the instrum-music skill to make a song built around the ${def.name} (${def.id}), using its "${patternName}" idea as a starting point, in a ${envId === 'dry' ? 'dry, intimate' : envId} space. Render it to ${def.id}.wav and save the composition as song.json.`;
}

export function buildScripts(composition: Composition, def: InstrumentDefinition): GeneratedScripts {
  return {
    json: compositionJson(composition),
    typescript: compositionTypeScript(composition, def),
    cli: compositionCli(composition, def),
    prompt: compositionPrompt(composition, def),
    wavName: wavFileName(def),
    jsonName: 'song.json',
    tsName: `${def.id}-song.ts`,
    promptText: compositionPrompt(composition, def),
  };
}

export function downloadText(filename: string, content: string, mime = 'text/plain'): void {
  const blob = new Blob([content], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadBinary(filename: string, bytes: Uint8Array, mime = 'audio/wav'): void {
  const blob = new Blob([bytes as unknown as BlobPart], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
