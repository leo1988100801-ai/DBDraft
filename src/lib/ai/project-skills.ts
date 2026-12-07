import {
    MAX_PROJECT_SKILLS,
    MAX_SKILL_CONTENT,
} from '@/lib/desktop/project/project-file';
import {
    getProjectAi,
    updateProjectAi,
} from '@/lib/desktop/project/project-store';

/** Saves a project-level skill into the .dbm; throws a readable error. */
export const saveProjectSkill = (
    content: string,
    name: string,
    originalName?: string
) => {
    const skills = getProjectAi()?.skills ?? [];
    const others = skills.filter((s) => s.name !== (originalName ?? name));
    if (originalName !== name && others.some((s) => s.name === name)) {
        throw new Error(`本项目已有同名 Skill：${name}`);
    }
    if (others.length >= MAX_PROJECT_SKILLS) {
        throw new Error(`一个项目最多 ${MAX_PROJECT_SKILLS} 个 Skill`);
    }
    if (content.length > MAX_SKILL_CONTENT) {
        throw new Error('Skill 内容太长（最多 100 KB）');
    }
    updateProjectAi({ skills: [...others, { name, content }] });
};
