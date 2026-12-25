// The background tasks of a session that the page shows: agents, shell commands, monitors and workflows that run
// while Claude goes on or waits. Claude Code sends the whole list after every change, and the progress of each task.

/**
 * The new list from a "background_tasks_changed" message. Tasks that are not activity, for example watchers, are left
 * out. A known task keeps its start and progress.
 */
function replaceBackgroundTasks(known, tasks, now) {
  return (Array.isArray(tasks) ? tasks : []).filter(task => !task.ambient).map(task => {
    const old = known.find(item => item.id === task.task_id);
    return {
      id: task.task_id,
      type: task.task_type || null,
      agentType: task.subagent_type || null,
      description: task.description || '',
      parentId: task.parent_task_id || null,
      startedAt: old ? old.startedAt : new Date(now).toISOString(),
      toolUses: old ? old.toolUses : 0,
      lastTool: old ? old.lastTool : null,
      summary: old ? old.summary : null
    };
  });
}

/** Adds a "task_progress" message. Progress of a task in the foreground, which is not in the list, changes nothing. */
function addTaskProgress(known, progress) {
  if (!known.some(task => task.id === progress.task_id)) return known;
  return known.map(task => (task.id === progress.task_id ? {
    ...task,
    toolUses: progress.usage?.tool_uses ?? task.toolUses,
    lastTool: progress.last_tool_name || task.lastTool,
    summary: progress.summary || task.summary
  } : task));
}

module.exports = { replaceBackgroundTasks, addTaskProgress };
