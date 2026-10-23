import type { SkillMetadata } from '@wivyn/contracts';

/**
 * Names whose Skill file changed since this window last saw them. A changed file gets a new id and
 * starts disabled again, so the owner should know why a Skill they turned on is now off.
 * `seen` is updated in place with the current ids.
 */
export function replacedSkills(seen: Map<string, string>, skills: readonly SkillMetadata[]): Set<string> {
  const replaced = new Set<string>();
  for (const skill of skills) {
    const before = seen.get(skill.name);
    if (before !== undefined && before !== skill.id) replaced.add(skill.name);
    seen.set(skill.name, skill.id);
  }
  return replaced;
}
