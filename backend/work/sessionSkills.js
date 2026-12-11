// Which skills Claude finds in the folders that a session gets
const fs = require('fs/promises');
const path = require('path');

// The skill's own name counts. Without one, Claude uses the name of its folder.
function readSkillName(content) {
  const header = (content.match(/^﻿?---\r?\n([\s\S]*?)\r?\n---/) || ['', ''])[1];
  return ((header.match(/^name:\s*(.+)$/m) || ['', ''])[1]).trim().replace(/^(["'])(.*)\1$/, '$2');
}

async function listSkillsOfFolder(folder) {
  const skillsFolder = path.join(folder, '.claude', 'skills');
  const names = await fs.readdir(skillsFolder).catch(() => []);
  const skills = await Promise.all(names.map(async name => {
    const filePath = path.join(skillsFolder, name, 'SKILL.md');
    const content = await fs.readFile(filePath, 'utf8').catch(() => null);
    return content === null ? null : { name: readSkillName(content) || name, from: path.basename(folder), path: filePath.replace(/\\/g, '/') };
  }));
  return skills.filter(Boolean);
}

// Two folders can have a skill with the same name. Claude gets both: the second one as "<folder>:<name>".
const listSkills = async folders => (await Promise.all(folders.map(listSkillsOfFolder))).flat();

module.exports = { listSkills };
