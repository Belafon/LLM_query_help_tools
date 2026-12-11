import React from 'react';
import useRanking from './useRanking';
import { countOf } from './workTexts';

function describeButton({ ranking, isRunning, isStarting, toRank }) {
  if (isRunning) {
    return ranking.total ? `Ranking tasks: ${ranking.done} of ${ranking.total} done` : 'Ranking tasks…';
  }
  return isStarting ? 'Starting the ranking…' : `Rank ${countOf(toRank, 'task')} (uses your Claude limit)`;
}

const RankTasks = ({ toRank }) => {
  const { ranking, isRunning, isStarting, startFailure, start } = useRanking();
  const isBusy = isRunning || isStarting;
  const problem = startFailure?.message || (!isBusy && ranking?.problem && `Last ranking: ${ranking.problem}`);

  return (
    <div className="work-rank">
      {isBusy || toRank > 0 ? (
        <button
          type="button"
          className="work-button"
          title="Claude reads each task and gives it a priority, an effort and an explanation. Priorities you set yourself stay."
          aria-disabled={isBusy}
          onClick={() => !isBusy && start()}
        >
          {describeButton({ ranking, isRunning, isStarting, toRank })}
        </button>
      ) : <span className="work-muted">All tasks are ranked</span>}
      <div role="alert">{problem && <p className="work-failure">{problem}</p>}</div>
    </div>
  );
};

export default RankTasks;
