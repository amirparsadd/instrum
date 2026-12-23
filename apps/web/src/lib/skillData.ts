import composeRaw from '../../../../skills/instrum-compose/SKILL.md?raw';
import devRaw from '../../../../skills/instrum-instrument-dev/SKILL.md?raw';
import musicRaw from '../../../../skills/instrum-music/SKILL.md?raw';
import soundRaw from '../../../../skills/instrum-sound-design/SKILL.md?raw';

export interface SkillInfo {
  name: string;
  title: string;
  tagline: string;
  description: string;
  raw: string;
  installedByDefault: boolean;
}

function parseFrontmatter(raw: string): { name: string; description: string } {
  const match = /^---\n([\s\S]*?)\n---/.exec(raw);
  let name = '';
  let description = '';
  if (match) {
    for (const line of match[1]!.split('\n')) {
      const m = /^(\w+):\s*(.*)$/.exec(line);
      if (!m) continue;
      if (m[1] === 'name') name = m[2]!.trim();
      if (m[1] === 'description') description = m[2]!.trim().replace(/^["']|["']$/g, '');
    }
  }
  return { name, description };
}

const META: Record<string, { title: string; tagline: string; order: number }> = {
  'instrum-music': {
    title: 'Make music',
    tagline: 'The core loop: brief → discover → compose → render → iterate.',
    order: 0,
  },
  'instrum-compose': {
    title: 'Arrange like a producer',
    tagline: 'Grooves, voicings, structures, mixing and 10 genre recipes.',
    order: 1,
  },
  'instrum-sound-design': {
    title: 'Dial in any sound',
    tagline: 'Turn adjectives into variables, movements and spaces.',
    order: 2,
  },
  'instrum-instrument-dev': {
    title: 'Build instruments',
    tagline: 'Contribute new synthesized instruments to the Instrum repo.',
    order: 3,
  },
};

function makeSkill(raw: string): SkillInfo {
  const fm = parseFrontmatter(raw);
  const meta = META[fm.name] ?? { title: fm.name, tagline: '', order: 99 };
  return {
    name: fm.name,
    title: meta.title,
    tagline: meta.tagline,
    description: fm.description,
    raw,
    installedByDefault: fm.name !== 'instrum-instrument-dev',
  };
}

export const SKILLS: SkillInfo[] = [makeSkill(musicRaw), makeSkill(composeRaw), makeSkill(soundRaw), makeSkill(devRaw)].sort(
  (a, b) => (META[a.name]?.order ?? 99) - (META[b.name]?.order ?? 99),
);

export function skillByName(name: string): SkillInfo | undefined {
  return SKILLS.find((s) => s.name === name);
}
