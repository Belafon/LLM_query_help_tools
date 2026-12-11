import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import SmallMenu from './SmallMenu';
import { fetchProjects } from './workApi';
import { workPath } from './workPaths';

/** Shown only when there is a second project. Each browser window can show another one. */
const ProjectSwitch = ({ workspace }) => {
  const navigate = useNavigate();
  const [projects, setProjects] = useState([]);

  useEffect(() => {
    const controller = new AbortController();
    // Without the list there is just nothing to switch to. The page itself reports a missing backend.
    fetchProjects(controller.signal).then(setProjects, () => {});
    return () => controller.abort();
  }, []);

  const current = projects.find(({ id }) => id === workspace);
  const others = projects.filter(({ id }) => id !== workspace);
  if (!current || !others.length) return null;
  return (
    <SmallMenu
      label={`Project: ${current.name}`}
      actions={others.map(({ id, name }) => ({ label: `Switch to ${name}`, run: () => navigate(workPath(id)) }))}
    />
  );
};

export default ProjectSwitch;
