import { graft, implement } from '@wivyn/accord';

/** Two Skills, one drafted by Vesper. */
export default implement(graft, {
  async list() {
    return [
      { name: 'example', description: '示例工作流程', path: '~/.wivyn/skills/example/SKILL.md' },
      { name: 'release-wivyn', description: '发布 Wivyn：验证、打 tag、推送。', origin: 'vesper', path: '~/.wivyn/skills/release-wivyn/SKILL.md' },
    ];
  },
  async read({ name }) { return { name, description: '示例工作流程', path: `~/.wivyn/skills/${name}/SKILL.md`, instructions: '按需读取说明，执行后检查结果。' }; },
});
