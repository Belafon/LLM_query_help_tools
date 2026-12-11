import React from 'react';
import WorkDialog from './WorkDialog';

/** Claude gets all skills with the same name. It calls the later ones "<folder>:<name>". */
const nameForClaude = ({ name, from }, index, skills) => (
  skills.findIndex(skill => skill.name === name) < index ? `${from}:${name}` : name
);

const SkillsDialog = ({ skills, onClose }) => (
  <WorkDialog title={`Skills of this session (${skills.length})`} onClose={onClose}>
    <p className="work-small">
      A skill is a file with instructions that Claude follows when they fit its work. Skills that come with Claude or
      belong to your account are not in this list.
    </p>
    <ul className="start-skills">
      {skills.map((skill, index) => (
        <li key={skill.path}>
          <span>{nameForClaude(skill, index, skills)}</span>
          <span className="work-small">from {skill.from}</span>
          <a href={encodeURI(`vscode://file/${skill.path}`)} title={skill.path}>
            Open in VS Code<span className="work-sr-only">: {skill.name} from {skill.from}</span>
          </a>
        </li>
      ))}
    </ul>
  </WorkDialog>
);

export default SkillsDialog;
