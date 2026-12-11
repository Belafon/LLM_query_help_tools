import React from 'react';

export const RefreshButton = ({ isRefreshing, onRefresh }) => (
  <button type="button" className="work-button" aria-disabled={isRefreshing} onClick={onRefresh}>
    {isRefreshing ? 'Refreshing…' : 'Refresh'}
  </button>
);

/** "age" says when the shown tasks were read. Without it nothing is shown below the problem. */
export const ProblemNote = ({ problem, age }) => (
  problem ? (
    <div className="work-problem" role="alert">
      <p>{problem}</p>
      {age && <p>The tasks below were read {age}. Later changes are missing.</p>}
    </div>
  ) : null
);
