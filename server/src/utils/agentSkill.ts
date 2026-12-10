import fs from 'fs';
import path from 'path';

// server/assets sits two levels up from both src/utils (dev) and dist/utils (build), so one path serves both.
const SKILL_PATH = path.resolve(__dirname, '../../assets/skills/reqspace/SKILL.md');
let cached: string | undefined;

/** The agent skill template; `{{REQSPACE_URL}}` is filled in per download. */
export function agentSkillTemplate(): string {
  return (cached ??= fs.readFileSync(SKILL_PATH, 'utf8'));
}
