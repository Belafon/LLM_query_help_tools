import React, { useEffect, useState } from 'react';
import { countOf } from '../workTexts';
import PermissionRequest from './PermissionRequest';
import PlanRequest from './PlanRequest';
import QuestionRequest from './QuestionRequest';

const FORMS = { permission: PermissionRequest, question: QuestionRequest, plan: PlanRequest };

const PROTECTED_MS = 600;

/**
 * The second click of a double click must not answer the request that took the place of the first one. So a new
 * request cannot be answered for a moment. The place can be empty in between, so this also runs without a request.
 */
function useIsTooNew(requestId) {
  const [knownId, setKnownId] = useState(requestId);
  useEffect(() => {
    const timer = setTimeout(() => setKnownId(requestId), PROTECTED_MS);
    return () => clearTimeout(timer);
  }, [requestId]);
  return requestId !== knownId;
}

/** What Claude asks right now, or nothing. Several requests are shown one after the other. */
const RequestCard = ({ requests, isConnected, onAnswer, ref }) => {
  const [request] = requests;
  const isTooNew = useIsTooNew(request?.requestId);
  if (!request) return null;

  const Form = FORMS[request.kind] || PermissionRequest;
  const more = requests.length - 1;

  return (
    <section className="chat-request" aria-label="Claude asks you" ref={ref} tabIndex={-1} data-part="question">
      {more > 0 && <p className="work-small">{countOf(more, 'more request comes', 'more requests come')} after this one.</p>}
      {/* "inert" keeps the typed text while an answer cannot be given */}
      <div className="chat-request-form" inert={request.isAnswered || isTooNew || !isConnected}>
        <Form key={request.requestId} request={request} onAnswer={answer => onAnswer(request.requestId, answer)} />
      </div>
      {request.isAnswered && <p className="work-small">Sending your answer…</p>}
    </section>
  );
};

export default RequestCard;
